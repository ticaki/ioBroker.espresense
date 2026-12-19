/**
 * Room assignment with hysteresis: decides in which room (= nearest ESPresense node) a device is.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

export const NOT_HOME = 'not_home';

export type RoomReading = {
    /** Room / node id. */
    room: string;
    /** Distance in metres (already converted). */
    distance: number;
    /** Timestamp of the reading in ms. */
    ts: number;
    /** Optional per-room limit; readings above it do not count for this room. -1/undefined = no limit. */
    maxDistance?: number;
};

export type RoomAssignmentOptions = {
    /** A candidate must be closer by this fraction (0.2 = 20 %) ... */
    relativeMargin: number;
    /** ... and by at least this many metres. */
    absoluteMargin: number;
    /** The candidate must stay better for this long (ms) before switching. */
    minDwellMs: number;
    /** Readings older than this (ms) are ignored. */
    staleMs: number;
};

export type RoomState = {
    room: string;
    distance: number | null;
    /** True if the room changed with this update. */
    changed: boolean;
};

export const defaultRoomAssignmentOptions: RoomAssignmentOptions = {
    relativeMargin: 0.2,
    absoluteMargin: 0.3,
    minDwellMs: 5000,
    staleMs: 30_000,
};

function isValid(r: RoomReading, options: RoomAssignmentOptions, now: number): boolean {
    return (
        Number.isFinite(r.distance) &&
        r.distance >= 0 &&
        now - r.ts <= options.staleMs &&
        (r.maxDistance === undefined || r.maxDistance < 0 || r.distance <= r.maxDistance)
    );
}

/**
 * Tracks the current room of one device.
 */
export class RoomAssignment {
    private current: string = NOT_HOME;
    private candidate: string | null = null;
    private candidateSince = 0;

    constructor(private options: RoomAssignmentOptions = defaultRoomAssignmentOptions) {}

    /** The currently assigned room or NOT_HOME. */
    get room(): string {
        return this.current;
    }

    /**
     * Evaluate the latest readings of all rooms for this device.
     *
     * @param readings latest reading per room
     * @param now current time in ms
     * @returns the (possibly unchanged) room
     */
    update(readings: RoomReading[], now: number = Date.now()): RoomState {
        const valid = readings.filter(r => isValid(r, this.options, now));
        valid.sort((a, b) => a.distance - b.distance);
        const best = valid[0];
        const currentReading = valid.find(r => r.room === this.current);

        // Nothing valid: device is away
        if (!best) {
            return this.set(NOT_HOME, null);
        }
        // Current room no longer valid (stale / out of range): switch immediately
        if (!currentReading) {
            return this.set(best.room, best.distance);
        }
        // Current room is still the best one
        if (best.room === this.current) {
            this.candidate = null;
            return { room: this.current, distance: currentReading.distance, changed: false };
        }
        // Another room is closer: only switch if clearly closer and for long enough
        const clearlyCloser =
            best.distance < currentReading.distance * (1 - this.options.relativeMargin) &&
            currentReading.distance - best.distance >= this.options.absoluteMargin;
        if (!clearlyCloser) {
            this.candidate = null;
            return { room: this.current, distance: currentReading.distance, changed: false };
        }
        // restart the dwell timer for a new candidate, and when the clock jumped backwards
        if (this.candidate !== best.room || now < this.candidateSince) {
            this.candidate = best.room;
            this.candidateSince = now;
        }
        if (now - this.candidateSince >= this.options.minDwellMs) {
            return this.set(best.room, best.distance);
        }
        return { room: this.current, distance: currentReading.distance, changed: false };
    }

    private set(room: string, distance: number | null): RoomState {
        const changed = room !== this.current;
        this.current = room;
        this.candidate = null;
        return { room, distance, changed };
    }
}

/**
 * Several receivers can hang in the same room. First the room is decided with the nearest receiver of each one, then the
 * receiver inside the room. A change of the receiver inside a room therefore never counts as a change of the room. If
 * every receiver has a room of its own, the result is the same as that of RoomAssignment.
 */
export class GroupedRoomAssignment {
    private readonly groups: RoomAssignment;
    private members: { group: string; assignment: RoomAssignment } | undefined;

    constructor(private options: RoomAssignmentOptions = defaultRoomAssignmentOptions) {
        this.groups = new RoomAssignment(options);
    }

    /** The current receiver or NOT_HOME. */
    get room(): string {
        return this.members?.assignment.room ?? NOT_HOME;
    }

    /**
     * Evaluate the latest readings of all receivers for this device.
     *
     * @param readings latest reading per receiver
     * @param groupOf room of a receiver
     * @param now current time in ms
     * @returns the (possibly unchanged) receiver
     */
    update(readings: RoomReading[], groupOf: (room: string) => string, now: number = Date.now()): RoomState {
        const nearest = new Map<string, RoomReading>();
        for (const reading of readings) {
            const group = groupOf(reading.room);
            const best = nearest.get(group);
            if (isValid(reading, this.options, now) && (!best || reading.distance < best.distance)) {
                nearest.set(group, { ...reading, room: group });
            }
        }
        const before = this.room;
        const { room: group } = this.groups.update([...nearest.values()], now);
        if (group === NOT_HOME) {
            this.members = undefined;
            return { room: NOT_HOME, distance: null, changed: before !== NOT_HOME };
        }
        if (this.members?.group !== group) {
            this.members = { group, assignment: new RoomAssignment(this.options) };
        }
        const { room, distance } = this.members.assignment.update(
            readings.filter(r => groupOf(r.room) === group),
            now,
        );
        return { room, distance, changed: room !== before };
    }
}
