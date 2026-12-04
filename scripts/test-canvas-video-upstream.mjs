import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile('src/lib/canvas-video-upstream.ts', 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { resolveCanvasVideoUpstream: submit, resolveExistingVideoUpstream: existing, CanvasVideoUpstreamConfigurationError: ConfigurationError, assertCanvasVideoModelAvailable: available } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const quote = { upstreamModel: 'veo3.1-fast', group: 'veo&grok-备用1', priceVersion: 'reviewed' };
const env = {
  CANVAS_GATEWAY_VIDEO_ENABLED: 'true',
  CANVAS_GATEWAY_DEFAULT_API_KEY: 'default-fake', CANVAS_GATEWAY_VEO_API_KEY: 'veo-fake',
  VIDEO_API_KEY: 'legacy-fake', CANVAS_GATEWAY_VIDEO_BASE_URL: 'https://doodleverse.fun/v1/',
};
const selected = submit(quote, env);
assert.equal(selected.gateway, true);
assert.equal(selected.apiKey, 'veo-fake');
assert.equal(selected.baseURL, 'https://doodleverse.fun');
assert.equal(selected.priceVersion, 'reviewed-gateway-v1');
for (const missingKey of [undefined, '', '  ']) {
  assert.throws(() => submit(quote, { ...env, CANVAS_GATEWAY_VEO_API_KEY: missingKey }), ConfigurationError);
  assert.throws(() => existing(selected.priceVersion, quote.group, { ...env, CANVAS_GATEWAY_VEO_API_KEY: missingKey }), ConfigurationError);
}
assert.throws(() => existing(selected.priceVersion, 'unknown', env), ConfigurationError);
assert.equal(submit({ ...quote, upstreamModel: 'doubao-seedance-2-0-260128', group: 'default' }, env).apiKey, 'default-fake');
assert.equal(submit({ ...quote, upstreamModel: 'doubao-seedance-2-0-fast-260128', group: 'default' }, env).gateway, true);
assert.throws(() => submit({ ...quote, group: 'default' }, { ...env, CANVAS_GATEWAY_DEFAULT_API_KEY: undefined }), ConfigurationError);
// Old jobs follow their persisted route even after the new-submission switch changes.
assert.equal(existing(selected.priceVersion, quote.group, { ...env, CANVAS_GATEWAY_VIDEO_ENABLED: 'false' }).apiKey, 'veo-fake');
assert.equal(existing('old-price-version', 'default', env).apiKey, 'legacy-fake');
assert.equal(existing('old-price-version', 'default', env).gateway, false);
assert.equal(submit(quote, { ...env, CANVAS_GATEWAY_VIDEO_ENABLED: 'false' }).gateway, false);
assert.equal(submit({ ...quote, upstreamModel: 'unsupported-model' }, env).gateway, false);
// Route selection must happen before budget reservation, insertion and charging.
const route = await readFile('src/app/api/generate-video/route.ts', 'utf8');
const selection = route.indexOf('const videoUpstream = resolveCanvasVideoUpstream(quote)');
for (const marker of ['await reserveAiBudget({', '.insert({', 'await consumeCredits({']) {
  assert.ok(selection >= 0 && selection < route.indexOf(marker, selection), marker);
}
const originalFetch = globalThis.fetch;
let discoveryCalls = 0;
try {
  globalThis.fetch = async (url, options) => {
    discoveryCalls++;
    assert.equal(url, 'https://doodleverse.fun/v1/models');
    assert.equal(options.redirect, 'error');
    return Response.json({ data: [{ id: 'veo3.1-fast' }] });
  };
  await available(selected, 'veo3.1-fast');
  await available(selected, 'veo3.1-fast');
  assert.equal(discoveryCalls, 1, 'successful discovery is briefly cached');
  await assert.rejects(available(selected, 'wan2.6-i2v'), (error) => error.code === 'VIDEO_MODEL_UNAVAILABLE');
  await available({ ...selected, gateway: false }, 'anything');
  assert.equal(discoveryCalls, 1, 'legacy route does not discover gateway models');
  globalThis.fetch = async () => { discoveryCalls++; return new Response('secret error', { status: 503 }); };
  const fresh = { ...selected, apiKey: 'different-fake-credential' };
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(available(fresh, 'veo3.1-fast'), (error) => error.code === 'VIDEO_CHANNEL_UNAVAILABLE' && !error.message.includes('secret'));
  assert.equal(discoveryCalls, 3, 'failed discovery is never cached');
  globalThis.fetch = async () => Response.json({ data: [{ wrong: 'format' }] });
  await assert.rejects(available({ ...fresh, apiKey: 'third-fake' }, 'veo3.1-fast'), ConfigurationError);
  const check = route.indexOf('await assertCanvasVideoModelAvailable(videoUpstream, quote.upstreamModel)');
  assert.ok(check > selection && check < route.indexOf('await reserveAiBudget({', selection));
  const quoteRoute = await readFile('src/app/api/video-price-quote/route.ts', 'utf8');
  assert.ok(quoteRoute.indexOf('await assertCanvasVideoModelAvailable(') < quoteRoute.indexOf('return NextResponse.json({ ok: true, quote })'));
} finally { globalThis.fetch = originalFetch; }
console.log('Video routing: missing groups/models, discovery cache, redacted failures, persisted polling and pre-charge validation passed (mock discovery, no network calls).');
