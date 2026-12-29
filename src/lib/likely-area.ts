/**
 * Outline of the area in which a device most likely lies: the places with their shares are blurred, so that no single
 * place makes an arm, and cut at the level that encloses the wanted share.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import type { Point } from './house-plan';

/** Distance of the grid (m) */
const STEP = 0.25;
/** Blur (m): about the distance of the places, smaller details are chance */
const BLUR = 0.7;
/** Smaller spots and holes only disturb (m²) */
const MIN_AREA = 0.6;
/** Distance of the corners of the outline (m), the admin draws curves through them */
const CORNERS = 0.6;
const MAX_CELLS = 40_000;

/**
 * Found by leaving out each of 33 points of a real flat (112 m²) once: with these the place was inside the area in 94 % of
 * the cases, 85 % without the points next to it, median 30 m². A circle that is right as often needs about 120 m².
 */
export const AREA_SHARE = 0.9;
export const AREA_SHARPNESS = 0.6;

export type WeightedPlace = { x: number; y: number; weight: number };

type Field = { x0: number; y0: number; nx: number; ny: number; values: Float64Array };

function fieldOf(places: WeightedPlace[]): Field | undefined {
    const most = Math.max(0, ...places.map(p => p.weight));
    const used = places.filter(p => p.weight > most / 1000);
    if (!used.length) {
        return undefined;
    }
    const reach = 3 * BLUR;
    const x0 = Math.min(...used.map(p => p.x)) - reach - STEP;
    const y0 = Math.min(...used.map(p => p.y)) - reach - STEP;
    const nx = Math.ceil((Math.max(...used.map(p => p.x)) + reach + STEP - x0) / STEP) + 1;
    const ny = Math.ceil((Math.max(...used.map(p => p.y)) + reach + STEP - y0) / STEP) + 1;
    if (nx * ny > MAX_CELLS) {
        return undefined;
    }
    const values = new Float64Array(nx * ny);
    for (const p of used) {
        const [cx, cy] = [(p.x - x0) / STEP, (p.y - y0) / STEP];
        const r = reach / STEP;
        for (let j = Math.ceil(cy - r); j <= cy + r; j++) {
            for (let i = Math.ceil(cx - r); i <= cx + r; i++) {
                const d2 = ((i - cx) ** 2 + (j - cy) ** 2) * STEP ** 2;
                values[j * nx + i] += p.weight * Math.exp(-d2 / (2 * BLUR ** 2));
            }
        }
    }
    return { x0, y0, nx, ny, values };
}

// Level above which the wanted share lies
function levelOf(values: Float64Array, share: number): number {
    const sorted = Float64Array.from(values).sort().reverse();
    const total = sorted.reduce((sum, v) => sum + v, 0);
    let sum = 0;
    for (const v of sorted) {
        sum += v;
        if (sum >= share * total) {
            return v;
        }
    }
    return 0;
}

// Closed outlines at a level (marching squares). The border of the field is always below it.
function outlines({ x0, y0, nx, ny, values }: Field, level: number): Point[][] {
    // every edge of the grid is crossed at most once: it is the key of the corner on it
    const next = new Map<number, number>();
    const corner = (edge: number): Point => {
        const from = edge >> 1;
        const to = edge & 1 ? from + nx : from + 1;
        const t = (level - values[from]) / (values[to] - values[from]);
        const [i, j] = [from % nx, Math.floor(from / nx)];
        return [x0 + (i + (edge & 1 ? 0 : t)) * STEP, y0 + (j + (edge & 1 ? t : 0)) * STEP];
    };
    for (let j = 0; j < ny - 1; j++) {
        for (let i = 0; i < nx - 1; i++) {
            const at = j * nx + i;
            const inside = [at, at + 1, at + nx + 1, at + nx].map(c => values[c] >= level);
            // edges of this cell counterclockwise: bottom, right, top, left
            const edges = [2 * at, 2 * (at + 1) + 1, 2 * (at + nx), 2 * at + 1];
            const out: number[] = [];
            const into: number[] = [];
            for (let e = 0; e < 4; e++) {
                if (inside[e] && !inside[(e + 1) % 4]) {
                    out.push(e);
                } else if (!inside[e] && inside[(e + 1) % 4]) {
                    into.push(e);
                }
            }
            // the area lies to the left: from where it is left to where it is entered again, corners stay apart
            for (const e of out) {
                const back = into.reduce((a, b) => ((e - a + 4) % 4 < (e - b + 4) % 4 ? a : b));
                next.set(edges[e], edges[back]);
            }
        }
    }
    const result: Point[][] = [];
    while (next.size) {
        const loop: Point[] = [];
        let [edge] = next.keys();
        for (let to = next.get(edge); to !== undefined; to = next.get(edge)) {
            loop.push(corner(edge));
            next.delete(edge);
            edge = to;
        }
        result.push(loop);
    }
    return result;
}

function areaOf(points: Point[]): number {
    return (
        Math.abs(
            points.reduce((sum, [x, y], i) => {
                const [u, v] = points[(i + 1) % points.length];
                return sum + x * v - u * y;
            }, 0),
        ) / 2
    );
}

// Corners at even distances along the outline
function even(loop: Point[]): Point[] {
    const lengths = loop.map((a, i) => {
        const b = loop[(i + 1) % loop.length];
        return Math.hypot(b[0] - a[0], b[1] - a[1]);
    });
    const total = lengths.reduce((sum, l) => sum + l, 0);
    const count = Math.max(Math.round(total / CORNERS), 6);
    const result: Point[] = [];
    let i = 0;
    let passed = 0;
    for (let k = 0; k < count; k++) {
        const at = (k * total) / count;
        while (i < loop.length - 1 && passed + lengths[i] < at) {
            passed += lengths[i++];
        }
        const [a, b] = [loop[i], loop[(i + 1) % loop.length]];
        const t = lengths[i] ? Math.min((at - passed) / lengths[i], 1) : 0;
        result.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])].map(v => Math.round(v * 100) / 100) as Point);
    }
    return result;
}

/**
 * Area that encloses a share of all places.
 *
 * @param places places of one floor with their weight
 * @param share wanted share, 0..1
 * @returns outlines; one inside another is a hole
 */
export function likelyArea(places: WeightedPlace[], share: number): Point[][] {
    const field = fieldOf(places);
    if (!field) {
        return [];
    }
    return outlines(field, levelOf(field.values, share))
        .filter(loop => areaOf(loop) >= MIN_AREA)
        .map(even);
}
