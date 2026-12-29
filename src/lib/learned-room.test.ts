import { expect } from 'chai';
import type { FingerprintResult } from './fingerprint';
import { LearnedRoom } from './learned-room';

const result = (rooms: Record<string, number>): FingerprintResult => ({
    rooms: Object.entries(rooms)
        .map(([room, deviation]) => ({ room, deviation }))
        .sort((a, b) => a.deviation - b.deviation),
    receivers: 4,
    estimate: room =>
        rooms[room] === undefined
            ? undefined
            : { x: 1, y: 2, uncertainty: 1, raw: 1, deviation: rooms[room], points: [] },
    likely: () => [],
});

describe('learned-room', () => {
    const T = 1_000_000;
    let room: LearnedRoom;
    beforeEach(() => {
        room = new LearnedRoom({ relativeMargin: 0.2, minDwellMs: 5000 });
    });

    it('not_home is decided by distance alone', () => {
        expect(room.update('not_home', result({ bad: 0.5 }), T)).to.deep.equal({
            room: 'not_home',
            learned: false,
            trust: 0,
        });
    });

    it('takes the learned room, changes only after the dwell time', () => {
        expect(room.update('flur', result({ bad: 0.5, flur: 1 }), T)).to.include({
            room: 'bad',
            learned: true,
            trust: 1,
        });
        expect(room.update('flur', result({ bad: 1, flur: 0.5 }), T + 1000).room).to.equal('bad');
        expect(room.update('flur', result({ bad: 1, flur: 0.5 }), T + 5000).room).to.equal('bad');
        expect(room.update('flur', result({ bad: 1, flur: 0.5 }), T + 6000).room).to.equal('flur');
    });

    describe('rooms that fit almost equally well', () => {
        const BAD = result({ bad: 0.6, flur: 0.65 });
        const FLUR = result({ bad: 0.65, flur: 0.6 });

        /**
         * Evaluate every second.
         *
         * @param from first second
         * @param to last second
         * @param fits does the hallway fit best in this second?
         * @returns the second the hallway is shown, undefined if it is not
         */
        const change = (from: number, to: number, fits: (s: number) => boolean): number | undefined => {
            for (let s = from; s <= to; s++) {
                if (room.update('flur', fits(s) ? FLUR : BAD, T + s * 1000).room === 'flur') {
                    return s;
                }
            }
            return undefined;
        };

        it('does not flip, but does not hold the wrong one for ever', () => {
            expect(change(0, 600, s => s % 20 >= 10)).to.equal(undefined);
            // half of the last minute counts already
            expect(change(601, 700, () => true)).to.be.within(615, 645);
        });

        it('does not change by noise', () => {
            let seed = 1;
            const noise = (share: number) => (): boolean => (seed = (seed * 16807) % 2147483647) / 2147483647 < share;
            change(0, 0, () => false);
            expect(change(1, 3 * 3600, noise(0.5))).to.equal(undefined);
        });

        it('changes although the room before fits best again now and then', () => {
            change(0, 100, () => false);
            // 90 % of the time, never for longer than 9 s
            expect(change(101, 300, s => s % 10 < 9)).to.be.within(150, 165);
        });

        it('not below 85 % of the time: calm is more important than a quick change', () => {
            change(0, 100, () => false);
            expect(change(101, 1000, s => s % 10 < 8)).to.equal(undefined);
        });

        it('not before the room is a minute old', () => {
            change(0, 0, () => false);
            expect(change(1, 100, () => true)).to.equal(60);
        });

        it('counts the time, not the evaluations', () => {
            change(0, 100, () => false);
            // the hallway for 1 s, evaluated ten times, then the bathroom for 4 s, evaluated once
            for (let s = 101; s < 400; s += 5) {
                for (let i = 0; i < 10; i++) {
                    expect(room.update('flur', FLUR, T + s * 1000 + i * 100).room).to.equal('bad');
                }
                expect(room.update('flur', BAD, T + (s + 1) * 1000).room).to.equal('bad');
            }
            // the other way round
            let shown = 'bad';
            for (let s = 401; s < 480 && shown === 'bad'; s += 5) {
                for (let i = 0; i < 10; i++) {
                    room.update('flur', BAD, T + s * 1000 + i * 50);
                }
                shown = room.update('flur', FLUR, T + s * 1000 + 500).room;
            }
            expect(shown).to.equal('flur');
        });

        it('a long time without evaluation says nothing', () => {
            change(0, 100, () => false);
            room.update('flur', FLUR, T + 101_000);
            expect(room.update('flur', FLUR, T + 161_000).room).to.equal('bad');
            // the first one counted for 10 s only, so it takes 51 of 60 s since the second one
            expect(change(162, 300, () => true)).to.equal(212);
        });

        it('time in which nothing fits or nothing is received counts for no room', () => {
            for (const nothing of [result({ bad: 3 }), undefined]) {
                room.reset();
                change(0, 100, () => false);
                expect(change(101, 130, () => true)).to.equal(undefined);
                for (let s = 131; s <= 145; s++) {
                    expect(room.update('flur', nothing, T + s * 1000)).to.include({ room: 'bad', trust: 0 });
                }
                // 45 of 60 s are not enough as long as the gap is part of them, then 51 s after it
                expect(change(146, 300, () => true)).to.equal(197);
            }
        });

        it('starts again when the clock jumps backwards, a jump forwards does not change the room', () => {
            change(0, 100, () => false);
            expect(change(101, 140, () => true)).to.equal(undefined);
            expect(change(-1000, -941, () => true)).to.equal(undefined);
            expect(change(-940, -900, () => true)).to.equal(-940);
            room.reset();
            change(0, 100, () => false);
            expect(change(101, 110, () => true)).to.equal(undefined);
            expect(change(7000, 7030, () => true)).to.equal(undefined);
        });
    });

    it('nothing fits: holds the room for a moment, then the room by distance', () => {
        room.update('flur', result({ bad: 0.5 }), T);
        const held = room.update('flur', result({ bad: 3 }), T + 10_000);
        expect(held).to.deep.equal({ room: 'bad', learned: true, trust: 0 });
        expect(room.update('flur', result({ bad: 3 }), T + 21_000)).to.include({ room: 'flur', learned: false });
        // fits again
        expect(room.update('flur', result({ bad: 0.5 }), T + 22_000).room).to.equal('bad');
    });

    it('outage of the receivers: holds the room longer', () => {
        room.update('flur', result({ bad: 0.5 }), T);
        expect(room.update('flur', undefined, T + 59_000).room).to.equal('bad');
        expect(room.update('flur', undefined, T + 61_000).room).to.equal('flur');
    });

    it('the trust falls gradually', () => {
        const trust = [1, 1.2, 1.4, 1.6, 1.69].map(d => room.update('flur', result({ bad: d }), T).trust);
        for (let i = 1; i < trust.length; i++) {
            expect(trust[i]).to.be.lessThan(trust[i - 1]);
        }
        expect(trust.at(-1)).to.be.within(0.001, 0.05);
    });
});
