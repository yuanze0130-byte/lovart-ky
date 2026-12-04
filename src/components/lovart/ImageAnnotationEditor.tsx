'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';

type Point = { x: number; y: number };
type Tool = 'pen' | 'rectangle' | 'text' | 'eraser';
export type ImageAnnotation = { tool: Tool; points: Point[]; color: string; text: string; width?: number };

function paint(ctx: CanvasRenderingContext2D, annotation: ImageAnnotation, width: number, height: number) {
  const [start, end = start] = annotation.points;
  if (!start) return;
  const x = start.x * width;
  const y = start.y * height;
  const size = Math.min(width, height);
  ctx.globalCompositeOperation = annotation.tool === 'eraser' ? 'destination-out' : 'source-over';
  ctx.fillStyle = ctx.strokeStyle = annotation.color;
  ctx.lineWidth = size * (annotation.width ?? (annotation.tool === 'eraser' ? .045 : .006));
  ctx.lineCap = ctx.lineJoin = 'round';
  if (annotation.tool === 'text') {
    ctx.font = `600 ${Math.max(1, size * .04)}px sans-serif`;
    ctx.textBaseline = 'top';
    ctx.fillText(annotation.text, x, y);
  } else if (annotation.tool === 'rectangle') {
    ctx.strokeRect(x, y, end.x * width - x, end.y * height - y);
  } else {
    ctx.beginPath();
    ctx.moveTo(x, y);
    if (annotation.points.length === 1) ctx.lineTo(x + .01, y);
    for (const point of annotation.points.slice(1)) ctx.lineTo(point.x * width, point.y * height);
    ctx.stroke();
  }
}

const tools: Record<Tool, string> = { pen: '画笔', rectangle: '矩形', text: '文字', eraser: '擦除' };
const button = 'rounded border border-slate-600 px-3 py-1.5 text-sm aria-pressed:bg-sky-700 disabled:opacity-50';

