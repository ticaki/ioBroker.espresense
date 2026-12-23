import { expect } from 'chai';
import { insidePolygon, nearestOnPolygon, type Point } from './house-plan';
import { orientation, ROUTE_MAX, suggestRoute } from './route';

const RECT: Point[] = [
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
];
const L: Point[] = [
    [0, 0],
    [6, 0],
    [6, 2.5],
    [2.5, 2.5],
    [2.5, 6],
    [0, 6],
];
const gap = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe('route', () => {
    const inRoom = (route: Point[], room: Point[]): void => {
        for (const p of route) {
            expect(insidePolygon(p, room), String(p)).to.equal(true);
            expect(nearestOnPolygon(p, room).distance, String(p)).to.be.at.least(0.29);
        }
    };

    it('along the walls, clockwise on the plan, starting next to the anchor', () => {
        for (const room of [RECT, [...RECT].reverse()]) {
            const route = suggestRoute(room, [4.8, 3.8]);
            inRoom(route, room);
            // y upwards: clockwise means a negative area
            expect(orientation(route)).to.be.lessThan(0);
            expect(route[0]).to.deep.equal([4.5, 3.5]);
            // the corners are kept
            expect(route).to.deep.include.members([
                [0.5, 0.5],
                [4.5, 0.5],
                [4.5, 3.5],
                [0.5, 3.5],
            ]);
            route.forEach((p, i) => expect(gap(p, route[(i + 1) % route.length])).to.be.within(0.35, 1.5));
        }
    });

    it('the anchor is no waypoint', () => {
        const route = suggestRoute(RECT, [0.5, 0.6]);
        expect(route.some(p => gap(p, [0.5, 0.6]) < 0.35)).to.equal(false);
    });

    it('a room that is not convex, and tall furniture', () => {
        const route = suggestRoute(L, [0.5, 5.5]);
        inRoom(route, L);
        expect(orientation(route)).to.be.lessThan(0);
        expect(route).to.deep.include([2, 2]);
        const wardrobe: Point[] = [
            [3.5, 0],
            [5, 0],
            [5, 1],
            [3.5, 1],
        ];
        const around = suggestRoute(L, [0.5, 5.5], [wardrobe]);
        expect(around.some(p => insidePolygon(p, wardrobe))).to.equal(false);
        expect(around.length).to.be.lessThan(route.length);
    });

    it('narrow, tiny and huge rooms', () => {
        const corridor: Point[] = [
            [0, 0],
            [4, 0],
            [4, 0.8],
            [0, 0.8],
        ];
        const route = suggestRoute(corridor, [0.2, 0.2]);
        expect(route.length).to.be.at.least(2);
        expect(route.every(p => insidePolygon(p, corridor))).to.equal(true);
        const tiny: Point[] = [
            [0, 0],
            [0.2, 0],
            [0.2, 0.2],
        ];
        expect(suggestRoute(tiny, [0, 0])).to.deep.equal([]);
        const hall: Point[] = [
            [0, 0],
            [60, 0],
            [60, 40],
            [0, 40],
        ];
        expect(suggestRoute(hall, [1, 1]).length).to.be.within(2, ROUTE_MAX);
    });
});
