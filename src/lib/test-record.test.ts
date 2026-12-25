import { expect } from 'chai';
import type { FingerprintResult, Signals } from './fingerprint';
import { TEST_LEAD_MS } from './room-test';
import { SignalTracker } from './signal-tracker';
import {
    noteReport,
    noteTick,
    parseTestRecord,
    receiversChanged,
    renameInRecord,
    TestRun,
    type TestRecord,
} from './test-record';

const START = 1_700_000_000_000;
const OPTIONS = { relativeMargin: 0.2, minDwellMs: 5000 };

const empty = (): TestRecord => ({
    version: 1,
    id: 'tabc',
    room: 'bad',
    device: 'phone',
    start: START,
    receivers: ['bad', 'flur'],
    places: { bad: { x: 1, y: 1 }, flur: { x: 5, y: 5, floor: 'eg' } },
    smoothed: [],
    reports: [],
    online: [],
    ticks: [],
});

/**
 * the loudest receiver is the room
 *
 * @param signals what is received
 */
const loudest = (signals: Signals): FingerprintResult | undefined => {
    const [best, other] = Object.entries(signals)
        .flatMap(([room, s]) => (s.heard ? [{ room, rssi: s.rssi }] : []))
        .sort((a, b) => b.rssi - a.rssi)
        .map(({ room }, i) => ({ room, deviation: 1 + i }));
    return (
        best && ({ rooms: other ? [best, other] : [best], estimate: () => undefined } as unknown as FingerprintResult)
    );
};
const model = { match: loudest, roomOf: (id: string): string => id };

/** 30 s in the hallway, then in the bathroom; evaluated while it runs */
function recorded(): { record: TestRecord; live: TestRun; signals: string[]; tracker: SignalTracker } {
    let now = START;
    const tracker = new SignalTracker(
        30_000,
        5000,
        () => true,
        () => now,
        () => undefined,
    );
    // the hallway works for a while already, the bathroom since the start
    tracker.setOnline('flur', true, START - 60_000);
    const record = empty();
    const signals: string[] = [];
    const seen: string[] = [];
    const live = new TestRun(record, tracker, OPTIONS, {
        ...model,
        match: s => {
            seen.push(JSON.stringify(s));
            return loudest(s);
        },
    });
    for (let s = 1; s <= 120; s++) {
        now = START + s * 1000;
        tracker.setOnline('flur', true);
        tracker.setOnline('bad', s < 50 || s > 90);
        const levels = s < 80 ? [-80, -60] : [-55.04, -85];
        ['bad', 'flur'].forEach((r, i) => {
            // the hallway is silent for a while
            if (i && s > 60 && s < 75) {
                return;
            }
            const report = { t: now - 200 * i, rssi: levels[i] + (s % 3), n: 2 };
            tracker.add('phone', r, report, i === 1);
            noteReport(record, r, { ...report, at: now }, i === 1);
        });
        if (s % 2 === 0) {
            noteTick(record, now, 'flur', tracker);
            live.step();
            signals.push(JSON.stringify(tracker.signals('phone')));
        }
    }
    expect(seen).to.have.length(60);
    // what is noted gives the signals the adapter had itself, but for the rounding to 0.1 dB
    const rounded = (list: string[]): unknown =>
        list.map(l => JSON.parse(l, (_, v) => (typeof v === 'number' ? Math.round(v) : v)));
    expect(rounded(seen)).to.deep.equal(rounded(signals));
    return { record, live, signals: seen, tracker };
}

