import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractLayerPriceEvidence } from './comfly-layer-price-evidence.mjs';
import { hashComflyCatalog } from './comfly-pricing-state.mjs';

const directory = path.join(process.cwd(),'.local-data');
const target = path.join(directory,'layer-decomposition-price-report.json');
const report = { checkedAt: new Date().toISOString(), baseline: null, evidence: [], failures: [] };
try {
  try { report.baseline = JSON.parse(await fs.readFile(target,'utf8')).baseline ?? null; }
  catch (error) { if (error?.code !== 'ENOENT') throw Error('Previous layer audit is unreadable'); }
  const supplied = process.argv.filter(arg=>arg.startsWith('--snapshot-dir='));
  if (process.argv.slice(2).length !== supplied.length || supplied.length > 1) throw Error('Use --snapshot-dir=PATH or no arguments');
  let catalog,details,gateway;
  if (supplied.length) {
    const folder = path.resolve(supplied[0].slice('--snapshot-dir='.length));
    [catalog,details,gateway] = await Promise.all(['comfly-pricing.json','comfly-pricing-detail.json','gateway-layer-price.json']
      .map(async name=>JSON.parse(await fs.readFile(path.join(folder,name),'utf8'))));
  } else {
    const fetchJson = async url => {
      const response = await fetch(url,{headers:{accept:'application/json'},signal:AbortSignal.timeout(15_000)});
      if (!response.ok) throw Error(`Layer pricing source HTTP ${response.status}`);
      return response.json();
    };
    [catalog,details] = await Promise.all([
      fetchJson('https://ai.comfly.org/api/pricing'),
      fetchJson('https://ai.comfly.org/api/models/price?version='),
    ]);
    // Reuse the existing read-only gateway price query. Output includes only
    // this model's public price; no channel configuration or keys are read.
    const script = `import json,runpy,functools\nm=runpy.run_path('scripts/audit-gateway-image-pricing.py')\nm['subprocess'].run=functools.partial(m['subprocess'].run,timeout=8)\no=m['gateway_options']()\nprint(json.dumps({'groupRatio':o['GroupRatio'].get('default'),'modelPrice':o['GroupModelPrice'].get('seedream-v5-flash/layer-decomposition',{}).get('default')}))`;
    gateway = JSON.parse(execFileSync('python3',['-c',script],{encoding:'utf8',timeout:15_000,maxBuffer:64*1024}));
    report.checkedAt = new Date().toISOString();
    catalog.fetchedAt = report.checkedAt;
  }
  const evidence = extractLayerPriceEvidence(catalog,details,gateway,report.checkedAt);
  const fingerprint = hashComflyCatalog([
    ...(catalog.records ?? catalog.data),
    ...details.data.models.map(model=>({...model,model_name:`detail:${model.key}`})),
  ],catalog.group_ratio);
  if (report.baseline?.version === evidence[0].catalogVersion && report.baseline.hash !== fingerprint) throw Error('Layer catalog content changed without a version change');
  report.evidence = evidence;
  report.baseline = {version:evidence[0].catalogVersion,hash:fingerprint};
} catch (error) {
  // Never include subprocess stdout/stderr, which may contain infrastructure
  // details. A failed audit overwrites any previous ready evidence atomically.
  report.failures.push(error?.code || (error instanceof Error ? error.message.split('\n')[0] : 'Layer price audit failed'));
  process.exitCode = 2;
}
await fs.mkdir(directory,{recursive:true});
const temporary = `${target}.${process.pid}.tmp`;
await fs.writeFile(temporary,JSON.stringify(report,null,2)+'\n');
await fs.rename(temporary,target);
console.log(JSON.stringify(report,null,2));
