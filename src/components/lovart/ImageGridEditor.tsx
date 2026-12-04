'use client';

import { useState } from 'react';
import { getImageGridCells, type ImageGridOptions } from '@/lib/image-grid';

export function ImageGridEditor({ src, busy, onSplit }: {
  src: string;
  busy: boolean;
  onSplit: (rows: number, columns: number, options: ImageGridOptions) => void;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [rows, setRows] = useState(2);
  const [columns, setColumns] = useState(2);
  const [gap, setGap] = useState(0);
  const [customX, setCustomX] = useState<number[]>();
  const [customY, setCustomY] = useState<number[]>();
  const [readFailed, setReadFailed] = useState(false);
  const lines = (length: number, count: number) => Array.from({ length: count - 1 }, (_, index) => Math.floor((index + 1) * length / count));
  const xLines = customX ?? lines(size.width, columns);
  const yLines = customY ?? lines(size.height, rows);
  const editing = Boolean(size.width && size.height);
  const options = { xLines, yLines, gap };
  let cells: ReturnType<typeof getImageGridCells> = [];
  let error = '';
  if (editing) {
    try { cells = getImageGridCells(size.width, size.height, rows, columns, options); }
    catch (cause) { error = cause instanceof Error ? cause.message : '切分参数无效。'; }
  }

  return <div className="space-y-2">
    <div className="relative mx-auto w-fit max-w-full">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="宫格切分预览" className="block max-h-44 max-w-full rounded"
        onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => setReadFailed(true)} />
      {cells.map((cell) => <span key={cell.row + ':' + cell.column} className="pointer-events-none absolute border border-sky-400 bg-sky-400/10 text-center text-xs font-bold text-white [text-shadow:0_0_3px_black]"
        style={{ left: `${cell.x / size.width * 100}%`, top: `${cell.y / size.height * 100}%`, width: `${cell.width / size.width * 100}%`, height: `${cell.height / size.height * 100}%` }}>
        {cell.row + 1}–{cell.column + 1}
      </span>)}
    </div>
    <fieldset disabled={busy || !editing} className="flex flex-wrap gap-2 text-xs">
      <label>行 <input className="w-12 rounded border bg-transparent px-1" type="number" min={1} max={6} value={rows}
        onChange={(event) => { setRows(Math.max(1, Math.min(6, Math.round(Number(event.target.value) || 1)))); setCustomY(undefined); }} /></label>
      <label>列 <input className="w-12 rounded border bg-transparent px-1" type="number" min={1} max={6} value={columns}
        onChange={(event) => { setColumns(Math.max(1, Math.min(6, Math.round(Number(event.target.value) || 1)))); setCustomX(undefined); }} /></label>
      <label>间隔 (px) <input className="w-14 rounded border bg-transparent px-1" type="number" min={0} max={Math.max(size.width, size.height)} value={gap}
        onChange={(event) => setGap(Math.max(0, Math.min(Math.max(size.width, size.height), Math.round(Number(event.target.value) || 0))))} /></label>
      {([[xLines, '竖线', size.width, setCustomX], [yLines, '横线', size.height, setCustomY]] as const).map(([cuts, label, max, setCuts]) => cuts.map((value, index) => (
        <label className="flex items-center gap-1" key={label + index}>{label} {index + 1}
          <input className="w-16 rounded border bg-transparent px-1" type="number"
            min={(cuts[index - 1] ?? 0) + 1} max={(cuts[index + 1] ?? max) - 1} value={value}
            onChange={(event) => {
              const next = Math.min((cuts[index + 1] ?? max) - 1, Math.max((cuts[index - 1] ?? 0) + 1, Math.round(Number(event.target.value) || 0)));
              setCuts(cuts.map((cut, i) => i === index ? next : cut));
            }} />
        </label>
      )))}
    </fieldset>
    {(error || readFailed) && <p role="alert" className="text-xs text-rose-600">{error || '无法读取原图。'}</p>}
    <button type="button" disabled={!cells.length || busy} className="rounded bg-sky-700 px-2 py-1 text-white disabled:opacity-50"
      onClick={() => onSplit(rows, columns, options)}>切成 {rows * columns} 张</button>
  </div>;
}

