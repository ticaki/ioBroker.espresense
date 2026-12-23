import { expect } from 'chai';
import type { LearnedPoint } from './fingerprint';
import { neighboursOf, roomQuality, samePlaceAs } from './room-quality';

describe('room quality', () => {
    it('share of the found checks and the room most often taken instead', () => {
        const check = (room: string, found: string): { room: string; found: string } => ({ room, found });
        const quality = roomQuality([
            check('a', 'a'),
            check('a', 'c'),
            check('a', 'b'),
            check('a', 'b'),
            check('b', 'b'),
        ]);
        expect(quality.get('a')).to.deep.equal({ share: 0.25, n: 4, confused: 'b', few: true });
        expect(quality.get('b')).to.deep.equal({ share: 1, n: 1, few: true });
        expect(quality.has('c')).to.equal(false);
    });

    it('what was recorded at the same place is left out with a point, a whole walk if the room has another one', () => {
        const point = { id: 'p', room: 'a', x: 1, y: 1, floor: 'eg', signals: {} };
        const out = samePlaceAs(point);
        expect(out(point)).to.equal(true);
        // another device at the same place, and the device lying there during a walk
        expect(out({ ...point, id: 'q' })).to.equal(true);
        expect(out({ ...point, id: 'w1:3', x: 1.3, walk: 'w1' })).to.equal(true);
        expect(out({ ...point, id: 'r', x: 1.6 })).to.equal(false);
        expect(out({ ...point, id: 's', floor: 'og' })).to.equal(false);
        // a place of which only the room is known lies nowhere
        expect(out({ ...point, id: 'w1:9', walk: 'w1', vague: true })).to.equal(false);
        const place = { ...point, id: 'w1:0', walk: 'w1', at: 0 };
        expect(neighboursOf(place)({ ...place, id: 'w1:20', at: 100_000 })).to.equal(false);
        expect(neighboursOf(place, true)({ ...place, id: 'w1:20', at: 100_000 })).to.equal(true);
        expect(neighboursOf(place, true)({ ...place, id: 'w2:0', walk: 'w2' })).to.equal(false);
        // ten checks are the least for a statement
        const checks = (n: number): { room: string; found: string }[] => Array(n).fill({ room: 'a', found: 'a' });
        expect(roomQuality(checks(9)).get('a')).to.deep.equal({ share: 1, n: 9, few: true });
        expect(roomQuality(checks(10)).get('a')).to.deep.equal({ share: 1, n: 10 });
    });

    it('neighbours are the places of the same walk less than 30 s away', () => {
        const place = (walk: string, at: number): LearnedPoint => ({
            id: `${walk}:${at}`,
            room: 'a',
            x: 0,
            y: 0,
            signals: {},
            walk,
            at,
        });
        const near = neighboursOf(place('w', 40_000));
        expect([10_000, 12_500, 40_000, 67_500, 70_000].map(at => near(place('w', at)))).to.deep.equal([
            false,
            true,
            true,
            true,
            false,
        ]);
        expect(near(place('v', 40_000))).to.equal(false);
    });
});
