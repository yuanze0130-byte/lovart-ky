import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
import sharp from 'sharp';
const require=createRequire(import.meta.url), modules=new Map(), mocks=new Map();
function load(file){
 file=path.resolve(file);if(mocks.has(file))return mocks.get(file);if(modules.has(file))return modules.get(file);
 const exports={};modules.set(file,exports);
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,
 {exports,process,crypto:webcrypto,console,URL,Buffer,TextEncoder,TextDecoder,AbortSignal,Request,Response,setTimeout,clearTimeout,
 require:id=>id.startsWith('@/')||id.startsWith('.')?load((id.startsWith('@/')?path.join('src',id.slice(2)):path.resolve(path.dirname(file),id))+'.ts'):require(id)}, {filename:file});return exports;
}
const mock=(file,value)=>mocks.set(path.resolve(file),value);
const {prepareAgentImagePlan,resolveAgentReference}=load('src/lib/agent/image-plan.ts');
const refs=[1,2,3].map(n=>({id:`image-${n}`,url:`/image-${n}`,label:`result ${n}`,ordinal:n,source:'result'}));
const context={page:'canvas',projectId:'test-project',imageReferences:refs};
for(const message of ['第二张保留构图，换成夜景','第 2 张改成夜景'])assert.equal(resolveAgentReference(message,context).selectedImage,'/image-2');
assert.throws(()=>resolveAgentReference('第二张换成夜景',{...context,imageReferences:[refs[0],refs[2]]}),/无法确定/);
assert.throws(()=>resolveAgentReference('第九张换成夜景',context),/无法确定/);
assert.throws(()=>resolveAgentReference('第一张和第二张比较',context),/先在画布选中/);
assert.equal(resolveAgentReference('第二张换成夜景',{...context,referenceId:'image-3'}).selectedImage,'/image-3');
assert.throws(()=>resolveAgentReference('修改',{...context,referenceId:'deleted'}),/不存在/);
const plan={prompt:'夜景海报',modelId:'gemini-nano-banana-2.1',resolution:'2K',aspectRatio:'16:9',count:4,onlyStep:3};
const action={type:'generate_images',prompt:'原提示词',count:2};
assert.equal(prepareAgentImagePlan(action,context,plan).action.count,4);
assert.throws(()=>prepareAgentImagePlan(action,context,{...plan,modelId:'gpt-image-2',resolution:'4K'}),/不支持/);
for(const patch of [{count:10},{onlyStep:5},{prompt:''},{modelId:'fake'},{aspectRatio:'x'}])assert.throws(()=>prepareAgentImagePlan(action,context,{...plan,...patch}));
assert.throws(()=>prepareAgentImagePlan({type:'edit_selected_image',prompt:'夜景'},context),/多张/);
const {previewAgentAction}=load('src/lib/agent/preview.ts');
const request={message:'生成4张夜景图',context,imagePlan:plan,runId:webcrypto.randomUUID()};
const preview=await previewAgentAction(action,context,request);
assert.equal(preview.estimatedCredits,preview.imagePrice.credits);
assert.deepEqual(Array.from(preview.stepNumbers),[3]);
const all=await previewAgentAction(action,context,{...request,imagePlan:{...plan,onlyStep:undefined}});
assert.equal(all.estimatedCredits,preview.estimatedCredits*4);
assert.notEqual(all.digest,preview.digest);
assert.notEqual((await previewAgentAction(action,context,{...request,imagePlan:{...plan,prompt:'日景'}})).digest,preview.digest);
const {agentRetryKey}=load('src/lib/agent/retry-session.ts');
assert.notEqual(await agentRetryKey('user','generate',context,'design',plan),await agentRetryKey('user','generate',context,'design',{...plan,prompt:'new prompt'}));
assert.notEqual(await agentRetryKey('user','generate',context,'design',plan),await agentRetryKey('user','generate',context,'design',{...plan,onlyStep:2}));
console.log('PASS references, deleted/ambiguous ordinals, image plans, per-step costs and changed quote digests');

let submitted=[];const ledger=new Map();
mock('src/lib/supabase.ts',{createServiceRoleSupabaseClient:()=>({from:()=>{let id;const chain={select:()=>chain,eq:(key,value)=>{if(key==='request_id')id=value;return chain;},maybeSingle:async()=>({data:ledger.get(id)||null,error:null})};return chain;}})});
mock('src/lib/agent/executors/shared.ts',{callInternalJson:async(_req,_url,body)=>{submitted.push(body);const result={imageData:'data:image/png;base64,FAKE'};ledger.set(body.requestId,{status:'succeeded',result});return result;}});
const {runGenerateImagesAction}=load('src/lib/agent/executors/generateImages.ts');
const execInput={request:{signal:new AbortController().signal},userId:'test',action:{...action,count:4},context:{...context,executionRunId:request.runId,imagePlan:plan,expectedImagePrice:preview.imagePrice}};
const generated=await runGenerateImagesAction(execInput);
assert.equal(submitted.length,1);assert.equal(submitted[0].agentStep,3);assert.equal(submitted[0].resolution,'2K');assert.equal(submitted[0].modelVariant,plan.modelId);
assert.equal(generated.images[0].agentStep,3);
await runGenerateImagesAction(execInput);assert.equal(submitted.length,1,'replay must reuse the paid result');
ledger.set(submitted[0].requestId,{status:'outcome_unknown',meta:{}});
await assert.rejects(runGenerateImagesAction(execInput),/尚未确认/);assert.equal(submitted.length,1);
console.log('PASS single step keeps original identity, model/resolution forwarded, completed/unknown tasks never resubmitted');

