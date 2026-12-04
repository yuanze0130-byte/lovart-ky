import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source = ts.transpileModule(fs.readFileSync('src/lib/agent/durable-step.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const {runDurableStep} = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const rows = new Map();
const repo = {
  insert: async row => { if (rows.has(row.request_id)) return false; rows.set(row.request_id, structuredClone(row)); return true; },
  read: async (id, user, project) => { const r = rows.get(id); return r?.user_id === user && r?.project_id === project ? structuredClone(r) : null; },
  finish: async row => { rows.set(row.request_id, structuredClone(row)); },
};
const identity = {request_id: 'one', user_id: 'owner', project_id: 'project', digest: 'd'.repeat(64)};
let calls = 0;
const execute = async () => { calls++; return {chat: {reply: 'result'}, billing: {chargedCredits: 1}}; };
const result = await runDurableStep(repo, identity, execute);
assert.deepEqual(await runDurableStep(repo, identity, execute), result);
assert.equal(calls, 1);
await assert.rejects(runDurableStep(repo, {...identity, digest: 'different'}, execute), /输入已变化/);
await assert.rejects(runDurableStep(repo, {...identity, user_id: 'other'}, execute), /任务编号/);
await assert.rejects(runDurableStep(repo, {...identity, project_id: 'other'}, execute), /任务编号/);
const concurrent = await Promise.allSettled([1,2].map(() => runDurableStep(repo, {...identity, request_id: 'race'}, execute)));
assert.equal(calls, 2);
assert.ok(concurrent.some(x => x.status === 'fulfilled'));
await assert.rejects(runDurableStep(repo, {...identity, request_id: 'lost'}, async () => { calls++; throw new Error('connection lost'); }), /connection lost/);
assert.equal(rows.get('lost').status, 'unknown');
await assert.rejects(runDurableStep(repo, {...identity, request_id: 'lost'}, execute), /未重新提交/);
assert.equal(calls, 3);
const brokenSave = {...repo, finish: async () => {throw new Error('disk');}};
await assert.rejects(runDurableStep(brokenSave, {...identity, request_id: 'save-failed'}, execute), /暂未保存/);
await assert.rejects(runDurableStep(repo, {...identity, request_id: 'save-failed'}, execute), /未重新提交/);
assert.equal(calls, 4);
await assert.rejects(runDurableStep(repo,{...identity,request_id:'not-submitted'},async()=>{throw new Error('insufficient');},error=>error.message==='insufficient'),/insufficient/);
assert.equal(rows.get('not-submitted').status,'failed');
await assert.rejects(runDurableStep(repo,{...identity,request_id:'not-submitted'},execute),/未重新提交/);
assert.equal(calls,4);
console.log('PASS durable text result replay, concurrent claims, digest and ownership conflicts, unknown provider outcome, save failure never resubmits. Mock billing only.');
