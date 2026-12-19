/**
 * Comparison of the current signal strengths of a device with those learned at known places.
 *
 * Distances calculated from signal strengths are wrong behind walls, but the pattern of the signal strengths over all
 * receivers is characteristic for a place. Pure logic without adapter dependencies so it can be unit tested.
 */

/** What one receiver says about a device. A receiver that was offline has no entry at all. */
export type ReceiverSignal =
    /** mean raw signal strength without any correction in dBm, its standard deviation and the number of packets */
    | { heard: true; rssi: number; sd: number; n: number }
    /** the receiver was working but did not hear the device */
    | { heard: false };

/** receiver (room id) -> signal */
export type Signals = { [receiver: string]: ReceiverSignal };

export type LearnedPoint = {
    id: string;
    /** room id */
    room: string;
    /** metres, coordinates of the floorplan */
    x: number;
    y: number;
    signals: Signals;
};

/** A learned point used for a result. */
export type PointMatch = {
    point: LearnedPoint;
    /** deviation in units of the expected deviation: 1 = as good as can be expected */
    deviation: number;
    /** share of the point in the position */
    weight: number;
};

export type RoomMatch = { room: string; deviation: number };

export type Estimate = {
    x: number;
    y: number;
    /** expected deviation in metres */
    uncertainty: number;
    /** deviation of the best place in the room */
    deviation: number;
    /** points behind the position, largest share first */
    points: PointMatch[];
};

export type FingerprintResult = {
    /** rooms, best first */
    rooms: RoomMatch[];
    /** receivers that could be compared */
    receivers: number;
    /** position if the device is in this room; undefined if the room has no comparable point */
    estimate(room: string): Estimate | undefined;
};

/** Expected deviation of a signal strength from the learned one: posture, body, furniture, doors (dB). */
const SIGMA_DB = 5;
/** Other devices and postures are louder or quieter at all receivers: expected (soft) and largest common offset (dB). */
const OFFSET_SIGMA_DB = 5;
const OFFSET_MAX_DB = 10;
/** A single receiver may not decide alone: larger deviations count as this many times the expected one. */
const MAX_DEVIATION = 3;
/** Range in which the weakest receivable signal is assumed (dBm). */
const FLOOR_MIN = -95;
const FLOOR_MAX = -70;
/** Number of receivers that must be comparable, and that must hear the device. */
export const MIN_RECEIVERS = 3;
const MIN_HEARD = 2;
/** Learned points needed before anything is compared, and number of different rooms. */
export const MIN_POINTS = 3;
export const MIN_ROOMS = 2;
/** The fit is as good as expected up to the first value and useless from the second one on. */
const DEVIATION_GOOD = 1.1;
const DEVIATION_BAD = 1.7;
/** Between two points of a room further ones are interpolated at these places. */
const STEPS = [0.25, 0.5, 0.75];
/** Points farther apart are not interpolated, in metres. */
const MAX_SPAN = 6;
/** Counts like one more receiver with the expected deviation: points with few comparable receivers stay neutral. */
const PRIOR = 1;
/** How quickly the share of a place in the position falls with its deviation; per receiver. */
const SHARPNESS = 2;

type Reference = {
    room: string;
    x: number;
    y: number;
    /** per receiver (index): signal strength, NaN = not heard, undefined = unknown */
    rssi: (number | undefined)[];
    variance: number[];
    /** learned points behind it with their share */
    parts: [LearnedPoint, number][];
};

/**
 * How far a fit can be trusted.
 *
 * @param deviation deviation of the best point
 * @returns 1 = completely, 0 = not at all
 */
export function trustOf(deviation: number): number {
    return Math.min(Math.max((DEVIATION_BAD - deviation) / (DEVIATION_BAD - DEVIATION_GOOD), 0), 1);
}

/** All learned points, prepared for the comparison. */
export class FingerprintModel {
    private readonly receivers: string[];
    private readonly floors: number[];
    private readonly references: Reference[] = [];
    /** enough points and rooms */
    readonly usable: boolean;

