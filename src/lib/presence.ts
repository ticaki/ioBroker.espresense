/**
 * "Coming home" presence logic on top of the room assignment (issue #74).
 *
 * A device that is away only becomes home when it is detected in the entry room (e.g. the node
 * next to the front door). Readings in other rooms (garden, parking lot, through a window) are
 * ignored while away. Leaving is detected when the device disappears after it was last seen in
 * the entry room, optionally confirmed by a door contact.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import { NOT_HOME } from './room-assignment';

export type PresenceOptions = {
    /** Room (node) id at the entrance. */
    entryRoom: string;
    /** Device not seen anywhere for this long (ms) while home -> away, even if not last seen at the entry. */
    leaveTimeoutMs: number;
    /** After the door was closed: wait this long (ms) whether the device shows up inside again. */
    doorWindowMs: number;
    /** Safety net: seen inside without interruption for this long (ms) -> home even without entry detection. */
    fallbackHomeMs: number;
};

export type PresenceEvent = 'arrived' | 'left';

export type PresenceResult = {
    home: boolean;
    /** Set only when the state changed with this call. */
    event?: PresenceEvent;
    /** Why the state changed (for logging). */
    reason?: string;
};

export const defaultPresenceOptions: Omit<PresenceOptions, 'entryRoom'> = {
    leaveTimeoutMs: 15 * 60_000,
    doorWindowMs: 2 * 60_000,
    fallbackHomeMs: 10 * 60_000,
};

/**
 * Presence state machine of one device.
 */
export class Presence {
    private isHome: boolean;
    private lastRoom: string = NOT_HOME;
    private lastSeen = 0;
    private seenSince: number | null = null;
    private doorClosedAt: number | null = null;
    private seenInsideAfterDoor = false;

    /**
     * @param options presence options
     * @param initialHome restored state (e.g. from the ioBroker state after an adapter restart)
     */
    constructor(
        private options: PresenceOptions,
        initialHome = false,
    ) {
        this.isHome = initialHome;
    }

    get entryRoom(): string {
        return this.options.entryRoom;
    }

    /** Current presence. */
    get home(): boolean {
        return this.isHome;
    }

    /**
     * Notify that the door contact reported "closed".
     *
     * @param now time in ms
     */
    doorClosed(now: number = Date.now()): void {
        if (!this.isHome) {
            return;
        }
        this.doorClosedAt = now;
        this.seenInsideAfterDoor = false;
    }

    /**
     * Feed the current room of the device (from RoomAssignment, NOT_HOME if not seen).
     *
     * @param room current room or NOT_HOME
     * @param now time in ms
     * @returns presence and an event on change
     */
    update(room: string, now: number = Date.now()): PresenceResult {
        const seen = room !== NOT_HOME;
        if (seen) {
            this.seenSince ??= now;
        } else {
            this.seenSince = null;
        }

        if (!this.isHome) {
            if (seen && room === this.options.entryRoom) {
                return this.arrive(room, now, `seen in entry room ${room}`);
            }
            if (seen && this.seenSince !== null && now - this.seenSince >= this.options.fallbackHomeMs) {
                return this.arrive(room, now, `seen inside for ${Math.round((now - this.seenSince) / 60000)} min`);
            }
            return { home: false };
        }

        // home
        if (seen) {
            if (this.doorClosedAt !== null && room !== this.options.entryRoom) {
                this.seenInsideAfterDoor = true;
            }
            this.lastRoom = room;
            this.lastSeen = now;
        }

        if (this.doorClosedAt !== null && now - this.doorClosedAt >= this.options.doorWindowMs) {
            const doorClosedAt = this.doorClosedAt;
            this.doorClosedAt = null;
            if (!this.seenInsideAfterDoor && (!seen || room === this.options.entryRoom)) {
                // Still at the entry (outside the door) or gone: left. If it is still at the entry
                // node it is standing outside; it comes back via the entry room anyway.
                return this.leave(`door closed ${Math.round((now - doorClosedAt) / 1000)} s ago, not seen inside`);
            }
        }

        if (!seen) {
            if (this.lastRoom === this.options.entryRoom) {
                return this.leave(`disappeared after entry room ${this.lastRoom}`);
            }
            if (now - this.lastSeen >= this.options.leaveTimeoutMs) {
                return this.leave(`not seen for ${Math.round((now - this.lastSeen) / 60000)} min`);
            }
        }
        return { home: true };
    }

    private arrive(room: string, now: number, reason: string): PresenceResult {
        this.isHome = true;
        this.lastRoom = room;
        this.lastSeen = now;
        this.doorClosedAt = null;
        return { home: true, event: 'arrived', reason };
    }

    private leave(reason: string): PresenceResult {
        this.isHome = false;
        this.lastRoom = NOT_HOME;
        this.doorClosedAt = null;
        this.seenSince = null;
        return { home: false, event: 'left', reason };
    }
}
