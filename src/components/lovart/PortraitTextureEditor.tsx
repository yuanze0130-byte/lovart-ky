'use client';

import { useState } from 'react';

const controls = [
  { id: 'skin', label: '皮肤纹理', less: '柔化肤质过渡，保留真实毛孔和天然特征', more: '加强真实毛孔与微纹理，避免数字锐化' },
  { id: 'hair', label: '发丝细节', less: '柔化发丝边缘，保留发束与自然轮廓', more: '增强发束层次与自然透光，保持发型和发色' },
  { id: 'fabric', label: '衣料纹理', less: '降低细纹反差，保留布料轮廓和材质', more: '增强纤维、织纹及衣褶，保留服装原色和款式' },
] as const;

const neutral = { skin: 0, hair: 0, fabric: 0 };
const presets = [
  { label: '自然', values: { skin: 15, hair: 15, fabric: 10 } },
  { label: '柔和', values: { skin: -30, hair: -15, fabric: -10 } },
  { label: '细节', values: { skin: 45, hair: 55, fabric: 50 } },
];

export function PortraitTextureEditor({ src, onCreate }: { src: string; onCreate: (prompt: string) => void }) {
  const [values, setValues] = useState(neutral);
  const [error, setError] = useState('');
  const [imageReady, setImageReady] = useState(false);
  const changed = controls.filter(({ id }) => values[id] !== 0);

  function create() {
    if (!imageReady) return;
    if (!changed.length) return;
    try {
      onCreate([
        '根据参考图调整人像材质。滑杆范围为 -100 到 +100，绝对值越大，质感变化越明显。',
        ...changed.map(({ id, label, less, more }) => `${label} ${values[id] > 0 ? '+' : ''}${values[id]}：${values[id] > 0 ? more : less}。`),
        ...controls.filter(({ id }) => values[id] === 0).map(({ label }) => `保持${label}不变。`),
        '保持人物身份、年龄、五官、表情、姿态、原构图与背景。保留原有文字和标识。',
      ].join('\n'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法创建质感调节节点。');
    }
  }

  return <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_17rem]">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={src} alt="质感调节参考原图" onLoad={() => { setImageReady(true); setError(''); }} onError={() => { setImageReady(false); setError('原图读取失败，请关闭后重试。'); }} className="mx-auto max-h-[62vh] max-w-full rounded object-contain" />
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap gap-2">
        {presets.map(({ label, values }) => <button key={label} type="button"
          className="rounded bg-slate-800 px-2 py-1" onClick={() => setValues(values)}>{label}</button>)}
        <button type="button" className="rounded bg-slate-800 px-2 py-1" onClick={() => setValues(neutral)}>重置</button>
      </div>
      {controls.map(({ id, label }) => <label key={id} className="block">
        <span className="flex justify-between"><span>{label}</span><span>{values[id] > 0 ? '+' : ''}{values[id]}</span></span>
        <input type="range" min={-100} max={100} value={values[id]} className="w-full accent-sky-400"
          onChange={(event) => setValues({ ...values, [id]: Number(event.target.value) })} />
      </label>)}
      <p className="text-slate-300">向左柔化，向右增强。设为 0 时保留原有质感。</p>
      <button type="button" disabled={!imageReady || !changed.length} className="rounded bg-sky-700 px-3 py-2 disabled:opacity-50"
        onClick={create}>创建质感调节节点</button>
      <p role="status" className="text-slate-300">{error || '在生成节点确认积分报价，出图后可与原图对比。'}</p>
    </div>
  </div>;
}

