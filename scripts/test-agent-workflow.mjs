import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source = ts.transpileModule(fs.readFileSync('src/lib/agent/workflow.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const w = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const scope = { owner: 'test-owner', projectId: 'test-project' };
const definitions = [
  { id: 'analysis', kind: 'analyze', title: '分析参考图', input: '分析产品', dependencies: [] },
  { id: 'prompt', kind: 'prompt', title: '整理提示词', input: '三个方向', dependencies: [{ stepId: 'analysis', kind: 'text' }] },
  { id: 'images', kind: 'generate', title: '生成方案', input: '生成三个方案', dependencies: [{ stepId: 'prompt', kind: 'text' }] },
  { id: 'edit', kind: 'edit', title: '修改选中结果', input: '背景调浅', dependencies: [{ stepId: 'images', kind: 'image', selected: true }] },
];
const original = w.createWorkflow(scope, 'run-1', definitions);
let textFailure=w.claimWorkflowStep(original,scope,'analysis');
textFailure=w.settleWorkflowStep(textFailure,scope,'analysis',1,{status:'failed',error:'not submitted'});
const retriedText=w.retryWorkflowStep(textFailure,scope,'analysis');
assert.notEqual(retriedText.steps[0].requestId,textFailure.steps[0].requestId);
assert.equal(retriedText.steps[1].requestId,textFailure.steps[1].requestId);
let plan = original;
for (const id of ['analysis', 'prompt']) {
  assert.equal(w.nextWorkflowStep(plan, scope).id, id);
  plan = w.claimWorkflowStep(plan, scope, id);
  assert.equal(w.nextWorkflowStep(plan, scope), null);
  plan = w.settleWorkflowStep(plan, scope, id, 1, { status: 'completed', output: [{ kind: 'text', id: `${id}-result`, text: 'test result' }] });
}
plan = w.claimWorkflowStep(plan, scope, 'images');
plan = w.controlWorkflow(plan, scope, 'pause');
plan = w.recoverWorkflow(JSON.parse(JSON.stringify(plan)), scope);
assert.equal(plan.steps[2].status, 'unknown');
assert.throws(() => w.retryWorkflowStep(plan, scope, 'images'), /未知/);
assert.equal(w.nextWorkflowStep(w.controlWorkflow(plan, scope, 'resume'), scope), null);
assert.throws(() => w.settleWorkflowStep(plan, scope, 'images', 1, { status: 'completed', output: [] }), /缺少/);
const images = [1, 2, 3].map((ordinal) => ({ id: `image-${ordinal}`, kind: 'image', ordinal, url: `/test/${ordinal}.png` }));
plan = w.settleWorkflowStep(plan, scope, 'images', 1, { status: 'completed', output: images });
assert.equal(plan.status, 'paused');
plan = w.controlWorkflow(plan, scope, 'resume');
assert.equal(w.nextWorkflowStep(plan, scope), null); // User must select a result.
assert.equal(w.workflowSourceId(plan,'edit','original-selection'),undefined);
assert.throws(() => w.selectWorkflowArtifact(plan, scope, 'images', 'deleted'), /不存在/);
plan = w.selectWorkflowArtifact(plan, scope, 'images', 'image-2');
assert.deepEqual(w.workflowInputs(plan, 'edit'), [images[1]]);
assert.equal(w.workflowSourceId(plan,'edit','original-selection'),'image-2');
assert.equal(w.workflowSourceId(plan,'images','original-selection'),undefined);
plan = w.claimWorkflowStep(plan, scope, 'edit');
const requestId = plan.steps[3].requestId;
assert.throws(() => w.selectWorkflowArtifact(plan, scope, 'images', 'image-3'), /已提交/);
plan = w.settleWorkflowStep(plan, scope, 'edit', 1, { status: 'failed', error: 'confirmed upstream failure' });
plan = w.retryWorkflowStep(plan, scope, 'edit');
assert.equal(plan.steps[3].requestId, requestId);
assert.equal(plan.steps[2].status, 'completed');
plan = w.claimWorkflowStep(plan, scope, 'edit');
assert.throws(() => w.settleWorkflowStep(plan, scope, 'edit', 1, { status: 'unknown', error: 'late response' }), /过期/);
plan = w.settleWorkflowStep(plan, scope, 'edit', 2, { status: 'completed', output: [{ ...images[1], id: 'edited-version' }] });
assert.equal(plan.status, 'completed');
assert.deepEqual(plan.steps[2].output, images); // Original images remain intact.
assert.equal(original.steps.every((s) => s.status === 'pending'), true); // Immutable transitions.
assert.throws(() => w.retryWorkflowStep(plan, scope, 'images'), /结束/);
assert.throws(() => w.nextWorkflowStep(plan, { ...scope, projectId: 'other' }), /账号或项目/);
assert.throws(() => w.createWorkflow(scope, 'bad', [{ ...definitions[0], dependencies: [{ stepId: 'analysis', kind: 'text' }] }]), /依赖/);

let cancelled = w.claimWorkflowStep(original, scope, 'analysis');
cancelled = w.controlWorkflow(cancelled, scope, 'cancel');
cancelled = w.settleWorkflowStep(cancelled, scope, 'analysis', 1, { status: 'completed', output: [{ kind: 'text', id: 'late', text: 'already submitted result' }] });
assert.equal(cancelled.status, 'cancelled');
assert.equal(w.nextWorkflowStep(cancelled, scope), null);
assert.equal(cancelled.steps.slice(1).every((s) => s.status === 'cancelled'), true);
console.log('PASS workflow dependency sequence, selection, pause/recovery, unknown query-only, failed-only retry, immutable results, cancellation and scope guards. No AI calls.');

const controlsSource = ts.transpileModule(fs.readFileSync('src/lib/agent/context-controls.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const controls = await import(`data:text/javascript;base64,${Buffer.from(controlsSource).toString('base64')}`);
const refs = [1, 2, 3].map(n => ({id: `image-${n}`, url: `/images/${n}`, ordinal: n, label: `图${n}`, source: 'result'}));
const context = {page: 'canvas', projectId: 'test-project', selectedElementId: 'image-1', selectedImage: '/images/1',
  selectedObject: {label: 'product'}, referenceId: 'image-1', assetIds: ['image-1', 'image-2'], imageReferences: refs,
  selectedElements: [{id: 'text-1', type: 'text', label: 'private draft'}, {id: 'image-1', type: 'image', label: 'image'}]};
const filtered = controls.excludeAgentReferences(context, ['image-1', 'text-1']);
assert.deepEqual(filtered.imageReferences.map(ref => ref.ordinal), [2, 3]);
assert.equal(filtered.selectedImage, null);
assert.equal(filtered.selectedObject, null);
assert.equal(filtered.referenceId, undefined);
assert.deepEqual(filtered.selectedElements, []);
assert.deepEqual(filtered.assetIds, ['image-2']);
assert.equal(context.imageReferences.length, 3);
const turns = Array.from({length: 12}, (_, n) => ({role: n % 2 ? 'assistant' : 'user', content: `turn ${n} ` + 'long context '.repeat(100)}));
const compact = controls.compactAgentHistory(turns);
assert.ok(compact.summary.length <= 700);
assert.deepEqual(compact.recent, turns.slice(-6));
const history = controls.historyWithSummary(compact.recent, compact.summary);
assert.equal(history.length, 7);
assert.equal(history[0].role, 'user');
assert.match(history[0].content, /旧对话摘录/);
assert.deepEqual(controls.historyWithSummary(turns, ''), turns.slice(-8));
console.log('PASS removed references cannot leak through selectedImage, ordinals preserved, local compression stays bounded and retains recent turns.');
