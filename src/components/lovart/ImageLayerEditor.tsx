import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { splitSolidBackground, splitCutoutAlpha } from '@/lib/image-layer-mask';
import { authedFetch } from '@/lib/authed-fetch';
import { importRemoteCanvasAsset } from '@/lib/canvas-asset-upload';
import type { ImageCutoutQuote } from '@/lib/image-cutout';
import { isImageLayerBounds, type ImageLayerBounds } from '@/lib/image-layer-geometry';
import ImageAutoLayerPanel from './ImageAutoLayerPanel';
import type { DecomposeImageLayersOptions } from '@/lib/image-layer-task';

type Point = { x: number; y: number };
type Stroke = { points: Point[]; width: number; erase: boolean };
type Layer = {
    id: string; name: string; outline: Point[]; strokes: Stroke[];
    x: number; y: number; opacity: number; visible: boolean;
    maskUrl?: string; fillColor?: string; backgroundUrl?: string;
    bounds?: ImageLayerBounds;
};
export type ImageLayerProject = { version: 1; layers: Layer[] };
type Props = {
    src: string;
    project?: ImageLayerProject;
    cutoutMode?: boolean;
    cutoutSource?: { projectId?: string | null; nodeId: string; versionId: string };
    cutoutResult?: { id: string; content?: string };
    backgroundResult?: { id: string; content?: string };
    imageRuns?: { ready: boolean; busyNodeIds: string[]; runStates: Record<string, string> };
    onDirtyChange: (dirty: boolean) => void;
    onSave: (project: ImageLayerProject) => void;
    onBackgroundFill?: (mask: string) => void;
    onDecomposeImageLayers?: (options: DecomposeImageLayersOptions) => Promise<string>;
    onExport: (png: string, width: number, height: number, name: string) => void;
};

