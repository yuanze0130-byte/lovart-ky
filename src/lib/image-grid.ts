export type ImageGridOptions = { xLines?: number[]; yLines?: number[]; gap?: number };

export function getImageGridCells(width: number, height: number, rows: number, columns: number, options: ImageGridOptions = {}) {
    if (![width, height, rows, columns].every(Number.isSafeInteger)
        || rows < 1 || columns < 1 || rows > 6 || columns > 6
        || rows * columns < 2 || rows * columns > 16 || columns > width || rows > height) {
        throw new Error('切分需有 2 至 16 格，且行列数不能超过图片像素尺寸。');
    }
    const gap = options.gap ?? 0;
    if (!Number.isSafeInteger(gap) || gap < 0) throw new Error('间隔必须是非负整数像素。');
    function boundaries(length: number, divisions: number, lines?: number[]) {
        const cuts = lines ?? Array.from({ length: divisions - 1 }, (_, index) => Math.floor((index + 1) * length / divisions));
        const edges = [0, ...cuts, length];
        if (cuts.length !== divisions - 1 || edges.some((edge, index) => !Number.isSafeInteger(edge) || (index > 0 && edge <= edges[index - 1]))) {
            throw new Error('分割线必须按顺序排列，且位于图片内部。');
        }
        return edges;
    }
    const xs = boundaries(width, columns, options.xLines);
    const ys = boundaries(height, rows, options.yLines);
    const before = Math.floor(gap / 2);
    const after = gap - before;
    return Array.from({ length: rows * columns }, (_, index) => {
        const row = Math.floor(index / columns);
        const column = index % columns;
        const x = xs[column] + (column > 0 ? after : 0);
        const y = ys[row] + (row > 0 ? after : 0);
        const right = xs[column + 1] - (column < columns - 1 ? before : 0);
        const bottom = ys[row + 1] - (row < rows - 1 ? before : 0);
        if (right <= x || bottom <= y) throw new Error('间隔过大，至少有一个切片没有剩余像素。');
        return { row, column, x, y, width: right - x, height: bottom - y };
    });
}

