/**
 * Final test of the learned rooms: the device lies in a room for a while and is carried around in it afterwards, counted
 * is how often the room is recognised by what was learned and how often the nearest receiver is right. Both parts have to
 * pass: carried around, a device meets every place of the room, but most of the time it lies at one. Pure logic without
 * adapter dependencies.
 */

import { NOT_HOME } from './room-assignment';

/**
 * Time to go into the room, put the device down and go away (about 20 s), and until the recognition has settled: a room
 * that fits only a little better than the one before wins after a minute (see learned-room.ts).
 */
export const TEST_LEAD_MS = 80_000;
/** Then this long is counted while the device lies ... */
export const TEST_STILL_MS = 45_000;
/** ... and this long while it is carried around ... */
export const TEST_CARRIED_MS = 45_000;
/** ... at this interval. */
export const TEST_TICK_MS = 2000;
/** The room is recognised well enough from this share on. */
export const PASS_SHARE = 0.8;
/**
 * Learned room and nearest receiver are equally good up to this difference: a single short mistake of a few seconds is
 * already nearly 0.1 of the counted time.
 */
export const EQUAL_SHARE = 0.1;
/** After so many walks in a room another one does not help if it is still taken for the same other room. */
export const WALKS_ENOUGH = 3;
/** The device has to be received in this share of the time of each part, else there is no result. */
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

/** still: the device lies, carried: the user walks around with it */
export type TestPart = 'still' | 'carried';
const PARTS: TestPart[] = ['still', 'carried'];

/** Shares over the whole counted time and for each part; without parts: from before there were any. Both or none. */
export type TestResult = TestShares & { [part in TestPart]?: TestShares };

/** Result of one room with one device */
export type RoomTest = TestResult & {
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

const isText = (v: unknown): v is string => typeof v === 'string' && !!v;

function parseShares(raw: unknown): TestShares | undefined {
    const isShare = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
    const { learned, nearest, confused } = (typeof raw === 'object' && raw ? raw : {}) as Record<string, unknown>;
    return isShare(learned) && isShare(nearest)
        ? { learned, nearest, ...(isText(confused) ? { confused } : {}) }
        : undefined;
}

/**
 * Read a stored result.
 *
 * @param raw anything
 * @returns the result, undefined if it is none
 */
export function parseRoomTest(raw: unknown): RoomTest | undefined {
    const t = (typeof raw === 'object' && raw ? raw : {}) as { [key in keyof RoomTest]?: unknown };
    const { device, room, time, verdict, record, stale } = t;
    const shares = parseShares(raw);
    const still = parseShares(t.still);
    const carried = parseShares(t.carried);
    return isText(device) && isText(room) && typeof time === 'number' && shares
        ? {
              device,
              room,
              time,
              ...shares,
              ...(still && carried ? { still, carried } : {}),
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
    const { device, room, time, learned, nearest, confused, still, carried, verdict } = test;
    const parts = still && carried ? { still, carried } : {};
    return { device, room, time, learned, nearest, ...(confused ? { confused } : {}), ...parts, verdict };
}

/**
 * A room got another id.
 *
 * @param test a stored result, the rooms it was taken for are changed
 * @param from old id
 * @param to new id
 * @returns true if it was taken for this room
 */
export function renameConfused(test: TestResult, from: string, to: string): boolean {
    const wrong = [test, test.still, test.carried].filter(s => s?.confused === from);
    for (const shares of wrong) {
        shares!.confused = to;
    }
    return !!wrong.length;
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

/** Counts of a test with two parts, each one for itself and both together. */
export class PartsTally extends TestTally {
    private readonly parts = { still: new TestTally(), carried: new TestTally() };

    /**
     * @param found room recognised by what was learned
     * @param nearest room of the nearest receiver, NOT_HOME if the device is not received
     * @param room the room the user is in
     * @param part part of the test, none in a test from before there were any
     */
    add(found: string, nearest: string, room: string, part?: TestPart): void {
        super.add(found, nearest, room);
        if (part) {
            this.parts[part].add(found, nearest, room);
        }
    }

    /** First part in which the device was hardly received. */
    get unheard(): TestPart | undefined {
        return PARTS.find(p => this.parts[p].ticks && !this.parts[p].result);
    }

    /** Shares over all and for each part, undefined if the device was hardly received in one of them. */
    get result(): TestResult | undefined {
        const all = super.result;
        const still = this.parts.still.result;
        const carried = this.parts.carried.result;
        return all && !this.unheard ? { ...all, ...(still && carried ? { still, carried } : {}) } : undefined;
    }
}

/**
 * @param result shares of the test
 * @param walks walks in this room with this device
 * @param before the test before of this room with this device
 * @returns what it means for the room: every part has to pass for itself, one of them can make it inseparable
 */
export function verdictOf(result: TestResult, walks: number, before: RoomTest | undefined): Verdict {
    const { still, carried } = result;
    const parts: [TestShares, before: TestShares | undefined][] =
        still && carried
            ? [
                  [still, before?.still ?? before],
                  [carried, before?.carried ?? before],
              ]
            : [[result, before]];
    const failed = parts.filter(([{ learned }]) => learned < PASS_SHARE);
    if (!failed.length) {
        return 'pass';
    }
    const again =
        before?.verdict !== 'pass' &&
        failed.some(([now, last]) => !!last && last.learned < PASS_SHARE && last.confused === now.confused);
    return again && walks >= WALKS_ENOUGH ? 'inseparable' : 'again';
}

/**
 * A test was evaluated again. The share of the nearest receiver stays, it does not depend on what was learned.
 *
 * @param result what came out now
 * @param test the test until now
 * @returns its new shares
 */
export function sharesAgain(result: TestResult, test: TestResult): TestResult {
    const keep = (now: TestShares, last: TestShares | undefined): TestShares => ({
        learned: now.learned,
        nearest: (last ?? now).nearest,
        ...(now.confused ? { confused: now.confused } : {}),
    });
    const { still, carried } = result;
    return {
        ...keep(result, test),
        ...(still && carried ? { still: keep(still, test.still), carried: keep(carried, test.carried) } : {}),
    };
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
export function verdictAgain(result: TestResult, walks: number, test: RoomTest): Verdict {
    return test.verdict === 'inseparable' ? verdictOf(result, walks, test) : verdictOf(result, 0, undefined);
}

/**
 * What a room needs before its device may use the learned rooms: record = nothing recorded in it, test = not tested,
 * retest = the result is outdated and cannot be calculated again; otherwise compared with the nearest receiver.
 */
export type RoomState = 'record' | 'test' | 'retest' | 'worse' | 'same' | 'better';

/**
 * A device that lies in a room most of the time must not get worse because it is recognised well while it is carried, so
 * a part can make the room worse, too. It has half of the counted time: the same short mistake is twice the share there.
 *
 * @param recorded there is a point or walk in the room
 * @param test its last test
 * @param outdated something changed since this test
 * @returns state of the room
 */
export function roomState(recorded: boolean, test: TestResult | undefined, outdated: boolean): RoomState {
    if (!recorded) {
        return 'record';
    }
    if (!test) {
        return 'test';
    }
    if (outdated) {
        return 'retest';
    }
    const gain = ({ learned, nearest }: TestShares): number => Math.round((learned - nearest) * 100) / 100;
    if (gain(test) < -EQUAL_SHARE || PARTS.some(p => test[p] && gain(test[p]) < -2 * EQUAL_SHARE)) {
        return 'worse';
    }
    return gain(test) > EQUAL_SHARE ? 'better' : 'same';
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
