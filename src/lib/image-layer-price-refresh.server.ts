import { execFile } from 'node:child_process';
import path from 'node:path';

const STATE=Symbol.for('doodleverse.layerPriceRefresh');
type RefreshState={pending?:Promise<void>;retryAfter:number};
type RefreshGlobal=typeof globalThis & {[STATE]?:RefreshState};

// Single-flight per server process; all callers share the same read-only audit.
// A failed audit clears ready evidence on disk and backs off instead of spawning
// an expensive child for every repeated quote click.
export function refreshLayerPriceEvidence() {
  const holder=globalThis as RefreshGlobal;
  const state=holder[STATE]??(holder[STATE]={retryAfter:0});
  if(state.pending)return state.pending;
  if(Date.now()<state.retryAfter)return Promise.reject(new Error('分层价格核验暂不可用，请稍后再试'));
  state.pending=new Promise<void>((resolve,reject)=>{
    execFile(process.execPath,[path.join(process.cwd(),'scripts','audit-layer-pricing.mjs')],{
      cwd:process.cwd(),timeout:30_000,maxBuffer:128*1024,windowsHide:true,
    },error=>error?reject(new Error('分层价格核验未通过')):resolve());
  }).then(()=>{state.retryAfter=0;},error=>{state.retryAfter=Date.now()+60_000;throw error;})
    .finally(()=>{state.pending=undefined;});
  return state.pending;
}
