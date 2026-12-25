/**
 * Final test of the learned rooms: the user stays in a room for a while, counted is how often it is recognised by what
 * was learned and how often the nearest receiver is right. Pure logic without adapter dependencies.
 */

import { NOT_HOME } from './room-assignment';

/**
 * Time to go into the room and until the recognition has settled: a room that fits only a little better than the one
 * before wins after a minute (see learned-room.ts).
 */
export const TEST_LEAD_MS = 60_000;
/** Then this long is counted ... */
export const TEST_COUNT_MS = 60_000;
/** ... at this interval. */
export const TEST_TICK_MS = 2000;
/** The room is recognised well enough from this share on. */
export const PASS_SHARE = 0.8;
/**
 * Learned room and nearest receiver are equally good up to this difference: a single short mistake of a few seconds is
 * already 0.1 of the counted minute.
 */
export const EQUAL_SHARE = 0.1;
/** After so many walks in a room another one does not help if it is still taken for the same other room. */
export const WALKS_ENOUGH = 3;
/** The device has to be received in this share of the counted time, else there is no result. */
const MIN_HEARD = 0.5;

/** pass: good; again: another walk may help; inseparable: it does not, the rooms sound the same */
export type Verdict = 'pass' | 'again' | 'inseparable';

export type TestShares = {
    /** share of the time the room was recognised by what was learned, 0..1 */
    learned: number;
    /** the same with the nearest receiver */
    nearest: number;
    /** room it was taken for most often */
    confused?: string;
};

/** Result of one room with one device */
export type RoomTest = TestShares & {
    device: string;
    room: string;
    /** end of the test in ms */
    time: number;
    verdict: Verdict;
    /** its raw values, see test-record.ts; missing: it cannot be evaluated again */
    record?: string;
    /** cannot be evaluated again although something changed that matters, e.g. a receiver is gone */
    stale?: boolean;
};

/**
 * Read a stored result.
 *
 * @param raw anything
 * @returns the result, undefined if it is none
 */
export function parseRoomTest(raw: unknown): RoomTest | undefined {
    const t = (typeof raw === 'object' && raw ? raw : {}) as { [key in keyof RoomTest]?: unknown };
    const isText = (v: unknown): v is string => typeof v === 'string' && !!v;
    const isShare = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
    const { device, room, time, learned, nearest, confused, verdict, record, stale } = t;
    return isText(device) && isText(room) && typeof time === 'number' && isShare(learned) && isShare(nearest)
        ? {
              device,
              room,
              time,
              learned,
              nearest,
              ...(isText(confused) ? { confused } : {}),
              verdict: verdict === 'pass' || verdict === 'inseparable' ? verdict : 'again',
              ...(isText(record) ? { record } : {}),
              ...(stale === true ? { stale } : {}),
          }
        : undefined;
}

/**
 * @param test a stored result
 * @returns the result as the admin gets it
 */
export function withoutRecord(test: RoomTest): Omit<RoomTest, 'record' | 'stale'> {
    const { device, room, time, learned, nearest, confused, verdict } = test;
    return { device, room, time, learned, nearest, ...(confused ? { confused } : {}), verdict };
}

const share = (part: number, all: number): number => Math.round((part / all) * 100) / 100;

/** Counts during a test. */
export class TestTally {
    /** evaluations */
    ticks = 0;
    /** those in which the device was received */
    heard = 0;
    learned = 0;
    nearest = 0;
    private readonly wrong = new Map<string, number>();

    /**
     * @param found room recognised by what was learned
     * @param nearest room of the nearest receiver, NOT_HOME if the device is not received
     * @param room the room the user is in
     */
    add(found: string, nearest: string, room: string): void {
        this.ticks++;
        if (nearest === NOT_HOME) {
            return;
        }
        this.heard++;
        if (nearest === room) {
            this.nearest++;
        }
        if (found === room) {
            this.learned++;
        } else {
            this.wrong.set(found, (this.wrong.get(found) ?? 0) + 1);
        }
    }

    /** Shares of the time the device was received, undefined if that was not long enough. */
    get result(): TestShares | undefined {
        if (!this.heard || this.heard < this.ticks * MIN_HEARD) {
            return undefined;
        }
        const [confused] = [...this.wrong].sort((a, b) => b[1] - a[1]);
        return {
            learned: share(this.learned, this.heard),
            nearest: share(this.nearest, this.heard),
            ...(confused ? { confused: confused[0] } : {}),
        };
    }
}

/**
 * @param result shares of the test
 * @param walks walks in this room with this device
 * @param before the test before of this room with this device
 * @returns what it means for the room
 */
export function verdictOf(result: TestShares, walks: number, before: RoomTest | undefined): Verdict {
    if (result.learned >= PASS_SHARE) {
        return 'pass';
    }
    const again = !!before && before.verdict !== 'pass' && before.confused === result.confused;
    return again && walks >= WALKS_ENOUGH ? 'inseparable' : 'again';
}

/**
 * The same after something was recorded or deleted and the test was evaluated again. That says nothing new about the
 * room, the user was there only once: `inseparable` comes from real tests only. It goes as soon as it is not true any
 * more, and only another real test brings it back.
 *
 * @param result new shares
 * @param walks walks in this room with this device
 * @param test the test until now
 * @returns what it means for the room
 */
export function verdictAgain(result: TestShares, walks: number, test: RoomTest): Verdict {
    return test.verdict === 'inseparable' ? verdictOf(result, walks, test) : verdictOf(result, 0, undefined);
}

/**
 * What a room needs before its device may use the learned rooms: record = nothing recorded in it, test = not tested,
 * retest = the result is outdated and cannot be calculated again; otherwise compared with the nearest receiver.
 */
export type RoomState = 'record' | 'test' | 'retest' | 'worse' | 'same' | 'better';

/**
 * @param recorded there is a point or walk in the room
 * @param test its last test
 * @param outdated something changed since this test
 * @returns state of the room
 */
export function roomState(recorded: boolean, test: TestShares | undefined, outdated: boolean): RoomState {
    if (!recorded) {
        return 'record';
    }
    if (!test) {
        return 'test';
    }
    if (outdated) {
        return 'retest';
    }
    const gain = Math.round((test.learned - test.nearest) * 100) / 100;
    return gain < -EQUAL_SHARE ? 'worse' : gain > EQUAL_SHARE ? 'better' : 'same';
}

/**
 * The learned rooms compete with each other: a room that was left out would be taken for its neighbour. So they are only
 * better than the nearest receiver if every room was tested, none got worse and at least one better.
 *
 * @param states all rooms
 * @returns true if the learned rooms may be used
 */
export const isReady = (states: RoomState[]): boolean =>
    states.every(s => s === 'same' || s === 'better') && states.includes('better');
