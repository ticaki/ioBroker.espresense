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

/** A room that only fits a little better wins after this multiple of the dwell time, at least the second value (ms). */
const SLOW_FACTOR = 12;
const SLOW_MIN_MS = 60_000;
/** Keep the learned room this long when nothing fits any more ... */
const HOLD_POOR_MS = 20_000;
/** ... or when too few receivers are left, e.g. a restart of the broker. */
const HOLD_OUTAGE_MS = 60_000;

/** Tracks the learned room of one device. */
export class LearnedRoom {
    private current: string | null = null;
    private candidate: string | null = null;
    private candidateSince = 0;
    private clearSince: number | null = null;
    private lastGood = 0;

    constructor(private readonly options: LearnedRoomOptions) {}

    /** Forget the room, e.g. because it was deleted. */
    reset(): void {
        this.current = null;
        this.candidate = null;
        this.clearSince = null;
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
        if (!result || !best || trustOf(best.deviation) === 0) {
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

    private mayChange(room: string, deviation: number, result: FingerprintResult, now: number): boolean {
        if (room === this.current) {
            this.candidate = null;
            this.clearSince = null;
            return false;
        }
        // restart the timers for a new candidate, and when the clock jumped backwards
        if (this.candidate !== room || now < this.candidateSince) {
            this.candidate = room;
            this.candidateSince = now;
            this.clearSince = null;
        }
        const before = result.rooms.find(r => r.room === this.current);
        if (!before || deviation <= before.deviation * (1 - this.options.relativeMargin)) {
            this.clearSince ??= now;
        } else {
            this.clearSince = null;
        }
        const { minDwellMs } = this.options;
        return (
            (this.clearSince !== null && now - this.clearSince >= minDwellMs) ||
            now - this.candidateSince >= Math.max(SLOW_FACTOR * minDwellMs, SLOW_MIN_MS)
        );
    }
}
