import { expect } from 'chai';
import { isReady, roomState, TestTally, verdictOf, type RoomTest } from './room-test';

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

    it('ready only if every room was tested, none is worse and one is better', () => {
        expect(isReady([])).to.equal(false);
        expect(isReady(['same', 'same'])).to.equal(false);
        expect(isReady(['same', 'better'])).to.equal(true);
        for (const state of ['record', 'test', 'retest', 'worse'] as const) {
            expect(isReady(['better', 'better', state]), state).to.equal(false);
        }
    });
});
