import { expect } from 'chai';
import type { LearnedPoint } from './fingerprint';
import { neighboursOf, roomQuality } from './room-quality';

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
        expect(quality.get('a')).to.deep.equal({ share: 0.25, n: 4, confused: 'b' });
        expect(quality.get('b')).to.deep.equal({ share: 1, n: 1 });
        expect(quality.has('c')).to.equal(false);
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
