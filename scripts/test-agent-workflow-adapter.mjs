import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
const exports={};let handler;
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/agent/workflow-adapter.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,encodeURIComponent,require:name=>{assert.equal(name,'@/lib/authed-fetch');return {authedFetch:(...args)=>handler(...args)};}});
const execution={record:{workflow:{id:'workflow',projectId:'project',revision:5},context:{page:'canvas',projectId:'project'},imagePlan:{modelId:'gpt-image-2',resolution:'1K',aspectRatio:'1:1',count:3}},
  step:{id:'generate',kind:'generate',input:'生成产品海报',requestId:'run'},inputs:[{id:'analysis',kind:'text',text:'analysis result'}]};
let submissions=0;
handler=async(url,options)=>{assert.equal(url,'/api/agent/run');const body=JSON.parse(options.body);assert.equal(body.phase,'preview');assert.equal(body.workflowStep,'generate');assert.equal(body.runId,'run');assert.match(body.message,/analysis result/);return {ok:true,json:async()=>({ok:true,preview:{digest:'digest',estimatedCredits:3,steps:[]}})};};
const permit=await exports.previewWorkflowStep(execution);
handler=async(url,options)=>{submissions++;const body=JSON.parse(options.body);assert.equal(body.phase,'execute');assert.equal(body.planDigest,'digest');return {ok:true,json:async()=>({ok:true,result:{kind:'images_generated',images:[{recoveryRequestId:'ledger',imageData:'/image',agentStep:2}]}})};};
const claimed={...execution,record:{...execution.record,workflow:{...execution.record.workflow,revision:6}}};
const result=await exports.executeWorkflowStep(claimed,permit);
assert.equal(result.status,'unknown');
await assert.rejects(exports.executeWorkflowStep(execution,permit),/报价已变化/);
assert.equal(submissions,1);
const completeImages = [1,2,3].map(n=>({assetId:`asset-${n}`,imageData:`/image-${n}`,agentStep:n}));
let imageResponse={ok:true,result:{kind:'images_generated',images:completeImages}};
handler=async()=>({ok:true,json:async()=>imageResponse});
assert.equal((await exports.executeWorkflowStep(claimed,permit)).output.length,3);
const savedArtifact=(await exports.executeWorkflowStep(claimed,permit)).output[0];
assert.equal(savedArtifact.modelId,'gpt-image-2');assert.equal(savedArtifact.workflowId,'workflow');assert.equal(savedArtifact.workflowStepId,'generate');assert.match(savedArtifact.prompt,/analysis result/);
for (const images of [
  [completeImages[0],completeImages[0],completeImages[2]],
  completeImages.map((image,i)=>i===2?{...image,agentStep:4}:image),
  completeImages.map((image,i)=>i===2?{...image,imageData:''}:image),
  completeImages.map((image,i)=>i===2?{...image,assetId:'asset-1'}:image),
]) {
  imageResponse={ok:true,result:{kind:'images_generated',images}};
  assert.equal((await exports.executeWorkflowStep(claimed,permit)).status,'unknown');
}
imageResponse={ok:true,chat:{reply:'unexpected text instead of images'}};
assert.equal((await exports.executeWorkflowStep(claimed,permit)).status,'unknown');
const rows=[{request_id:'old',status:'failed',meta:{agentStep:1,agentAttempt:1,billingState:'refunded'}},
  {request_id:'success',status:'succeeded',meta:{agentStep:1,agentAttempt:2},result:{imageData:'/success'}},
  {request_id:'failed',status:'failed',meta:{agentStep:2,agentAttempt:1,billingState:'refunded'}}];
handler=async(url,options)=>{assert.equal(options,undefined);assert.match(url,/image-runs/);return {ok:true,json:async()=>rows};};
assert.equal((await exports.queryWorkflowStep(execution)).status,'failed');
rows[2].meta.billingState='refund_pending';
assert.equal((await exports.queryWorkflowStep(execution)).status,'unknown');
rows[2]={request_id:'two',status:'succeeded',meta:{agentStep:2},result:{imageData:'/two'}};
assert.equal((await exports.queryWorkflowStep(execution)).status,'unknown');
rows.push({request_id:'three',status:'succeeded',meta:{agentStep:3},result:{imageData:'/three'}});
assert.equal((await exports.queryWorkflowStep(execution)).output.length,3);
const edit={...execution,step:{...execution.step,kind:'edit'},inputs:[{id:'image-2',kind:'image',url:'/selected-two',ordinal:2}]};
const request=exports.workflowRequest(edit);
assert.equal(request.context.referenceId,'image-2');assert.equal(request.context.selectedImage,'/selected-two');assert.equal(request.imagePlan.count,1);
handler=async()=>({ok:true,json:async()=>({ok:true,result:{kind:'image_edited',assetId:'edit-result',imageData:'/edited',prompt:'actual edit prompt'}})});
const edited=await exports.executeWorkflowStep({...edit,record:claimed.record},{request,revision:5,preview:{digest:'edit-digest'}});
assert.equal(edited.output[0].sourceImageId,'image-2');assert.equal(edited.output[0].prompt,'actual edit prompt');
handler=async(url,options)=>{assert.equal(options,undefined);assert.match(url,/text-step/);return {ok:true,json:async()=>({status:'completed',result:{chat:{reply:'saved analysis'}}})};};
assert.equal((await exports.queryWorkflowStep({...execution,step:{...execution.step,kind:'analyze'}})).output[0].text,'saved analysis');
assert.equal(submissions,1);
console.log('PASS real adapter request construction, preview/execute quote gate, stable result IDs, selected reference, query-only text/image recovery and refund guards. No network.');
