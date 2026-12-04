import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
function module(file, mocks = {}, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
    {exports,require:name=>mocks[name] || {},console,Date,Map,Set,Promise,AbortController,AbortSignal,URLSearchParams,Response,setTimeout,clearTimeout,...globals}, {filename:file});
  return exports;
}
const submission = module('src/lib/image-submission.ts');
const queue = module('src/lib/image-request-queue.ts');
const turn = () => new Promise(resolve=>setImmediate(resolve));
let bodies=[], releases=[], active=0, peak=0;
const {requestImageGeneration} = module('src/hooks/useCanvasGeneration.ts', {
  uuid:{v4:randomUUID}, '@/lib/image-submission':submission, '@/lib/image-request-queue':queue,
  '@/lib/generation-contract':{imageGenerationContract:()=>({expectedPrice:{credits:1,priceVersion:'test'}})},
  '@/lib/image-models':{isImageModelId:()=>true,getImageModelDefinition:()=>({transport:'generations'})},
  '@/lib/reference-image-upload':{uploadReferenceImages:async images=>images},
  '@/lib/authed-fetch':{authedFetch:async(_,init)=>{
    const body=JSON.parse(init.body); bodies.push(body); active++; peak=Math.max(peak,active);
    await new Promise(resolve=>releases.push(resolve)); active--;
    return new Response(JSON.stringify({imageData:`image:${body.requestId}`}),{status:200});
  }},
});
const base={projectId:randomUUID(),generatorId:'node-a',prompt:'test',resolution:'1K',aspectRatio:'1:1'};
const batchId=randomUUID();
const jobs=Array.from({length:4},(_,index)=>requestImageGeneration({...base,requestId:randomUUID(),submission:{id:batchId,index,count:4}}));
await turn();assert.equal(bodies.length,3);assert.equal(peak,3);
releases[0]();await turn();assert.equal(bodies.length,4);
releases.slice(1).forEach(release=>release());
const results=await Promise.all(jobs);assert.equal(new Set(results.map(r=>r.generationMetadata.recoveryRequestId)).size,4);
assert.equal(new Set(bodies.map(body=>body.submission.index)).size,4);
bodies=[];releases=[];
const requestId=randomUUID();
const one=requestImageGeneration({...base,requestId});
const duplicate=requestImageGeneration({...base,requestId});
const other=requestImageGeneration({...base,generatorId:'node-b',requestId:randomUUID()});
await turn();assert.equal(bodies.length,2,'two nodes run simultaneously, same-node duplicate shares paid request');
releases.forEach(release=>release());await Promise.all([one,duplicate,other]);
assert.equal(submission.validImageSubmission({id:batchId,index:0,count:4}),true);
assert.equal(submission.validImageSubmission({id:batchId,index:4,count:4}),false);
assert.equal(submission.validImageSubmission({id:batchId,index:7,count:8}),true);
assert.equal(submission.validImageSubmission({id:batchId,index:0,count:9}),false);
assert.equal(submission.imageNodeBusy('a',{ready:true,busyNodeIds:[],runStates:{old:'succeeded'}},[{id:'old',kind:'image',nodeId:'a',status:'running'}]),false);
assert.equal(submission.imageNodeBusy('a',{ready:true,busyNodeIds:['a'],runStates:{}},[]),true);
assert.equal(submission.imageNodeBusy('b',{ready:true,busyNodeIds:['a'],runStates:{}},[]),false);
assert.equal(submission.imageNodeBusy('a',{ready:true,busyNodeIds:[],runStates:{}},[{id:'q',kind:'image',nodeId:'a',status:'queued'}]),true);
console.log('PASS actual request client: four distinct outputs, concurrency=3, duplicate sharing, independent nodes and queued/recovered node guards');

let cleanup, state, timer, elements=[{id:'node-a',type:'image-generator',x:0,y:0,isGenerating:true}], rows=[], calls=0;
const updates=[];
const hooks={useRef:value=>({current:value}),useState:value=>{state=value;return [value,next=>{state=typeof next==='function'?next(state):next;}];},useEffect:fn=>{cleanup=fn();}};
const {useImageRunRecovery}=module('src/hooks/useImageRunRecovery.ts',{
  react:hooks,
  '@/lib/authed-fetch':{authedFetch:async()=>{calls++;return new Response(JSON.stringify(rows));}},
  '@/lib/imageSizing':{getImageDimensions:async src=>{if(src==='broken')throw Error('asset');return {width:100,height:100};},getSmartDisplaySize:d=>d},
  '@/lib/image-models':{isImageModelId:()=>true},
  '@/lib/image-versions':{containsImageResult:(e,id)=>e.id===id || e.generationMetadata?.recoveryRequestId===id},
},{setTimeout:fn=>{timer=fn;return 1;},clearTimeout:()=>{}});
// A POST response can be lost after this page was opened: still recover it.
const first={request_id:randomUUID(),status:'succeeded',created_at:new Date(Date.now()+60_000).toISOString(),result:{imageData:'image:first'},meta:{generatorId:'node-a'}};
const second={...first,request_id:randomUUID(),result:{imageData:'image:second'}};
rows=[first,second,{...first,request_id:randomUUID(),status:'running',result:null}];
useImageRunRecovery(base.projectId,true,fn=>{elements=fn(elements);updates.push(elements);},()=>{},'owner');
await turn();
assert.equal(elements.filter(e=>e.type==='image').length,2);
assert.notEqual(elements.find(e=>e.id===first.request_id).y,elements.find(e=>e.id===second.request_id).y,'recovered images do not overlap');
assert.equal(elements[0].isGenerating,true,'old terminal runs do not clear another active run');
assert.equal(state.busyNodeIds[0],'node-a');
await timer();await turn();assert.equal(elements.filter(e=>e.type==='image').length,2,'polling never duplicates output');
rows=[{...first,request_id:randomUUID(),result:{imageData:'broken'}},{...second,request_id:randomUUID()}];
await timer();await turn();assert.equal(elements.filter(e=>e.type==='image').length,3,'one unavailable asset cannot lose another result');
assert.match(state.message,/暂时无法读取/);
cleanup();assert.equal(calls,3);assert.ok(updates.length);
console.log('PASS actual recovery hook: lost POST response, repeated reads, concurrent source state, result layout, partial asset failure and cancellation');
