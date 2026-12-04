import sharp from 'sharp';
import { createServiceRoleSupabaseClient, type Json } from '@/lib/supabase';
import { parseCanvasAssetPath } from '@/lib/canvas-asset-access';
import { getCanvasAssetFile, saveCanvasAsset } from '@/lib/canvas-asset-server';
import { importRemoteCanvasAsset } from '@/lib/canvas-asset-import-server';
import { layerProjectFromDecomposition, parseLayerDecompositionResult, type PreparedLayerAsset, type LayerDecompositionProtocol } from '@/lib/image-layer-decomposition';
import { imageCreditsFromCostUnits } from '@/lib/image-pricing';
import { LAYER_DECOMPOSITION_MODEL } from '@/lib/image-layer-pricing';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Called only after the provider confirms completion. Import/validation failures
// leave the reservation and run untouched for recovery; never refund or redispatch
// from this path, including when the settlement response is lost.
export async function settleLayerDecomposition(input: {
  userId: string; projectId: string; requestId: string;
  sourceWidth: number; sourceHeight: number; maxOutputs: number;
  payload: unknown; signal?: AbortSignal; protocol?: LayerDecompositionProtocol;
}) {
  if (![input.userId, input.projectId, input.requestId].every(id => uuid.test(id))) throw new Error('分层任务身份无效');
  const result = parseLayerDecompositionResult(input.payload, input.maxOutputs, input.protocol);
  const db = createServiceRoleSupabaseClient();
  const run = await db.from('canvas_image_runs').select('status,meta,created_at')
    .eq('user_id',input.userId).eq('project_id',input.projectId).eq('request_id',input.requestId).maybeSingle();
  const meta = run.data?.meta && typeof run.data.meta === 'object' && !Array.isArray(run.data.meta) ? run.data.meta : {};
  if (run.error || !run.data || !['running','outcome_unknown'].includes(run.data.status)
    || meta.imageAction !== 'layer-decomposition' || meta.billingState !== 'charged'
    || meta.maxOutputs !== input.maxOutputs || meta.imageWidth !== input.sourceWidth || meta.imageHeight !== input.sourceHeight) throw new Error('分层任务与已预留原图不一致，未结算');
  const countSource = result.billingCountVerified ? 'usage' : 'documented-output-count';
  if (!result.billingCountVerified) {
    const version = typeof meta.priceVersion === 'string' ? /^layer-flash:([a-f0-9]{32}):(1k|2k):(\d+)$/.exec(meta.priceVersion) : null;
    const costUnits = version ? Number(version[3]) : 0;
    const ageAtRegistration = Date.parse(run.data.created_at) - Date.parse(typeof meta.priceVerifiedAt === 'string' ? meta.priceVerifiedAt : '');
    const binding = meta.upstreamTask && typeof meta.upstreamTask === 'object' && !Array.isArray(meta.upstreamTask) ? meta.upstreamTask : {};
    // Comfly documents each returned image (including the base) as billable,
    // without requiring a usage field. Accept that contract only for the exact
    // server-frozen, audited per-output quote and original task binding.
    if (input.protocol !== 'comfly' || !version || Math.abs(costUnits/13062-1)>.2
      || !Number.isSafeInteger(costUnits) || costUnits<=0 || meta.size!==version[2]
      || meta.upstreamModel!==LAYER_DECOMPOSITION_MODEL || binding.upstreamModel!==LAYER_DECOMPOSITION_MODEL
      || typeof binding.taskId!=='string' || !binding.taskId || meta.priceGroup!=='default'
      || meta.billableUnit!=='per output image' || meta.inputCredits!==0 || meta.maxOutputs!==17
      || meta.unitCredits!==imageCreditsFromCostUnits(costUnits) || meta.quotedCredits!==Number(meta.unitCredits)*17
      || !Number.isFinite(ageAtRegistration) || ageAtRegistration < -30_000 || ageAtRegistration > 15*60_000) throw new Error('分层用量尚未确认，保留任务等待核对');
  }
  const assets = new Map<string, PreparedLayerAsset>();
  // Sequential imports bound memory when the provider returns many PNG layers.
  for (const layer of result.layers) {
    input.signal?.throwIfAborted();
    const saved = layer.source.startsWith('data:')
      ? await saveCanvasAsset(input.userId, Buffer.from(layer.source.slice(layer.source.indexOf(',') + 1), 'base64'))
      : await importRemoteCanvasAsset(input.userId, layer.source, 'image', input.signal);
    const owned = parseCanvasAssetPath(saved.url);
    const file = owned?.userId === input.userId ? getCanvasAssetFile(input.userId, owned.fileName) : null;
    if (!owned || !file) throw new Error('分层素材归属校验失败');
    const metadata = await sharp(file, { limitInputPixels: 64_000_000 }).metadata();
    if ((metadata.pages ?? 1) !== 1 || (metadata.orientation ?? 1) !== 1 || !metadata.width || !metadata.height || !metadata.format) throw new Error('分层素材格式不受支持');
    await sharp(file, { limitInputPixels: 64_000_000 }).stats();
    assets.set(layer.source, { url: owned.pathname, width: metadata.width, height: metadata.height, format: metadata.format });
  }
  const layerProject = layerProjectFromDecomposition(result, assets,
    { width: input.sourceWidth, height: input.sourceHeight }, input.requestId);
  const base = result.layers.find(layer => layer.zIndex === 0)!;
  const baseAsset = parseCanvasAssetPath(assets.get(base.source)!.url)!;
  const baseFile = getCanvasAssetFile(input.userId, baseAsset.fileName)!;
  let preview = await sharp(baseFile, { limitInputPixels: 64_000_000 }).png().toBuffer();
  // The provider's z=0 image is only the repaired background. Show a composed
  // preview on the canvas, while retaining the independent layers for editing.
  for (const layer of [...result.layers].reverse().filter(layer => layer.zIndex !== 0)) {
    input.signal?.throwIfAborted();
    const bounds = layer.bounds!;
    const left = Math.round(bounds.x * result.width), top = Math.round(bounds.y * result.height);
    const width = Math.round((bounds.x + bounds.width) * result.width) - left;
    const height = Math.round((bounds.y + bounds.height) * result.height) - top;
    if (width < 1 || height < 1) throw new Error('图层定位小于一个像素');
    const asset = parseCanvasAssetPath(assets.get(layer.source)!.url)!;
    const file = getCanvasAssetFile(input.userId, asset.fileName)!;
    const overlay = await sharp(file, { limitInputPixels: 64_000_000 }).resize(width, height, { fit: 'fill' }).png().toBuffer();
    preview = await sharp(preview).composite([{ input: overlay, left, top }]).png().toBuffer();
  }
  const previewAsset = parseCanvasAssetPath((await saveCanvasAsset(input.userId, preview)).url);
  if (!previewAsset || previewAsset.userId !== input.userId) throw new Error('分层预览归属校验失败');
  const imageData = previewAsset.pathname;
  input.signal?.throwIfAborted();
  const { data, error } = await db.rpc('settle_canvas_layer_run', {
    p_user_id: input.userId, p_project_id: input.projectId, p_request_id: input.requestId,
    p_output_count: result.outputCount, p_result: { imageData, layerProject, billing: { countSource } } as unknown as Json,
  });
  if (error) throw new Error('分层结算尚未确认，请恢复原任务，勿重复生成');
  const settlement = data?.length === 1 ? data[0] : undefined;
  if (!settlement || !Number.isSafeInteger(settlement.charged_credits) || settlement.charged_credits < 0
    || !Number.isSafeInteger(settlement.refunded_credits) || settlement.refunded_credits < 0
    || typeof settlement.idempotent !== 'boolean') throw new Error('分层结算返回异常，请恢复原任务核对');
  return { imageData, layerProject, outputCount: result.outputCount, ...settlement };
}
