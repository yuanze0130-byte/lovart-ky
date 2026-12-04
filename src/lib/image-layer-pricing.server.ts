import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { quoteLayerDecomposition, type LayerPriceEvidence } from '@/lib/image-layer-pricing';
import { assertLayerProviderReady } from '@/lib/image-layer-provider.server';
import { refreshLayerPriceEvidence } from '@/lib/image-layer-price-refresh.server';

// This switch is enabled only after gateway protocol/billing and database
// migration acceptance. A valid catalog alone must not open a paid entry point.
export async function getLayerDecompositionQuote(size: '1k' | '2k') {
  if (process.env.CANVAS_LAYER_DECOMPOSITION_ENABLED !== 'true') throw new Error('自动分层通道正在完成核验，暂不可生成');
  assertLayerProviderReady();
  try { return await readLayerQuote(size); }
  catch (error) {
    try { await refreshLayerPriceEvidence(); } catch { throw error; }
    return readLayerQuote(size);
  }
}

async function readLayerQuote(size: '1k' | '2k') {
  const file = path.join(process.cwd(),'.local-data','layer-decomposition-price-report.json');
  const info = await stat(file);
  if (!info.isFile() || info.size > 64*1024) throw new Error('分层报价报告无效');
  const report: unknown = JSON.parse(await readFile(file,'utf8'));
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('分层报价报告无效');
  const record = report as Record<string, unknown>;
  if (!Array.isArray(record.failures) || record.failures.length || !Array.isArray(record.evidence)
    || record.evidence.length !== 2) throw new Error('分层价格尚未核验通过');
  const matches = record.evidence.filter(item=>item && typeof item === 'object' && !Array.isArray(item) && item.size === size);
  if (matches.length !== 1) throw new Error('分层规格报价缺失或重复');
  return quoteLayerDecomposition(matches[0] as LayerPriceEvidence);
}
