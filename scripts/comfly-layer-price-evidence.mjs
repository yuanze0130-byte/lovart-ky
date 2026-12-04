const MODEL = 'seedream-v5-flash/layer-decomposition';
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;

// The detailed group price is authoritative. Catalog discounts are display
// metadata, not another multiplier (same rule as sync-comfly-pricing.mjs).
export function extractLayerPriceEvidence(catalog, details, gateway, checkedAt) {
  const records = catalog?.records ?? catalog?.data;
  if (!Array.isArray(records) || !details?.success || !Array.isArray(details.data?.models)) throw Error('Layer price catalog schema changed');
  const rows = records.filter(item => item?.model_name === MODEL);
  const models = details.data.models.filter(item => item?.key === MODEL);
  if (rows.length !== 1 || models.length !== 1) throw Error('Layer model mapping missing or duplicated');
  const record = rows[0], model = models[0], price = model.group_price?.default;
  const ratio = catalog.group_ratio?.default;
  if (record.quota_type !== 1 || !record.enable_groups?.includes('default') || !object(price)
    || price.type !== 1 || !positive(price.price) || !positive(ratio)
    || price.group_ratio !== ratio || (price.user_ratio !== undefined && price.user_ratio !== 1)
    || price.units !== 'per output image') throw Error('Layer group or billing unit not verified');
  const table = record.other_info?.ratios;
  if (JSON.stringify(table?.headers) !== JSON.stringify(['output px'])
    || JSON.stringify(table?.rows) !== JSON.stringify([['< 2360k px'],['> 2360k px']])
    || !Array.isArray(table.ratios) || table.ratios.length !== 2
    || !table.ratios.every(positive) || table.ratios[0] !== table.ratios[1]) throw Error('Layer specifications or input fees require review');
  if (!object(gateway?.modelPrice) || gateway.modelPrice.type !== 1
    || !positive(gateway.modelPrice.price) || !positive(gateway.groupRatio)) throw Error('Layer gateway fixed price unavailable');
  const catalogVersion = catalog.version ?? catalog._;
  if (typeof catalogVersion !== 'string' || !/^[a-f0-9]{32}$/.test(catalogVersion)) throw Error('Layer catalog version unavailable');
  const upstreamPrice = price.price * table.ratios[0] * ratio;
  const gatewayCost = gateway.modelPrice.price * gateway.groupRatio;
  if (Math.abs(upstreamPrice - gatewayCost) > 1e-8) throw Error('Layer gateway cost differs from upstream');
  if (Math.abs(upstreamPrice / .13062 - 1) > .2) throw Error('Layer price changed more than 20%');
  const fetchedAt = Date.parse(catalog.fetchedAt);
  const auditedAt = Date.parse(checkedAt);
  if (!Number.isFinite(fetchedAt) || !Number.isFinite(auditedAt) || fetchedAt > auditedAt + 30_000
    || auditedAt - fetchedAt > 15 * 60_000) throw Error('Layer catalog snapshot expired');
  return ['1k','2k'].map(size => ({
    model: MODEL, size, checkedAt: new Date(Math.min(fetchedAt,auditedAt)).toISOString(), catalogVersion,
    upstreamUnit: price.units, upstreamPrice, upstreamInputPrice: 0,
    gatewayOrigin: 'https://doodleverse.fun', gatewayGroup: 'default', gatewayPriceType: gateway.modelPrice.type,
    gatewayModelPrice: gateway.modelPrice.price, gatewayGroupRatio: gateway.groupRatio,
  }));
}
