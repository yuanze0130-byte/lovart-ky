import fs from 'node:fs/promises';
import path from 'node:path';
import { hashComflyCatalog, sameSkipped } from './comfly-pricing-state.mjs';

const root = process.cwd();
const apply = process.argv.includes('--apply');
const acceptVersionMismatch = process.argv.includes('--accept-version-mismatch');
const snapshot = process.argv.find((arg) => arg.startsWith('--snapshot='))?.slice(11);
const detailSnapshot = process.argv.find((arg) => arg.startsWith('--detail-snapshot='))?.slice(18);
if (snapshot && !detailSnapshot) throw new Error('--snapshot requires --detail-snapshot; mixed catalog prices cannot identify a group');
const endpoint = process.env.COMFLY_PRICING_URL || 'https://ai.comfly.org/api/pricing';
const detailEndpoint = process.env.COMFLY_GROUP_PRICING_URL || 'https://ai.comfly.org/api/models/price?version=';
const payload = snapshot
  ? JSON.parse(await fs.readFile(snapshot, 'utf8'))
  : await (async () => {
    const response = await fetch(endpoint, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Comfly pricing HTTP ${response.status}`);
    return response.json();
  })();
const records = payload.records || payload.data;
const version = String(payload.version || payload._ || '');
if (!Array.isArray(records) || records.length < 100 || !/^[a-f0-9]{32}$/.test(version)) {
  throw new Error('Comfly pricing response is incomplete');
}
const byName = new Map(records.map((record) => [record.model_name, record]));
const details = detailSnapshot
  ? JSON.parse(await fs.readFile(detailSnapshot, 'utf8'))
  : await (async () => {
    const response = await fetch(detailEndpoint, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Comfly group pricing HTTP ${response.status}`);
    return response.json();
  })();
