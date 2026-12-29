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

    it('a small area counts beside a small one, but not beside a large one', () => {
        const small = { x: 20, y: 0, weight: 0.5 };
        expect(likelyArea([...spot(0, 0), small], 0.95)).to.have.length(2);
        const large = Array.from({ length: 400 }, (_, i) => ({
            x: (i % 20) / 2 - 5,
            y: Math.floor(i / 20) / 2 - 5,
            weight: 1,
        }));
        expect(likelyArea([...large, { ...small, weight: 5 }], 0.95)).to.have.length(1);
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

    it('the walls of a drawn room hold the area, a place in the next room takes it there', () => {
        const rooms: Record<string, Point[]> = {
            bath: [
                [0, 0],
                [2.5, 0],
                [2.5, 2.4],
                [0, 2.4],
            ],
            next: [
                [2.5, 0],
                [6, 0],
                [6, 2.4],
                [2.5, 2.4],
            ],
        };
        const grid = (room: string, x0: number, x1: number, weight: number): WeightedPlace[] => {
            const result: WeightedPlace[] = [];
            for (let x = x0 + 0.25; x < x1; x += 0.5) {
                for (let y = 0.25; y < 2.4; y += 0.5) {
                    result.push({ room, x, y, weight });
                }
            }
            return result;
        };
        const reach = (outlines: Point[][]): number => Math.max(...outlines.flat().map(p => p[0]));
        const alone = likelyArea([...grid('bath', 0, 2.5, 1), ...grid('next', 2.5, 6, 0.01)], 0.95, r => rooms[r]);
        expect(alone).to.have.length(1);
        expect(reach(alone)).to.be.closeTo(2.5, 0.2);
        expect(inside([1.2, 1.2], alone)).to.equal(true);
        const both = likelyArea([...grid('bath', 0, 2.5, 1), ...grid('next', 2.5, 6, 0.7)], 0.95, r => rooms[r]);
        // one area through the wall, not two
        expect(both).to.have.length(1);
        expect(reach(both)).to.be.greaterThan(5);
    });

    it('a larger area has more corners, equally far apart', () => {
        const [small] = likelyArea(spot(0, 0), 0.5);
        const [large] = likelyArea([...spot(0, 0), ...spot(3, 0), ...spot(6, 0), ...spot(9, 0)], 0.9);
        expect(large.length).to.be.greaterThan(small.length * 1.8);
        for (const outline of [small, large]) {
            outline.forEach(([x, y], i) => {
                const [u, v] = outline[(i + 1) % outline.length];
                expect(Math.hypot(u - x, v - y)).to.be.within(0.2, 0.5);
            });
        }
    });

    it('nothing to show without places', () => {
        expect(likelyArea([], 0.9)).to.deep.equal([]);
        expect(likelyArea([{ x: 1, y: 1, weight: 0 }], 0.9)).to.deep.equal([]);
    });
});
