/**
 * Outline of the area in which a device most likely lies: the places with their shares fill their rooms, the most likely
 * part that holds the wanted share is outlined. The shape is kept, only its corners are as far apart as a calm line needs.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import { insidePolygon, type Point } from './house-plan';

/** Distance of the grid (m) */
const STEP = 0.125;
/** A place stands for its surroundings (m): with a floor plan they lie close and end at the walls, otherwise far apart */
const REACH_ROOM = 0.35;
const REACH_OPEN = 0.7;
/** Smaller spots and holes only disturb (m²) */
const MIN_AREA = 0.6;
/** Several areas are fine, but each has to matter: at least this share of all of them, so there are never many */
const MIN_PART = 0.08;
/** Distance of the corners of an outline (m), the admin draws curves through them: a large area looks as calm as a small one */
const CORNER_DISTANCE = 0.4;
const MIN_CORNERS = 8;
const MAX_CELLS = 160_000;

/**
 * Found by leaving out each of 33 points of a real flat (112 m²) once: the place was inside the area in 31 cases, without
 * the points next to it in 28, without any point of its room in 32; median 26, 28 and 36 m². A circle that is right as
 * often needs about 120 m².
 */
export const AREA_SHARE = 0.95;
export const AREA_SHARPNESS = 0.6;

export type WeightedPlace = { x: number; y: number; weight: number; room?: string };

type Field = { x0: number; y0: number; nx: number; ny: number; values: Float64Array };

function fieldOf(places: WeightedPlace[], outlineOf: (room: string) => Point[] | undefined): Field | undefined {
    const most = Math.max(0, ...places.map(p => p.weight));
    const used = places.filter(p => p.weight > most / 1000);
    if (!used.length) {
        return undefined;
    }
    const margin = 3 * REACH_OPEN + 3 * STEP;
    const x0 = Math.min(...used.map(p => p.x)) - margin;
    const y0 = Math.min(...used.map(p => p.y)) - margin;
    const nx = Math.ceil((Math.max(...used.map(p => p.x)) + margin - x0) / STEP) + 1;
    const ny = Math.ceil((Math.max(...used.map(p => p.y)) + margin - y0) / STEP) + 1;
    if (nx * ny > MAX_CELLS) {
        return undefined;
    }
    const values = new Float64Array(nx * ny);
    // which cells belong to a room, found once per room
    const masks = new Map<string, Uint8Array | undefined>();
    const maskOf = (room: string): Uint8Array | undefined => {
        if (!masks.has(room)) {
            const outline = outlineOf(room);
            masks.set(
                room,
                outline &&
                    Uint8Array.from(values, (_v, c) =>
                        Number(insidePolygon([x0 + (c % nx) * STEP, y0 + Math.floor(c / nx) * STEP], outline)),
                    ),
            );
        }
        return masks.get(room);
    };
    for (const p of used) {
        const mask = p.room === undefined ? undefined : maskOf(p.room);
        const reach = mask ? REACH_ROOM : REACH_OPEN;
        const [cx, cy] = [(p.x - x0) / STEP, (p.y - y0) / STEP];
        const r = (3 * reach) / STEP;
        const cells: [number, number][] = [];
        let sum = 0;
        for (let j = Math.ceil(cy - r); j <= cy + r; j++) {
            for (let i = Math.ceil(cx - r); i <= cx + r; i++) {
                const cell = j * nx + i;
                if (!mask || mask[cell]) {
                    const d2 = ((i - cx) ** 2 + (j - cy) ** 2) * STEP ** 2;
                    const v = Math.exp(-d2 / (2 * reach ** 2));
                    cells.push([cell, v]);
                    sum += v;
                }
            }
        }
        // nothing of its share gets lost at a wall
        for (const [cell, v] of cells) {
            values[cell] += (p.weight * v) / sum;
        }
    }
    return { x0, y0, nx, ny, values };
}

// The cells that hold the wanted share as 1, the others as 0, with a soft edge so that the outline has no steps
function likeliest({ values, nx, ny, ...field }: Field, share: number): Field {
    const sorted = Float64Array.from(values).sort().reverse();
    const total = sorted.reduce((sum, v) => sum + v, 0);
    let level = 0;
    let sum = 0;
    for (const v of sorted) {
        sum += v;
        if (sum >= share * total) {
            level = v;
            break;
        }
    }
    let cells = Float64Array.from(values, v => (v > 0 && v >= level ? 1 : 0));
    for (const step of [1, nx, 1, nx]) {
        const before = cells;
        cells = before.map((v, c) => ((before[c - step] ?? 0) + 2 * v + (before[c + step] ?? 0)) / 4);
    }
    return { ...field, nx, ny, values: cells };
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
    const count = Math.max(Math.round(total / CORNER_DISTANCE), MIN_CORNERS);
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
 * @param outlineOf corners of a room if it is drawn: its places do not reach through the walls
 * @returns outlines; one inside another is a hole
 */
export function likelyArea(
    places: WeightedPlace[],
    share: number,
    outlineOf: (room: string) => Point[] | undefined = () => undefined,
): Point[][] {
    const field = fieldOf(places, outlineOf);
    if (!field) {
        return [];
    }
    const loops = outlines(likeliest(field, share), 0.5).map(loop => ({ loop, area: areaOf(loop) }));
    const least = Math.max(MIN_AREA, MIN_PART * loops.reduce((sum, l) => sum + l.area, 0));
    return loops.filter(l => l.area >= least).map(l => even(l.loop));
}
