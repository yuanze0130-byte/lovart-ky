export type MaskedImageAction = 'expand' | 'move' | 'text' | 'erase' | 'inpaint';

export type BackgroundFillInput = { source: string; mask: string; sourceNodeId: string; sourceVersionId: string; action?: MaskedImageAction };

export function backgroundFillPrompt(prompt: string, mode?: MaskedImageAction) {
    return [prompt.trim(),
        'Reference 1 is the source image and reference 2 is a black-and-white mask.',
        mode === 'inpaint' ? 'Apply the requested edit only inside the white region of the mask. Preserve all content outside it and retain the original framing.'
            : mode === 'move' ? 'Move the selected subject from its original location to the specified destination. Only edit within the two white areas of the mask.'
            : mode === 'text' ? 'Replace the specified lettering within the white region. Preserve the existing background and artwork.'
            : mode === 'expand' ? 'Extend the scene into the white region. Preserve the exact layout and framing of the existing image inside the padded canvas.'
            : 'Remove the subject in the white region and reconstruct the obscured background. Preserve the original framing and surrounding structure.'
    ].join('\n');
}

async function decode(source: string) {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = source;
    await image.decode();
    return image;
}

export async function applyImageBackgroundFill(source: string, mask: string, generated: string) {
    const [original, selection, fill] = await Promise.all([decode(source), decode(mask), decode(generated)]);
    const width = original.naturalWidth;
    const height = original.naturalHeight;
    // The editor may downsample the mask and round its shorter edge to a pixel.
    const maskScale = Math.max(selection.naturalWidth, selection.naturalHeight) / Math.max(width, height);
    if (Math.abs(selection.naturalWidth - width * maskScale) > 1
        || Math.abs(selection.naturalHeight - height * maskScale) > 1) {
        throw new Error('蒙版画幅与原图不一致，无法补全背景');
    }
    if (Math.abs(fill.naturalWidth * height / fill.naturalHeight - width) > Math.max(1, width / fill.naturalHeight)) {
        throw new Error('补全图片画幅与原图不一致，无法对齐蒙版');
    }
    const patch = document.createElement('canvas');
    patch.width = width;
    patch.height = height;
    const ctx = patch.getContext('2d');
    if (!ctx) throw new Error('无法创建背景补全画布');
    ctx.drawImage(selection, 0, 0, width, height);
    const alpha = ctx.getImageData(0, 0, width, height);
    for (let index = 0; index < alpha.data.length; index += 4) {
        alpha.data[index + 3] = alpha.data[index] * alpha.data[index + 3] / 255;
    }
    ctx.putImageData(alpha, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(fill, 0, 0, width, height);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.drawImage(original, 0, 0);
    const result = patch.toDataURL('image/png');
    if (!result.startsWith('data:image/png;base64,')) throw new Error('无法导出背景补全结果');
    return result;
}
