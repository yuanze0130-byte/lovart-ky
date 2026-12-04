import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
import { indexedDB } from '../../.analysis/canvas-regression/node_modules/fake-indexeddb/build/esm/index.js';
const modules = new Map();
const mocks = new Map();
let fakeFetch = async () => { throw Error('Unexpected network'); };
function load(file) {
  file = path.resolve(file);
  if (mocks.has(file)) return mocks.get(file);
  if (modules.has(file)) return modules.get(file);
  const exports = {}; modules.set(file,exports);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
    {exports,crypto:webcrypto,TextEncoder,Uint8Array,URL,indexedDB,Date,Promise,Map,Set,console,Buffer,AbortSignal,fetch:(...args)=>fakeFetch(...args),
      require: id => load((id.startsWith('@/') ? path.join('src',id.slice(2)) : path.resolve(path.dirname(file),id))+'.ts')}, {filename:file});
  return exports;
}
const {agentCheckpoint} = load('src/lib/agent/checkpoint.ts');
const plan = {owner:'one',projectId:'a',runId:webcrypto.randomUUID(),retryKey:'retry',payload:{message:'test',context:{page:'canvas',projectId:'a'}},preview:{steps:['one'],digest:'x',estimatedCredits:1,scope:'project'},applied:false,updatedAt:Date.now()};
await agentCheckpoint('one','a',plan);
assert.equal((await agentCheckpoint('one','a')).runId,plan.runId);
assert.equal(await agentCheckpoint('two','a'),null);
assert.equal(await agentCheckpoint('one','b'),null);
await assert.rejects(agentCheckpoint('one','a',{...plan,runId:webcrypto.randomUUID()}));
await agentCheckpoint('one','a',undefined,'old-run');
assert.equal((await agentCheckpoint('one','a')).runId,plan.runId);
await agentCheckpoint('one','a',{...plan,applied:true});
await agentCheckpoint('one','a',plan);
assert.equal((await agentCheckpoint('one','a')).applied,true,'stale tab cannot reopen an applied plan');
await agentCheckpoint('one','a',undefined,plan.runId);
assert.equal(await agentCheckpoint('one','a'),null);
const proposals = Array.from({length:12},()=>({...plan,runId:webcrypto.randomUUID()}));
const claims = await Promise.allSettled(proposals.map(p=>agentCheckpoint('one','a',p)));
assert.equal(claims.filter(r=>r.status==='fulfilled').length,1,'one unfinished plan across tabs');
console.log('PASS Agent durable checkpoint, owner/project isolation, stale writes and concurrent plans');

const {createSharedMediaWork,mediaWorkKey} = load('src/lib/shared-media-work.ts');
for (const nodes of [100,300,500]) {
  const cache = createSharedMediaWork(); let executions=0;
  const keys = await Promise.all(Array.from({length:nodes},(_,i)=>mediaWorkKey('image',`asset-${i%20}`)));
  await Promise.all(keys.map(key=>cache.run(key,async()=>{executions++;return {url:key};})));
  assert.equal(executions,20);
  console.log(`PASS ${nodes} nodes / 20 shared assets: ${executions} variant jobs (request-count test, not FPS)`);
}
const cache=createSharedMediaWork(2);let calls=0;
await assert.rejects(cache.run('failure',async()=>{throw Error('retry');}));
await cache.run('failure',async()=>++calls); assert.equal(calls,1,'failed work is retryable');
for(const key of ['a','b','c']) await cache.run(key,async()=>key);
assert.ok(cache.size()<=2,'completed cache is bounded');
assert.notEqual(await mediaWorkKey('image','a'),await mediaWorkKey('video','a'));

