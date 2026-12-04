import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
import { indexedDB } from '../../.analysis/canvas-regression/node_modules/fake-indexeddb/build/esm/index.js';
const modules = new Map();
function load(file) {
  file = path.resolve(file);
  if (modules.has(file)) return modules.get(file);
  const exports = {}; modules.set(file, exports);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, indexedDB, crypto: webcrypto, structuredClone, Date, console,
    require: name => load(path.resolve(path.dirname(file), name) + '.ts'),
  }, { filename: file });
  return exports;
}
const w = load('src/lib/agent/workflow.ts');
const { workflowStore } = load('src/lib/agent/workflow-store.ts');
const { advanceWorkflow, reconcileWorkflow } = load('src/lib/agent/workflow-runner.ts');
const def = [{id: 'first', kind: 'analyze', title: '分析', input: '参考图', dependencies: []},
  {id: 'second', kind: 'prompt', title: '提示词', input: '整理', dependencies: [{stepId: 'first', kind: 'text'}]}];
async function seed(projectId) {
  const scope = {owner: 'owner', projectId};
  const record = {workflow: w.createWorkflow(scope, webcrypto.randomUUID(), def), context: {page: 'canvas', projectId}, updatedAt: Date.now()};
  await workflowStore(scope, {kind: 'create', record});
  return {scope, record};
}
const {scope, record} = await seed('race');
assert.equal(await workflowStore({...scope, owner: 'other'}), null);
await assert.rejects(workflowStore(scope, {kind: 'create', record}), /先完成/);
const claimed = w.claimWorkflowStep(record.workflow, scope, 'first');
const claims = await Promise.allSettled([1,2].map(() => workflowStore(scope, {kind: 'update', workflowId: record.workflow.id, expectedRevision: 0, next: claimed})));
assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1);
assert.equal((await workflowStore(scope)).workflow.steps[0].status, 'running');
await assert.rejects(workflowStore(scope, {kind: 'update', workflowId: record.workflow.id, expectedRevision: 1, next: {...claimed, revision: 2, owner: 'other'}}), /无效/);

const gate = () => { let resolve; const promise = new Promise(r => {resolve = r;}); return {promise, resolve}; };
const race = await seed('runner-race');
const bothApproved = gate(), releaseApproval = gate();
let approvals = 0, submissions = 0;
const adapter = {
  approve: async () => { if (++approvals === 2) bothApproved.resolve(); await releaseApproval.promise; return {}; },
  execute: async ({record: persisted}) => {
    assert.equal((await workflowStore(race.scope)).workflow.steps[0].status, 'running');
    assert.equal(persisted.workflow.steps[0].status, 'running');
    submissions++; return {status: 'completed', output: [{id: 'text', kind: 'text', text: 'done'}]};
  },
  reconcile: async () => { throw new Error('Unexpected reconciliation'); },
};
const operations = [advanceWorkflow(race.scope, adapter), advanceWorkflow(race.scope, adapter)];
await bothApproved.promise; releaseApproval.resolve();
const results = await Promise.allSettled(operations);
assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
assert.equal(submissions, 1);

const cancelled = await seed('cancel-during-approval');
const approvalStarted = gate(), approvalReleased = gate();
const cancelledOp = advanceWorkflow(cancelled.scope, {...adapter,
  approve: async () => { approvalStarted.resolve(); await approvalReleased.promise; return {}; },
  execute: async () => { throw new Error('Must not submit after cancel'); },
});
await approvalStarted.promise;
await workflowStore(cancelled.scope, {kind: 'update', workflowId: cancelled.record.workflow.id, expectedRevision: 0,
  next: w.controlWorkflow(cancelled.record.workflow, cancelled.scope, 'cancel')});
approvalReleased.resolve();
await assert.rejects(cancelledOp, /其他页面更新/);

const interrupted = await seed('interrupted');
let attempts = 0, queries = 0;
const interruptedAdapter = {approve: async () => ({}), execute: async () => { attempts++; throw new Error('Connection lost'); },
  reconcile: async ({step}) => { queries++; assert.equal(step.requestId, interrupted.record.workflow.steps[0].requestId);
    return {status: 'completed', output: [{id: 'recovered', kind: 'text', text: 'previous result'}]}; },
};
await advanceWorkflow(interrupted.scope, interruptedAdapter);
assert.equal((await workflowStore(interrupted.scope)).workflow.steps[0].status, 'unknown');
await advanceWorkflow(interrupted.scope, interruptedAdapter);
assert.equal(attempts, 1);
await reconcileWorkflow(interrupted.scope, interruptedAdapter);
assert.equal(attempts, 1); assert.equal(queries, 1);
assert.equal((await workflowStore(interrupted.scope)).workflow.steps[0].status, 'completed');
console.log('PASS persisted before execute, atomic two-tab claim, cancelled approval cannot submit, unknown query-only recovery, account isolation. Mock adapters only.');
