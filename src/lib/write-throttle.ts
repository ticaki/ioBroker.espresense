/**
 * Decides per state id whether a value is written now: states that change all the time, but hardly by anything that
 * matters, would only put load on the database.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

/** slowest rate of a throttled state */
export const SLOW_WRITE_MS = 60_000;
/** a position is written if the device moved this far (m, in the plane) */
export const POSITION_DELTA_M = 0.25;
/** the quality of a position is written if it changed this much (m) */
export const QUALITY_DELTA_M = 0.3;
/**
 * A position written live: as soon as the device moved by this share of the expected error of the position, at least
 * LIVE_DELTA_M. A device lying still jitters by more than 0.1 m all the time while its position is only known to 1-2 m:
 * that would be written every few seconds without saying anything.
 */
export const LIVE_ACCURACY_SHARE = 0.25;
export const LIVE_DELTA_M = 0.1;
/**
 * fastest rate of a throttled state, however much it changes: nothing has to be written every second or two, on a
 * small computer that alone brings the system to its limit
 */
export const FAST_WRITE_MS = 4000;
/** rate of the single values per receiver while they are only written occasionally */
export const OCCASIONAL_WRITE_MS = 600_000;

/**
 * What is written of the single values per receiver (signal level, distance, statistics; of devices and between the
 * receivers). They are of use for own scripts and for searching errors, the adapter itself never reads the states.
 * off: nothing; slow: now and then; live: by their change, still never every second
 */
export type DetailLevel = 'off' | 'slow' | 'live';
/** a signal level is written if it changed this much (dB) */
export const LEVEL_DELTA_DB = 2;
/**
 * a distance to a receiver is written if it changed by this share: that is what 2 dB do to it. A fixed number of
 * metres does not fit, far away the calculated distance jumps by more than a metre with every dB
 */
export const DISTANCE_DELTA_SHARE = 0.2;
/** ... of at least this distance, so that a device beside the receiver does not write with every centimetre (m) */
const DISTANCE_FLOOR_M = 1;

export type WriteRule = {
    /** a changed value is written at the latest after this time */
    everyMs: number;
    /** a change of at least this size is written at once; without it only the time counts, 0 = every change */
    delta?: number;
    /** ... but not earlier than this after the last write */
    minMs?: number;
    /** the state does not exist: it is neither created nor written, the value is only kept in memory */
    never?: boolean;
    /** size of a change of a value that is no number */
    distance?: (before: ioBroker.StateValue, after: ioBroker.StateValue) => number;
};

/**
 * Distance in the plane between two positions as JSON: `[x,y,z]` of the nodes or `{x,y,z,reference}` of home3d, where
 * y is the height.
 *
 * @param before position written last
 * @param after new position
 * @returns metres; infinite if they cannot be compared
 */
export function planeDistance(before: ioBroker.StateValue, after: ioBroker.StateValue): number {
    const point = (value: ioBroker.StateValue): { x: number; y: number; reference: unknown } | undefined => {
        try {
            const p = JSON.parse(String(value));
            const [x, y] = Array.isArray(p) ? p : [p.x, p.z];
            return Number.isFinite(x) && Number.isFinite(y) ? { x, y, reference: p.reference } : undefined;
        } catch {
            return undefined;
        }
    };
    const a = point(before);
    const b = point(after);
    return a && b && a.reference === b.reference ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity;
}

