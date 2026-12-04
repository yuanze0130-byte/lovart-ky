import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
const storage=new Map();
const load=(file,require=()=>{throw Error('unexpected import');})=>{
  const exports={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
    {exports,require,localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}});
  return exports;
};
const models=load('src/lib/image-models.ts');
const api=load('src/lib/agent/workflow-templates.ts',name=>{assert.equal(name,'../image-models');return models;});
for(const item of api.CREATIVE_TEMPLATES) assert(api.validateCreativeTemplate(item));
const template=structuredClone(api.CREATIVE_TEMPLATES[0]);
template.imagePlan={prompt:'',modelId:'gpt-image-2',resolution:'1K',aspectRatio:'1:1',count:2};
api.saveCreativeTemplate('owner-a',template);
assert.equal(api.readCreativeTemplates('owner-a').length,1);
assert.equal(api.readCreativeTemplates('owner-b').length,0);
for(const mutate of [
  t=>t.steps[0].dependencies.push({stepId:'generate',kind:'image'}),
  t=>t.steps[1].dependencies[0].kind='image',
  t=>t.steps[2].id=t.steps[0].id,
  t=>t.imagePlan.modelId='removed-model',
  t=>t.imagePlan.resolution='4K',
  t=>t.imagePlan.count=100,
  t=>t.imagePlan.onlyStep=2,
  t=>t.steps[0].input='',
]) { const broken=structuredClone(template);mutate(broken);assert.equal(api.validateCreativeTemplate(broken),false);assert.throws(()=>api.saveCreativeTemplate('owner-a',broken)); }
storage.set('canvas-creative-templates:broken',JSON.stringify([{id:'x',name:'x',steps:[null]}]));
assert.throws(()=>api.readCreativeTemplates('broken'));
assert.equal(api.readCreativeTemplates('owner-a').length,1);
console.log('PASS built-in templates, scoped persistence, malformed dependency/model/count rejection and failed-save preservation.');
