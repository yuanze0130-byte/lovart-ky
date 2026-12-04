export type ImageSelectionShape = 'rectangle' | 'ellipse' | 'polygon';
export type ImageSelectionPoint = { x: number; y: number };

type ImageSelection = {
    shape: ImageSelectionShape;
    bounds: { x: number; y: number; width: number; height: number };
    points: ImageSelectionPoint[];
};

export function createImageSelectionMask(width: number, height: number, selection: ImageSelection): string {
    const scale = Math.min(1, 1024 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建选区蒙版');
    ctx.scale(canvas.width / width, canvas.height / height);
    ctx.fillStyle = '#fff';
    const x = Math.min(selection.bounds.x, width - 1);
    const y = Math.min(selection.bounds.y, height - 1);
    const w = Math.min(selection.bounds.width, width - x);
    const h = Math.min(selection.bounds.height, height - y);

    if (selection.shape === 'rectangle') {
        ctx.fillRect(x, y, w, h);
    } else {
        ctx.beginPath();
        if (selection.shape === 'ellipse') {
            ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
        } else {
            selection.points.forEach((point, index) => {
                if (index === 0) ctx.moveTo(point.x * width, point.y * height);
                else ctx.lineTo(point.x * width, point.y * height);
            });
            ctx.closePath();
        }
        ctx.fill();
    }

    return canvas.toDataURL('image/png');
}

export function cropImageOutline(image: HTMLImageElement, points: ImageSelectionPoint[]) {
    if (points.length < 3 || points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1)) {
        throw new Error('请先勾出至少三个有效的轮廓点。');
    }
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const left = Math.floor(Math.min(...points.map(({ x }) => x)) * width);
    const top = Math.floor(Math.min(...points.map(({ y }) => y)) * height);
    const right = Math.ceil(Math.max(...points.map(({ x }) => x)) * width);
    const bottom = Math.ceil(Math.max(...points.map(({ y }) => y)) * height);
    const canvas = document.createElement('canvas');
    canvas.width = right - left;
    canvas.height = bottom - top;
    const ctx = canvas.getContext('2d');
    if (!ctx || !canvas.width || !canvas.height) throw new Error('选区为空，无法裁切。');
    ctx.beginPath();
    points.forEach((point, index) => {
        const x = point.x * width - left;
        const y = point.y * height - top;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(image, -left, -top);
    const png = canvas.toDataURL('image/png');
    if (!png.startsWith('data:image/png;base64,')) throw new Error('图片尺寸超出浏览器导出限制');
    return { imageData: png, width: canvas.width, height: canvas.height };
}
