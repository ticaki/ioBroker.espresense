/** Closed curve through all points (Catmull-Rom as Bézier), for the attribute d of a path. */
export function smoothPath(points: [number, number][]): string {
    const n = points.length;
    const at = (i: number): [number, number] => points[(i + n) % n];
    const f = (v: number): string => v.toFixed(1);
    const curves = points.map((p, i) => {
        const [before, next, after] = [at(i - 1), at(i + 1), at(i + 2)];
        const c1 = [p[0] + (next[0] - before[0]) / 6, p[1] + (next[1] - before[1]) / 6];
        const c2 = [next[0] - (after[0] - p[0]) / 6, next[1] - (after[1] - p[1]) / 6];
        return `C ${[...c1, ...c2, ...next].map(f).join(' ')}`;
    });
    return n < 3 ? '' : `M ${f(points[0][0])} ${f(points[0][1])} ${curves.join(' ')} Z`;
}
