/**
 * Comparison of the current signal strengths of a device with those learned at known places.
 *
 * Distances calculated from signal strengths are wrong behind walls, but the pattern of the signal strengths over all
 * receivers is characteristic for a place. Pure logic without adapter dependencies so it can be unit tested.
 */

type HeardOrSilent =
    /** mean raw signal strength without any correction in dBm, its standard deviation and the number of packets */
    | { heard: true; rssi: number; sd: number; n: number }
    /** the receiver was working but did not hear the device */
    | { heard: false };

/** What one receiver says about a device. A receiver that was offline has no entry at all. */
export type ReceiverSignal = HeardOrSilent & {
    /**
     * The receiver itself did not report this device below this level (dBm) when the signal was taken, e.g. a node
     * with max_distance. Missing = no such limit known
     */
    floor?: number;
};

/** receiver (room id) -> signal */
export type Signals = { [receiver: string]: ReceiverSignal };

export type LearnedPoint = {
    id: string;
    /** room id */
    room: string;
    /** metres, coordinates of the floorplan */
    x: number;
    y: number;
    /** floor of the plan; missing = the one the plan was chosen for */
    floor?: string;
    /** height above the ground of its floor (m), unknown if missing */
    z?: number;
    signals: Signals;
    /** taken from this recorded walk: one of many places close together along a path, never interpolated with others */
    walk?: string;
    /** only the room is known, not the place in it; x and y are a place holder inside the room */
    vague?: boolean;
    /** nothing at all is known about the place: x and y mean nothing, it only tells the room */
    placeless?: boolean;
    /** places of walks only: middle of their time window, ms since the start of the walk */
    at?: number;
};

/** A learned point used for a result. */
export type PointMatch = {
    point: LearnedPoint;
    /** deviation in units of the expected deviation: 1 = as good as can be expected */
    deviation: number;
    /** share of the point in the position */
    weight: number;
};

/**
 * Height of a position: mean of the heights of the points behind it, weighted by their share. Points at the same place
 * with different heights are ordinary points.
 *
 * @param points points behind the position
 * @returns metres; undefined if less than half of the shares belongs to points with a height
 */
export function heightOf(points: PointMatch[]): number | undefined {
    let [all, known, sum] = [0, 0, 0];
    for (const { point, weight } of points) {
        all += weight;
        if (point.z !== undefined) {
            known += weight;
            sum += weight * point.z;
        }
    }
    return known > 0 && known * 2 >= all ? sum / known : undefined;
}

export type RoomMatch = { room: string; deviation: number };

export type Estimate = {
    x: number;
    y: number;
    /** height above the ground, only if the points behind the position know it for the larger part */
    z?: number;
    /** expected deviation in metres: calibrated, at least MIN_UNCERTAINTY */
    uncertainty: number;
    /** the same before calibration and without the lower limit, for calibrating */
    raw: number;
    /** deviation of the best place in the room */
    deviation: number;
    /** points behind the position, largest share first */
    points: PointMatch[];
};

/** Estimate before calibration */
type RawEstimate = Omit<Estimate, 'uncertainty'>;

/** Closer than this the position is never known (m), whatever the signals say. */
export const MIN_UNCERTAINTY = 0.3;

export type FingerprintResult = {
    /** rooms, best first */
    rooms: RoomMatch[];
    /** receivers that could be compared */
    receivers: number;
    /** position if the device is in this room; undefined if the room has no comparable point with a known place */
    estimate(room: string): Estimate | undefined;
    /**
     * How likely the device is at every compared place, over all rooms; together 1. Only for showing it.
     *
     * @param sharpness how much a better fit counts, 1 = as for the position
     */
    likely(sharpness?: number): LikelyPlace[];
};

export type LikelyPlace = {
    room: string;
    x: number;
    y: number;
    weight: number;
    /** only the room was recognised: roughly its place, or not even that */
    rough?: 'near' | 'unknown';
};

/** Expected deviation of a signal strength from the learned one: posture, body, furniture, doors (dB). */
const SIGMA_DB = 5;
/** Other devices and postures are louder or quieter at all receivers: expected (soft) and largest common offset (dB). */
const OFFSET_SIGMA_DB = 5;
const OFFSET_MAX_DB = 10;
/**
 * The places of a walk were recorded with the device carried as it is in use, not lying somewhere: less of a common
 * offset is to be expected. Neighbouring rooms often differ mainly by the overall level, a large offset would hide that.
 */
