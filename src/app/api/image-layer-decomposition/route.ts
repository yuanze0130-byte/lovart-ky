import { NextRequest, NextResponse } from 'next/server';
import { requireUser, isNotAuthenticatedError } from '@/lib/require-user';
import { createServiceRoleSupabaseClient, type Json } from '@/lib/supabase';
import { enforceUserRateLimit, readLimitedJson, isAiToolRequestError } from '@/lib/ai-tool-request-guards';
import { acquireAiExecution, reserveAiBudget, finalizeAiBudget, estimatedCostMicrosFromCredits, isAiSafetyError } from '@/lib/ai-safety';
import { ensureUserCredits } from '@/lib/credits';
import { imageCutoutAsset, prepareImageCutoutInput } from '@/lib/image-cutout.server';
import { saveCanvasAsset } from '@/lib/canvas-asset-server';
import { getLayerDecompositionQuote } from '@/lib/image-layer-pricing.server';
import { submitLayerDecomposition, LayerSubmissionError } from '@/lib/image-layer-provider.server';
import type { ImageTaskBinding } from '@/lib/image-task-result';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = (value: unknown): value is Record<string, Json | undefined> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const json = (body: unknown, status = 200) => NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
const errorReply = (message: string, code: string, status: number) => json({error:message,code,billingState:'not_charged',outcome:'failed'},status);

export async function GET(request: NextRequest) {
  try {
    await requireUser(request);
    const size = request.nextUrl.searchParams.get('size') ?? '1k';
    if (size !== '1k' && size !== '2k') return errorReply('分层仅支持 1K／2K','LAYER_INVALID_SIZE',400);
    try { return json({available:true,...await getLayerDecompositionQuote(size)}); }
    catch { return json({available:false,reason:'自动分层通道或价格尚未核验通过'}); }
  } catch (error) {
    return errorReply('登录后可查看分层报价','NOT_AUTHENTICATED',isNotAuthenticatedError(error)?401:503);
  }
}

