import { createServiceRoleSupabaseClient, type Json } from '@/lib/supabase';
import { queryLayerDecomposition } from '@/lib/image-layer-provider.server';
import { settleLayerDecomposition } from '@/lib/image-layer-decomposition.server';
import type { ImageTaskBinding } from '@/lib/image-task-result';
import type { RecoverableImageRun } from '@/lib/image-task-recovery.server';

const record = (value: unknown): value is Record<string, Json | undefined> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function canReconcileLayerRun(run: RecoverableImageRun, now = Date.now()) {
  const meta = record(run.meta) ? run.meta : {};
  const age = now - Date.parse(run.created_at);
  return meta.imageAction === 'layer-decomposition' && meta.billingState === 'charged'
    && ['running','outcome_unknown'].includes(run.status) && age >= 0 && age < 24*60*60_000
    && Number.isFinite(Date.parse(run.updated_at)) && record(meta.upstreamTask)
    && now - Number(meta.lastRecoveryAt ?? 0) >= 8000 && now >= Number(meta.recoveryLeaseUntil ?? 0);
}

// GET recovery only observes the bound upstream task. It never calls submit or
// debits credits. Success settlement and confirmed-failure refund lock the same
// database run row, so they cannot both apply.
export async function reconcileLayerRun(userId: string, projectId: string, run: RecoverableImageRun) {
  if (!canReconcileLayerRun(run)) return;
  const meta = { ...(run.meta as Record<string, Json | undefined>) };
  const binding = meta.upstreamTask;
  if (!record(binding) || !['taskId','upstreamModel','pollBaseURL','targetLabel','routeGroup'].every(key => typeof binding[key] === 'string')) return;
  const width = Number(meta.imageWidth), height = Number(meta.imageHeight);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width<1 || height<1
    || width>16384 || height>16384 || width*height>64_000_000 || meta.maxOutputs !== 17) return;
  const db = createServiceRoleSupabaseClient();
  const stamp = new Date(Math.max(Date.now(),Date.parse(run.updated_at)+1)).toISOString();
  const nextMeta = { ...meta, lastRecoveryAt: Date.now(), recoveryLeaseUntil: Date.now()+60_000 };
  const { data: claim, error } = await db.from('canvas_image_runs').update({meta:nextMeta,updated_at:stamp})
    .eq('user_id',userId).eq('project_id',projectId).eq('request_id',run.request_id)
    .eq('status',run.status).eq('updated_at',run.updated_at).select('request_id').maybeSingle();
  if (error || !claim) return;
  let uncertain = false;
  try {
    const signal = AbortSignal.timeout(45_000);
    const observation = await queryLayerDecomposition(binding as unknown as ImageTaskBinding,signal);
    if (observation.state === 'failed') {
      const refunded = await db.rpc('fail_canvas_layer_run',{
        p_user_id:userId,p_project_id:projectId,p_request_id:run.request_id,
        p_expected_updated_at:stamp,p_reason:'上游确认图层分解任务失败',
      });
      if (refunded.error || refunded.data?.length !== 1) throw new Error('分层退款尚未确认');
    } else if (observation.state === 'succeeded') {
      await settleLayerDecomposition({userId,projectId,requestId:run.request_id,sourceWidth:width,sourceHeight:height,
        maxOutputs:17,payload:observation.payload,protocol:'comfly',signal});
    }
  } catch {
    uncertain = true;
    // Missing usage, unavailable assets, changed routing and uncertain database
    // responses retain the reservation. Never resubmit or invent a refund.
  } finally {
    await db.from('canvas_image_runs').update({...(uncertain ? {status:'outcome_unknown'} : {}),
      meta:{...nextMeta,recoveryLeaseUntil:0,...(uncertain ? {recoveryIssue:'分层结果或结算待核对，请勿重复生成'} : {})},updated_at:new Date().toISOString()})
      .eq('user_id',userId).eq('project_id',projectId).eq('request_id',run.request_id)
      .eq('status',run.status).eq('updated_at',stamp);
  }
}
