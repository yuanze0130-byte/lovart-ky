import { useEffect, useRef, useState } from 'react';
import { authedFetch } from '@/lib/authed-fetch';
import { isLayerDecompositionQuote, LayerCanvasSubmissionError, type DecomposeImageLayersOptions, type LayerDecompositionQuote } from '@/lib/image-layer-task';

type Props = {
  projectId?: string | null; nodeId: string; imageReady: boolean;
  imageRuns?: {ready:boolean;busyNodeIds:string[];runStates:Record<string,string>};
  onSubmit: (options:DecomposeImageLayersOptions)=>Promise<string>;
};

export default function ImageAutoLayerPanel({projectId,nodeId,imageReady,imageRuns,onSubmit}:Props) {
  const [size,setSize]=useState<'1k'|'2k'>('1k');
  const [prompt,setPrompt]=useState('将原图拆成独立可编辑的图层，保留完整背景并补全被遮挡的内容。');
  const [refresh,setRefresh]=useState(0);
  const [confirmed,setConfirmed]=useState(false);
  const [requestId,setRequestId]=useState<string>();
  const [error,setError]=useState('');
  const [quotes,setQuotes]=useState<{key:string;quote?:LayerDecompositionQuote;message:string}>({key:'',message:''});
  const sending=useRef(false),alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const key=`${projectId??''}:${size}:${refresh}`;
  const quote=quotes.key===key?quotes.quote:undefined;
  const status=requestId?imageRuns?.runStates[requestId]:undefined;
  const pending=Boolean(requestId && status!=='failed' && status!=='succeeded');
  const busy=Boolean(imageRuns?.busyNodeIds.includes(nodeId));
  useEffect(()=>{
    if(!projectId)return;
    const controller=new AbortController();
    void (async()=>{
      try {
        const response=await authedFetch(`/api/image-layer-decomposition?size=${size}`,{signal:controller.signal});
        const result:unknown=await response.json();
        if(controller.signal.aborted)return;
        setQuotes(response.ok && isLayerDecompositionQuote(result) && result.size===size
          ? {key,quote:result,message:''} : {key,message:'自动分层通道或价格尚未核验通过，可继续手动分层。'});
      } catch {if(!controller.signal.aborted)setQuotes({key,message:'暂时无法读取分层报价，请刷新重试。'});}
    })();
    return()=>controller.abort();
  },[projectId,size,key]);
  async function submit() {
    if(!quote || !confirmed || !imageReady || !imageRuns?.ready || busy || pending || sending.current || !prompt.trim())return;
    sending.current=true;
    const id=crypto.randomUUID();setRequestId(id);setError('');setConfirmed(false);
    try {await onSubmit({requestId:id,size,prompt,quote});}
    catch(reason) {
      if(!alive.current)return;
      if(!(reason instanceof LayerCanvasSubmissionError) || !reason.requestPending)setRequestId(undefined);
      setError(reason instanceof Error?reason.message:'分层提交结果待核对，请查看任务状态。');
      setConfirmed(false);
    } finally {sending.current=false;}
  }
  return <fieldset className="space-y-2 rounded-lg border border-white/15 p-3" aria-label="AI 自动分层">
    <legend className="px-1 text-sm font-medium">AI 自动分层</legend>
    <p className="text-xs text-slate-300">从原始图片生成独立图层和完整预览，结果放在原图旁边；当前手动编辑不被替换。</p>
    <label className="flex items-center gap-2 text-sm">分辨率
      <select aria-label="自动分层分辨率" className="rounded border border-white/20 bg-slate-900 px-2 py-1" value={size} disabled={pending||busy} onChange={event=>{setSize(event.target.value as '1k'|'2k');setConfirmed(false);}}>
        <option value="1k">1K</option><option value="2k">2K</option>
      </select>
    </label>
    <label className="block text-xs text-slate-300">分层要求
      <textarea aria-label="自动分层要求" className="mt-1 block w-full rounded border border-white/20 bg-slate-900 p-2 text-sm text-white" rows={2} maxLength={8000} value={prompt} disabled={pending||busy} onChange={event=>setPrompt(event.target.value)} />
    </label>
    {!projectId ? <p className="text-xs text-slate-300">保存项目后可查看自动分层报价。</p> : quote ? <>
      <p className="text-xs text-slate-300">每张输出图层 {quote.unitCredits} 积分，预计 {quote.minCredits}～{quote.quotedCredits} 积分。先按最多 {quote.maxOutputs} 张（含底图）预留 {quote.quotedCredits} 积分，完成后按实际张数结算，差额退回。</p>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={pending||busy} onChange={event=>setConfirmed(event.target.checked)} />我已确认最多预留 {quote.quotedCredits} 积分</label>
    </> : <p role="status" className="text-xs text-slate-300">{quotes.key===key?quotes.message:'正在读取自动分层报价…'}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm disabled:opacity-40" disabled={!quote||!confirmed||!imageReady||!imageRuns?.ready||busy||pending||!prompt.trim()} onClick={()=>void submit()}>
        {pending?'分层任务处理中或待核对…':quote?`开始自动分层 · 最多 ${quote.quotedCredits} 积分`:'自动分层暂不可用'}
      </button>
      <button type="button" className="rounded-lg border border-white/20 px-3 py-1.5 text-sm disabled:opacity-40" disabled={!projectId||pending||busy} onClick={()=>{setConfirmed(false);setRefresh(value=>value+1);}}>刷新分层报价</button>
    </div>
    {pending && <p role="status" className="text-xs text-slate-300">{status==='outcome_unknown'?'正在核对原分层任务，请勿重复提交。':'等待分层结果。可关闭编辑器，刷新后会继续恢复原任务。'}</p>}
    {status==='succeeded' && <p role="status" className="text-xs text-slate-300">分层任务已完成，结果将恢复到画布；打开结果图片的图层编辑可继续修改。</p>}
    {status==='failed' && <p role="alert" className="text-xs text-red-300">分层任务失败，请查看任务状态及积分记录。</p>}
    {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
  </fieldset>;
}
