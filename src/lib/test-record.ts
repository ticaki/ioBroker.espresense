/**
 * Raw values of a final test (see room-test.ts), so that it can be evaluated again after more was learned instead of
 * being repeated. The same code evaluates a test while it runs and later. Never used for learning.
 */

import { trustOf, type FingerprintResult, type Signals } from './fingerprint';
import { LearnedRoom, type LearnedRoomOptions } from './learned-room';
import { PartsTally, TEST_CARRIED_MS, TEST_LEAD_MS, TEST_STILL_MS } from './room-test';
import type { SignalTracker } from './signal-tracker';

/** Ten receivers with more than ten reports a second each */
const MAX_REPORTS = 20_000;
/** A receiver this far from its place during the test was moved, less is a correction in the plan (m) */
export const MOVED_M = 1;
/** Numbers per report, see TestRecord.reports */
const FIELDS = 5;
/** A test is a little longer than planned, its last evaluation comes late */
const MAX_MS = 2 * (TEST_LEAD_MS + TEST_STILL_MS + TEST_CARRIED_MS);

/** Where a receiver hangs */
export type ReceiverSpot = { x: number; y: number; floor?: string };

/** All times are ms since the start */
export type TestRecord = {
    version: 1;
    /** `t${start.toString(36)}`, also the name of its file */
    id: string;
    room: string;
    device: string;
    /** ms */
    start: number;
    /** until then the device lies, afterwards it is carried around; missing: from before a test had two parts */
    stillUntil?: number;
    /** all known receivers, working or not */
    receivers: string[];
    /** their places, as far as known */
    places: { [receiver: string]: ReceiverSpot };
    /** receivers that smooth themselves */
    smoothed: string[];
    /** level below which a receiver does not report the device, see nodeFloor */
    floors?: { [receiver: string]: number };
    /**
     * in the order of their arrival, one after the other in a flat list: it takes a fraction of the memory. Each one is
     * arrival, index in receivers, time of the last packet, rssi, number of packets
     */
    reports: number[];
    /** changes: index in receivers, online since then (negative = before the test); null = offline */
    online: [ms: number, receiver: number, since: number | null][];
    /** evaluations: room of the nearest receiver, number of reports before it */
    ticks: [ms: number, nearest: string, reports: number][];
};

/**
 * Note a report during the test.
 *
 * @param record the record, is changed
 * @param receiver room id
 * @param report arrival and time of the last packet in ms since 1970, rssi, number of packets
 * @param report.at arrival
 * @param report.t last packet
 * @param report.rssi raw signal strength
 * @param report.n number of packets
 * @param smoothed the receiver smooths itself
 */
export function noteReport(
    record: TestRecord,
    receiver: string,
    report: { at: number; t: number; rssi: number; n: number },
    smoothed: boolean,
): void {
    if (record.reports.length >= MAX_REPORTS * FIELDS) {
        return;
    }
    const time = (t: number): number => Math.round(t - record.start);
    const rssi = Math.round(report.rssi * 10) / 10;
    record.reports.push(time(report.at), indexOf(record, receiver), time(report.t), rssi, report.n);
    if (smoothed && !record.smoothed.includes(receiver)) {
        record.smoothed.push(receiver);
    }
}

/**
 * Note an evaluation, and which receivers work by now.
 *
 * @param record the record, is changed
 * @param now ms since 1970
 * @param nearest room of the nearest receiver
 * @param live tells which receivers work
 */
export function noteTick(record: TestRecord, now: number, nearest: string, live: SignalTracker): void {
    const ms = Math.round(now - record.start);
    for (const receiver of live.receiverIds) {
        const index = indexOf(record, receiver);
        const from = live.onlineFrom(receiver);
        const since = from === undefined ? null : Math.round(from - record.start);
        const before = record.online.findLast(([, i]) => i === index);
        if (before ? before[2] !== since : since !== null) {
            record.online.push([ms, index, since]);
        }
    }
    record.ticks.push([ms, nearest, record.reports.length / FIELDS]);
}