function paintLayer(canvas: HTMLCanvasElement, image: HTMLImageElement, layer: Layer, resources: Map<string, HTMLImageElement>, maskOnly = false) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建图层画布');
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    if (layer.bounds !== undefined && !isImageLayerBounds(layer.bounds)) return;
    const bounds = layer.bounds ?? { x: 0, y: 0, width: 1, height: 1 };
    const left = bounds.x * width, top = bounds.y * height;
    const layerWidth = bounds.width * width, layerHeight = bounds.height * height;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#fff';
    const background = layer.backgroundUrl ? resources.get(layer.backgroundUrl) : undefined;
    if (layer.backgroundUrl && !background) return;
    if (layer.maskUrl) {
        const mask = resources.get(layer.maskUrl);
        if (!mask) return;
        ctx.drawImage(mask, left, top, layerWidth, layerHeight);
    } else if (layer.fillColor || background) {
        ctx.fillRect(left, top, layerWidth, layerHeight);
    } else {
        ctx.beginPath();
        for (const [index, point] of layer.outline.entries()) {
            if (index === 0) ctx.moveTo(point.x * width, point.y * height);
            else ctx.lineTo(point.x * width, point.y * height);
        }
        ctx.closePath();
        ctx.fill();
    }
    for (const stroke of layer.strokes) {
        const first = stroke.points[0];
        if (!first) continue;
        ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
        ctx.lineWidth = stroke.width * Math.min(width, height);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#fff';
        if (stroke.points.length === 1) {
            ctx.beginPath();
            ctx.arc(first.x * width, first.y * height, ctx.lineWidth / 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.beginPath();
            ctx.moveTo(first.x * width, first.y * height);
            for (const point of stroke.points.slice(1)) ctx.lineTo(point.x * width, point.y * height);
            ctx.stroke();
        }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalCompositeOperation = 'source-in';
    if (maskOnly || layer.fillColor) {
        ctx.fillStyle = maskOnly ? '#fff' : layer.fillColor!;
        ctx.fillRect(0, 0, width, height);
    } else {
        if (background) ctx.drawImage(background, left, top, layerWidth, layerHeight);
        else ctx.drawImage(image, 0, 0, width, height);
    }
    ctx.globalCompositeOperation = 'source-over';
}

export default function ImageLayerEditor({ src, project, cutoutMode, cutoutSource, cutoutResult, backgroundResult, imageRuns, onDirtyChange, onSave, onExport, onBackgroundFill, onDecomposeImageLayers }: Props) {
    const [refreshQuote, setRefreshQuote] = useState(0);
    const [quote, setQuote] = useState<ImageCutoutQuote>();
    const [cutoutRequestId, setCutoutRequestId] = useState<string>();
    const submitting = useRef(false);
    const [splittingCutout, setSplittingCutout] = useState(false);
    const splitLifecycle = useRef(0);
    useEffect(() => () => { splitLifecycle.current++; }, []);
    const cutoutProjectId = cutoutSource?.projectId;
    const cutoutStatus = cutoutRequestId ? imageRuns?.runStates[cutoutRequestId] : undefined;
    const busy = Boolean(cutoutSource && imageRuns?.busyNodeIds.includes(cutoutSource.nodeId));
    const pendingCutout = Boolean(cutoutRequestId && cutoutStatus !== 'failed'
        && cutoutResult?.id !== cutoutRequestId && cutoutStatus !== 'succeeded');
    useEffect(() => {
        if (!cutoutProjectId) return;
        const controller = new AbortController();
        void authedFetch('/api/image-cutout', { signal: controller.signal })
            .then(async (response) => { if (response.ok && !controller.signal.aborted) setQuote(await response.json()); })
            .catch(() => undefined);
        return () => controller.abort();
    }, [cutoutProjectId, refreshQuote]);
    const [layers, setLayers] = useState<Layer[]>(project?.version === 1 ? project.layers : []);
    const latestLayers = useRef(layers);
    latestLayers.current = layers;
    const [activeId, setActiveId] = useState(layers[0]?.id);
    const [history, setHistory] = useState<Layer[][]>([]);
    const [redoHistory, setRedoHistory] = useState<Layer[][]>([]);
    const [outline, setOutline] = useState<Point[]>([]);
    const [mode, setMode] = useState<'outline' | 'add' | 'erase'>('outline');
    const [editingSource, setEditingSource] = useState(!layers.length);
    const [brush, setBrush] = useState(2);
    const [sourceAttempt, setSourceAttempt] = useState(0);
    const [sourceLoad, setSourceLoad] = useState<{ src: string; attempt: number; image?: HTMLImageElement }>();
    const currentLoad = sourceLoad?.src === src && sourceLoad.attempt === sourceAttempt ? sourceLoad : undefined;
    const image = currentLoad?.image;
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(Boolean(project));
    const [draft, setDraft] = useState<Stroke>();
    const [masks, setMasks] = useState<{ loaded: Map<string, HTMLImageElement>; failed: boolean }>(() => ({ loaded: new Map(), failed: false }));
    const [assetRetry, setAssetRetry] = useState(0);
    const stroke = useRef<Stroke | undefined>(undefined);
    const preview = useRef<HTMLCanvasElement>(null);
    const active = layers.find((layer) => layer.id === activeId) ?? layers[0];
    const maskKey = useMemo(() => JSON.stringify([...new Set(layers.flatMap((layer) =>
        [layer.maskUrl, layer.backgroundUrl].filter((url): url is string => Boolean(url))))].sort()), [layers]);

    useEffect(() => {
        const input = new Image();
        input.crossOrigin = 'anonymous';
        input.onload = () => setSourceLoad({ src, attempt: sourceAttempt, image: input });
        input.onerror = () => setSourceLoad({ src, attempt: sourceAttempt });
        input.src = src;
        return () => { input.onload = null; input.onerror = null; };
    }, [src, sourceAttempt]);

    useEffect(() => {
        let closed = false;
        setMasks((previous) => ({ ...previous, failed: false }));
        const urls: string[] = JSON.parse(maskKey);
        const pending = urls.map((url) => new Promise<readonly [string, HTMLImageElement]>((resolve, reject) => {
            const mask = new Image();
            mask.crossOrigin = 'anonymous';
            mask.onload = () => resolve([url, mask] as const);
            mask.onerror = reject;
            mask.src = url;
        }));
        void Promise.allSettled(pending).then((results) => {
            if (closed) return;
            setMasks({
                loaded: new Map(results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])),
                failed: results.some((result) => result.status === 'rejected'),
            });
        });
        return () => { closed = true; };
    }, [maskKey, assetRetry]);

    useEffect(() => {
        const canvas = preview.current;
        if (!canvas) return;
        if (!image) {
            canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
            return;
        }
        const scale = Math.min(1, 840 / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const width = canvas.width;
        const height = canvas.height;
        if (editingSource && (mode === 'outline' || !active)) {
            ctx.drawImage(image, 0, 0, width, height);
            ctx.beginPath();
            outline.forEach(({ x, y }, index) => index === 0 ? ctx.moveTo(x * width, y * height) : ctx.lineTo(x * width, y * height));
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.fillStyle = '#38bdf8';
            for (const point of outline) ctx.fillRect(point.x * width - 2, point.y * height - 2, 4, 4);
            return;
        }
        const buffer = document.createElement('canvas');
        buffer.width = width;
        buffer.height = height;
        if (editingSource && active) {
            ctx.globalAlpha = 0.25;
            ctx.drawImage(image, 0, 0, width, height);
            ctx.globalAlpha = 1;
            paintLayer(buffer, image, draft ? { ...active, strokes: [...active.strokes, draft] } : active, masks.loaded);
            ctx.drawImage(buffer, 0, 0);
            return;
        }
        for (const layer of [...layers].reverse()) {
            if (!layer.visible) continue;
            paintLayer(buffer, image, layer, masks.loaded);
            ctx.globalAlpha = layer.opacity;
            ctx.drawImage(buffer, layer.x * width, layer.y * height);
        }
    }, [image, editingSource, outline, layers, mode, active, draft, masks.loaded]);

    function change(next: Layer[]) {
        setRedoHistory([]);
        setHistory((previous) => [...previous.slice(-29), layers]);
        setLayers(next);
        setSaved(false);
        onDirtyChange(true);
    }

    function amend(fields: Partial<Layer>) {
        if (active) change(layers.map((layer) => layer.id === active.id ? { ...layer, ...fields } : layer));
    }

    function point(event: PointerEvent<HTMLCanvasElement>): Point {
        const rect = event.currentTarget.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
            y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
        };
    }

    function start(event: PointerEvent<HTMLCanvasElement>) {
        if (!image || !editingSource || !event.isPrimary || event.button !== 0 || stroke.current) return;
        if (mode === 'outline') {
            const next = point(event);
            setOutline((previous) => [...previous, next]);
            return;
        }
        if (!active) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        stroke.current = { points: [point(event)], width: brush / 100, erase: mode === 'erase' };
        setDraft(stroke.current);
    }

    function move(event: PointerEvent<HTMLCanvasElement>) {
        if (!event.isPrimary || !stroke.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        if (stroke.current.points.length >= 4096) return;
        stroke.current = { ...stroke.current, points: [...stroke.current.points, point(event)] };
        setDraft(stroke.current);
    }

    function finish(commit: boolean) {
        if (commit && active && stroke.current) amend({ strokes: [...active.strokes, stroke.current] });
        stroke.current = undefined;
        setDraft(undefined);
    }

    function addLayer() {
        if (outline.length < 3) return;
        const layer: Layer = {
            id: crypto.randomUUID(), name: '图层 ' + (layers.length + 1), outline, strokes: [],
            x: 0, y: 0, opacity: 1, visible: true,
        };
        change([layer, ...layers]);
        setActiveId(layer.id);
        setOutline([]);
        setMode('erase');
    }

    function addSolidBackgroundLayers() {
        if (!image) return;
        try {
            const { maskUrl, fillColor } = splitSolidBackground(image);
            const defaults = { outline: [], strokes: [], x: 0, y: 0, opacity: 1, visible: true };
            const subject = { ...defaults, id: crypto.randomUUID(), name: '主体', maskUrl };
            const background = { ...defaults, id: crypto.randomUUID(), name: '背景（纯色补全）', fillColor };
            change([subject, ...layers, background]);
            setActiveId(subject.id);
            setEditingSource(false);
            setError('');
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : '一键分解失败');
        }
    }

    async function submitCutout() {
        if (!cutoutSource || !cutoutProjectId || !quote?.available || !imageRuns?.ready || busy || pendingCutout || submitting.current) return;
        submitting.current = true;
        const requestId = crypto.randomUUID();
        setCutoutRequestId(requestId);
        setError('');
        let sent = false;
        try {
            const asset = await importRemoteCanvasAsset(src, 'image');
            sent = true;
            const response = await authedFetch('/api/image-cutout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    requestId, projectId: cutoutProjectId, nodeId: cutoutSource.nodeId, sourceVersionId: cutoutSource.versionId,
                    image: asset, credits: quote.credits, priceVersion: quote.priceVersion,
                }),
            });
            const result = await response.json();
            if (!response.ok) {
                setCutoutRequestId(undefined);
                if (result.code === 'CUTOUT_PRICE_CHANGED') {
                    setQuote(undefined);
                    setRefreshQuote((value) => value + 1);
                }
                setError(result.error || '无法提交智能抠图');
            }
        } catch {
            if (!sent) setCutoutRequestId(undefined);
            setError(sent ? '提交结果待核对，请查看项目任务状态。' : '原图保存失败，请重试。');
        } finally {
            submitting.current = false;
        }
    }

    function addCutoutLayer() {
        if (!cutoutResult?.content) return;
        const id = 'cutout-' + cutoutResult.id;
        if (layers.some((layer) => layer.id === id)) return;
        change([{ id, name: '智能抠图主体', maskUrl: cutoutResult.content, outline: [], strokes: [], x: 0, y: 0, opacity: 1, visible: true }, ...layers]);
        setActiveId(id);
        setEditingSource(false);
        setError('');
    }

    async function splitCutoutLayers() {
        if (!image || !cutoutResult?.content || splittingCutout) return;
        const lifecycle = splitLifecycle.current;
        setSplittingCutout(true);
        try {
            const mask = new Image();
            mask.crossOrigin = 'anonymous';
            mask.src = cutoutResult.content;
            await mask.decode();
            if (lifecycle !== splitLifecycle.current) return;
            if (latestLayers.current !== layers) throw new Error('图层已变更，请重新点击分解，当前编辑已保留。');
            if (Math.abs(mask.naturalWidth / mask.naturalHeight - image.naturalWidth / image.naturalHeight) > 0.01) throw new Error('抠图结果比例与原图不一致，无法安全分层。');
            const { subjectMaskUrl, backgroundMaskUrl } = splitCutoutAlpha(mask, image);
            const id = 'split-' + cutoutResult.id;
            const defaults = { outline: [], strokes: [], x: 0, y: 0, opacity: 1, visible: true };
            change([
                { ...defaults, id, name: '分解主体', maskUrl: subjectMaskUrl },
                { ...defaults, id: id + '-background', name: '原图背景（未补全）', maskUrl: backgroundMaskUrl },
                ...layers,
            ]);
            setActiveId(id);
            setEditingSource(false);
            setError('');
        } catch (reason) {
            if (lifecycle === splitLifecycle.current) setError(reason instanceof Error ? reason.message : '分层蒙版读取失败，请重试。');
        } finally {
            if (lifecycle === splitLifecycle.current) setSplittingCutout(false);
        }
    }

    function reorder(direction: number) {
        const index = layers.findIndex((layer) => layer.id === active?.id);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= layers.length) return;
        const next = [...layers];
        [next[index], next[target]] = [next[target], next[index]];
        change(next);
    }

    function addBackgroundLayer() {
        if (!backgroundResult?.content) return;
        const id = 'background-' + backgroundResult.id;
        if (layers.some((layer) => layer.id === id)) return;
        change([...layers, { id, name: '补全背景', backgroundUrl: backgroundResult.content, outline: [], strokes: [], x: 0, y: 0, opacity: 1, visible: true }]);
        setActiveId(id);
        setEditingSource(false);
    }

    function startBackgroundFill() {
        if (!image || !active || active.fillColor || active.backgroundUrl || !onBackgroundFill) return;
        try {
            const canvas = document.createElement('canvas');
            const scale = Math.min(1, 1536 / Math.max(image.naturalWidth, image.naturalHeight));
            canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
            paintLayer(canvas, image, active, masks.loaded, true);
            const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
            if (!pixels.some((value, index) => index % 4 === 3 && value > 0)) throw new Error('请先给主体绘制有效蒙版');
            onBackgroundFill(canvas.toDataURL('image/png'));
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : '无法准备背景补全蒙版');
        }
    }

    function exportLayers(composite: boolean) {
        if (!image || (!composite && !active)) return;
        const included = composite ? [...layers].reverse().filter((layer) => layer.visible) : active ? [active] : [];
        if (included.length === 0) return;
        try {
            const mask = document.createElement('canvas');
            mask.width = image.naturalWidth;
            mask.height = image.naturalHeight;
            const output = document.createElement('canvas');
            output.width = mask.width;
            output.height = mask.height;
            const context = output.getContext('2d');
            if (!context) throw new Error('无法创建导出画布');
            for (const layer of included) {
                if (layer.bounds !== undefined && !isImageLayerBounds(layer.bounds)) throw new Error('图层位置或尺寸无效，请检查工程');
                if (layerPending(layer)) throw new Error('图层素材尚未读取');
                paintLayer(mask, image, layer, masks.loaded);
                context.globalAlpha = layer.opacity;
                context.drawImage(mask, layer.x * mask.width, layer.y * mask.height);
            }
            const png = output.toDataURL('image/png');
            if (!png.startsWith('data:image/png;base64,')) throw new Error('图片尺寸超出浏览器导出限制');
            onExport(png, output.width, output.height, composite ? '图层合成' : included[0].name);
            setError('');
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : '图层导出失败');
        }
    }

    const button = 'rounded-lg border border-white/20 px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-40 aria-pressed:bg-sky-700';
    function layerPending(layer: Layer) {
        return [layer.maskUrl, layer.backgroundUrl].some((url) => Boolean(url && !masks.loaded.has(url)));
    }
    const hasPendingMask = layers.some(layerPending);
    const invalidBounds = layers.some(layer => layer.bounds !== undefined && !isImageLayerBounds(layer.bounds));
    return (
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
            <section className="min-w-0 space-y-3" aria-label="分层预览">
                {!cutoutMode && cutoutSource && onDecomposeImageLayers && <ImageAutoLayerPanel key={`${cutoutSource.projectId}:${cutoutSource.nodeId}:${cutoutSource.versionId}`}
                    projectId={cutoutSource.projectId} nodeId={cutoutSource.nodeId} imageReady={Boolean(image)} imageRuns={imageRuns} onSubmit={onDecomposeImageLayers} />}
                {cutoutMode && <p className="text-sm text-slate-300">
                    {cutoutProjectId ? '从原图提取透明主体。确认报价后提交，结果可加入图层修边。' : '保存项目后可以提交抠图。也可以手动勾选主体轮廓。'}
                </p>}
                <div className="flex flex-wrap gap-2">
                    {!cutoutMode && <button type="button" className={button} disabled={!image} onClick={addSolidBackgroundLayers}>一键分解（纯色背景）</button>}
                    {cutoutProjectId && <button type="button" className={button}
                        disabled={!image || !quote?.available || !imageRuns?.ready || busy || pendingCutout}
                        onClick={() => void submitCutout()}>
                        {quote?.available ? 'RunningHub 抠图 · ' + quote.credits + ' 积分' : '智能抠图暂不可用'}
                    </button>}
                    {cutoutMode && cutoutProjectId && !quote?.available && <button type="button" className={button} onClick={() => setRefreshQuote((value) => value + 1)}>刷新报价</button>}
                    {cutoutResult?.content && <button type="button" className={button}
                        disabled={layers.some((layer) => layer.id === 'cutout-' + cutoutResult.id)} onClick={addCutoutLayer}>将抠图结果加入图层</button>}
                    {!cutoutMode && cutoutResult?.content && <button type="button" className={button}
                        disabled={!image || splittingCutout || layers.some((layer) => layer.id === 'split-' + cutoutResult.id)}
                        onClick={() => void splitCutoutLayers()}>{splittingCutout ? '正在分解蒙版…' : '分解为主体和背景'}</button>}
                    {backgroundResult?.content && <button type="button" className={button}
                        disabled={layers.some((layer) => layer.id === 'background-' + backgroundResult.id)} onClick={addBackgroundLayer}>将补全结果加入图层</button>}
                    <button type="button" className={button} aria-pressed={editingSource && mode === 'outline'} onClick={() => { setEditingSource(true); setMode('outline'); }}>勾选轮廓</button>
                    <button type="button" className={button} disabled={!active} aria-pressed={editingSource && mode === 'add'} onClick={() => { setEditingSource(true); setMode('add'); }}>恢复蒙版</button>
                    <button type="button" className={button} disabled={!active} aria-pressed={editingSource && mode === 'erase'} onClick={() => { setEditingSource(true); setMode('erase'); }}>擦除边缘</button>
                    <button type="button" className={button} disabled={!layers.length} aria-pressed={!editingSource} onClick={() => setEditingSource(false)}>合成预览</button>
                </div>
                {(busy || pendingCutout) && <p role="status" className="text-xs text-slate-300">{cutoutStatus === 'outcome_unknown' ? '正在核对抠图任务结果…' : '等待抠图结果，完成后可将主体加入图层。'}</p>}
                {!cutoutMode && cutoutResult?.content && <p className="text-xs text-slate-300">分层复用已完成的抠图结果，不额外扣费。背景层只保留原图可见区域；需要补出被遮挡内容时，选中主体层创建背景补全任务。</p>}
                {cutoutStatus === 'failed' && <p role="alert" className="text-xs text-red-300">抠图任务失败，可以重新提交。</p>}
                <p className="text-xs text-slate-300">{editingSource && mode === 'outline' ? '沿主体边缘点击至少三个点，再点「新建图层」。' : editingSource ? '在原图上涂抹，恢复或擦除图层边缘。' : '合成预览显示当前图层的顺序、位置和透明度。'}</p>
                <div className="flex justify-center overflow-hidden rounded-lg border border-white/10 bg-slate-900/60 p-3">
                    <canvas ref={preview} aria-label="图层预览画布" className="max-w-full touch-none"
                        style={{ width: image ? `min(100%, ${55 * image.naturalWidth / image.naturalHeight}vh)` : undefined, height: 'auto', backgroundImage: 'conic-gradient(#334155 25%, #1e293b 0 50%, #334155 0 75%, #1e293b 0)', backgroundSize: '16px 16px' }}
                        onPointerDown={start} onPointerMove={move}
                        onPointerUp={(event) => { if (event.isPrimary) finish(true); }}
                        onPointerCancel={(event) => { if (event.isPrimary) finish(false); }}
                        onLostPointerCapture={() => finish(false)} />
                </div>
                <p className="text-xs text-slate-400">棋盘格表示透明区域，导出仍使用原图尺寸。</p>
                <div className="flex flex-wrap items-center gap-2">
                    {editingSource && mode === 'outline' && <>
                        <button type="button" className={button} disabled={outline.length < 3} onClick={addLayer}>新建图层</button>
                        <button type="button" className={button} disabled={!outline.length} onClick={() => setOutline((previous) => previous.slice(0, -1))}>移除上一个选点</button>
                    </>}
                    {editingSource && mode !== 'outline' && <label className="flex items-center gap-2 text-sm">笔刷<input type="range" min="0.5" max="15" step="0.5" value={brush} onChange={(event) => setBrush(Number(event.target.value))} /></label>}
                </div>
            </section>
            <section className="space-y-3" aria-label="图层列表">
                <h3 className="font-semibold">图层</h3>
                <div className="flex max-h-36 flex-col gap-1 overflow-auto">
                    {layers.map((layer) => <button type="button" className={button} key={layer.id} aria-pressed={layer.id === active?.id} onClick={() => setActiveId(layer.id)}>{layer.name}{layer.visible ? '' : '（隐藏）'}</button>)}
                </div>
                {active && <>
                    <label className="block text-xs">名称<input key={active.id + active.name} className="mt-1 block w-full rounded bg-slate-800 px-2 py-1" defaultValue={active.name} onBlur={(event) => { const name = event.target.value.trim(); if (name && name !== active.name) amend({ name }); }} /></label>
                    <label className="block text-xs"><input type="checkbox" checked={active.visible} onChange={(event) => amend({ visible: event.target.checked })} /> 显示图层</label>
                    {(['x', 'y', 'opacity'] as const).map((field) => <label key={field} className="block text-xs">{field === 'x' ? '水平偏移 (%)' : field === 'y' ? '垂直偏移 (%)' : '不透明度 (%)'} <input type="number" className="w-16 rounded bg-slate-800 px-2 py-1" key={active.id + active[field]} min={field === 'opacity' ? 0 : -100} max={100} defaultValue={Math.round(active[field] * 100)} onBlur={(event) => { const value = Math.max(field === 'opacity' ? 0 : -100, Math.min(100, Number(event.target.value))) / 100; if (Number.isFinite(value) && value !== active[field]) amend({ [field]: value }); }} /></label>)}
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className={button} disabled={active.id === layers[0]?.id} onClick={() => reorder(-1)}>上移</button>
                        <button type="button" className={button} disabled={active.id === layers.at(-1)?.id} onClick={() => reorder(1)}>下移</button>
                        <button type="button" className={button} onClick={() => change(layers.filter((layer) => layer.id !== active.id))}>移除图层</button>
                    </div>
                </>}
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} disabled={!history.length} onClick={() => {
                        setRedoHistory((previous) => [...previous.slice(-29), layers]);
                        setLayers(history[history.length - 1]);
                        setHistory(history.slice(0, -1));
                        setSaved(false);
                        onDirtyChange(true);
                    }}>撤销</button>
                    <button type="button" className={button} disabled={!redoHistory.length} onClick={() => {
                        setHistory((previous) => [...previous.slice(-29), layers]);
                        setLayers(redoHistory[redoHistory.length - 1]);
                        setRedoHistory(redoHistory.slice(0, -1));
                        setSaved(false);
                        onDirtyChange(true);
                    }}>重做</button>
                    <button type="button" className={button} disabled={invalidBounds} onClick={() => { onSave({ version: 1, layers }); setSaved(true); onDirtyChange(false); }}>{saved ? '已写入项目' : '保存图层工程'}</button>
                    <button type="button" className={button} disabled={!active || !image || !saved || layerPending(active)} title={saved ? undefined : '先保存图层工程'} onClick={() => exportLayers(false)}>单层发到画布</button>
                    <button type="button" className={button} disabled={!image || !saved || !layers.some((layer) => layer.visible) || layers.some((layer) => layer.visible && layerPending(layer))} onClick={() => exportLayers(true)}>合成图发到画布</button>
                    {onBackgroundFill && <button type="button" className={button} disabled={!image || !active || Boolean(active.fillColor || active.backgroundUrl) || !saved || hasPendingMask} onClick={startBackgroundFill}>从主体蒙版创建背景补全</button>}
                </div>
                {hasPendingMask && <p role={masks.failed ? 'alert' : 'status'} className="text-xs text-slate-300">{masks.failed ? '有图层素材读取失败，可重试读取。' : '正在读取图层素材…'}</p>}
                {currentLoad && !image && <div role="alert" className="space-y-2">
                    <p>原图加载失败，图层工程仍保留在编辑器中。</p>
                    <button type="button" className={button} onClick={() => setSourceAttempt(value => value + 1)}>重试读取原图</button>
                </div>}
                {masks.failed && <button type="button" className={button} onClick={() => setAssetRetry((value) => value + 1)}>重试读取图层素材</button>}
                {invalidBounds && <p role="alert" className="text-sm text-red-300">有图层的位置或尺寸无效，请检查工程。</p>}
                {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
            </section>
        </div>
    );
}
