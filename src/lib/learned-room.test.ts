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

    it('does not flip between rooms that fit equally well, but does not hold the wrong one for ever', () => {
        room.update('flur', result({ bad: 0.6, flur: 0.65 }), T);
        for (let t = 1; t < 600; t++) {
            const best = t % 20 < 10 ? { bad: 0.65, flur: 0.6 } : { bad: 0.6, flur: 0.65 };
            expect(room.update('flur', result(best), T + t * 1000).room).to.equal('bad');
        }
        let t = 600;
        while (room.update('flur', result({ bad: 0.65, flur: 0.6 }), T + t * 1000).room === 'bad') {
            t++;
        }
        expect(t - 600).to.be.within(55, 65);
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
