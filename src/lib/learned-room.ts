/**
 * Decides between the learned room and the room by distance, with hysteresis like RoomAssignment.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import { trustOf, type Estimate, type FingerprintResult } from './fingerprint';
import { NOT_HOME } from './room-assignment';

export type LearnedRoomOptions = {
    /** Another room must fit better by this fraction (0.2 = 20 %) ... */
    relativeMargin: number;
    /** ... for this long (ms). */
    minDwellMs: number;
};

export type LearnedRoomState = {
    room: string;
    /** false: the room by distance is used */
    learned: boolean;
    /** position in the room, missing while the last learned room is only held and if noPlace is set */
    estimate?: Estimate;
    /** the room is recognised, but it was learned without any place: only the distances can tell the position */
    noPlace?: true;
    /** how far the position can be trusted, 0..1 */
    trust: number;
};

/**
 * A room that only fits a little better wins if it fitted best for this share of the last time span: a multiple of the
 * dwell time, at least the last value (ms). Not without interruption: in rooms that sound alike the one before fits
 * best again now and then.
 */
const SLOW_SHARE = 0.75;
const SLOW_FACTOR = 12;
const SLOW_MIN_MS = 60_000;
/** An evaluation says nothing about more than this time after it, in operation the next one comes after 5 s at most */
const MAX_GAP_MS = 10_000;
/** Keep the learned room this long when nothing fits any more ... */
const HOLD_POOR_MS = 20_000;
/** ... or when too few receivers are left, e.g. a restart of the broker. */
const HOLD_OUTAGE_MS = 60_000;

/** Tracks the learned room of one device. */
export class LearnedRoom {
    private current: string | null = null;
    /** the room is that old */
    private since = 0;
    private candidate: string | null = null;
    private clearSince: number | null = null;
    private lastGood = 0;
    private lastUpdate = 0;
    /** the room that fitted best from then on, null = none; only changes, no older than the slow way needs them */
    private best: { room: string | null; from: number }[] = [];

    constructor(private readonly options: LearnedRoomOptions) {}

    /** Forget the room, e.g. because it was deleted. */
    reset(): void {
        this.current = null;
        this.candidate = null;
        this.clearSince = null;
        this.best = [];
    }

    /**
     * Begin with a room, as if the device had been there for long.
     *
     * @param room the room
     */
    start(room: string): void {
        this.reset();
        this.current = room;
        this.since = -Infinity;
    }

    /**
     * Evaluate the current comparison.
     *
     * @param byDistance room found by distance; it alone decides whether the device is there at all
     * @param result comparison with the learned points, undefined if there is not enough to compare
     * @param now current time in ms
     * @returns the room
     */
    update(byDistance: string, result: FingerprintResult | undefined, now: number = Date.now()): LearnedRoomState {
        if (byDistance === NOT_HOME) {
            this.reset();
            return { room: NOT_HOME, learned: false, trust: 0 };
        }
        const best = result?.rooms[0];
        const usable = !!best && trustOf(best.deviation) > 0;
        this.note(usable ? best.room : null, now);
        if (!result || !usable) {
            this.candidate = null;
            this.clearSince = null;
            const hold = result ? HOLD_POOR_MS : HOLD_OUTAGE_MS;
            if (this.current === null || now - this.lastGood > hold || now < this.lastGood) {
                this.reset();
                return { room: byDistance, learned: false, trust: 0 };
            }
            return { room: this.current, learned: true, trust: 0 };
        }
        this.lastGood = now;
        if (this.current === null || this.mayChange(best.room, best.deviation, result, now)) {
            this.reset();
            this.current = best.room;
            this.since = now;
        }
        const estimate = result.estimate(this.current);
        const own = estimate ? undefined : result.rooms.find(r => r.room === this.current);
        if (own) {
            return { room: this.current, learned: true, noPlace: true, trust: trustOf(own.deviation) };
        }
        return {
            room: this.current,
            learned: true,
            estimate,
            trust: estimate ? trustOf(estimate.deviation) : 0,
        };
    }

    /** Time the slow way looks back (ms). */
    private get slowMs(): number {
        return Math.max(SLOW_FACTOR * this.options.minDwellMs, SLOW_MIN_MS);
    }

    /**
     * Remember which room fits best.
     *
     * @param room the room, null if none does
     * @param now current time in ms
     */
    private note(room: string | null, now: number): void {
        const { best } = this;
        if (now < this.lastUpdate) {
            // the clock jumped backwards: nothing is known about the time before
            best.length = 0;
            this.since = now;
            this.clearSince = null;
        } else if (best.length && now - this.lastUpdate > MAX_GAP_MS) {
            best.push({ room: null, from: this.lastUpdate + MAX_GAP_MS });
        }
        this.lastUpdate = now;
        if (best.at(-1)?.room !== room) {
            best.push({ room, from: now });
        }
        while (best[1]?.from <= now - this.slowMs) {
            best.shift();
        }
    }

    /**
     * Did a room fit best most of the time? Counted is the time, evaluations come irregularly.
     *
     * @param room the room
     * @param now current time in ms
     * @returns true if it did
     */
    private fittedMostly(room: string, now: number): boolean {
        const start = now - this.slowMs;
        if (this.since > start) {
            return false;
        }
        const time = this.best.reduce(
            (sum, b, i) => (b.room === room ? sum + (this.best[i + 1]?.from ?? now) - Math.max(b.from, start) : sum),
            0,
        );
        return time >= SLOW_SHARE * this.slowMs;
    }

    private mayChange(room: string, deviation: number, result: FingerprintResult, now: number): boolean {
        if (room === this.current) {
            this.candidate = null;
            this.clearSince = null;
            return false;
        }
        // restart the timer for a new candidate
        if (this.candidate !== room) {
            this.candidate = room;
            this.clearSince = null;
        }
        const before = result.rooms.find(r => r.room === this.current);
        if (!before || deviation <= before.deviation * (1 - this.options.relativeMargin)) {
            this.clearSince ??= now;
        } else {
            this.clearSince = null;
        }
        return (
            (this.clearSince !== null && now - this.clearSince >= this.options.minDwellMs) ||
            this.fittedMostly(room, now)
        );
    }
}
