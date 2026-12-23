/**
 * Points of one device estimated for another one. Where both devices recorded a point at exactly the same place (a
 * base: the suggestion was taken over without moving it), the difference between the devices is known. The other points of
 * the first device are converted with it until the second device recorded them itself:
 *
 * - one value for all receivers: the mean difference of the base, as the receivers differ by fading more than by device;
 * - in a room with a base the first base of this room, else the first base of all;
 * - with three bases or more the median of all bases, if it predicts the bases better (each base is left out once).
 *
 * A real measurement always wins over an estimated one. Pure logic without adapter dependencies.
 */

import type { LearnedPoint, Signals } from './fingerprint';

export type DevicePoint = LearnedPoint & { device: string; time: number };

/** Places closer than this are the same place (m). */
const SAME_PLACE = 0.011;

export type Base = {
    room: string;
    time: number;
    /** target minus source per receiver both heard (dB) */
    diff: { [receiver: string]: number };
};

/** which base: of the own room or the median of all */
export type Method = 'room' | 'median';

export type Conversion = { bases: Base[]; method: Method };

const same = (a: { x: number; y: number }, b: { x: number; y: number }): boolean =>
    Math.abs(a.x - b.x) < SAME_PLACE && Math.abs(a.y - b.y) < SAME_PLACE;

function difference(target: Signals, source: Signals): { [receiver: string]: number } {
    const diff: { [receiver: string]: number } = {};
    for (const [r, t] of Object.entries(target)) {
        const s = source[r];
        if (t.heard && s?.heard) {
            diff[r] = t.rssi - s.rssi;
        }
    }
    return diff;
}

/**
 * Bases between two devices, oldest first.
 *
 * @param points all points
 * @param source device whose points are converted
 * @param target device they are converted for
 * @returns the bases
 */
export function basesOf(points: DevicePoint[], source: string, target: string): Base[] {
    const bases: Base[] = [];
    // places of walks are too coarse to be a base
    for (const t of points.filter(p => p.device === target && !p.walk)) {
        const s = points.find(p => p.device === source && !p.walk && same(p, t));
        if (s) {
            const diff = difference(t.signals, s.signals);
            if (Object.keys(diff).length) {
                bases.push({ room: t.room, time: Math.max(t.time, s.time), diff });
            }
        }
    }
    return bases.sort((a, b) => a.time - b.time);
}

const median = (values: number[]): number => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const meanOf = (diff: { [receiver: string]: number }): number => {
    const values = Object.values(diff);
    return values.reduce((a, b) => a + b, 0) / values.length;
};

/**
 * Difference to use for a point in a room.
 *
 * @param bases bases, oldest first
 * @param room room of the point
 * @param method how to combine the bases
 * @returns dB for all receivers; undefined without bases
 */
export function differenceFor(bases: Base[], room: string, method: Method): number | undefined {
    if (!bases.length) {
        return undefined;
    }
    if (method === 'room') {
        return meanOf((bases.find(b => b.room === room) ?? bases[0]).diff);
    }
    return median(bases.map(b => meanOf(b.diff)));
}

/**
 * How well a difference predicts a base.
 *
 * @param predicted difference used for all receivers
 * @param actual difference of the base
 * @returns squared errors and their number
 */
function miss(predicted: number, actual: { [receiver: string]: number }): [number, number] {
    const values = Object.values(actual);
    return [values.reduce((sum, d) => sum + (predicted - d) ** 2, 0), values.length];
}

/**
 * Bases and the way to use them: with three bases or more each one is left out once and predicted from the others.
 *
 * @param points all points
 * @param source device whose points are converted
 * @param target device they are converted for
 * @returns undefined without bases
 */
export function conversionOf(points: DevicePoint[], source: string, target: string): Conversion | undefined {
    const bases = basesOf(points, source, target);
    if (!bases.length) {
        return undefined;
    }
    if (bases.length < 3) {
        return { bases, method: 'room' };
    }
    const methods: Method[] = ['room', 'median'];
    const total = Object.fromEntries(methods.map(m => [m, [0, 0]])) as Record<Method, number[]>;
    bases.forEach((base, i) => {
        const others = bases.filter((_, k) => k !== i);
        for (const method of methods) {
            const predicted = differenceFor(others, base.room, method);
            if (predicted !== undefined) {
                const [sum, n] = miss(predicted, base.diff);
                total[method][0] += sum;
                total[method][1] += n;
            }
        }
    });
    const rms = (t: number[]): number => (t[1] ? Math.sqrt(t[0] / t[1]) : Infinity);
    return { bases, method: rms(total.median) < rms(total.room) ? 'median' : 'room' };
}

/**
 * Points for comparing the signals of a device: its own points, and the points of the other devices converted where
 * bases between them exist. Points of other devices without bases stay as they are.
 *
 * @param points all points
 * @param target the device
 * @returns the points, and whether anything was converted
 */
export function pointsFor(points: DevicePoint[], target: string): { points: DevicePoint[]; converted: number } {
    const own = points.filter(p => p.device === target);
    const conversions = new Map<string, Conversion | undefined>();
    let converted = 0;
    const result: DevicePoint[] = [...own];
    for (const p of points) {
        if (p.device === target) {
            continue;
        }
        // a real measurement at the same place wins
        if (!p.walk && own.some(o => !o.walk && same(o, p))) {
            continue;
        }
        if (!conversions.has(p.device)) {
            conversions.set(p.device, conversionOf(points, p.device, target));
        }
        const conversion = conversions.get(p.device);
        const diff = conversion && differenceFor(conversion.bases, p.room, conversion.method);
        if (diff === undefined) {
            result.push(p);
            continue;
        }
        const signals: Signals = Object.fromEntries(
            Object.entries(p.signals).map(([r, s]) => [
                r,
                s.heard ? { ...s, rssi: Math.round((s.rssi + diff) * 10) / 10 } : s,
            ]),
        );
        result.push({ ...p, id: `${p.id}~${target}`, device: target, signals });
        converted++;
    }
    return { points: result, converted };
}
