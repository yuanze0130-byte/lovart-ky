'use client';

import { useEffect, useRef, useState } from 'react';

type DepthMessage = { status: 'running' | 'error' } | { status: 'done'; pixels: Uint8Array; width: number; height: number };

export function ImageDepthEditor({ src, onExport }: { src: string; onExport: (png: string, width: number, height: number) => void }) {
  const image = useRef<HTMLImageElement>(null);
  const worker = useRef<Worker | null>(null);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<{ png: string; width: number; height: number }>();

  useEffect(() => () => { worker.current?.terminate(); }, []);

  function stop(message: string) {
    worker.current?.terminate();
    worker.current = null;
    setRunning(false);
    setMessage(message);
  }

  function start() {
    if (!image.current || !ready || worker.current) return;
    try {
      const input = image.current;
      const scale = Math.min(1, 1400 / Math.max(input.naturalWidth, input.naturalHeight));
      const width = Math.max(1, Math.round(input.naturalWidth * scale));
      const height = Math.max(1, Math.round(input.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('浏览器无法读取图片。');
      ctx.drawImage(input, 0, 0, width, height);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      const task = new Worker(new URL('./image-depth.worker.ts', import.meta.url));
      worker.current = task;
      setResult(undefined);
      setRunning(true);
      setMessage('正在加载模型，首次使用需要下载。');
      task.onerror = () => stop('深度模型无法启动，请检查浏览器和网络后重试。');
      task.onmessage = ({ data }: MessageEvent<DepthMessage>) => {
        if (worker.current !== task) return;
        if (data.status === 'running') { setMessage('正在本机计算相对深度…'); return; }
        if (data.status !== 'done') { stop('深度计算失败，请检查网络后重试。'); return; }
        try {
          if (data.width !== width || data.height !== height || data.pixels.length !== width * height) throw new Error('深度图尺寸与原图不匹配。');
          const output = ctx.createImageData(width, height);
          data.pixels.forEach((value, index) => {
            const offset = index * 4;
            output.data[offset] = output.data[offset + 1] = output.data[offset + 2] = value;
            output.data[offset + 3] = 255;
          });
          ctx.putImageData(output, 0, 0);
          const png = canvas.toDataURL('image/png');
          if (!png.startsWith('data:image/png;base64,')) throw new Error('无法导出深度 PNG。');
          setResult({ png, width, height });
          stop('计算完成。');
        } catch (error) {
          stop(error instanceof Error ? error.message : '无法导出深度图。');
        }
      };
      task.postMessage({ pixels, width, height }, [pixels.buffer]);
    } catch (error) {
      stop(error instanceof Error ? error.message : '无法启动深度计算。');
    }
  }

  return <div className="space-y-3">
    <div className="grid gap-3 sm:grid-cols-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={image} src={src} crossOrigin="anonymous" alt="深度提取原图" className="mx-auto max-h-[60vh] max-w-full rounded object-contain"
        onLoad={() => setReady(true)} onError={() => setMessage('无法读取原图。')} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {result && <img src={result.png} alt="相对深度预览" className="mx-auto max-h-[60vh] max-w-full rounded object-contain" />}
    </div>
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {running ? <button type="button" className="rounded bg-slate-700 px-3 py-2" onClick={() => stop('已取消深度计算。')}>取消</button>
        : <button type="button" disabled={!ready} className="rounded bg-sky-700 px-3 py-2 disabled:opacity-50" onClick={start}>提取深度</button>}
      {result && <button type="button" className="rounded bg-sky-700 px-3 py-2" onClick={() => onExport(result.png, result.width, result.height)}>输出深度图节点</button>}
      <span role="status" className="text-slate-300">{message || '在浏览器本机计算，出图不扣积分。'}</span>
    </div>
  </div>;
}