describe('raw values of a final test', () => {
    it('evaluated later: the same signals and the same result as while it ran', () => {
        const { record, live, signals, tracker } = recorded();
        expect(live.tally.result!.learned).to.be.within(0.4, 0.9);
        // from its file, long after the test
        const stored = parseTestRecord(JSON.parse(JSON.stringify(record)))!;
        expect(stored).to.deep.equal(record);
        const seen: string[] = [];
        const later = new TestRun(stored, tracker, OPTIONS, {
            ...model,
            match: s => {
                seen.push(JSON.stringify(s));
                return loudest(s);
            },
        });
        const before = JSON.stringify(tracker.signals('phone'));
        while (later.step()) {
            // all of them
        }
        expect(seen).to.deep.equal(signals);
        expect(later.tally.result).to.deep.equal(live.tally.result);
        // the live values are not touched
        expect(JSON.stringify(tracker.signals('phone'))).to.equal(before);
    });

    it('the way to the room does not count', () => {
        const { record, tracker } = recorded();
        const run = new TestRun(record, tracker, OPTIONS, model);
        for (let i = 0; i < TEST_LEAD_MS / 2000; i++) {
            expect(run.step()).to.equal(true);
        }
        expect(run.tally.heard).to.equal(0);
        run.step();
        expect(run.tally.heard).to.equal(1);
    });

    it('counted in two parts if the record has them', () => {
        const { record, live, tracker } = recorded();
        expect(live.tally.result).to.not.have.any.keys('still', 'carried');
        const evaluated = (stillUntil: number): TestRun => {
            const stored = parseTestRecord(JSON.parse(JSON.stringify({ ...record, stillUntil })))!;
            expect(stored.stillUntil).to.equal(stillUntil);
            const run = new TestRun(stored, tracker, OPTIONS, model);
            while (run.step()) {
                // all of them
            }
            return run;
        };
        // it is in the bathroom from 80 s on
        const { tally } = evaluated(80_000);
        expect(tally.unheard).to.equal(undefined);
        const { still, carried, ...whole } = tally.result!;
        expect(whole).to.deep.equal(live.tally.result);
        expect(still).to.deep.equal({ learned: 0, nearest: 0, confused: 'flur' });
        expect(carried!.learned).to.be.greaterThan(whole.learned);
    });

    it('receivers added, moved or on another floor', () => {
        const record = empty();
        const changed = (known: string[], places = {}): boolean => receiversChanged(record, known, places);
        expect(changed([])).to.equal(false);
        // not known yet after a start, or not in the plan any more: nothing is known about them
        expect(changed(['bad'])).to.equal(false);
        expect(changed(['bad', 'flur', 'keller'])).to.equal(true);
        expect(changed([], { bad: { x: 1.9, y: 1 } })).to.equal(false);
        expect(changed([], { bad: { x: 2, y: 1 } })).to.equal(true);
        // the floor was unknown before
        expect(changed([], { bad: { x: 1, y: 1, floor: 'eg' } })).to.equal(false);
        expect(changed([], { flur: { x: 5, y: 5, floor: 'og' } })).to.equal(true);
    });

    it('a renamed receiver', () => {
        const { record } = recorded();
        record.floors = { flur: -80 };
        expect(renameInRecord(record, 'keller', 'x')).to.equal(false);
        expect(renameInRecord(record, 'flur', 'flur')).to.equal(false);
        expect(renameInRecord(record, 'flur', 'diele')).to.equal(true);
        expect(JSON.stringify(record)).to.not.include('flur');
        expect(record).to.deep.include({ receivers: ['bad', 'diele'], smoothed: ['diele'], floors: { diele: -80 } });
        expect(record.places).to.have.all.keys('bad', 'diele');
        expect(record.ticks[0][1]).to.equal('diele');
        expect(renameInRecord(record, 'diele', 'bad')).to.equal('both');
    });

    it('only a complete record is read', () => {
        const { record } = recorded();
        const read = (change: object): unknown => parseTestRecord(JSON.parse(JSON.stringify({ ...record, ...change })));
        expect(read({})).to.deep.equal(record);
        for (const raw of [undefined, null, [], 'x', {}]) {
            expect(parseTestRecord(raw)).to.equal(undefined);
        }
        for (const change of [
            { version: 2 },
            { id: '../x' },
            { id: 'wabc' },
            { room: '' },
            { device: 1 },
            { start: 'x' },
            { stillUntil: 'x' },
            { stillUntil: -1 },
            { receivers: ['bad'] },
            { receivers: undefined },
            { smoothed: [1] },
            { reports: record.reports.slice(1) },
            { reports: record.reports.slice(5) },
            { reports: record.reports.map(() => 'x') },
            { online: [[1, 7, 0]] },
            {
                ticks: [
                    [2000, 'bad', 5],
                    [4000, 'bad', 4],
                ],
            },
            { ticks: [[9e9, 'bad', 5]] },
        ]) {
            expect(read(change), JSON.stringify(change).slice(0, 60)).to.equal(undefined);
        }
        expect(read({ places: { bad: { x: 'a' } }, floors: { bad: 'b' } })).to.deep.equal({ ...record, places: {} });
    });
});
