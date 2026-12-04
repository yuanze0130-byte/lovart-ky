export const IMAGE_CUTOUT_ACTION = 'smart-cutout';
export const IMAGE_REMOVE_BACKGROUND_ACTION = 'remove-background';
export const IMAGE_UPSCALE_ACTION = 'upscale';
export function isImageCutoutAction(value: unknown): value is typeof IMAGE_CUTOUT_ACTION | typeof IMAGE_REMOVE_BACKGROUND_ACTION {
  return value === IMAGE_CUTOUT_ACTION || value === IMAGE_REMOVE_BACKGROUND_ACTION;
}
export function isRecoverableImageToolAction(value: unknown): value is typeof IMAGE_CUTOUT_ACTION | typeof IMAGE_REMOVE_BACKGROUND_ACTION | typeof IMAGE_UPSCALE_ACTION {
  return isImageCutoutAction(value) || value === IMAGE_UPSCALE_ACTION;
}
export const IMAGE_CUTOUT_PRICE_VERSION = 'runninghub-cutout-v1';

export interface ImageCutoutQuote {
  available: boolean;
  credits: number;
  priceVersion: string;
}
