import type { ImageLayerProject } from '@/components/lovart/ImageLayerEditor';
import { isImageLayerBounds, type ImageLayerBounds } from './image-layer-geometry';

export type DecomposedImageLayer = {
  source: string; width: number; height: number; zIndex: number;
  name: string; description: string; bounds?: ImageLayerBounds;
};
export type LayerDecompositionResult = {
  width: number; height: number; layers: DecomposedImageLayer[];
  outputCount: number; billingCountVerified: boolean;
};
export type PreparedLayerAsset = { url: string; width: number; height: number; format: string };
export type LayerDecompositionProtocol = 'native' | 'comfly';
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function dimensions(value: unknown) {
  const match = typeof value === 'string' && /^(\d+)x(\d+)$/.exec(value);
  if (!match) throw new Error('分层结果缺少有效的图片尺寸');
  const width = Number(match[1]), height = Number(match[2]);
  if (width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > 64_000_000) throw new Error('分层图片尺寸超出支持范围');
  return { width, height };
}

function rectangle(value: unknown, width: number, height: number, fractional = false): ImageLayerBounds {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(item => typeof item === 'number' && (fractional ? Number.isFinite(item) : Number.isSafeInteger(item)))) throw new Error('图层包围框格式无效');
  const [left, top, right, bottom] = value as number[];
  const bounds = { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height };
  if (!isImageLayerBounds(bounds)) throw new Error('图层包围框越界或为空');
  return bounds;
}