    constructor(readonly points: LearnedPoint[]) {
        this.receivers = [...new Set(points.flatMap(p => Object.keys(p.signals)))].sort();
        this.usable = points.length >= MIN_POINTS && new Set(points.map(p => p.room)).size >= MIN_ROOMS;
        // the weakest value ever learned shows how far down a receiver reports
        this.floors = this.receivers.map(r => {
            const values = points.flatMap(p => (p.signals[r]?.heard ? [p.signals[r].rssi] : []));
            return Math.min(Math.max(values.length ? Math.min(...values) : FLOOR_MIN, FLOOR_MIN), FLOOR_MAX);
        });
        const single = points.map((p): Reference => ({
            room: p.room,
            x: p.x,
            y: p.y,
            rssi: this.receivers.map(r => {
                const s = p.signals[r];
                return s === undefined ? undefined : s.heard ? s.rssi : NaN;
            }),
            variance: this.receivers.map(r => {
                const s = p.signals[r];
                // few packets: the mean itself is uncertain
                return s?.heard ? s.sd ** 2 / Math.max(s.n, 1) : 0;
            }),
            parts: [[p, 1]],
        }));
        this.references.push(...single);
        for (let i = 0; i < single.length; i++) {
            for (let j = i + 1; j < single.length; j++) {
                const [a, b] = [single[i], single[j]];
                if (a.room === b.room && Math.hypot(a.x - b.x, a.y - b.y) <= MAX_SPAN) {
                    this.references.push(...STEPS.map(share => this.between(a, b, share)));
                }
            }
        }
    }

    private between(a: Reference, b: Reference, share: number): Reference {
        const mix = (u: number, v: number): number => u + (v - u) * share;
        return {
            room: a.room,
            x: mix(a.x, b.x),
            y: mix(a.y, b.y),
            rssi: a.rssi.map((u, r) => {
                const v = b.rssi[r];
                if (u === undefined || v === undefined) {
                    return undefined;
                }
                if (Number.isNaN(u) && Number.isNaN(v)) {
                    return NaN;
                }
                const floor = this.floors[r] - 1;
                const value = mix(Number.isNaN(u) ? floor : u, Number.isNaN(v) ? floor : v);
                return value <= this.floors[r] ? NaN : value;
            }),
            variance: a.variance.map((u, r) => mix(u, b.variance[r])),
            parts: [
                [a.parts[0][0], 1 - share],
                [b.parts[0][0], share],
            ],
        };
    }

    /**
     * Deviation of the current signals from a reference, with the common offset that fits best.
     *
     * @param reference the place
     * @param live current signals per receiver index, as in Reference
     * @returns deviation and number of compared receivers
     */
    private compare(reference: Reference, live: (number | undefined)[]): { deviation: number; used: number } {
        const heard: { diff: number; weight: number }[] = [];
        /** heard on one side only: signal strength, floor, +1 = the current signal is the one heard */
        const oneSided: [number, number, number][] = [];
        let used = 0;
        for (let r = 0; r < live.length; r++) {
            const [now, then] = [live[r], reference.rssi[r]];
            if (now === undefined || then === undefined) {
                continue;
            }
            used++;
            if (!Number.isNaN(now) && !Number.isNaN(then)) {
                heard.push({ diff: now - then, weight: 1 / (SIGMA_DB ** 2 + reference.variance[r]) });
            } else if (!Number.isNaN(now)) {
                oneSided.push([now, this.floors[r], 1]);
            } else if (!Number.isNaN(then)) {
                oneSided.push([then, this.floors[r], -1]);
            }
        }
        const cost = (offset: number): number => {
            let sum = 0;
            for (const { diff, weight } of heard) {
                sum += Math.min((diff - offset) ** 2 * weight, MAX_DEVIATION ** 2);
            }
            for (const [value, floor, sign] of oneSided) {
                // too weak to be heard once the offset is taken into account: no contradiction
                const above = Math.max(value - sign * offset - floor, 0);
                sum += Math.min((above / SIGMA_DB) ** 2, MAX_DEVIATION ** 2);
            }
            return sum + (offset / OFFSET_SIGMA_DB) ** 2;
        };
        let best = cost(0);
        for (let offset = 1; offset <= OFFSET_MAX_DB; offset++) {
            best = Math.min(best, cost(offset), cost(-offset));
        }
        return { deviation: Math.sqrt((best + PRIOR) / (used + PRIOR)), used };
    }

