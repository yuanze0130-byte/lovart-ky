import type { quoteLayerDecomposition } from '@/lib/image-layer-pricing';

export type LayerDecompositionQuote = ReturnType<typeof quoteLayerDecomposition> & { available: true };
export type DecomposeImageLayersOptions = { requestId: string; size: '1k' | '2k'; prompt: string; quote: LayerDecompositionQuote };

export function isLayerDecompositionQuote(value: unknown): value is LayerDecompositionQuote {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const quote=value as Record<string, unknown>;
  return quote.available===true && quote.model==='seedream-v5-flash/layer-decomposition'
    && (quote.size==='1k' || quote.size==='2k') && quote.group==='default'
    && typeof quote.unitCredits==='number' && Number.isSafeInteger(quote.unitCredits) && quote.unitCredits>0
    && quote.maxOutputs===17 && quote.minOutputs===2 && quote.inputCredits===0
    && quote.quotedCredits===quote.unitCredits*17 && quote.minCredits===quote.unitCredits*2
    && typeof quote.priceVersion==='string' && quote.priceVersion.length>0 && quote.priceVersion.length<=200;
}

export class LayerCanvasSubmissionError extends Error {
  constructor(message: string, readonly requestPending: boolean) { super(message); }
}
