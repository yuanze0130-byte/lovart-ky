import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Accept only the sanitized metadata produced by read-mainstream-chat-prices.py.
// This is a planning audit: it neither changes configuration nor calls a model.
export function auditChatPricing(snapshot) {
  const rows = [];
  const blocked = [];
  for (const model of snapshot.models ?? []) {
    const group = model.model.startsWith('claude-') ? 'default' : '国产特价';
    const price = model.groupPrices?.[group];
    const groupRatio = snapshot.groups?.[group];
    // Actual gateway settlement uses CompletionRatio, not the similarly named
    // field inside GroupModelPrice. Reject conflicts instead of guessing.
    const completionRatio = model.completionRatio;
    if (price?.type !== 0 || model.billingMode !== 'ratio'
      || ![price?.price, groupRatio, completionRatio, model.maxInputMultiplier].every((n) => Number.isFinite(n) && n > 0)
      || (price.completion_ratio !== undefined && price.completion_ratio !== completionRatio)) {
      blocked.push({ model: model.model, reason: 'Missing, conflicting or unsupported billing metadata' });
      continue;
    }
    const units = (input, output, inputMultiplier = 1) =>
      (input * inputMultiplier + output * completionRatio) * price.price * groupRatio / 500_000;
    const planningCost = units(128_000, 4096, Math.max(1, model.maxInputMultiplier));
    rows.push({
      model: model.model, group, maxInputMultiplier: model.maxInputMultiplier,
      inputRmbPerMillion: units(1_000_000, 0) * 1.2,
      outputRmbPerMillion: units(0, 1_000_000) * 1.2,
      example1000Input1000OutputRmb: units(1000, 1000) * 1.2,
      planning128kInput4096Output: {
        comflyUnits: planningCost, rmb: planningCost * 1.2,
        proposedCredits: Math.ceil(planningCost * 15 * 1.05),
        estimatedCostMicros: Math.ceil(planningCost * 100_000),
      },
    });
  }
  return {
    checkedAt: new Date().toISOString(), rows, blocked,
    assumptions: {
      quotaPerUnit: 500_000, rmbPerComflyUnit: 1.2,
      creditsPerComflyUnit: 15, markup: 0.05,
      inputTokens: 128_000, outputTokens: 4096,
      note: 'Planning scenario, not an enforced tokenizer bound or enabled price. Excludes paid tools, images, audio and channel surcharges. Verify live routing, billing mode and actual usage before enabling.',
    },
    productionChanged: false, paidCalls: 0,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) throw new Error('Provide a sanitized pricing snapshot JSON path');
  const report = auditChatPricing(JSON.parse(await readFile(file, 'utf8')));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.blocked.length) process.exitCode = 1;
}
