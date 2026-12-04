'use client';

import { useRef, useState } from 'react';

const ratios = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'] as const;
export type ExpansionRatio = typeof ratios[number];
export type ImageExpansion = { image: string; mask: string; width: number; height: number; ratio: ExpansionRatio };

export function ImageExpansionEditor({ src, onCreate }: { src: string; onCreate: (output: ImageExpansion) => void }) {
  const image = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [ratio, setRatio] = useState<ExpansionRatio>('16:9');
  const [padding, setPadding] = useState(15);
  const [horizontal, setHorizontal] = useState(.5);
  const [vertical, setVertical] = useState(.5);
  const [error, setError] = useState('');
  const [unitsX, unitsY] = ratio.split(':').map(Number);
  const multiple = Math.ceil(Math.max(natural.width / unitsX, natural.height / unitsY) * (1 + padding / 100));
  const width = multiple * unitsX;
  const height = multiple * unitsY;
  const x = Math.round((width - natural.width) * horizontal);
  const y = Math.round((height - natural.height) * vertical);
  const tooLarge = width > 8192 || height > 8192 || width * height > 16_000_000;

  function create() {
    if (!image.current || !width || !height || tooLarge) return;
    try {
      const surface = document.createElement('canvas');
      surface.width = width;
      surface.height = height;
      const ctx = surface.getContext('2d');
      if (!ctx) throw new Error('浏览器无法创建扩图画布。');
      ctx.drawImage(image.current, x, y);
      const expanded = surface.toDataURL('image/png');
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#000';
      ctx.fillRect(x, y, natural.width, natural.height);
      const mask = surface.toDataURL('image/png');
      if (![expanded, mask].every((data) => data.startsWith('data:image/png;base64,'))) throw new Error('无法导出扩图底图或蒙版。');
      onCreate({ image: expanded, mask, width, height, ratio });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建扩图节点失败。');
    }
  }

  return <div className="space-y-4">
    <p className="text-sm text-slate-300">棋盘格是待生成区域。扩图结果会保留原图区域。</p>
    <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
      <label>目标画幅 <select className="rounded bg-slate-800 p-1" value={ratio} onChange={(event) => setRatio(event.target.value as ExpansionRatio)}>
        {ratios.map((item) => <option key={item}>{item}</option>)}
      </select></label>
      <label>扩展幅度 <input type="range" min={5} max={80} value={padding} onChange={(event) => setPadding(Number(event.target.value))} /> {padding}%</label>
      <label>水平位置 <input type="range" min={0} max={1} step={.05} value={horizontal} onChange={(event) => setHorizontal(Number(event.target.value))} /></label>
      <label>垂直位置 <input type="range" min={0} max={1} step={.05} value={vertical} onChange={(event) => setVertical(Number(event.target.value))} /></label>
    </div>
    <div className="relative mx-auto overflow-hidden rounded bg-slate-800"
      style={{
        width: width ? `min(100%, ${50 * width / height}vh)` : '100%',
        aspectRatio: width ? width / height : 2,
        backgroundImage: 'conic-gradient(#404d62 25%, #273449 0 50%, #404d62 0 75%, #273449 0)',
        backgroundSize: '20px 20px'
      }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={image} src={src} crossOrigin="anonymous" alt="扩图预览中的原图"
        onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => setError('无法读取这张原图。')}
        className="absolute" style={width ? { left: `${x / width * 100}%`, top: `${y / height * 100}%`, width: `${natural.width / width * 100}%` } : { visibility: 'hidden' }} />
    </div>
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <button type="button" disabled={!width || tooLarge} onClick={create} className="rounded bg-sky-700 px-3 py-2 disabled:opacity-50">创建扩图节点</button>
      {width > 0 && <span>{width} × {height}</span>}
      <span role="status">{error || (tooLarge ? '目标尺寸过大，请降低扩展幅度或切换比例。' : '创建后可查看报价。')}</span>
    </div>
  </div>;
}

