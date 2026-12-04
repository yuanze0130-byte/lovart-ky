import assert from 'node:assert/strict';
import { auditChatPricing } from './audit-canvas-chat-pricing.mjs';

const entry = {
  model: 'deepseek-v4-flash', billingMode: 'ratio', maxInputMultiplier: 1,
  completionRatio: 2, groupPrices: { '国产特价': { type: 0, price: 0.5, completion_ratio: 2 } },
};
const snapshot = { groups: { '国产特价': 0.7 }, models: [entry] };
const valid = auditChatPricing(snapshot);
assert.equal(valid.blocked.length, 0);
assert.ok(Math.abs(valid.rows[0].inputRmbPerMillion - 0.84) < 1e-10);
assert.ok(Math.abs(valid.rows[0].outputRmbPerMillion - 1.68) < 1e-10);
assert.equal(valid.rows[0].planning128kInput4096Output.proposedCredits, 2);
const cacheWrite = auditChatPricing({ ...snapshot, models: [{ ...entry, maxInputMultiplier: 2 }] });
assert.equal(cacheWrite.rows[0].planning128kInput4096Output.proposedCredits, 3);
assert.ok(cacheWrite.rows[0].planning128kInput4096Output.estimatedCostMicros
  > valid.rows[0].planning128kInput4096Output.estimatedCostMicros);
for (const override of [{ billingMode: 'tiered_expr' }, { billingMode: undefined },
  { completionRatio: 3 }, { maxInputMultiplier: undefined },
  { groupPrices: { '国产特价': { type: 1, price: 0.5 } } }]) {
  const result = auditChatPricing({ ...snapshot, models: [{ ...entry, ...override }] });
  assert.equal(result.rows.length, 0);
  assert.equal(result.blocked.length, 1);
}
assert.equal(auditChatPricing({ ...snapshot, groups: {} }).blocked.length, 1);
console.log('Chat pricing conversion and fail-closed metadata checks passed');
