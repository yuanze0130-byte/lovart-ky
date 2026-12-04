import { useEffect, useRef, useState } from 'react';
import { applyColorGrade, NEUTRAL_GRADE, parseCubeLut, type ColorGrade, type CubeLut } from '@/lib/image-color-grade';

export type ColorGradeMode = 'color-grade' | 'lut-grade';

const controls: Array<[keyof ColorGrade, string]> = [
    ['brightness', '亮度'], ['exposure', '曝光'], ['contrast', '对比度'],
    ['highlights', '高光'], ['shadows', '阴影'], ['saturation', '饱和度'],
];

type Props = {
    src: string;
    mode: ColorGradeMode;
    onExport: (png: string, width: number, height: number) => void;
};

export function ImageColorGrade({ src, mode, onExport }: Props) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [image, setImage] = useState<HTMLImageElement>();
    const [grade, setGrade] = useState(NEUTRAL_GRADE);
    const [lut, setLut] = useState<{ name: string; table: CubeLut }>();
    const [strength, setStrength] = useState(100);
    const [original, setOriginal] = useState(false);
    const [error, setError] = useState('');
    const [exporting, setExporting] = useState(false);
    const [loadingLut, setLoadingLut] = useState(false);
    const busy = useRef(false);
    const mounted = useRef(false);
    const ready = Boolean(image && (mode === 'color-grade' || lut));

    useEffect(() => {
        mounted.current = true;
        const input = new Image();
        input.crossOrigin = 'anonymous';
        input.onload = () => setImage(input);
        input.onerror = () => setError('无法加载原图');
        input.src = src;
        return () => { mounted.current = false; input.onload = null; input.onerror = null; };
    }, [src]);

    useEffect(() => {
        if (!image || !canvas.current) return;
        const preview = canvas.current;
        const ratio = Math.min(1, 800 / Math.max(image.naturalWidth, image.naturalHeight));
        const ctx = preview.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        const frame = requestAnimationFrame(() => {
            preview.width = Math.max(1, Math.round(image.naturalWidth * ratio));
            preview.height = Math.max(1, Math.round(image.naturalHeight * ratio));
            try {
                ctx.drawImage(image, 0, 0, preview.width, preview.height);
                if (original) return;
                const data = ctx.getImageData(0, 0, preview.width, preview.height);
                applyColorGrade(data.data, grade, lut?.table, strength / 100);
                ctx.putImageData(data, 0, 0);
            } catch {
                setError('无法读取原图像素');
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [image, grade, lut, strength, original]);

    async function loadLut(file: File) {
        setLoadingLut(true);
        setError('');
        try {
            if (file.size > 16 * 1024 * 1024) throw new Error('LUT 文件需小于 16 MB');
            const table = parseCubeLut(await file.text());
            if (mounted.current) { setLut({ name: file.name, table }); setOriginal(false); }
        } catch (reason) {
            if (mounted.current) setError(reason instanceof Error ? reason.message : '无法读取 LUT');
        } finally {
            if (mounted.current) setLoadingLut(false);
        }
    }

    async function exportResult() {
        if (!image || !ready || busy.current || loadingLut) return;
        busy.current = true;
        setExporting(true);
        setError('');
        try {
            const output = document.createElement('canvas');
            output.width = image.naturalWidth;
            output.height = image.naturalHeight;
            const ctx = output.getContext('2d', { willReadFrequently: true });
            if (!ctx) throw new Error('无法创建导出画布');
            ctx.drawImage(image, 0, 0);
            const step = Math.max(1, Math.floor(524288 / output.width));
            for (let row = 0; row < output.height; row += step) {
                await new Promise(requestAnimationFrame);
                if (!mounted.current) return;
                const pixels = ctx.getImageData(0, row, output.width, Math.min(step, output.height - row));
                applyColorGrade(pixels.data, grade, lut?.table, strength / 100);
                ctx.putImageData(pixels, 0, row);
            }
            const png = output.toDataURL('image/png');
            if (!png.startsWith('data:image/png;base64,')) throw new Error('图片尺寸超出浏览器导出限制');
            onExport(png, output.width, output.height);
        } catch (reason) {
            if (mounted.current) setError(reason instanceof Error ? reason.message : '导出失败');
        } finally {
            busy.current = false;
            if (mounted.current) setExporting(false);
        }
    }

    const button = 'rounded-md border border-white/20 px-3 py-2 text-sm hover:bg-white/10 disabled:opacity-50';
    return (
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="min-w-0">
                <canvas ref={canvas} aria-label="调色预览" className="mx-auto block max-h-[64vh] max-w-full object-contain" />
            </div>
            <div className="space-y-4">
                {mode === 'color-grade' ? controls.map(([key, label]) => (
                    <label key={key} className="block text-sm">
                        <span className="flex justify-between">{label}<output>{grade[key]}</output></span>
                        <input type="range" min={-100} max={100} value={grade[key]} disabled={exporting} className="w-full accent-sky-400"
                            onChange={(event) => { setGrade({ ...grade, [key]: Number(event.target.value) }); setOriginal(false); }} />
                    </label>
                )) : <>
                    <label className="block text-sm">导入 3D .cube 文件
                        <input type="file" accept=".cube" disabled={exporting || loadingLut} className="mt-2 block w-full text-xs"
                            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void loadLut(file); }} />
                    </label>
                    {lut && <p className="break-all text-xs text-slate-300">{lut.name} · {lut.table.size}³</p>}
                    <label className="block text-sm">强度 {strength}%
                        <input type="range" min={0} max={100} value={strength} disabled={!lut || exporting} className="w-full accent-sky-400"
                            onChange={(event) => { setStrength(Number(event.target.value)); setOriginal(false); }} />
                    </label>
                </>}
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} aria-pressed={original} disabled={!image} onClick={() => setOriginal(!original)}>{original ? '查看效果' : '查看原图'}</button>
                    {mode === 'color-grade' && <button type="button" className={button} disabled={exporting} onClick={() => { setGrade(NEUTRAL_GRADE); setOriginal(false); }}>重置</button>}
                    <button type="button" className={button} disabled={!ready || exporting || loadingLut} onClick={() => void exportResult()}>{exporting ? '正在导出…' : '应用到画布'}</button>
                </div>
                {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
            </div>
        </div>
    );
}
