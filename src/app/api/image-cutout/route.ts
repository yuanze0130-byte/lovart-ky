import { NextRequest, NextResponse } from 'next/server';
import { requireUser, isNotAuthenticatedError } from '@/lib/require-user';
import { createServiceRoleSupabaseClient, type Json } from '@/lib/supabase';
import { enforceUserRateLimit, isAiToolRequestError, readLimitedJson } from '@/lib/ai-tool-request-guards';
import { estimatedCostMicrosFromCredits, isAiSafetyError, runMeteredAiOperation } from '@/lib/ai-safety';
import { submitRemoveBackgroundTask } from '@/lib/remove-background';
import { submitUpscaleTask } from '@/lib/upscale';
import { RunningHubSubmissionError } from '@/lib/runninghub';
import { IMAGE_CUTOUT_ACTION, IMAGE_REMOVE_BACKGROUND_ACTION, IMAGE_UPSCALE_ACTION, isRecoverableImageToolAction } from '@/lib/image-cutout';
import { getImageCutoutQuote, getImageUpscaleQuote, imageCutoutAsset, prepareImageCutoutInput, refundImageCutout } from '@/lib/image-cutout.server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REJECTED_SUBMISSION_CODES = new Set([301, 380, 412, 415, 416, 421, 433, 435, 436, 801, 802, 803, 806, 809, 810, 811, 812, 901, 1002, 1007, 1008]);