function indexOf(record: TestRecord, receiver: string): number {
    const index = record.receivers.indexOf(receiver);
    return index < 0 ? record.receivers.push(receiver) - 1 : index;
}

/** What the signals are compared with */
export type TestModel = {
    match(signals: Signals): FingerprintResult | undefined;
    /** room a receiver or learned room belongs to */
    roomOf(id: string): string;
};

/**
 * Evaluates a record like the adapter does in operation, with smoothing and inertia of its own. It begins at a
 * disadvantage: in operation the device comes from another room and that one is held at first, so the test begins with
 * the room that is hardest to leave.
 */
export class TestRun {
    readonly tally = new PartsTally();
    private readonly learned: LearnedRoom;
    private readonly tracker: SignalTracker;
    private readonly online = new Map<number, number | null>();
    private started = false;
    private clock: number;
    private ticks = 0;
    private reports = 0;
    private changes = 0;

    /**
     * @param record the record, may still grow
     * @param live tracker of the adapter: the same smoothing is used, nothing else of it
     * @param options inertia as in operation
     * @param model what the signals are compared with
     */
    constructor(
        private readonly record: TestRecord,
        live: SignalTracker,
        options: LearnedRoomOptions,
        private readonly model: TestModel,
    ) {
        this.clock = record.start;
        this.learned = new LearnedRoom(options);
        this.tracker = live.fresh(
            () => this.clock,
            (_device, receiver) => record.floors?.[receiver],
        );
    }

    /**
     * Go on to the next evaluation.
     *
     * @returns false if there is none
     */
    step(): boolean {
        const { record, tracker } = this;
        const tick = record.ticks[this.ticks];
        if (!tick) {
            return false;
        }
        this.ticks++;
        const [ms, nearest, count] = tick;
        for (; this.reports < count; this.reports++) {
            const [at, index, t, rssi, n] = record.reports.slice(this.reports * FIELDS, (this.reports + 1) * FIELDS);
            const receiver = record.receivers[index];
            this.clock = record.start + at;
            tracker.add(record.device, receiver, { rssi, n, t: record.start + t }, record.smoothed.includes(receiver));
        }
        this.clock = record.start + ms;
        for (; record.online[this.changes]?.[0] <= ms; this.changes++) {
            const [, index, since] = record.online[this.changes];
            tracker.setOnline(record.receivers[index], false);
            this.online.set(index, since);
        }
        for (const [index, since] of this.online) {
            if (since !== null) {
                tracker.setOnline(record.receivers[index], true, record.start + since);
            }
        }
        const { roomOf } = this.model;
        const result = this.model.match(tracker.signals(record.device));
        if (!this.started && result?.rooms.length && trustOf(result.rooms[0].deviation) > 0) {
            this.started = true;
            const other = result.rooms.find(r => roomOf(r.room) !== roomOf(record.room));
            // missing: nothing else is learned
            if (other) {
                this.learned.start(other.room);
            }
        }
        const found = this.learned.update(nearest, result, this.clock);
        // also for a record from before the lead time was longer: what it counts in between is not settled yet
        if (ms > TEST_LEAD_MS) {
            const { stillUntil } = record;
            const part = stillUntil === undefined ? undefined : ms > stillUntil ? 'carried' : 'still';
            this.tally.add(roomOf(found.room), roomOf(nearest), roomOf(record.room), part);
        }
        return true;
    }
}

/**
 * Receivers the record cannot stand for any more: added since then, or moved as far as it is known.
 *
 * @param record the record
 * @param known all receivers now
 * @param places places now
 * @returns true if there is one
 */
export function receiversChanged(
    record: TestRecord,
    known: string[],
    places: { [receiver: string]: ReceiverSpot },
): boolean {
    return (
        known.some(r => !record.receivers.includes(r)) ||
        Object.entries(record.places).some(([receiver, before]) => {
            const now = places[receiver];
            return (
                !!now &&
                (Math.hypot(now.x - before.x, now.y - before.y) >= MOVED_M ||
                    (!!now.floor && !!before.floor && now.floor !== before.floor))
            );
        })
    );
}

