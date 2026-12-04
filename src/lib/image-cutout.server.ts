import { readFile, stat } from 'node:fs/promises';
import sharp from 'sharp';
import { createServiceRoleSupabaseClient, type Json } from '@/lib/supabase';
import { CREDIT_COSTS, getUpscaleCreditCost, refundCredits } from '@/lib/credits';
import { parseCanvasAssetPath } from '@/lib/canvas-asset-access';
import { getCanvasAssetContentType, getCanvasAssetFile, getCanvasAssetMaxBytes } from '@/lib/canvas-asset-server';
import { importRemoteCanvasAsset } from '@/lib/canvas-asset-import-server';
import { isRunningHubRemoveBackgroundConfigured } from '@/lib/remove-background';
import { isRunningHubUpscaleConfigured } from '@/lib/upscale';
import { queryRunningHubTask } from '@/lib/runninghub';
import { isRecoverableImageToolAction, IMAGE_UPSCALE_ACTION, IMAGE_CUTOUT_PRICE_VERSION, type ImageCutoutQuote } from '@/lib/image-cutout';
import type { RecoverableImageRun } from '@/lib/image-task-recovery.server';

type RunMetadata = Record<string, Json | undefined>;

function metadataOf(value: Json): RunMetadata {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function getImageCutoutQuote(): ImageCutoutQuote {
  return {
    available: isRunningHubRemoveBackgroundConfigured(),
    credits: CREDIT_COSTS.removeBackground,
    priceVersion: IMAGE_CUTOUT_PRICE_VERSION,
  };
}
export function getImageUpscaleQuote(scale: 2 | 4): ImageCutoutQuote {
  return { available: isRunningHubUpscaleConfigured(), credits: getUpscaleCreditCost(scale), priceVersion: `runninghub-upscale-${scale}x-v1` };
}

export function imageCutoutAsset(userId: string, image: string) {
  const asset = parseCanvasAssetPath(image);
  if (!asset || asset.userId !== userId || !getCanvasAssetContentType(asset.fileName).startsWith('image/')) return null;
  const filePath = getCanvasAssetFile(userId, asset.fileName);
  return filePath ? { ...asset, filePath } : null;
}

export async function prepareImageCutoutInput(asset: NonNullable<ReturnType<typeof imageCutoutAsset>>) {
  const stats = await stat(asset.filePath);
  if (!stats.isFile() || stats.size > getCanvasAssetMaxBytes('image')) throw new Error('原图超出支持范围');
  const pipeline = sharp(asset.filePath);
  const metadata = await pipeline.metadata();
  if (!metadata.width || !metadata.height) throw new Error('无法读取原图尺寸');
  if ((metadata.orientation ?? 1) !== 1 || (metadata.pages ?? 1) > 1) {
    const { data, info } = await pipeline.autoOrient().png().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, file: new File([new Uint8Array(data)], 'source.png', { type: 'image/png' }) };
  }
  const bytes = await readFile(asset.filePath);
  return {
    width: metadata.width,
    height: metadata.height,
    file: new File([new Uint8Array(bytes)], asset.fileName, { type: getCanvasAssetContentType(asset.fileName) }),
  };
}

export async function isAlignedTransparentCutout(filePath: string, width: number, height: number) {
  const picture = sharp(filePath);
  const metadata = await picture.metadata();
  if (metadata.format !== 'png' || metadata.width !== width || metadata.height !== height || !metadata.hasAlpha) return false;
  const { channels } = await picture.stats();
  const alpha = channels.at(-1);
  return Boolean(alpha && alpha.min < 255 && alpha.max > 0);
}

export async function refundImageCutout(userId: string, requestId: string, credits: number, upscale = false) {
  try {
    const refund = await refundCredits({
      userId,
      amount: credits,
      type: 'refund',
      originalType: upscale ? 'upscale' : 'remove_background',
      referenceId: requestId,
      description: upscale ? '高清放大失败，退回积分' : '智能抠图失败，退回积分',
    });
    return refund.ok ? 'refunded' : 'refund_pending';
  } catch {
    return 'refund_pending';
  }
}

