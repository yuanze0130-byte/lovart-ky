'use client';

import { useRef, useState, type PointerEvent } from 'react';

type Point = { x: number; y: number };
type Region = Point & { width: number; height: number };
export type ImageMove = { kind: 'move'; prompt: string };

export function ImageMoveEditor({ src, onCreate }: {
  src: string;
  onCreate: (mask: string, move: ImageMove) => void;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [selection, setSelection] = useState<Region>();
  const [destination, setDestination] = useState<Region>();
  const [selecting, setSelecting] = useState(true);
  const [shape, setShape] = useState<'rectangle' | 'ellipse'>('rectangle');
  const [error, setError] = useState('');
  const anchor = useRef<Point | null>(null);

  function point(event: PointerEvent<HTMLDivElement>): Point {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
  }

  function updateSelection(end: Point) {
    if (!anchor.current) return;
    const start = anchor.current;
    setSelection({ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) });
  }

  function create() {
    if (!selection || !destination || !size.width || !size.height) return;
    try {
      const surface = document.createElement('canvas');
      const scale = Math.min(1, 1600 / Math.max(size.width, size.height));
      surface.width = Math.max(1, Math.round(size.width * scale));
      surface.height = Math.max(1, Math.round(size.height * scale));
      const context = surface.getContext('2d');
      if (!context) throw new Error('无法创建移动选区。');
      context.fillStyle = '#000';
      context.fillRect(0, 0, surface.width, surface.height);
      context.fillStyle = '#fff';
      for (const region of [selection, destination]) {
        const x = region.x * surface.width;
        const y = region.y * surface.height;
        const width = region.width * surface.width;
        const height = region.height * surface.height;
        if (shape === 'ellipse') {
          context.beginPath();
          context.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
          context.fill();
        } else context.fillRect(x, y, width, height);
      }
      const describe = (region: Region) => `左 ${(region.x * 100).toFixed(1)}%，上 ${(region.y * 100).toFixed(1)}%，宽 ${(region.width * 100).toFixed(1)}%，高 ${(region.height * 100).toFixed(1)}%`;
      onCreate(surface.toDataURL('image/png'), { kind: 'move', prompt: `把原位置（${describe(selection)}）的主体移到目标位置（${describe(destination)}）。保持主体外观与大小，在原位置补全背景，合并目标处的光照和阴影。坐标以图片左上为原点。` });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建移动对象节点失败。');
    }
  }

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <label>选区形状 <select className="rounded bg-slate-800 p-1" value={shape}
        onChange={(event) => setShape(event.target.value === 'ellipse' ? 'ellipse' : 'rectangle')}>
        <option value="rectangle">矩形</option><option value="ellipse">椭圆</option>
      </select></label>
      <button type="button" className="rounded bg-slate-700 px-3 py-1" onClick={() => {
        setSelection(undefined); setDestination(undefined); setSelecting(true); setError('');
      }}>重选对象</button>
      <span>{selecting ? '拖拽框选要移动的对象。' : '点击设置目标位置的中心。'}</span>
    </div>
    <div className="relative mx-auto w-fit max-w-full touch-none select-none overflow-hidden rounded cursor-crosshair"
      onPointerDown={(event) => {
        if (!size.width || !event.isPrimary || event.button !== 0) return;
        const position = point(event);
        setError('');
        if (selecting) {
          anchor.current = position;
          updateSelection(position);
          event.currentTarget.setPointerCapture(event.pointerId);
        } else if (selection) {
          const x = Math.max(0, Math.min(1 - selection.width, position.x - selection.width / 2));
          const y = Math.max(0, Math.min(1 - selection.height, position.y - selection.height / 2));
          setDestination({ ...selection, x, y });
        }
      }}
      onPointerMove={(event) => { if (event.isPrimary) updateSelection(point(event)); }}
      onPointerUp={(event) => {
        if (!event.isPrimary || !anchor.current) return;
        const end = point(event);
        if (Math.abs(end.x - anchor.current.x) >= .01 && Math.abs(end.y - anchor.current.y) >= .01) {
          updateSelection(end);
          setSelecting(false);
        } else setSelection(undefined);
        anchor.current = null;
      }}
      onLostPointerCapture={() => { if (anchor.current) setSelection(undefined); anchor.current = null; }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} draggable={false} alt="对象原位与目标位置预览" className="block max-h-[65vh] max-w-full"
        onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => setError('无法读取原图。')} />
      {([['原位置', selection], ['目标位置', destination]] as const).map(([name, region]) => region && (
        <div key={name} className={`pointer-events-none absolute border-2 text-xs ${name === '原位置' ? 'border-amber-400 bg-amber-500/15' : 'border-sky-400 bg-sky-500/15'}`}
          style={{ left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.width * 100}%`, height: `${region.height * 100}%`, borderRadius: shape === 'ellipse' ? '50%' : undefined }}>
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-slate-950 px-1">{name}</span>
        </div>
      ))}
    </div>
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <button type="button" disabled={!destination || !selection || (selection.x === destination.x && selection.y === destination.y)}
        className="rounded bg-sky-700 px-3 py-2 disabled:opacity-50" onClick={create}>创建移动对象节点</button>
      <span role="status">{error || '创建后可查看生成报价。'}</span>
    </div>
  </div>;
}