// Select the trusted provider contract explicitly; never guess a coordinate
// system from small values. This does not establish gateway billing semantics.
export function parseLayerDecompositionResult(payload: unknown, maxOutputs: number, protocol: LayerDecompositionProtocol = 'native'): LayerDecompositionResult {
  if (!Number.isSafeInteger(maxOutputs) || maxOutputs < 2 || maxOutputs > 100) throw new Error('分层输出上限无效');
  if (!record(payload) || payload.error || !Array.isArray(payload.data) || payload.data.length < 2 || payload.data.length > maxOutputs) throw new Error('分层结果不完整或超过已确认的输出上限');
  const entries = payload.data;
  if (entries.some(item => !record(item) || item.error || !Number.isSafeInteger(item.z_index) || Number(item.z_index) < 0)) throw new Error('分层结果缺少明确层级或含失败项');
  const base = entries.find(item => item.z_index === 0);
  if (!base || new Set(entries.map(item => item.z_index)).size !== entries.length) throw new Error('分层底图缺失或层级重复');
  const size = dimensions(base.size);
  const seen = new Set<string>();
  let encodedBytes = 0;
  const layers = entries.map((item): DecomposedImageLayer => {
    let source: string;
    if (typeof item.url === 'string') {
      let url: URL;
      try { url = new URL(item.url); } catch { throw new Error('分层图片地址无效'); }
      if (url.protocol !== 'https:' || url.username || url.password || item.url.length > 8192) throw new Error('分层图片地址不受支持');
      source = url.href;
    } else if (typeof item.b64_json === 'string') {
      const encoded = item.b64_json;
      encodedBytes += encoded.length;
      if (encodedBytes > 64 * 1024 * 1024 || !encoded.length || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('分层图片编码无效或过大');
      const mime = encoded.startsWith('iVBORw0KGgo') ? 'image/png' : encoded.startsWith('/9j/') ? 'image/jpeg' : undefined;
      if (!mime || (item.z_index !== 0 && mime !== 'image/png')) throw new Error('前景图层必须保留 PNG 透明格式');
      if (item.output_format !== undefined && item.output_format !== mime.slice('image/'.length)) throw new Error('分层图片声明格式与编码不一致');
      source = `data:${mime};base64,${encoded}`;
    } else throw new Error('分层结果缺少图片资源');
    if (seen.has(source)) throw new Error('分层结果包含重复图片资源，请核对原任务');
    seen.add(source);
    let bounds: ImageLayerBounds | undefined;
    if (item.z_index !== 0) {
      if (item.output_format !== undefined && item.output_format !== 'png') throw new Error('前景图层必须使用 PNG 格式');
      if (!record(item.bounding_box)) throw new Error('前景图层缺少定位信息');
      const box = item.bounding_box;
      const absolute = box.absolute === undefined ? undefined : rectangle(box.absolute, size.width, size.height);
      const normalized = box.normalized === undefined ? undefined : protocol === 'comfly'
        ? rectangle(box.normalized, 1, 1, true) : rectangle(box.normalized, 1000, 1000);
      if (!absolute && !normalized) throw new Error('前景图层缺少有效包围框');
      if (absolute && normalized) {
        const edges = (value: ImageLayerBounds) => [value.x, value.y, value.x + value.width, value.y + value.height];
        // Comfly's documented normalized edges are rounded to two decimals.
        const conflict = protocol === 'comfly'
          ? edges(absolute).some((edge, index) => Math.abs(edge - edges(normalized)[index]) > .0101)
          : (['x','y','width','height'] as const).some(key => Math.abs(absolute[key] - normalized[key]) > .0021);
        if (conflict) throw new Error('图层绝对坐标与归一化坐标冲突');
      }
      bounds = absolute ?? normalized;
    } else if (item.bounding_box !== undefined) {
      if (protocol !== 'comfly' || !record(item.bounding_box)) throw new Error('分层底图不应携带局部包围框');
      const box = item.bounding_box;
      const boxes = [box.absolute === undefined ? undefined : rectangle(box.absolute, size.width, size.height),
        box.normalized === undefined ? undefined : rectangle(box.normalized, 1, 1, true)].filter((value): value is ImageLayerBounds => Boolean(value));
      if (!boxes.length || boxes.some(value => value.x !== 0 || value.y !== 0 || value.width !== 1 || value.height !== 1)) throw new Error('分层底图包围框必须覆盖完整画面');
    }
    return { source, ...dimensions(item.size), zIndex: item.z_index, bounds,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0,80) : item.z_index === 0 ? '底图' : `图层 ${item.z_index}`,
      description: typeof item.description === 'string' ? item.description.slice(0,2000) : '' };
  }).sort((a,b) => b.zIndex - a.zIndex);
  const reported = record(payload.usage) ? payload.usage.generated_images : undefined;
  if (record(payload.usage) && payload.usage.input_images !== undefined && payload.usage.input_images !== 1) throw new Error('分层结果的输入张数与单图任务不一致');
  if (reported !== undefined && (!Number.isSafeInteger(reported) || reported !== layers.length)) throw new Error('分层用量与返回张数不一致，请核对原任务账单');
  return { ...size, layers, outputCount: layers.length, billingCountVerified: reported === layers.length };
}

// Build only after every downloaded asset has been decoded and validated. The
// caller receives one complete document, so an error cannot partially add layers.
export function layerProjectFromDecomposition(result: LayerDecompositionResult, assets: ReadonlyMap<string, PreparedLayerAsset>, sourceSize: { width: number; height: number }, requestId: string): ImageLayerProject {
  if (!requestId || !Number.isFinite(sourceSize.width) || !Number.isFinite(sourceSize.height) || sourceSize.width <= 0 || sourceSize.height <= 0) throw new Error('分层工程缺少原图或任务身份');
  if (Math.abs(result.width * sourceSize.height - result.height * sourceSize.width) > Math.max(sourceSize.width, sourceSize.height)) throw new Error('分层底图与原图比例不一致，未应用工程');
  const layers = result.layers.map(layer => {
    const asset = assets.get(layer.source);
    if (!asset || !asset.url || asset.width !== layer.width || asset.height !== layer.height || (layer.zIndex !== 0 && asset.format !== 'png')) throw new Error('图层资源未完整就绪或尺寸格式不符，未应用工程');
    return { id: `${requestId}:layer:${layer.zIndex}`, name: layer.name, outline: [], strokes: [], x: 0, y: 0, opacity: 1, visible: true, backgroundUrl: asset.url, ...(layer.bounds ? { bounds: layer.bounds } : {}) };
  });
  return { version: 1, layers };
}