export async function POST(request: NextRequest) {
  let userId='',projectId='',requestId='';
  let db: ReturnType<typeof createServiceRoleSupabaseClient> | undefined;
  let registered=false,submitted=false,budgetReserved=false;
  let release: (()=>Promise<void>) | undefined;
  let binding: ImageTaskBinding | undefined;
  const load = async () => {
    const response = await db!.from('canvas_image_runs').select('status,meta,updated_at')
      .eq('user_id',userId).eq('project_id',projectId).eq('request_id',requestId).maybeSingle();
    if (response.error) throw new Error('LAYER_RUN_READ_FAILED');
    return response.data;
  };
  const record = async (status: string, patch: Record<string, Json | undefined>, expectedBilling: string) => {
    for (let attempt=0;attempt<3;attempt++) {
      const current=await load();
      if (!current || !object(current.meta) || !['running','outcome_unknown'].includes(current.status)
        || current.meta.billingState !== expectedBilling) throw new Error('LAYER_RUN_CHANGED');
      const stamp=new Date(Math.max(Date.now(),Date.parse(current.updated_at)+1)).toISOString();
      const updated=await db!.from('canvas_image_runs').update({status,meta:{...current.meta,...patch},updated_at:stamp})
        .eq('user_id',userId).eq('project_id',projectId).eq('request_id',requestId)
        .eq('status',current.status).eq('updated_at',current.updated_at).select('updated_at').maybeSingle();
      if (!updated.error && updated.data) return;
    }
    throw new Error('LAYER_RUN_RECORD_FAILED');
  };
  try {
    ({id:userId}=await requireUser(request));
    enforceUserRateLimit(userId,'image-layer-decomposition',{limit:6,windowMs:60_000});
    const input: unknown=await readLimitedJson(request,16*1024);
    if (!object(input) || typeof input.requestId!=='string' || !UUID.test(input.requestId)
      || typeof input.projectId!=='string' || !UUID.test(input.projectId)
      || typeof input.nodeId!=='string' || !input.nodeId.trim() || input.nodeId.length>180
      || typeof input.sourceVersionId!=='string' || !input.sourceVersionId.trim() || input.sourceVersionId.length>180
      || typeof input.image!=='string' || (input.size!=='1k' && input.size!=='2k')
      || typeof input.prompt!=='string' || !input.prompt.trim() || input.prompt.length>8000) return errorReply('分层参数或项目身份无效','LAYER_INVALID_INPUT',400);
    requestId=input.requestId;projectId=input.projectId;
    const asset=imageCutoutAsset(userId,input.image);
    if (!asset) return errorReply('请先保存当前账号的原图素材','LAYER_ASSET_REQUIRED',400);
    db=createServiceRoleSupabaseClient();
    const reuse = async () => {
      const previous=await load();
      if (!previous) return null;
      const meta=object(previous.meta)?previous.meta:{};
      if (meta.imageAction!=='layer-decomposition' || meta.sourceAsset!==asset.pathname || meta.generatorId!==input.nodeId
        || meta.sourceImageVersionId!==input.sourceVersionId || meta.size!==input.size || meta.prompt!==input.prompt) return errorReply('请求编号已绑定其他任务','LAYER_REQUEST_CONFLICT',409);
      return json({requestId,status:previous.status,billingState:meta.billingState,reused:true});
    };
    // Replays remain readable even if a later price audit expires or is blocked.
    const previous=await reuse();if (previous) return previous;
    let quote: Awaited<ReturnType<typeof getLayerDecompositionQuote>>;
    try { quote=await getLayerDecompositionQuote(input.size); }
    catch { return errorReply('自动分层通道或价格尚未核验通过','LAYER_UNAVAILABLE',503); }
    if (input.credits!==quote.quotedCredits || input.priceVersion!==quote.priceVersion) return errorReply('分层报价已更新，请重新核对预留上限','LAYER_PRICE_CHANGED',409);
    const picture=await prepareImageCutoutInput(asset).catch(()=>null);
    if (!picture) return errorReply('原图无法读取','LAYER_IMAGE_UNREADABLE',422);
    // Normalize EXIF/animation before dispatch, so pinned dimensions and source
    // pixels agree. Preserve the original asset in task identity and on canvas.
    const normalized=await saveCanvasAsset(userId,new Uint8Array(await picture.file.arrayBuffer()));
    const registration=await db.rpc('register_canvas_image_run',{p_user_id:userId,p_project_id:projectId,p_request_id:requestId,p_meta:{
      imageAction:'layer-decomposition',source:'canvas-image',generatorId:input.nodeId,sourceImageVersionId:input.sourceVersionId,
      sourceAsset:asset.pathname,imageWidth:picture.width,imageHeight:picture.height,size:input.size,prompt:input.prompt,
      unitCredits:quote.unitCredits,inputCredits:quote.inputCredits,maxOutputs:quote.maxOutputs,quotedCredits:quote.quotedCredits,
      priceVersion:quote.priceVersion,priceVerifiedAt:quote.checkedAt,priceGroup:quote.group,
      upstreamModel:quote.model,billableUnit:'per output image',billingState:'not_charged',phase:'registered',
    }});
    if (registration.error) return errorReply('项目任务无法登记，请先保存项目','LAYER_REGISTRATION_FAILED',409);
    if (registration.data==='duplicate') return await reuse() ?? errorReply('请求编号已使用','LAYER_REQUEST_CONFLICT',409);
    if (registration.data!=='created') return errorReply('这张图片已有处理中或待核对任务','LAYER_NODE_BUSY',409);
    registered=true;
    release=await acquireAiExecution({userId,requestId,scope:'layer-decomposition'});
    await reserveAiBudget({userId,requestId,scope:'layer-decomposition',estimatedCostMicros:estimatedCostMicrosFromCredits(quote.quotedCredits)});
    budgetReserved=true;
    await ensureUserCredits(userId);
    const reservation=await db.rpc('reserve_canvas_layer_run',{p_user_id:userId,p_project_id:projectId,p_request_id:requestId});
    if (reservation.error) {
      if (reservation.error.message.includes('LAYER_INSUFFICIENT_CREDITS')) throw new Error('LAYER_INSUFFICIENT_CREDITS');
      throw new Error('LAYER_RESERVATION_UNCERTAIN');
    }
    const reserved=reservation.data?.[0];
    if (!reserved || reserved.reserved_credits!==quote.quotedCredits) throw new Error('LAYER_RESERVATION_UNCERTAIN');
    if (reserved.idempotent) return json({requestId,status:'running',reused:true},202);
    await submitLayerDecomposition({userId,sourceImage:normalized.url,size:input.size,prompt:input.prompt,
      beforeDispatch:async()=>{await record('running',{phase:'submitting'},'charged');submitted=true;},
      onAccepted:async accepted=>{binding=accepted;await record('running',{phase:'submitted',upstreamTask:{...accepted}},'charged');},
      signal:AbortSignal.timeout(45_000),
    });
    return json({requestId,status:'running',billingState:'charged',reservedCredits:quote.quotedCredits},202);
  } catch (error) {
    if (isNotAuthenticatedError(error)) return errorReply('登录后可提交图层分解','NOT_AUTHENTICATED',401);
    if (registered && db) {
      const notSubmitted=!submitted || (error instanceof LayerSubmissionError && error.outcome==='not_submitted');
      binding ??= error instanceof LayerSubmissionError ? error.binding : undefined;
      for (let attempt=0;attempt<3;attempt++) {
        try {
          const current=await load();
          if (!current || !object(current.meta)) break;
          if (!['running','outcome_unknown'].includes(current.status)) return json({requestId,status:current.status,billingState:current.meta.billingState,reused:true});
          if (current.meta.billingState==='charged') {
            if (notSubmitted && !binding && !current.meta.upstreamTask) {
              const refunded=await db.rpc('fail_canvas_layer_run',{p_user_id:userId,p_project_id:projectId,p_request_id:requestId,
                p_expected_updated_at:current.updated_at,p_reason:'分层任务未提交，退回预留积分'});
              if (refunded.error || !refunded.data?.length) continue;
              return json({error:'分层未能提交，已退回预留积分',code:'LAYER_NOT_SUBMITTED',requestId,status:'failed',billingState:'refunded'},503);
            }
            await record('outcome_unknown',{phase:'checking',...(binding?{upstreamTask:{...binding}}:{})},'charged');
            return json({requestId,status:'outcome_unknown',billingState:'charged'},202);
          }
          if (current.meta.billingState==='not_charged') {
            // CAS closes an uncharged task. If an uncertain reserve committed,
            // this cannot overwrite it; retry observes charged and refunds safely.
            await record('failed',{phase:'failed'},'not_charged');
            break;
          }
        } catch { /* Retry only recording/settlement, never provider submission. */ }
      }
      // Uncertain database writes keep the original request identity pending.
      const latest=await load().catch(()=>null);
      if (!latest || ['running','outcome_unknown'].includes(latest.status)) return json({requestId,status:'outcome_unknown'},202);
    }
    if (error instanceof Error && error.message==='LAYER_INSUFFICIENT_CREDITS') return errorReply('积分不足，无法预留本次分层上限','INSUFFICIENT_CREDITS',402);
    if (isAiSafetyError(error) || isAiToolRequestError(error)) return errorReply(error.message,error.code,error.status);
    return errorReply('图层分解暂时无法启动','LAYER_START_FAILED',503);
  } finally {
    if (budgetReserved) await finalizeAiBudget(requestId,submitted?'completed':'released').catch(()=>undefined);
    await release?.().catch(()=>undefined);
  }
}
