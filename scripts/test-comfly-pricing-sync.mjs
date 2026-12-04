import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const repo = process.cwd();
const tempDir = await mkdtemp(path.join(os.tmpdir(), 'doodleverse-comfly-sync-'));
const dataDir = path.join(tempDir, '.local-data');
const sourceDir = path.join(tempDir, 'src', 'lib');
const imagePath = path.join(sourceDir, 'image-pricing.ts');
const videoPath = path.join(sourceDir, 'video-pricing.ts');
const snapshotPath = path.join(tempDir, 'catalog.json');
const detailPath = path.join(tempDir, 'detail.json');
const baseline = {
  version: 'a'.repeat(32), group_ratio: { default: 1, 'gemini优质': 2 },
  records: [
    { model_name: 'nano-banana', quota_type: 1, model_price: 0.08, enable_groups: ['default', 'gemini优质'] },
    ...['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-flare-2k', 'gpt-image-2.5-flare-4k']
      .map((model_name) => ({ model_name, quota_type: 0, model_price: 0, enable_groups: ['default'] })),
    { model_name: 'wan2.6-i2v', enable_groups: ['default'], other_info: { ratios: { rows: [['720p', '5秒']], ratios: [1] } } },
    { model_name: 'MiniMax-Hailuo-2.3', enable_groups: ['default'], other_info: { ratios: { rows: [['720p', '5']], ratios: [1] } } },
    ...Array.from({ length: 100 }, (_, i) => ({ model_name: `unused-${i}`, quota_type: 0, model_price: 0 })),
  ],
};
const group = (price, group_ratio = 1) => ({ type: 1, price, group_ratio, user_ratio: 1 });
const detailBaseline = { success: true, data: { models: baseline.records.map((r) => ({
  key: r.model_name,
  group_price: r.model_name === 'nano-banana' ? { 'gemini优质': group(0.08, 2) }
    : { default: group(r.model_name.startsWith('gpt-image-2.5') ? 0.15 : r.model_name === 'gpt-image-2' ? 0.06 : 0.1) },
})) } };
const detailModel = (d, name) => d.data.models.find((r) => r.key === name);
async function run(catalog = baseline, detail = detailBaseline, args = []) {
  await writeFile(snapshotPath, JSON.stringify(catalog));
  await writeFile(detailPath, JSON.stringify(detail));
  const result = spawnSync(process.execPath, [path.join(repo, 'scripts/sync-comfly-pricing.mjs'),
    `--snapshot=${snapshotPath}`, `--detail-snapshot=${detailPath}`, '--apply', ...args], {
    cwd: tempDir, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}
try {
  await mkdir(dataDir, { recursive: true });
  await mkdir(sourceDir, { recursive: true });
  await writeFile(imagePath, `export const IMAGE_PRICE_VERSION = 'baseline';
const FIXED_COSTS = {
  'nano-banana': { costUnits: 16_000, group: 'gemini-premium' },
  'gpt-image-2': { costUnits: 6_000, group: 'default' },
  'gpt-image-2.5-flare': { costUnits: 15_000, group: 'default' },
};
`);
  await writeFile(videoPath, `export const VIDEO_PRICE_VERSION = 'baseline';
const WAN_26_COSTS = {
  '720p:5': 10_000,
};
const KLING_26_COSTS = {
};
const KLING_25_TURBO_COSTS = {
};
const HAILUO_COSTS = {
  'MiniMax-Hailuo-2.3': {
    '720p:5': 10_000,
  },
  'MiniMax-Hailuo-2.3-Fast': {
  },
  'MiniMax-Hailuo-02': {
  },
};
`);
  const originalImage = await readFile(imagePath, 'utf8');
  await writeFile(path.join(dataDir, 'comfly-pricing.json'), JSON.stringify(baseline));
  const migration = await run();
  assert.equal(migration.manualReviewRequired, true);
  assert.equal(migration.baselineMigration, true);
  const initial = await run(baseline, detailBaseline, ['--accept-version-mismatch']);
  assert.equal(initial.manualReviewRequired, false);
  assert.equal(initial.verifiedQuoteCount, 7);
  assert.deepEqual(initial.skipped, []);
  assert.deepEqual(initial.changes, []);

  const noisy = structuredClone(baseline);
  noisy.records[0].enable_groups.reverse();
  noisy.records[1].model_price = 99;
  noisy.records[1].quota_type = 1;
  const noChange = await run(noisy);
  assert.equal(noChange.catalogChanged, false);
  assert.equal(noChange.manualReviewRequired, false);
  assert.equal(await readFile(imagePath, 'utf8'), originalImage);

  const changed = structuredClone(detailBaseline);
  detailModel(changed, 'nano-banana').group_price['gemini优质'].price = 0.088;
  const held = await run(baseline, changed);
  assert.equal(held.catalogChanged, true);
  assert.equal(held.manualReviewRequired, true);
  assert.deepEqual(held.changes, []);
  assert.equal(held.blockedChanges[0].proposed, 17_600);
  assert.equal(await readFile(imagePath, 'utf8'), originalImage);
  assert.equal((await run(baseline, changed)).manualReviewRequired, true);
  const accepted = await run(baseline, changed, ['--accept-version-mismatch']);
  assert.equal(accepted.manualReviewRequired, false);
  assert.match(await readFile(imagePath, 'utf8'), /costUnits: 17_600/);
  const savedImage = await readFile(imagePath, 'utf8');

  for (const mutate of [
    (d) => { detailModel(d, 'gpt-image-2').group_price.default.type = 0; },
    (d) => { detailModel(d, 'nano-banana').group_price['gemini优质'].price = 0.5; },
    (d) => { detailModel(d, 'gpt-image-2.5-flare-2k').group_price.default.price = 0.16; },
    (d) => { delete detailModel(d, 'gpt-image-2.5-flare-4k').group_price.default; },
    (d) => { detailModel(d, 'nano-banana').group_price['gemini优质'].group_ratio = 1; },
    (d) => { detailModel(d, 'nano-banana').group_price['gemini优质'].user_ratio = 0.5; },
  ]) {
    const invalid = structuredClone(changed);
    detailModel(invalid, 'gpt-image-2').group_price.default.price = 0.061;
    mutate(invalid);
    const r = await run(baseline, invalid, ['--accept-version-mismatch']);
    assert.equal(r.manualReviewRequired, true);
    assert.ok(r.skipped.length);
    assert.deepEqual(r.changes, []);
    assert.equal(await readFile(imagePath, 'utf8'), savedImage);
  }
  const videoChange = structuredClone(changed);
  detailModel(videoChange, 'wan2.6-i2v').group_price.default.price = 0.11;
  detailModel(videoChange, 'MiniMax-Hailuo-2.3').group_price.default.price = 0.12;
  const videoReport = await run({ ...baseline, version: 'b'.repeat(32) }, videoChange);
  assert.equal(videoReport.manualReviewRequired, false);
  const video = await readFile(videoPath, 'utf8');
  assert.match(video, /WAN_26_COSTS[^]*?'720p:5': 11_000/);
  assert.match(video, /'MiniMax-Hailuo-2.3':[^]*?'720p:5': 12_000/);
  console.log('Comfly group pricing sync tests passed (mixed billing, variants, guards, atomic hold, scoped video updates).');
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