const contracts=load('src/lib/generation-contract.ts');
const {IMAGE_MODEL_OPTIONS}=load('src/lib/image-models.ts');
let checked=0,closed=0;
for(const model of IMAGE_MODEL_OPTIONS) for(const resolution of model.supportedResolutions) {
  try {
    const {quote,expectedPrice}=contracts.imageGenerationContract(model.id,resolution);
    assert.ok(quote.credits>0 && quote.upstreamModel);
    assert.ok(contracts.matchesGenerationPrice(expectedPrice,expectedPrice));
    assert.equal(contracts.matchesGenerationPrice({...expectedPrice,contract:'wrong-route'},expectedPrice),false);
    assert.equal(contracts.matchesGenerationPrice({...expectedPrice,credits:quote.credits+1},expectedPrice),false);
    checked++;
  } catch(error) { if(error.code==='IMAGE_PRICE_UNAVAILABLE') closed++;else throw error; }
}
assert.equal(contracts.matchesGenerationPrice(null,{credits:1,priceVersion:'x'}),false);
const v1=contracts.videoGenerationContract({modelId:'doubao-seedance-2-0-fast-260128',duration:5,resolution:'720p'});
const v2=contracts.videoGenerationContract({modelId:'doubao-seedance-2-0-fast-260128',duration:10,resolution:'720p'});
assert.equal(contracts.matchesGenerationPrice(v1.expectedPrice,v2.expectedPrice),false);
console.log(`PASS ${checked} image specifications locked, ${closed} unavailable prices closed, video duration drift rejected`);
const {observeImageTask}=load('src/lib/image-task-result.ts');
assert.equal(observeImageTask({status:'SUCCESS',data:[]}).state,'result_pending');
assert.equal(observeImageTask({status:'RUNNING'}).state,'pending');
assert.equal(observeImageTask({data:{status:'FAILURE',fail_reason:'failed'}}).state,'failed');
assert.equal(observeImageTask({data:{status:'SUCCESS',data:[{url:'https://example.com/result.png'}]}}).state,'succeeded');
assert.equal(observeImageTask({status:'unknown',data:[{url:'https://example.com/result.png'}]}).state,'pending');
console.log('PASS terminal status without a result remains recoverable; unknown status never submits again');

let writes=[],refunds=0,imports=0,claimed=false;
function mock(file,value) { mocks.set(path.resolve(file),value); }
const chain = patch => {
  const builder={eq:()=>builder,select:()=>builder,maybeSingle:async()=>{if(claimed)return {data:null};claimed=true;return {data:{request_id:'task'}};},then:resolve=>{writes.push(patch);return Promise.resolve(resolve({error:null}));}};
  return builder;
};
mock('src/lib/supabase.ts',{createServiceRoleSupabaseClient:()=>({from:()=>({update:chain})})});
mock('src/lib/image-provider-routing.server.ts',{getProxyTargets:()=>[{label:'primary',routeGroup:'default'}],getImageTaskPollTarget:()=>({baseURL:'https://provider.invalid/v1',apiKey:'test-only'})});
mock('src/lib/image-gateway-routing.ts',{isDoodleverseGateway:()=>false});
mock('src/lib/canvas-asset-server.ts',{saveCanvasAsset:async()=>{imports++;return {url:'/media/result.png'};}});
mock('src/lib/canvas-asset-import-server.ts',{importRemoteCanvasAsset:async()=>{imports++;return {url:'/media/result.png'};}});
mock('src/lib/credits.ts',{refundCredits:async()=>{refunds++;return {ok:true};}});
mock('src/lib/ai-safety.ts',{finalizeAiBudget:async()=>{}});
const recovery=load('src/lib/image-task-recovery.server.ts');
const run={request_id:'task',status:'outcome_unknown',created_at:new Date(Date.now()-600_000).toISOString(),updated_at:'old',meta:{modelVariant:'gpt-image-2',priceGroup:'default',quotedCredits:1,billingState:'charged_pending_review',upstreamTask:{taskId:'upstream',upstreamModel:'gpt-image-2',targetLabel:'primary',routeGroup:'default',pollBaseURL:'https://provider.invalid/v1'}}};
const reset=()=>{writes=[];refunds=0;imports=0;claimed=false;};
assert.equal(recovery.canReconcileImageRun({...run,meta:{...run.meta,billingState:'refunded'}}),false);
fakeFetch=async(_url,options)=>{assert.equal(options.method,undefined,'recovery must never POST generation');return {ok:true,text:async()=>JSON.stringify({status:'SUCCESS',data:[{url:'https://provider.invalid/result.png'}]})};};
await recovery.reconcileImageRun('owner',run);
assert.equal(writes.at(-1).status,'succeeded');assert.equal(imports,1);assert.equal(refunds,0);
await recovery.reconcileImageRun('owner',run);assert.equal(imports,1,'concurrent claim must not import twice');
reset();fakeFetch=async()=>({ok:true,text:async()=>JSON.stringify({status:'FAILURE'})});
await recovery.reconcileImageRun('owner',run);assert.equal(refunds,1);assert.equal(writes.at(-1).meta.billingState,'refunded');
reset();fakeFetch=async()=>{throw Error('offline');};
await recovery.reconcileImageRun('owner',run);assert.equal(refunds,0);assert.equal(imports,0);assert.equal(writes.length,0);
reset();fakeFetch=async()=>({ok:true,text:async()=>JSON.stringify({status:'SUCCESS',data:[]})});
await recovery.reconcileImageRun('owner',run);assert.equal(writes.at(-1).status,'outcome_unknown');assert.equal(refunds,0);
console.log('PASS durable recovery: successful import, failed refund, ambiguous outcomes retained, duplicate claim excluded; no network/paid calls');
