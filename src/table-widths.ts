export const MIN_WIDTH = 32;
/** The width of a column without one, as the min-width in _quill.less of boeneo. */
export const DEFAULT_WIDTH = 112;

export function isWidth(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= MIN_WIDTH;
}

/** Returns the width of each column, i.e. the first one going down the rows. */
export function getColumnWidths(rows: (number | undefined)[][]): (number | undefined)[] {
    const count = Math.max(0, ...rows.map((row) => row.length));
    return Array.from({ length: count }, (_, i) => rows.find((row) => row[i] != null)?.[i]);
}

/** Returns the index of the nearest edge within reach of x, or -1 if none. */
export function findEdge(edges: number[], x: number, reach: number): number {
    const distances = edges.map((edge) => Math.abs(edge - x));
    const nearest = Math.min(...distances);
    return nearest <= reach ? distances.indexOf(nearest) : -1;
}

export function resizeWidth(width: number, change: number): number {
    return Math.max(MIN_WIDTH, Math.round(width + change));
}
