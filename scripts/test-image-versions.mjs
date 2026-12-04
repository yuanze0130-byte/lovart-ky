import fs from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';
import vm from 'node:vm';
const source=ts.transpileModule(fs.readFileSync('src/lib/image-versions.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const api=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const image=(id,parent)=>({id,type:'image',content:`/${id}`,x:1,y:2,sourceImageId:parent,prompt:id});
const originals=[image('a'),image('b','a'),image('c','b'),image('independent')];
assert.equal(api.imageVersionGroups(originals)[0].versions.length,3);
const collected=api.collectImageVersions(originals,'a');
assert.equal(collected.length,2);assert.equal(originals.length,4);
assert(api.containsImageResult(collected[0],'b'));
assert(!api.containsImageResult(collected[0],'independent'));
const chosen=api.selectImageVersion(JSON.parse(JSON.stringify(collected[0])),'c');
assert.equal(chosen.content,'/c');assert.equal(chosen.imageVersions[0].content,'/a');
assert(api.isDisplayedImageResult(chosen,'c'));
assert(!api.isDisplayedImageResult(chosen,'a'));
assert.equal(api.imageResultContent(chosen,'a'),'/a');
assert.equal(api.imageResultContent(chosen,'b'),'/b');
assert.equal(api.imageResultContent(chosen,'c'),'/c');
assert.equal(api.imageResultContent(chosen,'unknown'),undefined);
assert.equal(api.selectImageVersion(chosen,'a').content,'/a');
assert.equal(collected[0].content,'/a');
assert.equal(api.imageVersionGroups([image('a','b'),image('b','a')])[0].rootId,'a');
assert.equal(api.imageVersionGroups([image('b','missing'),image('c','b')])[0].rootId,'b');
const connected=api.collectImageVersions([...originals,{id:'line',type:'connector',connectorFrom:'b',connectorTo:'independent'},
  {id:'internal',type:'connector',connectorFrom:'a',connectorTo:'b'}],'a');
assert.equal(connected.find(item=>item.id==='line').connectorFrom,'a');
assert.equal(connected.find(item=>item.id==='line').connectorFromVersionId,'b');
assert(!connected.some(item=>item.id==='internal'));
assert.equal(connected[0].imageVersionInternalConnectors[0].id,'internal');
const direct=api.collectImageVersions([...originals,{id:'generator',type:'image-generator',referenceImageId:'b'}],'a');
const bound=direct.find(item=>item.id==='generator');
assert.equal(bound.referenceImageId,'a');assert.equal(bound.referenceImageVersionId,'b');
const selectedDirect=direct.map(item=>item.id==='a'?api.selectImageVersion(item,'c'):item);
assert.equal(api.resolveImageReference(selectedDirect,bound.referenceImageId,bound.referenceImageVersionId).content,'/b');
assert.equal(api.resolveImageReference(selectedDirect,'a','missing'),undefined);
const automatic=api.groupNewImageEdits([image('a')],[image('a'),image('b','a')]);
assert.equal(automatic.length,1);assert.equal(automatic[0].content,'/b');assert.equal(automatic[0].imageVersions[0].content,'/a');
const secondEdit=api.groupNewImageEdits(automatic,[...automatic,image('c','a')]);
assert.equal(secondEdit.length,1);assert.equal(secondEdit[0].content,'/c');assert.equal(secondEdit[0].imageVersions.length,3);
const inlineEdit=api.replaceImageWithVersion(image('inline'),{content:'/inline-edit-1'});
const inlineAgain=api.replaceImageWithVersion(inlineEdit,{content:'/inline-edit-2'});
assert.equal(inlineAgain.imageVersions.length,3);assert.equal(inlineAgain.imageVersions[0].content,'/inline');
assert.equal(api.selectImageVersion(inlineAgain,'inline').content,'/inline');
assert.throws(()=>api.selectImageVersion(chosen,'missing'),/不存在/);
console.log('PASS image ancestry, missing roots, cycles, non-destructive collection, persisted selection and connector protection.');
// Exercise the real asset persistence/signing traversal with HTTP mocked, including hidden versions.
const assetExports={};let uploads=0;
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/canvas-asset-upload.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  exports:assetExports,URL,window:{location:{origin:'https://canvas.test'}},
  fetch:async()=>({ok:true,blob:async()=>new Blob(['image'],{type:'image/png'})}),
  require:name=>{assert.equal(name,'@/lib/authed-fetch');return {authedFetch:async(url,options)=>{
    if(url==='/api/canvas-assets'){uploads++;return {ok:true,json:async()=>({url:`/media/canvas/image-${uploads}`})};}
    assert.equal(url,'/api/canvas-assets/sign');
    const {urls}=JSON.parse(options.body);
    return {ok:true,json:async()=>({signed:Object.fromEntries(urls.map(value=>[value,`${value}?fresh=1`]))})};
  }};},
});
const inline=api.collectImageVersions([{...image('a'),content:'data:image/png;base64,YQ=='},{...image('b','a'),content:'data:image/png;base64,Yg=='}],'a');
const saved=await assetExports.persistCanvasElementAssets(inline);
assert.equal(uploads,2); // Current content and stored original share one upload.
assert.equal(inline[0].content,'data:image/png;base64,YQ==');
const reopened=await assetExports.refreshCanvasAssetUrls(JSON.parse(JSON.stringify(saved)));
assert.equal(api.selectImageVersion(reopened[0],'a').content,'/media/canvas/image-1?fresh=1');
assert.equal(api.selectImageVersion(reopened[0],'b').content,'/media/canvas/image-2?fresh=1');
console.log('PASS hidden versions persisted, upload deduplicated, reopened URLs refreshed; HTTP mocked.');
