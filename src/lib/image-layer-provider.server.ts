import { getProxyTargets, getImageTaskPollTarget } from '@/lib/image-provider-routing.server';
import { isDoodleverseGateway, isGatewayPreDispatchFailure } from '@/lib/image-gateway-routing';
import { createSignedCanvasAssetUrl, parseCanvasAssetPath } from '@/lib/canvas-asset-access';
import { buildImageApiEndpoint } from '@/lib/image-upstream-request';
import { LAYER_DECOMPOSITION_MODEL } from '@/lib/image-layer-pricing';
import { parseLayerDecompositionResult } from '@/lib/image-layer-decomposition';
import type { ImageTaskBinding } from '@/lib/image-task-result';

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const validTaskId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,256}$/.test(value);

export class LayerSubmissionError extends Error {
  constructor(message: string, readonly outcome: 'not_submitted' | 'unknown', readonly binding?: ImageTaskBinding) { super(message); }
}

function layerTarget() {
  const target = getProxyTargets('default').find(item => item.label === 'primary');
  if (!target || !isDoodleverseGateway(target.baseURL) || !target.apiKey.trim() || target.routeGroup !== 'default') throw new Error('分层需要自有网关 default 通道');
  const base = new URL(target.baseURL);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname.replace(/\/+$/,'') !== '/v1') throw new Error('分层网关地址无效');
  const poll = getImageTaskPollTarget(target);
  if (poll.baseURL !== target.baseURL || !isDoodleverseGateway(poll.baseURL)) throw new Error('分层网关任务查询尚未启用');
  return { target, poll };
}

export function assertLayerProviderReady() { layerTarget(); }

async function jsonResponse(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('分层响应为空');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('分层响应超出支持范围'); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function submitLayerDecomposition(input: {
  userId: string; sourceImage: string; size: '1k' | '2k'; prompt: string;
  beforeDispatch: () => Promise<void>; onAccepted: (binding: ImageTaskBinding) => Promise<void>; signal?: AbortSignal;
}) {
  let dispatched = false;
  let binding: ImageTaskBinding | undefined;
  try {
    const { target, poll } = layerTarget();
    const source = parseCanvasAssetPath(input.sourceImage);
    if (!source || source.userId !== input.userId || !/\.(png|jpg|webp|avif)$/.test(source.fileName)
      || !['1k','2k'].includes(input.size) || !input.prompt.trim() || input.prompt.length > 8000) throw new Error('分层原图或参数无效');
    const image = new URL(createSignedCanvasAssetUrl(source.userId, source.fileName), 'https://doodleverse.cn').href;
    input.signal?.throwIfAborted();
    await input.beforeDispatch();
    input.signal?.throwIfAborted();
    dispatched = true;
    const response = await fetch(buildImageApiEndpoint(target.baseURL,'generation',true), {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.apiKey}` },
      body: JSON.stringify({ model: LAYER_DECOMPOSITION_MODEL, image, prompt: input.prompt, size: input.size, output_format: 'png', response_format: 'url' }),
      signal: input.signal ? AbortSignal.any([input.signal,AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
    const payload = await jsonResponse(response,64*1024);
    if (!response.ok) {
      if (isGatewayPreDispatchFailure(JSON.stringify(payload))) throw new LayerSubmissionError('网关暂无可用分层通道','not_submitted');
      throw new Error('上游提交结果待核对');
    }
    const taskId = record(payload) ? payload.task_id ?? payload.data : undefined;
    if (!validTaskId(taskId)) throw new Error('分层任务编号未确认');
    binding = { taskId, upstreamModel: LAYER_DECOMPOSITION_MODEL, pollBaseURL: poll.baseURL, targetLabel: target.label, routeGroup: target.routeGroup };
    await input.onAccepted(binding);
    return binding;
  } catch (error) {
    if (error instanceof LayerSubmissionError) throw error;
    throw new LayerSubmissionError(dispatched ? '分层提交结果待核对，请恢复原任务，勿重复生成' : '分层尚未提交，请检查通道与原图', dispatched ? 'unknown' : 'not_submitted', binding);
  }
}

export async function queryLayerDecomposition(binding: ImageTaskBinding, signal?: AbortSignal) {
  const { target, poll } = layerTarget();
  if (!validTaskId(binding.taskId) || binding.upstreamModel !== LAYER_DECOMPOSITION_MODEL || binding.targetLabel !== target.label
    || binding.routeGroup !== 'default' || binding.pollBaseURL !== poll.baseURL) throw new Error('分层任务通道绑定已变更，需核对');
  const response = await fetch(`${poll.baseURL.replace(/\/+$/,'')}/images/tasks/${encodeURIComponent(binding.taskId)}?model=${encodeURIComponent(LAYER_DECOMPOSITION_MODEL)}`, {
    headers: { Authorization: `Bearer ${poll.apiKey}` }, redirect: 'error', cache: 'no-store',
    signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error('分层查询暂不可用');
  const root = await jsonResponse(response,64*1024*1024);
  if (!record(root)) return { state: 'pending' as const };
  if (root.task_id !== undefined && root.task_id !== binding.taskId) throw new Error('分层查询任务身份不一致');
  const inner = record(root.data) ? root.data : root;
  if (inner.task_id !== undefined && inner.task_id !== binding.taskId) throw new Error('分层查询任务身份不一致');
  const status = String(inner.status ?? '').toUpperCase();
  if (['FAILURE','FAILED','CANCELLED','CANCELED'].includes(status)) return { state: 'failed' as const };
  if (!['SUCCESS','SUCCEEDED','COMPLETED'].includes(status)) return { state: 'pending' as const };
  const payload = record(inner.data) ? inner.data : { data: inner.data, usage: inner.usage };
  // Retain full geometry and billing metadata; never use the single-image
  // candidate collector, which strips the rest of the decomposition document.
  parseLayerDecompositionResult(payload,17,'comfly');
  return { state: 'succeeded' as const, payload };
}
