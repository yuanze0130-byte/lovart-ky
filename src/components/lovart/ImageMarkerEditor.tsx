'use client';

import { useState } from 'react';

export type ImageMarker = { id: string; x: number; y: number; label: string };

interface Props {
  src: string;
  initialMarkers?: ImageMarker[];
  onSave: (markers: ImageMarker[]) => boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onReference?: (prompt: string) => void;
}

export function ImageMarkerEditor({ src, initialMarkers = [], onSave, onReference, onDirtyChange }: Props) {
  const [markers, setMarkers] = useState(initialMarkers);
  const [status, setStatus] = useState('');
  const [loaded, setLoaded] = useState(false);

  function update(next: ImageMarker[]) {
    onDirtyChange?.(true);
    setMarkers(next);
    setStatus('');
  }

  function save(reference: boolean) {
    if (!onSave(markers)) {
      setStatus('图片版本已变化，请重新打开标记模式。');
      return;
    }
    onDirtyChange?.(false);
    setStatus('标记已保存到当前图片版本。');
    if (reference) {
      const descriptions = markers.map((marker, index) =>
        `标记 ${index + 1}（距左 ${Math.round(marker.x * 1000) / 10}%，距上 ${Math.round(marker.y * 1000) / 10}%）${marker.label.trim() ? '：' + marker.label.trim() : ''}`);
      onReference?.(['参考图标记位置（以图片左上角为原点）', ...descriptions, '', '修改要求：'].join('\n'));
    }
  }

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="grid min-w-0 place-items-center overflow-hidden rounded-lg bg-slate-900 p-3">
        <div className="relative max-w-full">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt="标记点位的图片" draggable={false}
            className="block max-h-[68vh] max-w-full cursor-crosshair select-none"
            onLoad={() => setLoaded(true)}
            onError={() => setStatus('图片读取失败，请关闭后重试。')}
            onClick={(event) => {
              if (!loaded || markers.length >= 30) return;
              const rect = event.currentTarget.getBoundingClientRect();
              if (!rect.width || !rect.height) return;
              update([...markers, {
                id: crypto.randomUUID(),
                x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
                y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
                label: '',
              }]);
            }} />
          {loaded && markers.map((marker, index) => (
            <span key={marker.id} aria-hidden="true"
              className="pointer-events-none absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-white bg-sky-700 text-xs font-bold text-white shadow"
              style={{ left: `${marker.x * 100}%`, top: `${marker.y * 100}%` }}>{index + 1}</span>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-sm text-slate-300">点击图片添加点位，填写每个点的描述。</p>
        <div className="max-h-[48vh] space-y-2 overflow-auto">
          {markers.map((marker, index) => (
            <div key={marker.id} className="flex items-center gap-2 text-sm">
              <span className="w-5 shrink-0 text-center">{index + 1}</span>
              <input aria-label={`标记 ${index + 1} 描述`} placeholder="例如：左侧窗户"
                maxLength={200} value={marker.label} className="min-w-0 flex-1 rounded border border-slate-600 bg-slate-900 px-2 py-1"
                onChange={(event) => update(markers.map((point) => point.id === marker.id ? { ...point, label: event.target.value } : point))} />
              <button type="button" aria-label={`删除标记 ${index + 1}`}
                className="shrink-0 text-slate-300 hover:text-white"
                onClick={() => update(markers.filter((point) => point.id !== marker.id))}>删除</button>
            </div>
          ))}
        </div>
        <p role="status" className="text-sm text-slate-300">{status || (markers.length >= 30 ? '已达到 30 个标记上限。' : '')}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded bg-slate-700 px-3 py-2 text-sm disabled:opacity-50"
            disabled={!loaded} onClick={() => save(false)}>保存标记</button>
          {onReference && <button type="button" className="rounded bg-sky-700 px-3 py-2 text-sm disabled:opacity-50"
            disabled={!loaded || !markers.length} onClick={() => save(true)}>引用到生图节点</button>}
        </div>
      </div>
    </div>
  );
}