if (!details.success || !Array.isArray(details.data?.models) || details.data.models.length < 100) {
  throw new Error('Comfly detailed group pricing response is incomplete');
}
const detailByName = new Map(details.data.models.map((record) => [record.key, record]));
if (byName.size !== records.length || detailByName.size !== details.data.models.length) throw new Error('Duplicate Comfly model mapping');
const groupRatios = payload.group_ratio;
if (!groupRatios || typeof groupRatios !== 'object') throw new Error('Comfly group ratios unavailable');
const dataDir = path.join(root, '.local-data');
async function readPrevious(name) {
  try {
    return JSON.parse(await fs.readFile(path.join(dataDir, name), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}
const previousReport = await readPrevious('comfly-pricing-report.json');
const previousSnapshot = await readPrevious('comfly-pricing.json');
const rawContentHash = hashComflyCatalog(records, groupRatios);
const effectivePrices = [];
const schema = 'fixed-group-detail-v1';
const imageGroups = { default: 'default', 'gemini-premium': 'gemini优质', 'domestic-special': '国产特价' };
const report = {
  version,
  checkedAt: new Date().toISOString(),
  schema,
  pricingSource: detailEndpoint,
  rawContentHash,
  contentHash: null,
  catalogChanged: null,
  versionChanged: previousSnapshot ? previousSnapshot.version !== version : null,
  manualReviewRequired: false,
  unresolvedCatalogHash: null,
  skippedChanged: null,
  changes: [],
  skipped: [],
  warnings: [],
};
const esc = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function quotedCost(model, key, rowKey, group = 'default') {
  const record = byName.get(model);
  const price = detailByName.get(model)?.group_price?.[group];
  if (!record || !price || price.type !== 1 || !Number.isFinite(price.price) || price.price <= 0) {
    report.skipped.push({ model, key, group, reason: 'No fixed per-request price in selected group' });
    return null;
  }
  let ratio = 1;
  if (!rowKey && record.other_info?.ratios) {
    report.skipped.push({ model, key, group, reason: 'Parameterized image price requires explicit specification mapping' });
    return null;
  }
  if (rowKey) {
    const data = record.other_info?.ratios;
    const matches = (data?.rows || []).flatMap((row, index) =>
      row.map((part) => String(part).toLowerCase().replace(/\s+/g, '')).join('|') === rowKey
        ? [Number(data.ratios[index])] : []);
    if (matches.length !== 1 || !Number.isFinite(matches[0]) || matches[0] <= 0) {
      report.skipped.push({ model, key, reason: `Unmapped specification: ${rowKey}` });
      return null;
    }
    ratio = matches[0];
  }
  const groupRatio = Number(groupRatios[group]);
  if (!record.enable_groups?.includes(group) || !Number.isFinite(groupRatio) || groupRatio <= 0
    || price.group_ratio !== groupRatio || (price.user_ratio !== undefined && price.user_ratio !== 1)) {
    report.skipped.push({ model, key, reason: `Unavailable or unpriced group: ${group}` });
    return null;
  }
  const cost = Math.round(price.price * ratio * groupRatio * 100_000);
  if (!Number.isSafeInteger(cost) || cost <= 0) throw new Error(`Invalid group cost: ${model}/${group}`);
  effectivePrices.push({ model_name: `${model}/${group}/${key}`, type: price.type, price: price.price, groupRatio, specificationRatio: ratio, costUnits: cost });
  return cost;
}

function update(source, model, key, value, pattern) {
  if (value === null) return source;
  const match = source.match(pattern);
  if (!match) throw new Error(`Source entry missing: ${model} ${key}`);
  const current = Number(match[2].replaceAll('_', ''));
  if (current === value) return source;
  if (Math.abs(value / current - 1) > 0.2) {
    report.skipped.push({ model, key, current, proposed: value, reason: 'Change exceeds 20%; review required' });
    return source;
  }
  report.changes.push({ model, key, current, proposed: value });
  return source.replace(pattern, (_, before, _old, after) => `${before}${value.toLocaleString('en-US').replaceAll(',', '_')}${after}`);
}

const imagePath = path.join(root, 'src/lib/image-pricing.ts');
const videoPath = path.join(root, 'src/lib/video-pricing.ts');
let image = await fs.readFile(imagePath, 'utf8');
let video = await fs.readFile(videoPath, 'utf8');
const imageTable = image.match(/const FIXED_COSTS[^=]*= \{([\s\S]*?)\n\};/);
if (!imageTable) throw new Error('Image pricing table missing');
for (const [, model, group] of imageTable[1].matchAll(/'([^']+)': \{ costUnits: \d[\d_]*, group: '([^']+)'/g)) {
  const cost = quotedCost(model, model, null, imageGroups[group]);
  if (model === 'gpt-image-2.5-flare' || model === 'gpt-image-2.5-sunburst') {
    for (const size of ['2k', '4k']) {
      const variant = `${model}-${size}`;
      const variantCost = quotedCost(variant, variant, null, imageGroups[group]);
      if (variantCost !== null && variantCost !== cost) report.skipped.push({ model: variant, group: imageGroups[group], reason: 'Physical resolution price differs from shared canvas base price; mapping review required' });
    }
  }
  image = update(image, model, model, cost, new RegExp(`('${esc(model)}': \\{ costUnits: )(\\d[\\d_]*)(, group:)`));
}

const videoTables = [
  ['WAN_26_COSTS', 'wan2.6-i2v', (key) => { const [resolution, seconds] = key.split(':'); return `${resolution}|${seconds}秒`; }],
  ['KLING_26_COSTS', 'kling-video-v2-6', (key) => { const [, audio, seconds] = key.split(':'); return `pro|${audio === 'true' ? '有声' : '无声'}|${seconds}s`; }],
  ['KLING_25_TURBO_COSTS', 'kling-video-v2-5-turbo', (key) => { const [mode, seconds] = key.split(':'); return `${mode}|${seconds}s`; }],
];
for (const [table, model, rowKey] of videoTables) {
  const block = video.match(new RegExp(`const ${table}[^=]*= \\{([\\s\\S]*?)\\n\\};`));
  if (!block) throw new Error(`${table} missing`);
  let updatedBlock = block[0];
  for (const [, key] of block[1].matchAll(/'([^']+)': \d[\d_]*/g)) {
    updatedBlock = update(updatedBlock, model, key, quotedCost(model, key, rowKey(key)), new RegExp(`('${esc(key)}': )(\\d[\\d_]*)(,)`));
  }
  video = video.replace(block[0], updatedBlock);
}
for (const model of ['MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-2.3-Fast', 'MiniMax-Hailuo-02']) {
  const block = video.match(new RegExp(`'${esc(model)}': \\{([\\s\\S]*?)\\n  \\},`));
  if (!block) throw new Error(`Hailuo table missing: ${model}`);
  for (const [, key] of block[1].matchAll(/'([^']+)': \d[\d_]*/g)) {
    const [resolution, seconds] = key.split(':');
    const pattern = new RegExp(`('${esc(model)}': \\{[\\s\\S]*?'${esc(key)}': )(\\d[\\d_]*)(,)`);
    video = update(video, model, key, quotedCost(model, key, `${resolution}|${seconds}`), pattern);
  }
}

const contentHash = hashComflyCatalog(effectivePrices, {});
const compatiblePrior = previousSnapshot?.schema === schema;
report.contentHash = contentHash;
report.verifiedQuoteCount = effectivePrices.length;
report.catalogChanged = compatiblePrior ? previousSnapshot.contentHash !== contentHash : null;
report.baselineMigration = Boolean(previousSnapshot && !compatiblePrior);
const unresolvedFromPrior = previousReport?.schema === schema && previousReport?.unresolvedCatalogHash && previousReport.version === version;
const versionReview = !acceptVersionMismatch && Boolean(report.baselineMigration || (report.catalogChanged && !report.versionChanged) || unresolvedFromPrior);
report.manualReviewRequired = versionReview || report.skipped.length > 0;
report.unresolvedCatalogHash = report.manualReviewRequired ? contentHash : null;
if (versionReview) {
  report.warnings.push('Effective group pricing changed without a provider version change, or baseline migration requires review');
  report.skipped.push({ model: 'comfly-catalog', reason: 'Effective group price baseline requires review' });
}
if (report.manualReviewRequired) {
  if (report.changes.length) {
    report.blockedChanges = report.changes;
    report.changes = [];
  }
}
if (report.changes.length) {
  const priceVersion = `comfly-group-${contentHash.slice(0, 16)}`;
  image = image.replace(/export const IMAGE_PRICE_VERSION = '[^']+';/, `export const IMAGE_PRICE_VERSION = '${priceVersion}';`);
  video = video.replace(/export const VIDEO_PRICE_VERSION = '[^']+';/, `export const VIDEO_PRICE_VERSION = '${priceVersion}';`);
}
report.skippedChanged = previousReport ? !sameSkipped(report.skipped, previousReport.skipped) : null;
console.log(JSON.stringify(report, null, 2));
if (apply) {
  await fs.mkdir(dataDir, { recursive: true });
  if (previousReport) {
    await fs.writeFile(path.join(dataDir, 'comfly-pricing-previous-report.json'), JSON.stringify(previousReport, null, 2) + '\n');
  }
  if (previousSnapshot) {
    await fs.writeFile(path.join(dataDir, 'comfly-pricing-previous.json'), JSON.stringify(previousSnapshot, null, 2) + '\n');
  }
  await fs.writeFile(path.join(dataDir, 'comfly-pricing-report.json'), JSON.stringify(report, null, 2) + '\n');
  await fs.writeFile(path.join(dataDir, 'comfly-pricing-detail.json'), JSON.stringify(details, null, 2) + '\n');
  await fs.writeFile(path.join(dataDir, 'comfly-pricing.json'), JSON.stringify({ schema, endpoint, detailEndpoint, version, contentHash, rawContentHash, effectivePrices, fetchedAt: report.checkedAt, group_ratio: groupRatios, records }, null, 2) + '\n');
  if (report.changes.length) {
    await fs.writeFile(imagePath, image);
    await fs.writeFile(videoPath, video);
  }
}