const dir=path.resolve('.tmp-tests/agent-upgrade-assets');fs.mkdirSync(dir,{recursive:true});
const userId='11111111-1111-4111-8111-111111111111',filename='a'.repeat(64)+'.png';
process.env.CANVAS_ASSET_DIR=dir;
const folder=path.join(dir,userId);fs.mkdirSync(folder,{recursive:true});
await sharp({create:{width:100,height:60,channels:3,background:'#ff0000'}}).png().toFile(path.join(folder,filename));
const url=`/media/canvas/${userId}/${filename}`;
try{
 const {agentVisionFiles,loadAgentVisionImages}=load('src/lib/agent/vision.server.ts');
 const files=await agentVisionFiles({page:'canvas',selectedImage:url},userId);
 const images=await loadAgentVisionImages(files);assert.match(images[0],/^data:image\/jpeg;base64,/);
 const metadata=await sharp(Buffer.from(images[0].split(',')[1],'base64')).metadata();assert.equal(metadata.width,100);
 await assert.rejects(agentVisionFiles({page:'canvas',selectedImage:url},'22222222-2222-4222-8222-222222222222'),/当前账号/);
 await assert.rejects(agentVisionFiles({page:'canvas',selectedImage:'http://127.0.0.1/private'},userId),/当前账号/);
 console.log('PASS real image bytes read/resized; foreign owners and network URLs rejected without fetching');
 let paid=0,chatCalls=0,executions=0,captured;
 mock('src/lib/require-user.ts',{requireUser:async()=>({id:userId}),isNotAuthenticatedError:()=>false});
 mock('src/lib/ai-safety.ts',{isAiSafetyError:()=>false,runMeteredAiOperation:async input=>{paid++;return {result:await input.run(),billing:{chargedCredits:2}};}});
 mock('src/lib/canvas-text-upstream.ts',{getCanvasTextUpstream:()=>({apiKey:'fake-test-only',baseURL:'http://example.invalid'})});
 mock('src/lib/agent/executeAgentAction.ts',{executeAgentAction:async input=>{executions++;captured=input;return {kind:'images_generated',images:[],count:0};}});
 // Intercept the SDK at its constructor: no network / no real account is used.
 // The route uses require('openai'); override via the loader's module mock below.
 const routePath=path.resolve('src/app/api/agent/run/route.ts');
 let source=fs.readFileSync(routePath,'utf8');
 const routeExports={};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,
 {exports:routeExports,process,console,Buffer,Request,Response,require:id=>id==='openai'?class {chat={completions:{create:async input=>{chatCalls++;captured=input;return {choices:[{message:{content:JSON.stringify({reply:'画面为红色',plan:{}})}}]};}}};}:id.startsWith('@/')?load(path.join('src',id.slice(2))+'.ts'):require(id)});
 const {NextRequest}=require('next/server');
 const post=body=>routeExports.POST(new NextRequest('https://local.invalid/api/agent/run',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}));
 const chatRequest={message:'分析选中的图片',context:{page:'canvas',selectedImage:url},runId:webcrypto.randomUUID()};
 let res=await post({...chatRequest,phase:'preview'});assert.equal(res.status,200,await res.clone().text());const quote=await res.json();assert.equal(quote.preview.imageInputCount,1);assert.equal(paid,0);assert.equal(chatCalls,0);
 res=await post({...chatRequest,phase:'execute',planDigest:'stale'});assert.equal(res.status,409);assert.equal(paid,0);
 res=await post({...chatRequest,phase:'execute',planDigest:quote.preview.digest});assert.equal(res.status,200);assert.equal(paid,1);assert.equal(chatCalls,1);assert.equal((await res.json()).chat.inspectedImages,1);assert.equal(captured.messages.at(-1).content[1].type,'image_url');
 const generation={message:'生成4张图片',context:{page:'canvas',projectId:'test'},runId:webcrypto.randomUUID(),imagePlan:plan};
 res=await post({...generation,phase:'preview'});const genQuote=await res.json();assert.equal(executions,0);
 res=await post({...generation,phase:'execute',planDigest:genQuote.preview.digest});assert.equal(res.status,200);assert.equal(executions,1);assert.equal(captured.context.imagePlan.onlyStep,3);
 console.log('PASS route preview never charges/calls AI, stale digest blocks execution, image bytes delivered to mocked vision SDK');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
