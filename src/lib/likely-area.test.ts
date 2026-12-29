import { expect } from 'chai';
import { insidePolygon, polygonArea, type Point } from './house-plan';
import { likelyArea, type WeightedPlace } from './likely-area';

const inside = (p: Point, outlines: Point[][]): boolean => outlines.filter(o => insidePolygon(p, o)).length % 2 === 1;

// Places every half metre around a point, falling off with the distance
const spot = (x: number, y: number, weight = 1): WeightedPlace[] =>
    Array.from({ length: 81 }, (_, i) => {
        const [dx, dy] = [((i % 9) - 4) / 2, (Math.floor(i / 9) - 4) / 2];
        return { x: x + dx, y: y + dy, weight: weight * Math.exp(-(dx ** 2 + dy ** 2)) };
    });

describe('likely area', () => {
    it('encloses the likely places, the larger the share the larger the area', () => {
        const small = likelyArea(spot(3, 4), 0.5);
        const large = likelyArea(spot(3, 4), 0.9);
        expect(small).to.have.length(1);
        expect(large).to.have.length(1);
        expect(inside([3, 4], small)).to.equal(true);
        expect(inside([7, 4], large)).to.equal(false);
        expect(polygonArea(large[0])).to.be.greaterThan(polygonArea(small[0]) * 1.5);
    });

    it('two likely rooms are two areas, one that is hardly possible is none', () => {
        const two = likelyArea([...spot(0, 0), ...spot(9, 0)], 0.9);
        expect(two).to.have.length(2);
        expect(inside([0, 0], two) && inside([9, 0], two)).to.equal(true);
        expect(inside([4.5, 0], two)).to.equal(false);
        expect(likelyArea([...spot(0, 0), ...spot(9, 0, 0.02)], 0.9)).to.have.length(1);
    });

    it('a ring has a hole', () => {
        const ring = Array.from({ length: 60 }, (_, i) => {
            const a = (i * Math.PI) / 30;
            return { x: 5 * Math.cos(a), y: 5 * Math.sin(a), weight: 1 };
        });
        const outlines = likelyArea(ring, 0.9);
        expect(outlines).to.have.length(2);
        expect(inside([5, 0], outlines)).to.equal(true);
        expect(inside([0, 0], outlines)).to.equal(false);
    });

    it('a single place makes no arm: the outline of scattered places stays compact', () => {
        const [outline, ...others] = likelyArea([...spot(0, 0), { x: 3, y: 0, weight: 0.3 }], 0.9);
        expect(others).to.deep.equal([]);
        const length = outline.reduce((sum, [x, y], i) => {
            const [u, v] = outline[(i + 1) % outline.length];
            return sum + Math.hypot(u - x, v - y);
        }, 0);
        // 1 = circle
        expect((4 * Math.PI * polygonArea(outline)) / length ** 2).to.be.greaterThan(0.7);
    });

    it('nothing to show without places', () => {
        expect(likelyArea([], 0.9)).to.deep.equal([]);
        expect(likelyArea([{ x: 1, y: 1, weight: 0 }], 0.9)).to.deep.equal([]);
    });
});