const WALK_OFFSET_SIGMA_DB = 2;
const WALK_OFFSET_MAX_DB = 6;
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
/**
 * A device that lies exactly where a point was recorded repeats its pattern much more precisely than a person carrying it
 * nearby: expected deviation, allowed common offset (dB), and how far the position then follows the point.
 */
const SAME_SPOT_DB = 2.5;
const SAME_SPOT_OFFSET_DB = 4;
const SAME_SPOT_RECEIVERS = 4;
const SAME_SPOT_SHARE = 0.85;
/**
 * A device that fits a learned point fully lies this close to it (m): points a metre apart hardly fit each other.
 */
const SAME_SPOT_RADIUS = 0.4;
/** Between two points of a room further ones are interpolated at these places. */
const STEPS = [0.25, 0.5, 0.75];
/** Points farther apart are not interpolated, in metres. */
const MAX_SPAN = 6;
/** Counts like one more receiver with the expected deviation: points with few comparable receivers stay neutral. */
const PRIOR = 1;
/** How quickly the share of a place in the position falls with its deviation; per receiver. */
const SHARPNESS = 2;

/** A floor on which a device is heard louder by this much is e times as likely (dB). */
const LOUDEST_DB = 8;

/** What has to be expected at a place between or beside the learned points, see WallModel */
export type ExpectedPlace = {
    room: string;
    x: number;
    y: number;
    expected: { [receiver: string]: { rssi: number; variance: number; hidden: number } };
};

/** Floor of a room or receiver, undefined = not known */
export type FloorOf = { room(id: string): string | undefined; receiver(id: string): string | undefined };

type Reference = {
    room: string;
    x: number;
    y: number;
    /** per receiver (index): signal strength, NaN = not heard, undefined = unknown */
    rssi: (number | undefined)[];
    variance: number[];
    /** additional variance if the current signal is weaker */
    hidden?: number[];
    /** per receiver (index): limit of the receiver itself when the place was recorded, see ReceiverSignal */
    floor?: (number | undefined)[];
    /** from a walk: not interpolated */
    dense?: boolean;
    /** the place in the room is not known */
    vague?: boolean;
    /** x and y mean nothing */
    placeless?: boolean;
    /** learned points behind it with their share */
    parts: [LearnedPoint, number][];
};

/**
 * Places of walks prepared for the comparison. They are many and never change, and checking the learned points makes a
 * model per point.
 */
const walkReferences = new WeakMap<LearnedPoint, { names: string; reference: Reference }>();

/**
 * Receivers that are compared, only used within compare(). It runs for every place each time a device is searched, with
 * objects it would leave a megabyte behind.
 */
const both = {
    n: 0,
    diff: [] as number[],
    weight: [] as number[],
    /** weight if the signal is weaker than expected */
    weaker: [] as number[],
    vague: [] as number[],
};
/** heard on one side only: signal strength, floor, +1 = the current signal is the one heard */
const oneSide = { n: 0, value: [] as number[], floor: [] as number[], sign: [] as number[] };

/**
 * Deviation for a common offset, of the receivers in both and oneSide.
 *
 * @param offset common offset of all signals (dB)
 * @param sigma expected offset
 * @returns sum of the squares
 */