export function canReconcileImageCutout(run: RecoverableImageRun, now = Date.now()) {
  const meta = metadataOf(run.meta);
  if (!isRecoverableImageToolAction(meta.imageAction) || !['running', 'outcome_unknown'].includes(run.status)) return false;
  const pollInterval = now - Date.parse(run.created_at) > 20 * 60_000 ? 60_000 : 8_000;
  if (now - Number(meta.lastRecoveryAt || 0) < pollInterval) return false;
  if (meta.billingState === 'refund_pending') return true;
  return typeof meta.taskId === 'string' && Boolean(meta.taskId) && meta.taskId.length <= 256 && meta.billingState === 'charged';
}

export async function reconcileImageCutout(userId: string, run: RecoverableImageRun) {
  if (!canReconcileImageCutout(run)) return;
  const meta = metadataOf(run.meta);
  const db = createServiceRoleSupabaseClient();
  const stamp = new Date(Math.max(Date.now(), Date.parse(run.updated_at) + 1)).toISOString();
  const nextMeta = { ...meta, lastRecoveryAt: Date.now() };
  const { data: claim, error: claimError } = await db.from('canvas_image_runs')
    .update({ meta: nextMeta, updated_at: stamp })
    .eq('request_id', run.request_id).eq('user_id', userId)
    .eq('status', run.status).eq('updated_at', run.updated_at).select('request_id').maybeSingle();
  if (claimError || !claim) return;

  async function update(status: string, patch: RunMetadata, result?: Json) {
    const { error } = await db.from('canvas_image_runs')
      .update({ status, meta: { ...nextMeta, ...patch }, updated_at: new Date().toISOString(), ...(result ? { result } : {}) })
      .eq('request_id', run.request_id).eq('user_id', userId).eq('updated_at', stamp).eq('status', run.status);
    if (error) throw error;
  }

  async function fail(reason: string) {
    const credits = Number(meta.quotedCredits);
    const billingState = Number.isSafeInteger(credits) && credits > 0
      ? await refundImageCutout(userId, run.request_id, credits, meta.imageAction === IMAGE_UPSCALE_ACTION)
      : 'needs_review';
    await update(billingState === 'refunded' ? 'failed' : 'outcome_unknown', { billingState, failureReason: reason });
  }

  if (meta.billingState === 'refund_pending') {
    await fail(String(meta.failureReason || (meta.imageAction === IMAGE_UPSCALE_ACTION ? '高清放大任务失败' : '智能抠图任务失败')));
    return;
  }
  if (typeof meta.taskId !== 'string') return;
  const signal = AbortSignal.timeout(12_000);
  const key = process.env.RUNNINGHUB_API_KEY?.trim();
  if (!key) return;
  const task = await queryRunningHubTask(key, meta.taskId, signal);
  if (task.taskId !== meta.taskId) return;
  if (task.status === 'FAILED') {
    await fail(meta.imageAction === IMAGE_UPSCALE_ACTION ? '上游确认高清放大任务失败' : '上游确认抠图任务失败');
    return;
  }
  if (task.status !== 'SUCCESS') return;
  const outputs = task.results.slice(0, 4);
  if (!outputs.length) return;

  let unavailable = false;
  for (const output of outputs) {
    try {
      const asset = await importRemoteCanvasAsset(userId, output.fileUrl, 'image', signal);
      const filePath = getCanvasAssetFile(userId, asset.fileName);
      if (!filePath) continue;
      if (meta.imageAction === IMAGE_UPSCALE_ACTION) {
        const scale = Number(meta.scale);
        if (scale !== 2 && scale !== 4) continue;
        const picture = await sharp(filePath).metadata();
        if (picture.width !== Number(meta.imageWidth) * scale || picture.height !== Number(meta.imageHeight) * scale) continue;
      } else if (!await isAlignedTransparentCutout(filePath, Number(meta.imageWidth), Number(meta.imageHeight))) continue;
      const imageData = parseCanvasAssetPath(asset.url)?.pathname;
      if (!imageData) continue;
      await update('succeeded', { phase: 'completed' }, { imageData, taskId: meta.taskId });
      return;
    } catch {
      unavailable = true;
    }
  }
  if (!unavailable) await fail(meta.imageAction === IMAGE_UPSCALE_ACTION ? '上游未返回所选倍率的放大图片' : '上游未返回与原图尺寸一致的透明 PNG');
}
