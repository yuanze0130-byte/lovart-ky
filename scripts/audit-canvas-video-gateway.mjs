import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const [metadataPath, coveragePath, accessPath] = process.argv.slice(2);
if (!metadataPath || !coveragePath || !accessPath) throw Error('Provide sanitized gateway metadata, code coverage and read-only model discovery JSON files');
const [metadata, coverage, access] = await Promise.all([metadataPath, coveragePath, accessPath]
  .map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
const code = ts.transpileModule(await readFile('src/lib/video-pricing.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { quoteVideoCredits } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const gateway = new Map(metadata.models.map((model) => [model.model, model]));
const checks = [];
for (const model of coverage.rows) for (const spec of model.pricedSpecifications) {
  if (!spec.gateway) continue;
  const quote = quoteVideoCredits({ ...spec, modelId: model.id });
  const record = gateway.get(quote.upstreamModel);
  const reasons = [];
  const price = record?.groupPrices?.[quote.group];
  const ratio = metadata.groups?.[quote.group];
  const active = record?.abilities?.some((a) => a.group === quote.group && a.enabled && a.channelStatus === 1 && a.mappedModel === quote.upstreamModel);
  if (!active) reasons.push('No active channel with the exact model and group');
  const discovered = access.results.find((item) => item.group === quote.group);
  if (discovered?.status !== 200 || !discovered.models?.some((item) => item.model === quote.upstreamModel && item.listed)) reasons.push('Model not confirmed in current credential model discovery');
  if (record?.billingMode !== 'ratio' || price?.type !== 1 || !Number.isFinite(price?.price) || price.price <= 0 || !Number.isFinite(ratio) || ratio <= 0) reasons.push('Verified fixed group pricing unavailable');
  // Multipliers independently transcribed from the reviewed Comfly video adaptor.
  // They are not a substitute for paid generation/settlement acceptance.
  const multiplier = ['doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128'].includes(quote.upstreamModel) ? spec.duration
    : quote.upstreamModel === 'viduq4-preview'
      ? ({ '540p': 9, '720p': 19, '1080p': 24, '2K': 38, '4K': 78 })[spec.resolution] * spec.duration
    : quote.upstreamModel === 'kling-video-v3'
      ? spec.duration * (spec.resolution === '1080p' ? (spec.generateAudio ? 1.2 : 0.8) : (spec.generateAudio ? 0.9 : 0.6))
    : quote.upstreamModel === 'wan2.6-i2v'
      ? ({ '720p:5': 0.6, '1080p:5': 1, '720p:10': 1.2, '1080p:10': 2, '720p:15': 1.8, '1080p:15': 3 })[`${spec.resolution}:${spec.duration}`]
      : quote.upstreamModel.startsWith('veo3.1') && spec.duration === 8 ? 1 : undefined;
  if (!multiplier) reasons.push('Specification multiplier not verified');
  const units = reasons.length ? undefined : Math.round(price.price * ratio * multiplier * 100000);
  checks.push({ model: model.id, upstreamModel: quote.upstreamModel, group: quote.group,
    duration: spec.duration, resolution: spec.resolution, generateAudio: spec.generateAudio,
    canvasCostUnits: quote.costMicros, gatewayCostUnits: units,
    status: reasons.length ? 'unverifiable' : units === quote.costMicros ? 'matched' : 'mismatch', reasons });
}
const report = {
  checkedAt: new Date().toISOString(), sourceCheckedAt: metadata.checkedAt,
  checks, summary: Object.fromEntries(['matched', 'mismatch', 'unverifiable'].map((status) => [status, checks.filter((item) => item.status === status).length])),
  legacyDirectModels: coverage.rows.filter((row) => row.pricedSpecifications.some((spec) => !spec.gateway)).map((row) => row.id),
  limitations: ['Read-only metadata and code audit; does not prove successful generation, upstream health or charged settlement.',
    'Specification ratios come from reviewed local gateway source; deployed binary equivalence was not established.',
    'Only duration, resolution, quality, audio generation and HD combinations enumerated by the coverage report are compared.'],
  productionChanged: false, paidCalls: 0,
};
console.log(JSON.stringify(report, null, 2));
if (report.summary.mismatch || report.summary.unverifiable) process.exitCode = 2;
