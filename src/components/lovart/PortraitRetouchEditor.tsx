'use client';

import { useState } from 'react';

const treatments = [
  { id: 'skin', label: '肤色与瑕疵', instruction: '轻修临时性痘印和局部肤色不均，保留真实毛孔、雀斑、痣与皮肤纹理。' },
  { id: 'eyes', label: '眼周与眼神', instruction: '适度减轻眼周疲态，保留眼形和瞳色，仅恢复自然的眼部光泽。' },
  { id: 'hair', label: '发丝细节', instruction: '整理零散飞发，保持发型、发量、发色和自然发丝纹理。' },
] as const;
const intensity = {
  subtle: { label: '轻度', instruction: '做轻微修饰，保留可见的自然瑕疵和纹理。' },
  balanced: { label: '适中', instruction: '均衡修整所选部位，使变化可见但保留自然纹理。' },
  polished: { label: '精细', instruction: '细致处理所选部位的瑕疵及光影过渡，避免塑料感、锐化和过度磨皮。' },
};

export function PortraitRetouchEditor({ src, onCreate }: { src: string; onCreate: (prompt: string) => void }) {
  const [strength, setStrength] = useState<keyof typeof intensity>('subtle');
  const [selected, setSelected] = useState<string[]>(['skin']);
  const [error, setError] = useState('');
  const [imageReady, setImageReady] = useState(false);

  function create() {
    if (!imageReady) return;
    if (!selected.length) return;
    try {
      onCreate([
        '以参考图为基础进行人像精修。',
        intensity[strength].instruction,
        ...treatments.filter(({ id }) => selected.includes(id)).map(({ instruction }) => instruction),
        '保持所有人物的身份、年龄、脸型、五官比例、肤色基调、表情和姿态。保留未选部位、服装、原构图和背景，不添加文字或水印。',
      ].join('\n'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法创建精修节点。');
    }
  }

  return <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={src} alt="待精修原图" onLoad={() => { setImageReady(true); setError(''); }} onError={() => { setImageReady(false); setError('原图读取失败，请关闭后重试。'); }} className="mx-auto max-h-[62vh] max-w-full rounded object-contain" />
    <div className="space-y-4">
      <label className="block text-sm">精修强度
        <select className="mt-1 block w-full rounded bg-slate-800 p-2" value={strength}
          onChange={(event) => setStrength(event.target.value as keyof typeof intensity)}>
          {Object.entries(intensity).map(([value, preset]) => <option key={value} value={value}>{preset.label}</option>)}
        </select>
      </label>
      <fieldset className="space-y-2 text-sm">
        <legend className="mb-2">精修部位</legend>
        {treatments.map(({ id, label }) => <label key={id} className="flex items-center gap-2">
          <input type="checkbox" checked={selected.includes(id)}
            onChange={(event) => setSelected((previous) => event.target.checked ? [...previous, id] : previous.filter((item) => item !== id))} />
          {label}
        </label>)}
      </fieldset>
      <button type="button" className="rounded bg-sky-700 px-3 py-2 text-sm disabled:opacity-50"
        disabled={!imageReady || !selected.length} onClick={create}>创建精修节点</button>
      <p role="status" className="text-sm text-slate-300">{error || '在生成节点确认积分报价，出图后可在图片版本中对比原图。'}</p>
    </div>
  </div>;
}

