// Bounds are normalized against the full source image, independently of the
// dimensions of a provider's cropped layer asset or the editor preview.
export type ImageLayerBounds = { x: number; y: number; width: number; height: number };

export function isImageLayerBounds(value: unknown): value is ImageLayerBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const bounds = value as Record<string, unknown>;
  if (!['x', 'y', 'width', 'height'].every(key => typeof bounds[key] === 'number' && Number.isFinite(bounds[key]))) return false;
  const { x, y, width, height } = bounds as ImageLayerBounds;
  return x >= 0 && y >= 0 && width > 0 && height > 0
    && x + width <= 1 + 1e-6 && y + height <= 1 + 1e-6;
}
