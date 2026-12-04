'use client';

import { useEffect, useRef, useState } from 'react';

interface View {
  yaw: number;
  pitch: number;
  fov: number;
}

export function PanoramaCaptureEditor({ src, onExport, onGeneratePanorama }: {
  src: string;
  onExport: (png: string, width: number, height: number) => void;
  onGeneratePanorama?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const draw = useRef<((view: View) => HTMLCanvasElement) | null>(null);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const [view, setView] = useState<View>({ yaw: 0, pitch: 0, fov: 65 });
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('正在载入全景图…');
  const [wrongRatio, setWrongRatio] = useState(false);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let stopped = false;
    let dispose: (() => void) | undefined;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = src;
    async function init() {
      try {
        await image.decode();
        if (stopped || !container) return;
        if (Math.abs(image.naturalWidth / image.naturalHeight - 2) > .025) {
          setWrongRatio(true);
          setStatus('需要一张 2:1 等距柱状全景图。');
          return;
        }
        const THREE = await import('three');
        if (stopped) return;
        const renderer = new THREE.WebGLRenderer({ antialias: true });
        const texture = new THREE.Texture(image);
        const geometry = new THREE.SphereGeometry(100, 64, 32);
        const material = new THREE.MeshBasicMaterial({ map: texture });
        dispose = () => {
          renderer.domElement.remove();
          geometry.dispose();
          material.dispose();
          texture.dispose();
          renderer.dispose();
        };
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        geometry.scale(-1, 1, 1);
        const scene = new THREE.Scene();
        scene.add(new THREE.Mesh(geometry, material));
        const camera = new THREE.PerspectiveCamera(65, 16 / 9, .1, 200);
        renderer.setSize(1280, 720, false);
        renderer.domElement.className = 'block size-full';
        container.appendChild(renderer.domElement);
        draw.current = (next) => {
          camera.rotation.order = 'YXZ';
          camera.rotation.set(THREE.MathUtils.degToRad(next.pitch), THREE.MathUtils.degToRad(next.yaw), 0);
          camera.fov = next.fov;
          camera.updateProjectionMatrix();
          renderer.render(scene, camera);
          return renderer.domElement;
        };
        setReady(true);
        setStatus('');
      } catch {
        dispose?.();
        dispose = undefined;
        if (!stopped) setStatus('全景无法显示，请检查图片权限和浏览器 WebGL 支持。');
      }
    }
    void init();
    return () => { stopped = true; draw.current = null; dispose?.(); };
  }, [src]);

  useEffect(() => { if (ready) draw.current?.(view); }, [ready, view]);

  function capture() {
    try {
      const canvas = draw.current?.(view);
      const png = canvas?.toDataURL('image/png');
      if (!canvas || !png?.startsWith('data:image/png;base64,')) throw new Error('无法截取当前视角。');
      onExport(png, canvas.width, canvas.height);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '无法截取当前视角。');
    }
  }

  return <div className="space-y-3">
    <div ref={host} role="img" aria-label="360 度全景预览"
      className="mx-auto aspect-video max-h-[65vh] w-full max-w-[115vh] touch-none overflow-hidden rounded bg-slate-900 cursor-grab active:cursor-grabbing"
      onPointerDown={(event) => {
        if (!ready || !event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, view };
      }}
      onPointerMove={(event) => {
        if (!drag.current || !event.isPrimary) return;
        const start = drag.current;
        setView({
          ...start.view,
          yaw: ((start.view.yaw + (event.clientX - start.x) * .3 + 180) % 360 + 360) % 360 - 180,
          pitch: Math.max(-85, Math.min(85, start.view.pitch + (event.clientY - start.y) * .3)),
        });
      }}
      onLostPointerCapture={() => { drag.current = null; }} />
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {ready && <>
        {([['yaw', '水平', -180, 180], ['pitch', '俯仰', -85, 85], ['fov', '视野', 30, 100]] as const).map(([key, label, min, max]) => (
          <label key={key} className="flex items-center gap-2">{label}
            <input type="range" min={min} max={max} value={view[key]} onChange={(event) => setView({ ...view, [key]: Number(event.target.value) })} />
          </label>
        ))}
        <button type="button" className="rounded bg-sky-700 px-3 py-2" onClick={capture}>截图到画布</button>
      </>}
      {wrongRatio && onGeneratePanorama && <button type="button" className="rounded bg-slate-700 px-3 py-2" onClick={onGeneratePanorama}>打开全景生成</button>}
      <span role="status" className="text-slate-300">{status}</span>
    </div>
  </div>;
}