function answer(message: string, code: string, status: number) {
  return NextResponse.json({ error: message, code }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(request: NextRequest) {
  try {
    await requireUser(request);
    if (request.nextUrl.searchParams.get('action') === IMAGE_UPSCALE_ACTION) {
      const scale = Number(request.nextUrl.searchParams.get('scale'));
      if (scale !== 2 && scale !== 4) return answer('请选择 2× 或 4× 放大', 'UPSCALE_INVALID_SCALE', 400);
      return NextResponse.json(getImageUpscaleQuote(scale), { headers: { 'Cache-Control': 'no-store' } });
    }
    return NextResponse.json(getImageCutoutQuote(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return isNotAuthenticatedError(error)
      ? answer('登录后可提交智能抠图', 'NOT_AUTHENTICATED', 401)
      : answer('暂时无法读取抠图报价', 'CUTOUT_QUOTE_UNAVAILABLE', 503);
  }
}

export async function POST(request: NextRequest) {
  let userId: string | undefined;
  let projectId: string | undefined;
  let requestId: string | undefined;
  let meta: Record<string, Json | undefined> = {};
  let registered = false;
  let charged = false;
  let submissionStarted = false;
  let upstreamTaskId: string | undefined;
  let quote = getImageCutoutQuote();
  let upscale = false;
  let scale: 2 | 4 = 2;
  async function record(status: string, patch: Record<string, Json | undefined> = {}) {
    if (!registered || !userId || !projectId || !requestId) return;
    meta = { ...meta, ...patch };
    const db = createServiceRoleSupabaseClient();
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error } = await db.from('canvas_image_runs').update({ status, meta, updated_at: new Date().toISOString() })
        .eq('request_id', requestId).eq('user_id', userId).eq('project_id', projectId)
        .in('status', ['running', 'outcome_unknown']);
      if (!error) return;
    }
    throw new Error('CUTOUT_RUN_RECORD_FAILED');
  }

  try {
    ({ id: userId } = await requireUser(request));
    enforceUserRateLimit(userId, 'image-cutout', { limit: 8, windowMs: 60_000 });
    const body = await readLimitedJson(request, 12 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return answer('抠图参数无效', 'CUTOUT_INVALID_INPUT', 400);
    const input = body as Record<string, unknown>;
    const imageAction = input.imageAction ?? IMAGE_CUTOUT_ACTION;
    if (!isRecoverableImageToolAction(imageAction)) return answer('图片操作类型无效', 'CUTOUT_INVALID_INPUT', 400);
    upscale = imageAction === IMAGE_UPSCALE_ACTION;
    if (upscale) {
      if (input.scale !== 2 && input.scale !== 4) return answer('请选择 2× 或 4× 放大', 'UPSCALE_INVALID_SCALE', 400);
      scale = input.scale;
      quote = getImageUpscaleQuote(scale);
    }
    if (typeof input.requestId !== 'string' || !UUID.test(input.requestId)
      || typeof input.projectId !== 'string' || !UUID.test(input.projectId)
      || typeof input.nodeId !== 'string' || !input.nodeId.trim() || input.nodeId.length > 180
      || typeof input.sourceVersionId !== 'string' || !input.sourceVersionId.trim() || input.sourceVersionId.length > 180
      || typeof input.image !== 'string' || !input.image) {
      return answer('项目、图片版本或请求编号无效', 'CUTOUT_INVALID_INPUT', 400);
    }
    requestId = input.requestId;
    projectId = input.projectId;
    const asset = imageCutoutAsset(userId, input.image);
    if (!asset) return answer('请先将图片保存为当前账号的画布素材', 'CUTOUT_ASSET_REQUIRED', 400);
    if (!quote.available) return answer(upscale ? '高清放大渠道暂不可用' : '智能抠图渠道暂不可用', 'CUTOUT_UNAVAILABLE', 503);
    if (input.credits !== quote.credits || input.priceVersion !== quote.priceVersion) {
      return answer('积分报价已更新，请重新核对', 'CUTOUT_PRICE_CHANGED', 409);
    }
    const image = await prepareImageCutoutInput(asset).catch(() => null);
    if (!image) return answer('无法读取原图或图片格式不受支持', 'CUTOUT_IMAGE_UNREADABLE', 422);

    const db = createServiceRoleSupabaseClient();
    meta = {
      source: 'canvas-image', imageAction, generatorId: input.nodeId, sourceImageVersionId: input.sourceVersionId,
      sourceAsset: asset.pathname, imageWidth: image.width, imageHeight: image.height,
      quotedCredits: quote.credits, priceVersion: quote.priceVersion, billingState: 'not_charged', phase: 'registered',
      ...(upscale ? { scale } : {}),
    };
    const registration = await db.rpc('register_canvas_image_run', { p_request_id: requestId, p_user_id: userId, p_project_id: projectId, p_meta: meta });
    if (registration.error) return answer('项目任务无法登记，请确认项目已保存后再试', 'CUTOUT_RUN_NOT_REGISTERED', 409);
    if (registration.data === 'duplicate') {
      const existing = await db.from('canvas_image_runs').select('status,meta').eq('request_id', requestId)
        .eq('user_id', userId).eq('project_id', projectId).maybeSingle();
      const identity = existing.data?.meta;
      if (identity && typeof identity === 'object' && !Array.isArray(identity)
        && identity.imageAction === imageAction && identity.sourceAsset === asset.pathname
        && identity.generatorId === input.nodeId && identity.sourceImageVersionId === input.sourceVersionId) {
        if (upscale && identity.scale !== scale) return answer('请求编号已绑定其他放大倍率', 'CUTOUT_REQUEST_CONFLICT', 409);
        return NextResponse.json({ requestId, status: existing.data?.status, reused: true });
      }
      return answer('请求编号已使用，请查询现有任务', 'CUTOUT_REQUEST_CONFLICT', 409);
    }
    if (registration.data !== 'created') return answer('这张图片已有处理中或待核对的任务', 'CUTOUT_NODE_BUSY', 409);
    registered = true;

    const { billing } = await runMeteredAiOperation({
      requestId,
      userId,
      scope: upscale ? 'upscale' : 'remove-background',
      creditCost: quote.credits,
      estimatedCostMicros: estimatedCostMicrosFromCredits(quote.credits),
      creditType: upscale ? 'upscale' : 'remove_background',
      description: upscale ? `${scale}× 高清放大` : imageAction === IMAGE_REMOVE_BACKGROUND_ACTION ? '去除背景' : '智能抠图',
      referenceType: upscale ? 'upscale' : 'remove_background',
      meta: { projectId, imageAction, priceVersion: quote.priceVersion },
      shouldRefundOnError: () => false,
      run: async () => {
        charged = true;
        await record('running', { billingState: 'charged', phase: 'uploading' });
        const providerSignal = AbortSignal.timeout(60_000);
        const beforeSubmit = async () => {
          await record('running', { phase: 'submitting' });
          providerSignal.throwIfAborted();
          submissionStarted = true;
        };
        const accepted = await (upscale ? submitUpscaleTask(image.file, scale, providerSignal, beforeSubmit)
          : submitRemoveBackgroundTask(image.file, providerSignal, beforeSubmit)).catch((error: unknown) => {
          if (error instanceof RunningHubSubmissionError && error.taskId && [804, 813].includes(error.code)) {
            return { taskId: error.taskId, taskStatus: 'QUEUED' as const };
          }
          throw error;
        });
        if (!('taskId' in accepted) || !accepted.taskId || accepted.taskId.length > 256) throw new Error('CUTOUT_UPSTREAM_ID_UNAVAILABLE');
        upstreamTaskId = accepted.taskId;
        await record('running', { taskId: upstreamTaskId, phase: 'submitted' });
      },
    });
    return NextResponse.json({ requestId, status: 'running', billing }, { status: 202 });
  } catch (error) {
    if (isNotAuthenticatedError(error)) return answer('登录后可提交智能抠图', 'NOT_AUTHENTICATED', 401);
    if (registered) {
      const knownSafetyFailure = isAiSafetyError(error) && error.code !== 'AI_REQUEST_ALREADY_USED';
      const refused = error instanceof RunningHubSubmissionError && !error.taskId && REJECTED_SUBMISSION_CODES.has(error.code);
      const uncertain = (submissionStarted && !refused) || (!charged && !knownSafetyFailure);
      if (uncertain) {
        await record('outcome_unknown', {
          billingState: charged ? 'charged' : 'needs_review',
          phase: 'checking',
          ...(upstreamTaskId ? { taskId: upstreamTaskId } : {}),
        }).catch(() => undefined);
        return NextResponse.json({ requestId, status: 'outcome_unknown' }, { status: 202 });
      }
      const billingState = charged && userId && requestId ? await refundImageCutout(userId, requestId, quote.credits, upscale) : 'not_charged';
      const failureReason = knownSafetyFailure ? error.message : upscale ? '高清放大服务未能启动任务' : '抠图服务未能启动任务';
      await record(billingState === 'refund_pending' ? 'outcome_unknown' : 'failed', { billingState, failureReason }).catch(() => undefined);
      if (billingState === 'refund_pending') return NextResponse.json({ requestId, status: 'outcome_unknown' }, { status: 202 });
    }
    if (isAiSafetyError(error) || isAiToolRequestError(error)) return answer(error.message, error.code, error.status);
    return answer(upscale ? '高清放大暂时无法启动，请查看项目任务状态' : '智能抠图暂时无法启动，请查看项目任务状态', 'CUTOUT_START_FAILED', 503);
  }
}
