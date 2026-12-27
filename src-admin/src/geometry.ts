/** Pure helpers for the floorplan: no React, no socket. */

export type Vec3 = [number, number, number];

/** Parses a position state value ("[x,y,z]" string or array). Returns undefined for anything else. */
export function parsePosition(val: unknown): Vec3 | undefined {
    let arr: unknown = val;
    if (typeof val === 'string') {
        if (!val.trim()) {
            return undefined;
        }
        try {
            arr = JSON.parse(val);
        } catch {
            return undefined;
        }
    }
    if (!Array.isArray(arr) || arr.length < 2) {
        return undefined;
    }
    const nums = arr.slice(0, 3).map(Number);
    if (nums.some(n => !Number.isFinite(n))) {
        return undefined;
    }
    return [nums[0], nums[1], nums[2] ?? 0];
}

/** Rounds to centimetres. */
export function roundCm(v: number): number {
    return Math.round(v * 100) / 100;
}

export function formatPosition(p: Vec3): string {
    return JSON.stringify(p.map(roundCm));
}

export function distance3(a: Vec3, b: Vec3): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Average of the defined, finite values; undefined if none. */
export function mean(values: (number | undefined | null)[]): number | undefined {
    const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0);
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : undefined;
}

export type Deviation = 'good' | 'warn' | 'bad' | 'none';

/** Relative deviation of a measured from the geometric distance: green < 15 %, yellow < 35 %, red otherwise. */
export function classifyDeviation(geometric: number, measured: number | undefined): Deviation {
    if (measured === undefined || !(geometric > 0)) {
        return 'none';
    }
    const rel = Math.abs(measured - geometric) / geometric;
    return rel < 0.15 ? 'good' : rel < 0.35 ? 'warn' : 'bad';
}

export const deviationColor: Record<Deviation, string> = {
    good: '#2e7d32',
    warn: '#ed9c00',
    bad: '#d32f2f',
    none: '#9e9e9e',
};

/**
 * Signal level of one direction between two receivers: mean of the last full hour, else the current one.
 *
 * @param hour rssiHour in dBm
 * @param raw rawRssi in dBm
 * @returns whole dB, undefined without a current value (missing, -1 or not negative)
 */
export function linkLevel(hour: number | undefined, raw: number | undefined): number | undefined {
    const valid = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v < 0 && v !== -1;
    // the single values are switched off: only the value of the last hour exists
    if (raw === undefined) {
        return valid(hour) ? Math.round(hour) : undefined;
    }
    // a silent link is reset to -1, the value of its last hour stays: it is outdated then
    if (!valid(raw)) {
        return undefined;
    }
    return Math.round(valid(hour) ? hour : raw);
}

/** Levels of both directions as "-73 / -75 dBm", a missing one as dash; undefined if both are missing. */
export function formatLevels(there: number | undefined, back: number | undefined): string | undefined {
    return there === undefined && back === undefined ? undefined : `${there ?? '–'} / ${back ?? '–'} dBm`;
}

/** Grid step in metres: 1 m, other steps only if the lines would be very close together or hardly any visible. */
export function gridStep(pxPerMetre: number): number {
    if (pxPerMetre >= 8) {
        return pxPerMetre <= 250 ? 1 : pxPerMetre <= 500 ? 0.5 : 0.1;
    }
    return [5, 10, 20, 50].find(step => step * pxPerMetre >= 8) ?? 100;
}

/** Only every n-th line gets a number, so that the numbers do not overlap. */
export function labelEvery(stepPx: number): number {
    return [1, 2, 5, 10].find(n => n * stepPx >= 30) ?? 20;
}

/** Bounding box of positions, at least 1 m wide, with margin. */
export function bounds(points: Vec3[], margin = 1): { minX: number; minY: number; maxX: number; maxY: number } {
    if (!points.length) {
        return { minX: -1, minY: -1, maxX: 6, maxY: 6 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of points) {
        minX = Math.min(minX, p[0]);
        minY = Math.min(minY, p[1]);
        maxX = Math.max(maxX, p[0]);
        maxY = Math.max(maxY, p[1]);
    }
    return {
        minX: minX - margin,
        minY: minY - margin,
        maxX: Math.max(maxX, minX + 1) + margin,
        maxY: Math.max(maxY, minY + 1) + margin,
    };
}

/** Same cleaning as the adapter's library.cleandp(id, false, true). */
export function cleanId(id: string): string {
    return id.replace(/[^0-9A-Za-z_-]/gu, '_');
}

/**
 * Free distance from a place to the next wall, as measured with a tape: to the surface of the wall. Doors count as wall.
 * Walls between rooms are drawn along their middle, outer walls along their inner side.
 *
 * @param walls walls of the floor plan
 * @param from place in metres
 * @param direction unit vector along an axis
 * @returns distance in metres, undefined without a wall in this direction
 */
export function wallDistance(
    walls: { a: [number, number]; b: [number, number]; thickness: number; exterior: boolean }[],
    from: [number, number],
    direction: [number, number],
): number | undefined {
    let nearest: number | undefined;
    for (const { a, b, thickness, exterior } of walls) {
        const [ux, uy] = [b[0] - a[0], b[1] - a[1]];
        const length = Math.hypot(ux, uy);
        const cross = direction[0] * uy - direction[1] * ux;
        if (!(length > 0) || Math.abs(cross) < length * 0.05) {
            continue; // along the wall
        }
        const [wx, wy] = [a[0] - from[0], a[1] - from[1]];
        const distance = (wx * uy - wy * ux) / cross;
        const along = (wx * direction[1] - wy * direction[0]) / cross;
        if (distance <= 0 || along < 0 || along > 1) {
            continue;
        }
        const free = Math.max(distance - (exterior ? 0 : ((thickness / 2) * length) / Math.abs(cross)), 0);
        nearest = Math.min(nearest ?? Infinity, free);
    }
    return nearest;
}

export { middleOfOpening, middleOfWall, type PlanWall } from '../../src/lib/house-plan';
