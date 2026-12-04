import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
const exports={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/canvas-package.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,crypto:webcrypto,fetch,AbortSignal,btoa,atob,Uint8Array});
const source='data:image/png;base64,aW1hZ2UtZml4dHVyZQ==';
for(const count of [100,300,500]) {
  const nodes=Array.from({length:count},(_,i)=>({id:`n${i}`,type:'image',x:i*20,y:0,content:source}));
  const edges=nodes.slice(1).map((n,i)=>({id:`e${i}`,type:'connector',x:0,y:0,connectorFrom:nodes[i].id,connectorTo:n.id}));
  const pack=await exports.createCanvasPackage({title:'fixture',elements:[...nodes,...edges],viewport:{x:20,y:40,scale:0.5}});
  assert.equal(pack.assets.length,1);
  const restored=await exports.readCanvasPackage(JSON.parse(JSON.stringify(pack)));
  assert.equal(restored.elements.length,count*2-1);assert.equal(restored.assetCount,1);
  assert.equal(restored.elements.filter(e=>e.content===source).length,count);
  assert.deepEqual(JSON.parse(JSON.stringify(restored.elements)),[...nodes,...edges]);
  const tampered=structuredClone(pack);tampered.assets[0].data='data:image/png;base64,dGFtcGVyZWQ=';
  await assert.rejects(exports.readCanvasPackage(tampered),/校验失败/);
  await assert.rejects(exports.readCanvasPackage({...pack,assets:[]}),/缺失素材/);
}
await assert.rejects(exports.readCanvasPackage({format:'doodleverse-package',version:1,title:'bad',assets:[],elements:[{id:'n',type:'image',x:0,y:0,content:'https://example.invalid/image.png'}]}),/未嵌入/);
console.log('Native packages: 100/300/500 node round-trips preserve nodes, edges and embedded assets; dedup, missing asset and tamper checks passed.');
