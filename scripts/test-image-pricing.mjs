import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import ts from 'typescript';

const root = process.cwd();
const tempDir = path.join(root, '.tmp-tests', 'image-pricing');
const sourcePath = path.join(root, 'src', 'lib', 'image-pricing.ts');
const outputPath = path.join(tempDir, 'image-pricing.mjs');
await mkdir(tempDir, { recursive: true });

const source = await readFile(sourcePath, 'utf8');
const transpiled = ts.transpileModule(
  source
    .replace("import type { ImageModelId } from '@/lib/image-models';", '')
    .replace("import type { ImageResolution } from '@/lib/image-model-routing';", ''),
  {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: sourcePath,
  },
);
await writeFile(outputPath, transpiled.outputText, 'utf8');

const quote = (upstreamModel, resolution = '1K', referenceCount = 0) => pricing.quoteImageCredits({
  modelId: 'nano-banana-pro',
  upstreamModel,
  resolution,
  referenceCount,
});

let pricing;
try {
  pricing = await import(`${pathToFileURL(outputPath).href}?v=${Date.now()}`);
  assert.equal(pricing.IMAGE_POINTS_PER_COMFLY_UNIT, 15);
  assert.equal(quote('gpt-image-2-all').credits, 1);
  assert.equal(quote('gpt-image-2').credits, 1);
  assert.equal(quote('gpt-image-2').comflyCost, 0.06);
  for (const model of [
    'gpt-image-2.5-flare',
    'gpt-image-2.5-sunburst',
  ]) {
    assert.equal(quote(model).credits, 3, `${model} should conservatively charge 3 credits`);
  }
  assert.equal(quote('nano-banana').credits, 3);
  for (const model of ['gemini-nano-banana-2.1', 'gemini-nano-banana-2.1-2k', 'gemini-nano-banana-2.1-4k']) {
    const imageQuote = quote(model);
    assert.equal(imageQuote.credits, 4);
    assert.equal(imageQuote.group, 'gemini-premium');
    assert.equal(imageQuote.comflyCost, 0.2);
  }
  assert.equal(quote('nano-banana-hd', '2K').credits, 4);
  assert.equal(quote('nano-banana-pro').credits, 7);
  assert.equal(quote('nano-banana-pro-4k', '4K').credits, 9);
  assert.equal(quote('gemini-3.1-flash-image-preview-4k', '4K').credits, 5);
  assert.equal(quote('qwen-image-edit').credits, 4);
  for (const removedModel of ['seedream-v5-pro', 'doubao-seedream-4-5-251128', 'doubao-seedream-5-0-260128']) {
    assert.throws(() => quote(removedModel), { code: 'IMAGE_PRICE_UNAVAILABLE' });
  }
  assert.equal(pricing.imageCreditsFromCostUnits(16_000), 3);
  assert.throws(() => quote('flux-kontext-pro'), { code: 'IMAGE_PRICE_UNAVAILABLE' });
  assert.throws(() => quote('midjourney'), { code: 'IMAGE_PRICE_UNAVAILABLE' });
  assert.throws(() => quote('gemini-3.1-flash-lite-image', '2K'), { code: 'IMAGE_PRICE_UNAVAILABLE' });
  assert.throws(() => quote('gpt-image-2-all', '4K'), { code: 'IMAGE_PRICE_UNAVAILABLE' });
  console.log('Image pricing tests passed.');
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