function costOf(offset: number, sigma: number): number {
    let sum = 0;
    for (let i = 0; i < both.n; i++) {
        const error = both.diff[i] - offset;
        sum += Math.min(error ** 2 * (error < 0 ? both.weaker[i] : both.weight[i]), MAX_DEVIATION ** 2) + both.vague[i];
    }
    for (let i = 0; i < oneSide.n; i++) {
        // too weak to be heard once the offset is taken into account: no contradiction
        const above = Math.max(oneSide.value[i] - oneSide.sign[i] * offset - oneSide.floor[i], 0);
        sum += Math.min((above / SIGMA_DB) ** 2, MAX_DEVIATION ** 2);
    }
    return sum + (offset / sigma) ** 2;
}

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
    /** rooms that can be the result */
    readonly rooms: ReadonlySet<string>;
    /** factor of the uncertainty, found by leaving out each learned point once (see Learning) */
    uncertaintyScale = 1;

    /**
     * @param points learned points
     * @param places expected signals, spread evenly over whole rooms. Rooms with such places do not need the points
     * @param withoutPoints the places alone are enough
     * @param floorOf floor of rooms and receivers, if the plan has several
     */
    constructor(
        readonly points: LearnedPoint[],
        private readonly places: ExpectedPlace[] = [],
        withoutPoints = false,
        private readonly floorOf?: FloorOf,
    ) {
        this.receivers = [
            ...new Set([
                ...points.flatMap(p => Object.keys(p.signals)),
                ...places.slice(0, 1).flatMap(p => Object.keys(p.expected)),
            ]),
        ].sort();
        this.usable =
            (points.length >= MIN_POINTS && new Set(points.map(p => p.room)).size >= MIN_ROOMS) ||
            (withoutPoints && new Set(places.map(p => p.room)).size >= MIN_ROOMS);
        const spread = new Set(places.map(p => p.room));
        // the weakest value ever learned shows how far down a receiver reports
        this.floors = this.receivers.map(r => {
            const values = points.flatMap(p => (p.signals[r]?.heard ? [p.signals[r].rssi] : []));
            return Math.min(Math.max(values.length ? Math.min(...values) : FLOOR_MIN, FLOOR_MIN), FLOOR_MAX);
        });
        const names = this.receivers.join(' ');
        const single = points
            // places of walks are measurements, they stay beside the places spread over the room
            .filter(p => p.walk || !spread.has(p.room))
            .map(p => this.fromPoint(p, names));
        const inRoom = new Map<string, LearnedPoint[]>();
        for (const { room } of places) {
            if (!inRoom.has(room)) {
                inRoom.set(
                    room,
                    points.filter(p => p.room === room && !p.walk),
                );
            }
        }
        this.references.push(...single, ...places.map(p => this.fromPlace(p, inRoom.get(p.room) ?? [])));
        this.rooms = new Set(this.references.map(r => r.room));
        // the places of a walk lie close together already
        const apart = single.filter(r => !r.dense);
        for (let i = 0; i < apart.length; i++) {
            for (let j = i + 1; j < apart.length; j++) {
                const [a, b] = [apart[i], apart[j]];
                if (a.room === b.room && Math.hypot(a.x - b.x, a.y - b.y) <= MAX_SPAN) {
                    this.references.push(...STEPS.map(share => this.between(a, b, share)));
                }
            }
        }
    }

    /**
     * @param p learned point or place of a walk
     * @param names all receivers of this model
     * @returns the point for comparing
     */
    private fromPoint(p: LearnedPoint, names: string): Reference {
        const before = p.walk ? walkReferences.get(p) : undefined;
        if (before?.names === names) {
            return before.reference;
        }
        const reference: Reference = {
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
            ...(Object.values(p.signals).some(v => v.floor !== undefined)
                ? { floor: this.receivers.map(r => p.signals[r]?.floor) }
                : {}),
            ...(p.walk ? { dense: true } : {}),
            ...(p.vague ? { vague: true } : {}),
            ...(p.placeless ? { placeless: true } : {}),
            parts: [[p, 1]],
        };
        if (p.walk) {
            walkReferences.set(p, { names, reference });
        }
        return reference;
    }

    /**
     * @param place expected signals at a place
     * @param points learned points of its room, without those of walks
     * @returns the place for comparing
     */
    private fromPlace(place: ExpectedPlace, points: LearnedPoint[]): Reference {
        const expected = this.receivers.map(r => place.expected[r]);
        // only to explain a result: the learned points nearby
        const near = points
            .map((p): [LearnedPoint, number] => [p, 1 / (0.25 + (p.x - place.x) ** 2 + (p.y - place.y) ** 2)])
            .sort((a, b) => b[1] - a[1])
            .slice(0, 2);
        const total = near.reduce((sum, [, w]) => sum + w, 0);
        return {
            room: place.room,
            x: place.x,
            y: place.y,
            rssi: expected.map((e, r) => (!e ? undefined : e.rssi <= this.floors[r] ? NaN : e.rssi)),
            variance: expected.map(e => e?.variance ?? 0),
            hidden: expected.map(e => e?.hidden ?? 0),
            parts: near.map(([p, w]) => [p, w / total]),
        };
    }

    /**
     * Below this a receiver is silent: the weakest value ever learned, or a higher limit of the receiver itself at
     * the time of one of the compared signals.
     *
     * @param r index of the receiver
     * @param limits limits of the receiver itself, see ReceiverSignal
     * @returns dBm
     */
    private floorAt(r: number, ...limits: (number | undefined)[]): number {
        let floor = this.floors[r];
        for (const limit of limits) {
            if (limit !== undefined && limit > floor) {
                floor = limit;
            }
        }
        return floor;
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
                const [fa, fb] = [this.floorAt(r, a.floor?.[r]), this.floorAt(r, b.floor?.[r])];
                const value = mix(Number.isNaN(u) ? fa - 1 : u, Number.isNaN(v) ? fb - 1 : v);
                return value <= Math.max(fa, fb) ? NaN : value;
            }),
            variance: a.variance.map((u, r) => mix(u, b.variance[r])),
            ...(a.floor || b.floor
                ? {
                      floor: this.receivers.map((_, r) => {
                          const limits = [a.floor?.[r], b.floor?.[r]].filter(v => v !== undefined);
                          return limits.length ? Math.max(...limits) : undefined;
                      }),
                  }
                : {}),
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
     * @param limits current limits of the receivers themselves per receiver index, see ReceiverSignal
     * @returns deviation and number of compared receivers
     */
    private compare(
        reference: Reference,
        live: (number | undefined)[],
        limits: (number | undefined)[],
    ): { deviation: number; used: number } {
        both.n = 0;
        oneSide.n = 0;
        let used = 0;
        for (let r = 0; r < live.length; r++) {
            const now = live[r];
            const then = reference.rssi[r];
            if (now === undefined || then === undefined) {
                continue;
            }
            used++;
            const silent = Number.isNaN(then);
            if (!Number.isNaN(now) && !silent) {
                const variance = SIGMA_DB ** 2 + reference.variance[r];
                const hidden = reference.hidden?.[r] ?? 0;
                const i = both.n++;
                both.diff[i] = now - then;
                both.weight[i] = 1 / variance;
                both.weaker[i] = 1 / (variance + hidden);
                // a vague expectation fits nearly everything: that makes the place less likely, not more
                // (width of the two halves of the distribution)
                both.vague[i] = 2 * Math.log((Math.sqrt(variance) + Math.sqrt(variance + hidden)) / 2 / SIGMA_DB);
            } else if (!Number.isNaN(now) || !silent) {
                const i = oneSide.n++;
                oneSide.value[i] = silent ? now : then;
                oneSide.floor[i] = this.floorAt(r, limits[r], reference.floor?.[r]);
                oneSide.sign[i] = silent ? 1 : -1;
            }
        }
        const sigma = reference.dense ? WALK_OFFSET_SIGMA_DB : OFFSET_SIGMA_DB;
        const max = reference.dense ? WALK_OFFSET_MAX_DB : OFFSET_MAX_DB;
        let best = costOf(0, sigma);
        for (let offset = 1; offset <= max; offset++) {
            best = Math.min(best, costOf(offset, sigma), costOf(-offset, sigma));
        }
        return { deviation: Math.sqrt((best + PRIOR) / (used + PRIOR)), used };
    }

    /**
     * Compare the current signals with all learned points.
     *
     * @param signals current signals; receivers that are offline must be missing
     * @param exclude leave out this point, or those for which this is true, and what is interpolated from them
     * @returns undefined if there is not enough to compare
     */
    match(signals: Signals, exclude?: string | ((point: LearnedPoint) => boolean)): FingerprintResult | undefined {
        const excluded = typeof exclude === 'function' ? exclude : (p: LearnedPoint): boolean => p.id === exclude;
        const live = this.receivers.map(r => {
            const s = signals[r];
            return s === undefined ? undefined : s.heard ? s.rssi : NaN;
        });
        const limits = this.receivers.map(r => signals[r]?.floor);
        const known = live.filter(v => v !== undefined);
        if (!this.usable || known.length < MIN_RECEIVERS || known.filter(v => !Number.isNaN(v)).length < MIN_HEARD) {
            return undefined;
        }
        const all: { reference: Reference; deviation: number }[] = [];
        let receivers = 0;
        for (const reference of this.references) {
            if (exclude !== undefined && reference.parts.some(([p]) => excluded(p))) {
                continue;
            }
            const { deviation, used } = this.compare(reference, live, limits);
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
        if (!this.places.length) {
            this.floorFirst(rooms, receivers, live, limits);
            return {
                rooms,
                receivers,
                estimate: room => this.finish(this.estimate(all, room, receivers)),
                likely: sharpness => this.likely(all, rooms, receivers, sharpness),
            };
        }
        this.addUp(all, rooms, receivers);
        const spots = this.points
            .filter(p => !excluded(p) && !p.walk)
            .map(point => ({ point, match: this.sameSpot(point, live, limits) }))
            .filter(s => s.match > 0.05);
        const best = spots.reduce<(typeof spots)[0] | undefined>(
            (a, b) => (a && a.match >= b.match ? a : b),
            undefined,
        );
        if (best) {
            for (const entry of rooms) {
                if (entry.room !== best.point.room) {
                    entry.deviation *= 1 + best.match / 2;
                }
            }
            rooms.sort((a, b) => a.deviation - b.deviation);
        }
        this.floorFirst(rooms, receivers, live, limits);
        return {
            rooms,
            receivers,
            estimate: room => {
                const estimate = this.estimate(all, room, receivers);
                const own = spots.filter(s => s.point.room === room);
                return this.finish(estimate && own.length ? this.follow(estimate, own) : estimate);
            },
            likely: sharpness => {
                const places = this.likely(all, rooms, receivers, sharpness);
                // as the position does: a device that fits a learned point is most likely there, but not surely. Of 34
                // points left out once 6 fitted another one well that was 1 to 2.7 m away
                const share = SAME_SPOT_SHARE * Math.min(best?.match ?? 0, 1);
                const total = spots.reduce((sum, s) => sum + s.match ** 2, 0);
                return [
                    ...places.map(p => ({ ...p, weight: p.weight * (1 - share) })),
                    ...spots.map(({ point: { room, x, y }, match }) => ({
                        room,
                        x,
                        y,
                        weight: (share * match ** 2) / total,
                    })),
                ];
            },
        };
    }

    /**
     * First the floor, then the room: all rooms of a floor decide together, so that a single room on another floor that
     * fits by chance does not win. No room of another floor may fit better than the best one on the likeliest floor.
     *
     * A ceiling weakens all signals alike, as a pocket does, and such a common offset is allowed above. It also counts
     * therefore on which floor the device is heard best: there the offset makes no difference.
     *
     * @param rooms rooms, best first, are changed
     * @param receivers number of compared receivers
     * @param live current signals per receiver index
     * @param limits current limits of the receivers themselves per receiver index, see ReceiverSignal
     */
    private floorFirst(
        rooms: RoomMatch[],
        receivers: number,
        live: (number | undefined)[],
        limits: (number | undefined)[],
    ): void {
        const { floorOf } = this;
        if (!floorOf || rooms.length < 2) {
            return;
        }
        const best = rooms[0].deviation ** 2;
        const evidence = receivers / 2;
        const floors = new Map<string | undefined, number>();
        for (const { room, deviation } of rooms) {
            const floor = floorOf.room(room);
            floors.set(floor, (floors.get(floor) ?? 0) + Math.exp(-evidence * (deviation ** 2 - best)));
        }
        if (floors.size < 2) {
            return;
        }
        const loudest = new Map<string | undefined, number>();
        this.receivers.forEach((receiver, r) => {
            const value = live[r];
            if (value !== undefined) {
                const floor = floorOf.receiver(receiver);
                // silent below its own limit: the signal is somewhere below that limit, not at the weakest level
                const silent = Math.max((limits[r] ?? FLOOR_MIN) - SIGMA_DB, FLOOR_MIN);
                const heard = Number.isNaN(value) ? silent : Math.max(value, FLOOR_MIN);
                loudest.set(floor, Math.max(loudest.get(floor) ?? FLOOR_MIN, heard));
            }
        });
        // a floor without a receiver says nothing about it
        if ([...floors.keys()].every(floor => loudest.has(floor))) {
            for (const [floor, share] of floors) {
                floors.set(floor, share * Math.exp((loudest.get(floor) as number) / LOUDEST_DB));
            }
        }
        const [floor] = [...floors].reduce((a, b) => (b[1] > a[1] ? b : a));
        const own = (r: RoomMatch): boolean => floorOf.room(r.room) === floor;
        const limit = rooms.find(own)?.deviation ?? 0;
        for (const entry of rooms) {
            if (!own(entry)) {
                entry.deviation = Math.max(entry.deviation, limit);
            }
        }
        rooms.sort((a, b) => a.deviation - b.deviation || Number(own(b)) - Number(own(a)));
    }

    /**
     * Does the device lie exactly where this point was recorded?
     *
     * @param point learned point
     * @param live current signals per receiver index
     * @param limits current limits of the receivers themselves per receiver index, see ReceiverSignal
     * @returns 0..1
     */
    private sameSpot(point: LearnedPoint, live: (number | undefined)[], limits: (number | undefined)[]): number {
        const differences: number[] = [];
        for (let r = 0; r < live.length; r++) {
            const now = live[r];
            const then = point.signals[this.receivers[r]];
            if (now === undefined || !then) {
                continue;
            }
            if (then.heard && !Number.isNaN(now)) {
                differences.push(now - then.rssi);
            } else if (then.heard !== !Number.isNaN(now)) {
                // heard clearly on one side only: another place
                const value = then.heard ? then.rssi : now;
                if (value > this.floorAt(r, limits[r], then.floor) + 2 * SAME_SPOT_DB) {
                    return 0;
                }
            }
        }
        const n = differences.length;
        if (n < SAME_SPOT_RECEIVERS) {
            return 0;
        }
        const mean = differences.reduce((sum, d) => sum + d, 0) / n;
        const offset = Math.min(Math.max(mean, -SAME_SPOT_OFFSET_DB), SAME_SPOT_OFFSET_DB);
        const variance = differences.reduce((sum, d) => sum + (d - offset) ** 2, 0) / n;
        // few values fit by chance more easily: they must fit better
        const expected = SAME_SPOT_DB * Math.min(0.6 + 0.2 * (n - SAME_SPOT_RECEIVERS), 1);
        return Math.exp((-Math.max(variance / expected ** 2 - 1, 0) * n) / 2);
    }

    /**
     * Calibrated uncertainty, never below the lower limit.
     *
     * @param estimate estimate with the raw uncertainty
     * @returns the estimate as it is used
     */
    private finish(estimate: RawEstimate | undefined): Estimate | undefined {
        if (!estimate) {
            return undefined;
        }
        const z = heightOf(estimate.points);
        return {
            ...estimate,
            ...(z === undefined ? {} : { z }),
            uncertainty: Math.hypot(estimate.raw * this.uncertaintyScale, MIN_UNCERTAINTY),
        };
    }

    /**
     * Move an estimate towards the points at which the device seems to lie.
     *
     * @param estimate position from all places
     * @param spots points with their match
     * @returns the new position
     */
    private follow(estimate: RawEstimate, spots: { point: LearnedPoint; match: number }[]): RawEstimate {
        const best = Math.min(Math.max(...spots.map(s => s.match)), 1);
        const share = SAME_SPOT_SHARE * best;
        const total = spots.reduce((sum, s) => sum + s.match ** 2, 0);
        const mean = (value: (p: LearnedPoint) => number): number =>
            spots.reduce((sum, s) => sum + s.match ** 2 * value(s.point), 0) / total;
        const [x, y] = [mean(p => p.x), mean(p => p.y)];
        const spread = mean(p => (p.x - x) ** 2 + (p.y - y) ** 2);
        const shares = new Map(estimate.points.map(p => [p.point, { ...p, weight: p.weight * (1 - share) }]));
        for (const { point, match } of spots) {
            const entry = shares.get(point) ?? { point, deviation: estimate.deviation, weight: 0 };
            shares.set(point, { ...entry, weight: entry.weight + (share * match ** 2) / total });
        }
        return {
            ...estimate,
            x: estimate.x + share * (x - estimate.x),
            y: estimate.y + share * (y - estimate.y),
            // at the point with the probability of its match, else anywhere the places allow
            raw: Math.sqrt(
                (1 - best) * estimate.raw ** 2 +
                    best *
                        (spread +
                            ((1 - share) * Math.hypot(x - estimate.x, y - estimate.y)) ** 2 +
                            SAME_SPOT_RADIUS ** 2),
            ),
            points: [...shares.values()].sort((a, b) => b.weight - a.weight),
        };
    }

    /**
     * With places spread evenly, a room is as likely as its places together: a single one that fits by chance must not
     * decide. The mean is used, large rooms are not more likely than small ones. The result is a deviation again.
     *
     * @param all references with their deviation, best first
     * @param rooms rooms with the deviation of their best place, are changed
     * @param receivers number of compared receivers
     */
    private addUp(all: { reference: Reference; deviation: number }[], rooms: RoomMatch[], receivers: number): void {
        const best = all[0].deviation ** 2;
        const evidence = receivers / 2;
        for (const entry of rooms) {
            const own = all.filter(a => a.reference.room === entry.room);
            const likelihood = (walked: boolean): number => {
                const list = own.filter(a => !!a.reference.dense === walked);
                const sum = list.reduce((s, a) => s + Math.exp(-evidence * (a.deviation ** 2 - best)), 0);
                return list.length ? sum / list.length : 0;
            };
            // places of walks were measured: they must not be thinned out by the estimated ones, nor the other way round
            const mean = Math.max(likelihood(false), likelihood(true));
            entry.deviation = Math.sqrt(best - Math.log(Math.max(mean, 1e-300)) / evidence);
        }
        rooms.sort((a, b) => a.deviation - b.deviation);
        // the scale stays the same: the likeliest room fits as well as its best place
        const shift =
            rooms[0].deviation ** 2 - (all.find(a => a.reference.room === rooms[0].room)?.deviation ?? 0) ** 2;
        for (const entry of rooms) {
            entry.deviation = Math.sqrt(Math.max(entry.deviation ** 2 - shift, 0));
        }
    }

    /**
     * Share of every place: first of its room, then inside the room.
     *
     * @param all references with their deviation, best first
     * @param rooms rooms, best first
     * @param receivers number of compared receivers
     * @param sharpness how much a better fit counts
     * @returns the places with their share
     */
    private likely(
        all: { reference: Reference; deviation: number }[],
        rooms: RoomMatch[],
        receivers: number,
        sharpness = 1,
    ): LikelyPlace[] {
        const evidence = (receivers * SHARPNESS * sharpness) / 2;
        const result: LikelyPlace[] = [];
        for (const { room, deviation } of rooms) {
            const share = Math.exp(-evidence * (deviation ** 2 - rooms[0].deviation ** 2));
            const known = all.filter(a => a.reference.room === room);
            const own = known.filter(a => !a.reference.vague && !a.reference.placeless);
            // places spread over the room are even, those of walks lie close together where somebody walked
            const even = own.filter(a => !a.reference.dense);
            const places = even.length ? even : own;
            if (!places.length) {
                const near = known.find(a => !a.reference.placeless)?.reference;
                const { x, y } = near ?? { x: 0, y: 0 };
                result.push({ room, x, y, weight: share, rough: near ? 'near' : 'unknown' });
                continue;
            }
            const best = places[0].deviation ** 2;
            const weights = places.map(p => Math.exp(-evidence * (p.deviation ** 2 - best)));
            const total = weights.reduce((sum, w) => sum + w, 0);
            places.forEach(({ reference: { x, y } }, i) =>
                result.push({ room, x, y, weight: (share * weights[i]) / total }),
            );
        }
        const total = result.reduce((sum, p) => sum + p.weight, 0);
        return result.map(p => ({ ...p, weight: p.weight / total }));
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
    ): RawEstimate | undefined {
        const candidates = all.filter(a => a.reference.room === room && !a.reference.placeless);
        if (!candidates.length) {
            return undefined;
        }
        const best = candidates[0].deviation;
        const evidence = receivers * SHARPNESS;
        // places without a known position tell the room; where in it, the others say, if there are any
        const placed = candidates.some(c => !c.reference.vague)
            ? candidates.filter(c => !c.reference.vague)
            : candidates;
        const weights = placed.map(c => Math.exp((-evidence * (c.deviation ** 2 - best ** 2)) / 2));
        const total = weights.reduce((sum, w) => sum + w, 0);
        const mean = (value: (r: Reference) => number): number =>
            placed.reduce((sum, c, i) => sum + weights[i] * value(c.reference), 0) / total;
        const x = mean(r => r.x);
        const y = mean(r => r.y);
        // places in other rooms that fit as well make the position uncertain
        let spread = 0;
        let sum = 0;
        for (const { reference, deviation } of all) {
            if (reference.placeless) {
                continue;
            }
            const weight = Math.exp((-evidence * (deviation ** 2 - best ** 2)) / 2);
            spread += weight * ((reference.x - x) ** 2 + (reference.y - y) ** 2);
            sum += weight;
        }
        const shares = new Map<LearnedPoint, PointMatch>();
        placed.forEach(({ reference, deviation }, i) => {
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
            raw: Math.sqrt(spread / sum),
            deviation: best,
            points: [...shares.values()].sort((a, b) => b.weight - a.weight),
        };
    }
}