export function ImageAnnotationEditor({ src, initial, onSave, onExport, onMask, onDirtyChange }: {
  src: string;
  initial?: ImageAnnotation[];
  onSave?: (annotations: ImageAnnotation[]) => boolean;
  onExport?: (png: string, width: number, height: number) => void;
  onMask?: (mask: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [annotations, setAnnotations] = useState(initial ?? []);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState('#ef4444');
  const [brushWidth, setBrushWidth] = useState(5);
  const [label, setLabel] = useState('');
  const [status, setStatus] = useState('');
  const image = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const savedAnnotations = useRef(JSON.stringify(initial ?? []));
  useEffect(() => { onDirtyChange?.(JSON.stringify(annotations) !== savedAnnotations.current); }, [annotations, onDirtyChange]);
  const draft = useRef<ImageAnnotation | null>(null);

  function redraw() {
    const surface = canvas.current;
    const ctx = surface?.getContext('2d');
    if (!surface || !ctx) return;
    ctx.clearRect(0, 0, surface.width, surface.height);
    for (const annotation of annotations) paint(ctx, annotation, surface.width, surface.height);
    if (draft.current) paint(ctx, draft.current, surface.width, surface.height);
  }

  useEffect(() => { redraw(); });

  function point(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || event.button !== 0 || !dimensions || (tool === 'text' && !label.trim())) return;
    setStatus('');
    draft.current = { tool, color: onMask ? '#fff' : color, text: tool === 'text' ? label.trim() : '', points: [point(event)], width: onMask ? brushWidth / 100 : undefined };
    event.currentTarget.setPointerCapture(event.pointerId);
    redraw();
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const entry = draft.current;
    if (!event.isPrimary || !entry || entry.tool === 'text') return;
    const next = point(event);
    if (entry.tool === 'rectangle') entry.points[1] = next;
    else {
      const last = entry.points.at(-1);
      if (last?.x === next.x && last.y === next.y) return;
      entry.points.push(next);
    }
    redraw();
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || !draft.current) return;
    move(event);
    const entry = draft.current;
    draft.current = null;
    setAnnotations((previous) => [...previous, entry]);
  }

  function save(exportImage: boolean) {
    if (!dimensions || !image.current) return;
    try {
      let png: string | undefined;
      if (exportImage) {
        const output = document.createElement('canvas');
        output.width = dimensions.width;
        output.height = dimensions.height;
        const ctx = output.getContext('2d');
        if (!ctx) throw new Error('浏览器无法导出图片。');
        ctx.drawImage(image.current, 0, 0);
        const overlay = document.createElement('canvas');
        overlay.width = output.width;
        overlay.height = output.height;
        const overlayCtx = overlay.getContext('2d');
        if (!overlayCtx) throw new Error('浏览器无法导出标注。');
        for (const annotation of annotations) paint(overlayCtx, annotation, output.width, output.height);
        ctx.drawImage(overlay, 0, 0);
        png = output.toDataURL('image/png');
        if (!png.startsWith('data:image/png;base64,')) throw new Error('图片尺寸超出浏览器的导出能力。');
      }
      if (!onSave?.(annotations)) throw new Error('图片版本已变化，请重新打开标注工具。');
      savedAnnotations.current = JSON.stringify(annotations);
      onDirtyChange?.(false);
      if (png) onExport?.(png, dimensions.width, dimensions.height);
      else setStatus('标注已保存。');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '保存失败。');
    }
  }

  function createMask() {
    const surface = canvas.current;
    if (!surface) return;
    try {
      const pixels = surface.getContext('2d')?.getImageData(0, 0, surface.width, surface.height).data;
      if (!pixels?.some((value, index) => index % 4 === 3 && value > 127)) {
        setStatus('请先涂抹要擦除的区域。');
        return;
      }
      const mask = surface.toDataURL('image/png');
      onMask?.(mask);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '无法创建擦除蒙版。');
    }
  }

  const visibleTools: Tool[] = onMask ? ['pen', 'eraser'] : ['pen', 'rectangle', 'text', 'eraser'];
  const scale = dimensions ? Math.min(1, 1200 / Math.max(dimensions.width, dimensions.height)) : 1;

  return (
    <div className="space-y-3">
      {onMask && <p className="text-sm text-slate-300">涂抹要移除的内容。创建节点后可先查看报价，再决定是否生成。</p>}
      <div className="flex flex-wrap items-center gap-2">
        {visibleTools.map((item) => (
          <button key={item} type="button" className={button} aria-pressed={tool === item} onClick={() => setTool(item)}>{onMask ? item === 'pen' ? '涂抹选区' : '擦去选区' : tools[item]}</button>
        ))}
        {onMask ? <label className="flex items-center gap-2 text-sm">笔刷大小
          <input type="range" min={1} max={25} value={brushWidth} onChange={(event) => setBrushWidth(Number(event.target.value))} />
        </label> : <input type="color" aria-label="标注颜色" value={color} onChange={(event) => setColor(event.target.value)} />}
        {tool === 'text' && <input aria-label="标注文字" value={label} maxLength={80} placeholder="输入文字后点击图片"
          className="rounded border border-slate-600 bg-slate-900 p-1 text-sm" onChange={(event) => setLabel(event.target.value)} />}
        <button type="button" className={button} disabled={!annotations.length}
          onClick={() => { setAnnotations(annotations.slice(0, -1)); setStatus(''); }}>撤销</button>
      </div>
      <div className="grid place-items-center rounded bg-slate-900 p-2">
        <div className="relative max-w-full">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img ref={image} src={src} crossOrigin={onMask ? undefined : 'anonymous'} alt={onMask ? '待擦除图片' : '待标注图片'} className="block max-h-[65vh] max-w-full"
            onLoad={(event) => setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={() => setStatus('图片读取失败。')} />
          {dimensions && <canvas ref={canvas} aria-label={onMask ? '擦除选区' : '图片标注层'} className={'absolute inset-0 size-full touch-none cursor-crosshair' + (onMask ? ' opacity-55' : '')}
            width={Math.max(1, Math.round(dimensions.width * scale))} height={Math.max(1, Math.round(dimensions.height * scale))}
            onPointerDown={start} onPointerMove={move} onPointerUp={finish}
            onLostPointerCapture={() => { draft.current = null; redraw(); }} />}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onMask ? <button type="button" disabled={!annotations.some((entry) => entry.tool === 'pen')} className={button} onClick={createMask}>创建擦除节点</button> : <>
          <button type="button" disabled={!dimensions} className={button} onClick={() => save(false)}>保存标注</button>
          <button type="button" disabled={!dimensions || !annotations.length} className={button} onClick={() => save(true)}>生成标注图片节点</button>
        </>}
        <span role="status" className="text-sm text-slate-300">{status}</span>
      </div>
    </div>
  );
}

