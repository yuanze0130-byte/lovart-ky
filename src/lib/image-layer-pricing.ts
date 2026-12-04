import { imageCreditsFromCostUnits } from '@/lib/image-pricing';

export const LAYER_DECOMPOSITION_MODEL = 'seedream-v5-flash/layer-decomposition';
const COST_SCALE = 100_000;
const BASELINE_COST_UNITS = 13_062;
const MAX_EVIDENCE_AGE_MS = 15 * 60_000;

// Produced by a trusted server-side price audit, never by the browser request.
export type LayerPriceEvidence = {
  model: string; size: '1k' | '2k'; checkedAt: string; catalogVersion: string;
  upstreamUnit: string; upstreamPrice: number; upstreamInputPrice: number | null;
  gatewayOrigin: string; gatewayGroup: string; gatewayPriceType: number;
  gatewayModelPrice: number; gatewayGroupRatio: number;
};

export function quoteLayerDecomposition(evidence: LayerPriceEvidence, now = Date.now()) {
  const checkedAt = Date.parse(evidence.checkedAt);
  if (!Number.isFinite(checkedAt) || checkedAt > now + 30_000 || now - checkedAt > MAX_EVIDENCE_AGE_MS) throw new Error('分层价格核对已过期，请重新获取报价');
  if (evidence.model !== LAYER_DECOMPOSITION_MODEL || !['1k','2k'].includes(evidence.size)
    || !/^[a-zA-Z0-9._-]{1,128}$/.test(evidence.catalogVersion)
    || evidence.upstreamUnit !== 'per output image' || evidence.upstreamInputPrice !== 0
    || evidence.gatewayOrigin !== 'https://doodleverse.fun' || evidence.gatewayGroup !== 'default'
    || evidence.gatewayPriceType !== 1) throw new Error('分层计费规格未核实，暂不可生成');
  const prices = [evidence.upstreamPrice,evidence.gatewayModelPrice,evidence.gatewayGroupRatio];
  if (prices.some(value => !Number.isFinite(value) || value <= 0)) throw new Error('分层价格数据无效');
  const gatewayCost = evidence.gatewayModelPrice * evidence.gatewayGroupRatio;
  if (Math.abs(gatewayCost - evidence.upstreamPrice) > 1e-8) throw new Error('分层网关价格与上游不一致，暂不可生成');
  const scaled = gatewayCost * COST_SCALE;
  if (!Number.isSafeInteger(Math.round(scaled)) || Math.abs(scaled - Math.round(scaled)) > 1e-6) throw new Error('分层价格精度无法核实');
  const costUnits = Math.round(scaled);
  if (Math.abs(costUnits - BASELINE_COST_UNITS) > BASELINE_COST_UNITS * .2) throw new Error('分层价格变化超过 20%，需人工核对');
  const unitCredits = imageCreditsFromCostUnits(costUnits);
  // Flash's documented cap is base + 16 foreground images. A requested layer
  // count in a prompt is not an enforced output limit; reserve the real cap.
  const maxOutputs = 17;
  return {
    model: LAYER_DECOMPOSITION_MODEL, size: evidence.size, group: 'default' as const,
    costUnits, rmbCostPerOutput: costUnits * 1.2 / COST_SCALE,
    unitCredits, inputCredits: 0, minOutputs: 2, maxOutputs,
    minCredits: unitCredits * 2, quotedCredits: unitCredits * maxOutputs,
    priceVersion: `layer-flash:${evidence.catalogVersion}:${evidence.size}:${costUnits}`,
    checkedAt: evidence.checkedAt,
  };
}
