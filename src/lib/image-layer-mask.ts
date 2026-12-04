const MAX_MASK_SIDE = 1536;
const COLOR_TOLERANCE = 24;

// Keep both layers tied to the original pixels. A cutout service's RGB output
// may differ from the input; only its alpha is used to separate the document.
export function splitCutoutAlpha(image: HTMLImageElement, source: HTMLImageElement) {
    const scale = Math.min(1, MAX_MASK_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法读取抠图蒙版');
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const original = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let hasSubject = false, hasBackground = false;
    for (let index = 0; index < frame.data.length; index += 4) {
        const alpha = frame.data[index + 3];
        hasSubject ||= alpha > 0;
        hasBackground ||= alpha < 255;
        frame.data[index] = frame.data[index + 1] = frame.data[index + 2] = 255;
    }
    if (!hasSubject || !hasBackground) throw new Error('抠图结果没有有效的主体与透明背景，请检查结果。');
    ctx.putImageData(frame, 0, 0);
    const subjectMaskUrl = canvas.toDataURL('image/png');
    for (let index = 3; index < frame.data.length; index += 4) {
        const subject = frame.data[index] / 255;
        const sourceAlpha = original[index] / 255;
        // Source-over does not add complementary alpha. Compensate the lower
        // layer so r*a + r*b*(1-r*a) = r, retaining the original opacity.
        const denominator = 1 - sourceAlpha * subject;
        frame.data[index] = denominator > 0 ? Math.round(255 * (1 - subject) / denominator) : 0;
    }
    ctx.putImageData(frame, 0, 0);
    const backgroundMaskUrl = canvas.toDataURL('image/png');
    if (![subjectMaskUrl, backgroundMaskUrl].every((url) => url.startsWith('data:image/png;base64,'))) throw new Error('无法导出分层蒙版');
    return { subjectMaskUrl, backgroundMaskUrl };
}

export function splitSolidBackground(image: HTMLImageElement) {
    const scale = Math.min(1, MAX_MASK_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法读取原图像素');
    ctx.drawImage(image, 0, 0, width, height);
    const frame = ctx.getImageData(0, 0, width, height);
    const pixels = frame.data;
    const pixelCount = width * height;
    const corners = [0, width - 1, (height - 1) * width, pixelCount - 1];
    const channels = [0, 1, 2] as const;
    const color = channels.map((channel) => Math.round(corners.reduce((sum, corner) => sum + pixels[corner * 4 + channel], 0) / 4));
    const matchesBackground = (index: number) => {
        const offset = index * 4;
        return pixels[offset + 3] === 255 && Math.max(
            Math.abs(pixels[offset] - color[0]),
            Math.abs(pixels[offset + 1] - color[1]),
            Math.abs(pixels[offset + 2] - color[2]),
        ) <= COLOR_TOLERANCE;
    };
    if (corners.some((index) => !matchesBackground(index))) {
        throw new Error('图片四角的颜色差异较大或带透明区域，请手动勾选主体。');
    }

    const background = new Uint8Array(pixelCount);
    const queue = new Uint32Array(pixelCount);
    let count = 0;
    function visit(index: number) {
        if (background[index] || !matchesBackground(index)) return;
        background[index] = 1;
        queue[count++] = index;
    }
    for (let x = 0; x < width; x++) {
        visit(x);
        visit((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y++) {
        visit(y * width);
        visit(y * width + width - 1);
    }
    for (let next = 0; next < count; next++) {
        const index = queue[next];
        const x = index % width;
        if (x > 0) visit(index - 1);
        if (x < width - 1) visit(index + 1);
        if (index >= width) visit(index - width);
        if (index < pixelCount - width) visit(index + width);
    }
    if (count === pixelCount) throw new Error('没有找到与背景区分开的主体，请手动勾选。');

    pixels.fill(255);
    for (let index = 0; index < pixelCount; index++) pixels[index * 4 + 3] = background[index] ? 0 : 255;
    ctx.putImageData(frame, 0, 0);
    const maskUrl = canvas.toDataURL('image/png');
    if (!maskUrl.startsWith('data:image/png;base64,')) throw new Error('无法导出主体蒙版');
    const fillColor = '#' + color.map((value) => value.toString(16).padStart(2, '0')).join('');
    return { maskUrl, fillColor };
}
