import { expect } from 'chai';
import {
    isReady,
    parseRoomTest,
    PartsTally,
    renameConfused,
    roomState,
    sharesAgain,
    TestTally,
    verdictAgain,
    verdictOf,
    withoutRecord,
    type RoomTest,
    type TestPart,
    type TestResult,
} from './room-test';

describe('room test', () => {
    const tally = (list: [found: string, nearest: string, times: number][]): TestTally => {
        const t = new TestTally();
        for (const [found, nearest, times] of list) {
            for (let i = 0; i < times; i++) {
                t.add(found, nearest, 'kueche');
            }
        }
        return t;
    };
    const test = (change: Partial<RoomTest>): RoomTest => ({
        device: 'phone',
        room: 'kueche',
        time: 1,
        learned: 0.5,
        nearest: 0.5,
        verdict: 'again',
        ...change,
    });

    it('shares of both and the most frequent mistake', () => {
        const t = tally([
            ['kueche', 'flur', 20],
            ['flur', 'kueche', 3],
            ['wohnen', 'kueche', 7],
        ]);
        expect(t.result).to.deep.equal({ learned: 0.67, nearest: 0.33, confused: 'wohnen' });
        expect(tally([['kueche', 'kueche', 30]]).result).to.deep.equal({ learned: 1, nearest: 1 });
    });

    it('no result if the device was hardly received', () => {
        expect(tally([]).result).to.equal(undefined);
        const t = tally([
            ['not_home', 'not_home', 16],
            ['kueche', 'kueche', 14],
        ]);
        expect(t.result).to.equal(undefined);
        t.add('kueche', 'kueche', 'kueche');
        t.add('kueche', 'kueche', 'kueche');
        // what was not received counts neither for nor against
        expect(t.result).to.deep.equal({ learned: 1, nearest: 1 });
    });

    it('verdict: passes from 80 % on, inseparable after three walks with the same mistake', () => {
        const failed = { learned: 0.79, nearest: 0, confused: 'flur' };
        expect(verdictOf({ ...failed, learned: 0.8 }, 0, undefined)).to.equal('pass');
        expect(verdictOf(failed, 3, undefined)).to.equal('again');
        expect(verdictOf(failed, 2, test({ confused: 'flur' }))).to.equal('again');
        expect(verdictOf(failed, 3, test({ confused: 'flur' }))).to.equal('inseparable');
        expect(verdictOf(failed, 3, test({ confused: 'flur', verdict: 'inseparable' }))).to.equal('inseparable');
        expect(verdictOf(failed, 3, test({ confused: 'wohnen' }))).to.equal('again');
        expect(verdictOf(failed, 3, test({ confused: 'flur', verdict: 'pass' }))).to.equal('again');
    });

    const parts = (still: number, carried: number, confused = 'flur'): TestResult => {
        const shares = (learned: number): object => ({ learned, nearest: 0, ...(learned < 1 ? { confused } : {}) });
        return { ...shares((still + carried) / 2), still: shares(still), carried: shares(carried) } as TestResult;
    };

    it('two parts: each one for itself and both together', () => {
        const t = new PartsTally();
        const add = (found: string, nearest: string, times: number, part?: TestPart): void => {
            for (let i = 0; i < times; i++) {
                t.add(found, nearest, 'kueche', part);
            }
        };
        add('flur', 'kueche', 20, 'still');
        add('kueche', 'flur', 20, 'carried');
        expect(t).to.include({ ticks: 40, heard: 40, learned: 20, nearest: 20, unheard: undefined });
        expect(t.result).to.deep.equal({
            learned: 0.5,
            nearest: 0.5,
            confused: 'flur',
            still: { learned: 0, nearest: 1, confused: 'flur' },
            carried: { learned: 1, nearest: 0 },
        });
        // hardly received in one part: no result, although it was received most of the time
        add('not_home', 'not_home', 21, 'carried');
        expect(t.heard / t.ticks).to.be.greaterThan(0.6);
        expect(t.unheard).to.equal('carried');
        expect(t.result).to.equal(undefined);
        // from before there were parts
        const old = new PartsTally();
        old.add('kueche', 'flur', 'kueche');
        expect(old.result).to.deep.equal({ learned: 1, nearest: 0 });
        expect(new PartsTally().result).to.equal(undefined);
    });

    it('verdict: passes only if both parts do', () => {
        expect(verdictOf(parts(0, 1), 0, undefined)).to.equal('again');
        expect(verdictOf(parts(1, 0), 0, undefined)).to.equal('again');
        // good enough over the whole time
        expect(verdictOf(parts(0.7, 1), 9, undefined)).to.equal('again');
        expect(verdictOf(parts(0.8, 0.8), 0, undefined)).to.equal('pass');
    });

    it('verdict: inseparable if the same part fails with the same mistake again', () => {
        const failed = parts(0, 1);
        const verdict = (before: TestResult, change: Partial<RoomTest> = {}): string =>
            verdictOf(failed, 3, test({ ...before, ...change }));
        expect(verdict(parts(0.5, 1))).to.equal('inseparable');
        expect(verdictOf(failed, 2, test(parts(0, 1)))).to.equal('again');
        expect(verdict(parts(0, 1, 'wohnen'))).to.equal('again');
        // the other part failed before
        expect(verdict(parts(1, 0))).to.equal('again');
        expect(verdict(parts(0, 0))).to.equal('inseparable');
        expect(verdict(parts(0, 1), { verdict: 'pass' })).to.equal('again');
        // before there were parts: the whole time counts
        expect(verdict({ learned: 0.5, nearest: 0, confused: 'flur' })).to.equal('inseparable');
        expect(verdict({ learned: 0.5, nearest: 0, confused: 'wohnen' })).to.equal('again');
    });

    it('evaluated again: new shares of the learned rooms, the nearest receiver stays', () => {
        const before = test({ ...parts(0, 1), verdict: 'inseparable' });
        const near = (result: TestResult, nearest: number): TestResult => {
            for (const shares of [result, result.still!, result.carried!]) {
                shares.nearest = nearest;
            }
            return result;
        };
        const again = sharesAgain(near(parts(1, 1), 1), before);
        expect(again).to.deep.equal(near(parts(1, 1), 0));
        expect(verdictAgain(again, 3, before)).to.equal('pass');
        expect(verdictAgain(parts(0.1, 1), 3, before)).to.equal('inseparable');
        expect(verdictAgain(parts(0.1, 1), 2, before)).to.equal('again');
        expect(verdictAgain(parts(0.1, 1), 3, test(parts(0, 1)))).to.equal('again');
        // without parts it stays without
        const old = { learned: 0.4, nearest: 0.3, confused: 'flur' };
        expect(sharesAgain({ learned: 0.9, nearest: 1 }, old)).to.deep.equal({ learned: 0.9, nearest: 0.3 });
    });

    it('stored and handed out with both parts or none', () => {
        const stored = test({ ...parts(0, 1), record: 't1' });
        expect(parseRoomTest(JSON.parse(JSON.stringify(stored)))).to.deep.equal(stored);
        const { record: _, ...handedOut } = stored;
        expect(withoutRecord(stored)).to.deep.equal(handedOut);
        const old = test({ confused: 'flur' });
        expect(parseRoomTest(old)).to.deep.equal(old);
        expect(withoutRecord(old)).to.deep.equal(old);
        const { still, carried, ...whole } = stored;
        expect(parseRoomTest({ ...whole, still })).to.deep.equal(whole);
        expect(parseRoomTest({ ...whole, still, carried: { ...carried, learned: 2 } })).to.deep.equal(whole);
        expect(parseRoomTest({ ...stored, nearest: undefined })).to.equal(undefined);
    });

    it('a renamed room it was taken for', () => {
        const stored = test({ ...parts(0, 1), confused: 'wohnen' });
        expect(renameConfused(stored, 'bad', 'x')).to.equal(false);
        expect(renameConfused(stored, 'flur', 'diele')).to.equal(true);
        expect(stored.confused).to.equal('wohnen');
        expect(stored.still!.confused).to.equal('diele');
        expect(stored.carried).to.not.have.property('confused');
        expect(renameConfused(test({ confused: 'flur' }), 'flur', 'diele')).to.equal(true);
    });

    it('state of a room: up to 10 % the learned room and the nearest receiver are equally good', () => {
        const state = (learned: number, nearest: number): string => roomState(true, { learned, nearest }, false);
        expect(roomState(false, undefined, false)).to.equal('record');
        expect(roomState(true, undefined, false)).to.equal('test');
        expect(roomState(true, { learned: 1, nearest: 0 }, true)).to.equal('retest');
        expect(state(0.9, 1)).to.equal('same');
        expect(state(0.89, 1)).to.equal('worse');
        expect(state(0.9, 0.8)).to.equal('same');
        expect(state(0.9, 0.79)).to.equal('better');
    });

    it('worse if one part is, even if the room is better on the whole', () => {
        const of = (still: [number, number], carried: [number, number]): string => {
            const shares = ([learned, nearest]: [number, number]): { learned: number; nearest: number } => ({
                learned,
                nearest,
            });
            const both: [number, number] = [(still[0] + carried[0]) / 2, (still[1] + carried[1]) / 2];
            return roomState(true, { ...shares(both), still: shares(still), carried: shares(carried) }, false);
        };
        // lying it was right before, now it never is
        expect(of([0, 0.6], [1, 0])).to.equal('worse');
        expect(of([1, 0], [0.4, 0.8])).to.equal('worse');
        // never right while lying, but it was not before either
        expect(of([0, 0], [1, 0.5])).to.equal('better');
        // one short mistake
        expect(of([0.8, 1], [1, 0.3])).to.equal('better');
        expect(of([0.79, 1], [1, 0.3])).to.equal('worse');
    });

    it('ready only if every room was tested, none is worse and one is better', () => {
        expect(isReady([])).to.equal(false);
        expect(isReady(['same', 'same'])).to.equal(false);
        expect(isReady(['same', 'better'])).to.equal(true);
        for (const state of ['record', 'test', 'retest', 'worse'] as const) {
            expect(isReady(['better', 'better', state]), state).to.equal(false);
        }
    });
});
