import type { ImageLayerProject } from '@/components/lovart/ImageLayerEditor';
import { isImageLayerBounds } from '@/lib/image-layer-geometry';

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

// Accept only the immutable, unedited document produced by native decomposition.
// Saved user edits live on the canvas node and must never be replaced on replay.
export function recoverDecomposedLayerProject(value: unknown, requestId: string, outputCount: unknown, baseImage: string, owner?: string): ImageLayerProject {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.layers)
    || !Number.isSafeInteger(outputCount) || Number(outputCount) < 2 || Number(outputCount) > 100
    || value.layers.length !== outputCount) throw new Error('分层工程尚未完整，稍后重试');
  const assetPath = (url: string) => url.split('?')[0];
  const basePath = assetPath(baseImage);
  const base = /^\/media\/canvas\/([0-9a-f-]{36})\/[0-9a-f]{64}\.(?:png|jpg|webp|avif)$/.exec(basePath);
  if (!base || (owner && base[1] !== owner)) throw new Error('分层底图归属无效');
  const prefix = `/media/canvas/${base[1]}/`;
  const layerCount = value.layers.length;
  let previous = Infinity;
  const layers = value.layers.map((layer, index) => {
    if (!record(layer) || typeof layer.id !== 'string' || !layer.id.startsWith(`${requestId}:layer:`)) throw new Error('分层工程任务身份不一致');
    const z = Number(layer.id.slice(`${requestId}:layer:`.length));
    const isBase = index === layerCount - 1;
    if (!Number.isSafeInteger(z) || z < 0 || z >= previous || (isBase ? z !== 0 : z === 0)) throw new Error('分层顺序无效');
    previous = z;
    if (typeof layer.name !== 'string' || !layer.name.trim() || layer.name.length > 80
      || typeof layer.backgroundUrl !== 'string' || !layer.backgroundUrl.startsWith(prefix)
      || !/^[0-9a-f]{64}\.(?:png|jpg|webp|avif)$/.test(assetPath(layer.backgroundUrl).slice(prefix.length))
      || (isBase ? layer.bounds !== undefined : !isImageLayerBounds(layer.bounds))
      || !Array.isArray(layer.outline) || layer.outline.length !== 0 || !Array.isArray(layer.strokes) || layer.strokes.length !== 0
      || layer.x !== 0 || layer.y !== 0 || layer.opacity !== 1 || layer.visible !== true) throw new Error('分层工程资源或位置无效');
    return { id: layer.id, name: layer.name, backgroundUrl: layer.backgroundUrl,
      outline: [], strokes: [], x: 0, y: 0, opacity: 1, visible: true,
      ...(!isBase && isImageLayerBounds(layer.bounds) ? { bounds: layer.bounds } : {}) };
  });
  return { version: 1, layers };
}
