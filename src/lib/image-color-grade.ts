export type ColorGrade = { brightness: number; exposure: number; contrast: number; highlights: number; shadows: number; saturation: number };
export type CubeLut = { size: number; min: number[]; max: number[]; values: Float32Array };
export const NEUTRAL_GRADE: ColorGrade = { brightness: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0 };

export function parseCubeLut(text: string): CubeLut {
    let size = 0;
    let min = [0, 0, 0];
    let max = [1, 1, 1];
    let values = new Float32Array(0);
    let offset = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.split('#')[0].trim();
        if (!line || /^TITLE\s/i.test(line)) continue;
        const [head, ...tail] = line.split(/\s+/);
        if (head === 'LUT_3D_SIZE') {
            const value = Number(tail[0]);
            if (size || tail.length !== 1 || !Number.isInteger(value) || value < 2 || value > 65) throw new Error('支持 2 至 65 级 3D LUT');
            size = value;
            values = new Float32Array(size ** 3 * 3);
            continue;
        }
        if (head === 'DOMAIN_MIN' || head === 'DOMAIN_MAX' || head === 'LUT_3D_INPUT_RANGE') {
            const limits = tail.map(Number);
            if (limits.length !== (head === 'LUT_3D_INPUT_RANGE' ? 2 : 3) || !limits.every(Number.isFinite)) throw new Error('LUT 输入范围无效');
            if (head === 'DOMAIN_MIN') min = limits;
            else if (head === 'DOMAIN_MAX') max = limits;
            else { min = Array(3).fill(limits[0]); max = Array(3).fill(limits[1]); }
            continue;
        }
        const rgb = [head, ...tail].map(Number);
        if (rgb.length !== 3 || !rgb.every((value) => Number.isFinite(Math.fround(value))) || offset + 3 > values.length) {
            throw new Error('请导入有效的 3D .cube 文件');
        }
        values.set(rgb, offset);
        offset += 3;
    }
    if (!size || offset !== values.length || min.some((value, channel) => value >= max[channel])) throw new Error('LUT 数据行数或输入范围有误');
    return { size, min, max, values };
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function applyColorGrade(pixels: Uint8ClampedArray, grade: ColorGrade, lut?: CubeLut, strength = 1) {
    const exposure = 2 ** (grade.exposure / 50);
    const contrast = 1 + grade.contrast / 100;
    const saturation = 1 + grade.saturation / 100;
    const brightness = grade.brightness / 200;
    const highlights = grade.highlights / 150;
    const shadows = grade.shadows / 150;
    const size = lut?.size || 2;
    const slice = size * size;
    const coordinate = lut ? lut.min.map((min, channel) => Float32Array.from({ length: 256 },
        (_, value) => clamp((value / 255 - min) / (lut.max[channel] - min)) * (size - 1))) : [];
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] === 0) continue;
        if (lut) {
            const r = coordinate[0][pixels[i]], g = coordinate[1][pixels[i + 1]], b = coordinate[2][pixels[i + 2]];
            const x = Math.min(size - 2, Math.floor(r)), y = Math.min(size - 2, Math.floor(g)), z = Math.min(size - 2, Math.floor(b));
            const red = r - x, green = g - y, blue = b - z;
            for (let channel = 0; channel < 3; channel++) {
                const index = (x + y * size + z * slice) * 3 + channel;
                const table = lut.values;
                const low = mix(mix(table[index], table[index + 3], red), mix(table[index + size * 3], table[index + (size + 1) * 3], red), green);
                const high = mix(mix(table[index + slice * 3], table[index + (slice + 1) * 3], red), mix(table[index + (slice + size) * 3], table[index + (slice + size + 1) * 3], red), green);
                pixels[i + channel] = mix(pixels[i + channel], clamp(mix(low, high, blue)) * 255, strength);
            }
            continue;
        }
        const luminance = (pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722) / 255;
        const lift = brightness + highlights * luminance ** 2 + shadows * (1 - luminance) ** 2;
        for (let channel = 0; channel < 3; channel++) {
            const color = mix(luminance, pixels[i + channel] / 255, saturation);
            pixels[i + channel] = ((color * exposure - 0.5) * contrast + 0.5 + lift) * 255;
        }
    }
}