    /**
     * Compare the current signals with all learned points.
     *
     * @param signals current signals; receivers that are offline must be missing
     * @param exclude leave out this point (and what is interpolated from it)
     * @returns undefined if there is not enough to compare
     */
    match(signals: Signals, exclude?: string): FingerprintResult | undefined {
        const live = this.receivers.map(r => {
            const s = signals[r];
            return s === undefined ? undefined : s.heard ? s.rssi : NaN;
        });
        const known = live.filter(v => v !== undefined);
        if (!this.usable || known.length < MIN_RECEIVERS || known.filter(v => !Number.isNaN(v)).length < MIN_HEARD) {
            return undefined;
        }
        const all: { reference: Reference; deviation: number }[] = [];
        let receivers = 0;
        for (const reference of this.references) {
            if (exclude !== undefined && reference.parts.some(([p]) => p.id === exclude)) {
                continue;
            }
            const { deviation, used } = this.compare(reference, live);
            if (used >= MIN_RECEIVERS) {
                receivers = Math.max(receivers, used);
                all.push({ reference, deviation });
            }
        }
        if (!all.length) {
            return undefined;
        }
        all.sort((a, b) => a.deviation - b.deviation);
        const rooms: RoomMatch[] = [];
        for (const { reference, deviation } of all) {
            if (!rooms.some(r => r.room === reference.room)) {
                rooms.push({ room: reference.room, deviation });
            }
        }
        return { rooms, receivers, estimate: room => this.estimate(all, room, receivers) };
    }

    /**
     * Position inside a room: mean of its learned and interpolated points, weighted by how well they fit.
     *
     * @param all references with their deviation, best first
     * @param room the room
     * @param receivers number of compared receivers
     * @returns position and expected deviation
     */
    private estimate(
        all: { reference: Reference; deviation: number }[],
        room: string,
        receivers: number,
    ): Estimate | undefined {
        const candidates = all.filter(a => a.reference.room === room);
        if (!candidates.length) {
            return undefined;
        }
        const best = candidates[0].deviation;
        const evidence = receivers * SHARPNESS;
        const weights = candidates.map(c => Math.exp((-evidence * (c.deviation ** 2 - best ** 2)) / 2));
        const total = weights.reduce((sum, w) => sum + w, 0);
        const mean = (value: (r: Reference) => number): number =>
            candidates.reduce((sum, c, i) => sum + weights[i] * value(c.reference), 0) / total;
        const x = mean(r => r.x);
        const y = mean(r => r.y);
        // places in other rooms that fit as well make the position uncertain
        let spread = 0;
        let sum = 0;
        for (const { reference, deviation } of all) {
            const weight = Math.exp((-evidence * (deviation ** 2 - best ** 2)) / 2);
            spread += weight * ((reference.x - x) ** 2 + (reference.y - y) ** 2);
            sum += weight;
        }
        const shares = new Map<LearnedPoint, PointMatch>();
        candidates.forEach(({ reference, deviation }, i) => {
            for (const [point, share] of reference.parts) {
                const entry = shares.get(point) ?? { point, deviation, weight: 0 };
                if (reference.parts.length === 1) {
                    entry.deviation = deviation;
                }
                entry.weight += (share * weights[i]) / total;
                shares.set(point, entry);
            }
        });
        return {
            x,
            y,
            uncertainty: Math.sqrt(spread / sum + 1),
            deviation: best,
            points: [...shares.values()].sort((a, b) => b.weight - a.weight),
        };
    }
}