const slow: WriteRule = { everyMs: SLOW_WRITE_MS };
const occasional: WriteRule = { everyMs: OCCASIONAL_WRITE_MS };
const never: WriteRule = { everyMs: Infinity, never: true };
const position: WriteRule = {
    everyMs: SLOW_WRITE_MS,
    delta: POSITION_DELTA_M,
    distance: planeDistance,
    minMs: FAST_WRITE_MS,
};
const quality: WriteRule = { everyMs: SLOW_WRITE_MS, delta: QUALITY_DELTA_M, minMs: FAST_WRITE_MS };
const liveQuality: WriteRule = { everyMs: SLOW_WRITE_MS, delta: QUALITY_DELTA_M };
const level: WriteRule = { everyMs: SLOW_WRITE_MS, delta: LEVEL_DELTA_DB, minMs: FAST_WRITE_MS };
const distance: WriteRule = {
    everyMs: SLOW_WRITE_MS,
    delta: DISTANCE_DELTA_SHARE,
    minMs: FAST_WRITE_MS,
    distance: (before, after) =>
        typeof before === 'number' && typeof after === 'number'
            ? Math.abs(after - before) / Math.max(Math.min(before, after), DISTANCE_FLOOR_M)
            : Infinity,
};
/** values of a device at a receiver that change with every report */
const LEVELS = ['rssi', 'rawRssi'];
const DISTANCES = ['distance', 'distanceConverted'];

/** statistics of a single link, nothing is calculated from the states */
const STATISTICS = ['rssiVar', 'var', 'int'];
/** states between receivers that are written as usual */
const LINK_UNTHROTTLED = ['presense', 'rssiHour', 'rssiHourCount', 'calibrate2m'];
/** all that is left of a link if the single values are switched off */
const LINK_HOURLY = ['rssiHour', 'rssiHourCount'];

/**
 * Rule of a state of this adapter.
 *
 * @param id state id without namespace
 * @param fullRate the user asked for the values and the position of the devices with every report
 * @param positionLive position and its quality are written as soon as they changed clearly, without a slowest rate
 * @param accuracy expected error of the position of a device in m, see LIVE_ACCURACY_SHARE
 * @param details what is written of the single values per receiver
 * @returns undefined if the state is written with every change
 */
export function writeRule(
    id: string,
    fullRate = false,
    positionLive = false,
    accuracy?: (device: string) => number | undefined,
    details: DetailLevel = 'live',
): WriteRule | undefined {
    // a single value per receiver: by the level the user chose, else by the rule given
    const detail = (rule: WriteRule | undefined): WriteRule | undefined =>
        details === 'off' ? never : details === 'slow' ? occasional : rule;
    const [root, device, key, state] = id.split('.');
    if (root !== 'devices' || !key) {
        return undefined;
    }
    if (state === undefined) {
        if (fullRate) {
            return undefined;
        }
        if (key === 'position' || key === 'positionHome3d') {
            if (!positionLive) {
                return position;
            }
            const error = accuracy?.(device);
            const delta = Math.max(
                LIVE_DELTA_M,
                (typeof error === 'number' && error > 0 ? error : 0) * LIVE_ACCURACY_SHARE,
            );
            return { everyMs: SLOW_WRITE_MS, delta, distance: planeDistance };
        }
        return key === 'positionQuality' ? (positionLive ? liveQuality : quality) : undefined;
    }
    // receivers are mounted: what they hear of each other hardly changes
    if (device.startsWith('node_')) {
        if (details === 'off') {
            return LINK_HOURLY.includes(state) ? undefined : never;
        }
        return LINK_UNTHROTTLED.includes(state) ? undefined : detail(slow);
    }
    if (STATISTICS.includes(state)) {
        return detail(slow);
    }
    if (LEVELS.includes(state)) {
        return detail(fullRate ? undefined : level);
    }
    return DISTANCES.includes(state) ? detail(fullRate ? undefined : distance) : undefined;
}

/**
 * A value that says "nothing known": the admin recognises dead links by it.
 *
 * @param value the value
 * @returns true for the values states are reset to
 */
function isResetValue(value: ioBroker.StateValue): boolean {
    return value === -1 || value === false || value === '' || value === '{}' || value === '[]' || value === null;
}

type Entry = {
    /** value written last */
    val: ioBroker.StateValue;
    ts: number;
    reset: boolean;
    /** write the next change at once */
    expired: boolean;
    rule: WriteRule;
    /** newer value that is not written yet */
    pending?: { val: ioBroker.StateValue };
};

export class WriteThrottle {
    private readonly entries = new Map<string, Entry>();
    /** ids with a value that is not written yet */
    private readonly waiting = new Set<string>();

