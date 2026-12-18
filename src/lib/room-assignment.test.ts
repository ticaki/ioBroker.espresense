import { expect } from 'chai';
import { NOT_HOME, RoomAssignment, type RoomReading } from './room-assignment';

const opts = { relativeMargin: 0.2, absoluteMargin: 0.3, minDwellMs: 5000, staleMs: 30_000 };

function r(room: string, distance: number, ts: number, maxDistance?: number): RoomReading {
    return { room, distance, ts, maxDistance };
}

describe('room-assignment => RoomAssignment', () => {
    it('starts as not_home and takes the nearest room immediately', () => {
        const a = new RoomAssignment(opts);
        expect(a.room).to.equal(NOT_HOME);
        const res = a.update([r('kitchen', 3, 0), r('office', 1.5, 0)], 0);
        expect(res.room).to.equal('office');
        expect(res.changed).to.equal(true);
        expect(res.distance).to.equal(1.5);
    });

    it('does not flip when the other room is only slightly closer', () => {
        const a = new RoomAssignment(opts);
        a.update([r('office', 2, 0), r('kitchen', 3, 0)], 0);
        for (let t = 1000; t <= 20000; t += 1000) {
            const res = a.update([r('office', 2, t), r('kitchen', 1.8, t)], t);
            expect(res.room).to.equal('office');
        }
    });

    it('switches only after the dwell time when clearly closer', () => {
        const a = new RoomAssignment(opts);
        a.update([r('office', 2, 0), r('kitchen', 4, 0)], 0);
        expect(a.update([r('office', 3, 1000), r('kitchen', 1, 1000)], 1000).room).to.equal('office');
        expect(a.update([r('office', 3, 4000), r('kitchen', 1, 4000)], 4000).room).to.equal('office');
        const res = a.update([r('office', 3, 6000), r('kitchen', 1, 6000)], 6000);
        expect(res.room).to.equal('kitchen');
        expect(res.changed).to.equal(true);
    });

    it('resets the dwell timer if the candidate drops back', () => {
        const a = new RoomAssignment(opts);
        a.update([r('office', 2, 0), r('kitchen', 4, 0)], 0);
        a.update([r('office', 3, 1000), r('kitchen', 1, 1000)], 1000);
        a.update([r('office', 2, 3000), r('kitchen', 2.1, 3000)], 3000); // not clearly closer
        expect(a.update([r('office', 3, 6500), r('kitchen', 1, 6500)], 6500).room).to.equal('office');
        expect(a.update([r('office', 3, 11500), r('kitchen', 1, 11500)], 11500).room).to.equal('kitchen');
    });

    it('switches immediately when the current room is stale', () => {
        const a = new RoomAssignment(opts);
        a.update([r('office', 2, 0), r('kitchen', 4, 0)], 0);
        const res = a.update([r('office', 2, 0), r('kitchen', 4, 31000)], 31000);
        expect(res.room).to.equal('kitchen');
    });

    it('respects max distance per room and goes not_home without valid readings', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([r('office', 5, 0, 3)], 0).room).to.equal(NOT_HOME);
        expect(a.update([r('office', 2, 1000, 3)], 1000).room).to.equal('office');
        const res = a.update([r('office', 2, 1000, 3)], 40000);
        expect(res.room).to.equal(NOT_HOME);
        expect(res.changed).to.equal(true);
    });
});