/**
 * A receiver got another id.
 *
 * @param record the record, is changed
 * @param from old id
 * @param to new id
 * @returns true if the record knew it, 'both' if two receivers would become one: the record is of no use then
 */
export function renameInRecord(record: TestRecord, from: string, to: string): boolean | 'both' {
    if (from === to || !record.receivers.includes(from)) {
        return false;
    }
    const both = record.receivers.includes(to);
    const rename = (id: string): string => (id === from ? to : id);
    record.ticks = record.ticks.map(([ms, nearest, count]) => [ms, rename(nearest), count]);
    record.receivers = record.receivers.map(rename);
    record.smoothed = record.smoothed.map(rename);
    for (const list of [record.places, record.floors ?? {}] as { [id: string]: unknown }[]) {
        if (list[from] !== undefined) {
            list[to] = list[from];
            delete list[from];
        }
    }
    return both ? 'both' : true;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && !!v && v.length <= 100;
const isTime = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= MAX_MS;

/**
 * Read a stored record. Only a complete one is of use.
 *
 * @param raw parsed file
 * @returns the record, undefined if it is none
 */
export function parseTestRecord(raw: unknown): TestRecord | undefined {
    if (!isRecord(raw) || raw.version !== 1 || !isText(raw.room) || !isText(raw.device)) {
        return undefined;
    }
    const { id, room, device, start, stillUntil, receivers, smoothed, reports, online, ticks } = raw;
    if (typeof id !== 'string' || !/^t[0-9a-z]{1,20}$/.test(id) || typeof start !== 'number') {
        return undefined;
    }
    if (stillUntil !== undefined && !isTime(stillUntil)) {
        return undefined;
    }
    if (![receivers, smoothed, reports, online, ticks].every(Array.isArray)) {
        return undefined;
    }
    const ids = receivers as unknown[];
    const isReceiver = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0 && (v as number) < ids.length;
    const numbers = reports as unknown[];
    const count = numbers.length / FIELDS;
    let before = 0;
    const usable =
        ids.every(isText) &&
        (smoothed as unknown[]).every(isText) &&
        Number.isInteger(count) &&
        count <= MAX_REPORTS &&
        numbers.every((v, i) => Number.isFinite(v) && (i % FIELDS !== 1 || isReceiver(v))) &&
        (online as unknown[]).every(
            o => Array.isArray(o) && isTime(o[0]) && isReceiver(o[1]) && (o[2] === null || Number.isFinite(o[2])),
        ) &&
        (ticks as unknown[]).every(t => {
            const ok = Array.isArray(t) && isTime(t[0]) && isText(t[1]) && Number.isInteger(t[2]);
            const next = ok ? (t as TestRecord['ticks'][0])[2] : -1;
            const inOrder = next >= before && next <= count;
            before = next;
            return inOrder;
        });
    if (!usable) {
        return undefined;
    }
    const places = Object.entries(isRecord(raw.places) ? raw.places : {}).flatMap(
        ([receiver, p]): [string, ReceiverSpot][] =>
            isRecord(p) && Number.isFinite(p.x) && Number.isFinite(p.y)
                ? [[receiver, { x: p.x as number, y: p.y as number, ...(isText(p.floor) ? { floor: p.floor } : {}) }]]
                : [],
    );
    const floors = Object.entries(isRecord(raw.floors) ? raw.floors : {}).filter((entry): entry is [string, number] =>
        Number.isFinite(entry[1]),
    );
    return {
        version: 1,
        id,
        room,
        device,
        start,
        ...(stillUntil === undefined ? {} : { stillUntil }),
        receivers: ids,
        places: Object.fromEntries(places),
        smoothed: smoothed as string[],
        ...(floors.length ? { floors: Object.fromEntries(floors) } : {}),
        reports: numbers as number[],
        online: online as TestRecord['online'],
        ticks: ticks as TestRecord['ticks'],
    };
}