    /**
     * A new value of a state. If the result is true, the caller has to write it.
     *
     * @param id state id
     * @param val the value
     * @param now current time in ms
     * @param rule rule of the state
     * @param options options
     * @param options.force write it in any case, e.g. the answer to a command
     * @param options.reset the state is reset because nothing is known any more
     * @returns true if it is written now
     */
    offer(
        id: string,
        val: ioBroker.StateValue,
        now: number,
        rule: WriteRule,
        options: { force?: boolean; reset?: boolean } = {},
    ): boolean {
        const entry = this.entries.get(id);
        const reset = !!options.reset || isResetValue(val);
        if (rule.never) {
            this.entries.delete(id);
            this.waiting.delete(id);
            return false;
        }
        if (entry && !options.force) {
            entry.rule = rule;
            if (Object.is(entry.val, val)) {
                delete entry.pending;
                entry.expired = false;
                entry.reset = reset;
                this.waiting.delete(id);
                return false;
            }
            // a reset and the first value after it are written at once
            const early = rule.minMs !== undefined && now >= entry.ts && now - entry.ts < rule.minMs;
            if (
                !reset &&
                !entry.reset &&
                !entry.expired &&
                (early || !this.exceeds(entry, val)) &&
                !this.isDue(entry, now)
            ) {
                entry.pending = { val };
                this.waiting.add(id);
                return false;
            }
        }
        this.entries.set(id, { val, ts: now, reset, expired: false, rule });
        this.waiting.delete(id);
        return true;
    }

    /**
     * Values that were held back long enough; no newer value of them may arrive. The caller has to write them.
     *
     * @param now current time in ms
     * @returns id and value
     */
    due(now: number): [string, ioBroker.StateValue][] {
        const result: [string, ioBroker.StateValue][] = [];
        for (const id of this.waiting) {
            const entry = this.entries.get(id);
            const changed =
                entry?.pending && this.exceeds(entry, entry.pending.val) && now - entry.ts >= (entry.rule.minMs ?? 0);
            if (entry?.pending && (changed || this.isDue(entry, now))) {
                const { val } = entry.pending;
                this.entries.set(id, { val, ts: now, reset: isResetValue(val), expired: false, rule: entry.rule });
                this.waiting.delete(id);
                result.push([id, val]);
            }
        }
        return result;
    }

    /**
     * The database already holds this value, e.g. from before the start.
     *
     * @param id state id
     * @param val the value
     * @param rule rule of the state
     */
    seed(id: string, val: ioBroker.StateValue, rule: WriteRule): void {
        this.entries.set(id, { val, ts: 0, reset: isResetValue(val), expired: false, rule });
    }

    has(id: string): boolean {
        return this.entries.has(id);
    }

    /**
     * Something happened that makes the next change of a state important.
     *
     * @param id state id
     */
    expire(id: string): void {
        const entry = this.entries.get(id);
        if (entry) {
            entry.expired = true;
        }
    }

    /**
     * The state is gone.
     *
     * @param id state id
     */
    delete(id: string): void {
        this.entries.delete(id);
        this.waiting.delete(id);
    }

    /**
     * A tree of states is gone.
     *
     * @param prefix id of the tree
     */
    forget(prefix: string): void {
        for (const id of this.entries.keys()) {
            if (id === prefix || id.startsWith(`${prefix}.`)) {
                this.delete(id);
            }
        }
    }

    clear(): void {
        this.entries.clear();
        this.waiting.clear();
    }

    private exceeds({ val, rule }: Entry, next: ioBroker.StateValue): boolean {
        if (rule.delta === undefined) {
            return false;
        }
        // tolerance for differences of rounded numbers, e.g. 1.3 - 1
        const delta = rule.delta - 1e-9;
        if (rule.distance) {
            return rule.distance(val, next) >= delta;
        }
        if (typeof val === 'number' && typeof next === 'number') {
            return Math.abs(next - val) >= delta;
        }
        return rule.delta === 0;
    }

    private isDue({ ts, rule }: Entry, now: number): boolean {
        // also if the clock jumped backwards
        return now - ts >= rule.everyMs || now < ts;
    }
}
