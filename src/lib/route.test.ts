import { expect } from 'chai';
import { insidePolygon, nearestOnPolygon, type Point } from './house-plan';
import { blocksWay, orientation, ROUTE_DISTANCE, ROUTE_MAX, suggestRoute, type RouteWall } from './route';

const box = (x0: number, y0: number, x1: number, y1: number): Point[] => [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
];
const RECT = box(0, 0, 5, 4);
const L: Point[] = [
    [0, 0],
    [6, 0],
    [6, 2.5],
    [2.5, 2.5],
    [2.5, 6],
    [0, 6],
];
const gap = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const side = (p: Point, q: Point, r: Point): number =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));

/**
 * Every few centimetres of the way between the waypoints, without the ways from and to the anchor
 *
 * @param route the waypoints
 * @returns places on it
 */
const wayOf = (route: Point[]): Point[] =>
    route.slice(1).flatMap((b, i) => {
        const a = route[i];
        return Array.from({ length: 21 }, (_, k): Point => [
            a[0] + ((b[0] - a[0]) * k) / 20,
            a[1] + ((b[1] - a[1]) * k) / 20,
        ]);
    });

const distances = (route: Point[], room: Point[], furniture: Point[][] = []): number[] =>
    wayOf(route).map(p =>
        !insidePolygon(p, room) || furniture.some(f => insidePolygon(p, f))
            ? -1
            : Math.min(...[room, ...furniture].map(o => nearestOnPolygon(p, o).distance)),
    );

const crossings = (route: Point[], anchor: Point): number => {
    const path = [anchor, ...route, anchor];
    let count = 0;
    for (let i = 0; i < path.length - 1; i++) {
        for (let j = i + 2; j < path.length - 1; j++) {
            const [a, b, c, d] = [path[i], path[i + 1], path[j], path[j + 1]];
            count += side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0 ? 1 : 0;
        }
    }
    return count;
};

const near = (route: Point[], p: Point): number => Math.min(...route.map(r => gap(r, p)));

describe('route', () => {
    it('along the walls, clockwise on the plan, starting next to the anchor', () => {
        for (const room of [RECT, [...RECT].reverse()]) {
            const route = suggestRoute(room, [4.8, 3.8]);
            for (const d of distances(route, room)) {
                expect(d).to.be.within(0.4, 0.5);
            }
            // y upwards: clockwise means a negative area
            expect(orientation(route)).to.be.lessThan(0);
            expect(gap(route[0], [4.55, 3.55])).to.be.lessThan(0.06);
            for (const corner of box(ROUTE_DISTANCE, ROUTE_DISTANCE, 5 - ROUTE_DISTANCE, 4 - ROUTE_DISTANCE)) {
                expect(near(route, corner), String(corner)).to.be.lessThan(0.06);
            }
            route.forEach((p, i) => expect(gap(p, route[(i + 1) % route.length])).to.be.within(0.14, 1.3));
        }
    });

    it('the anchor is no waypoint', () => {
        expect(near(suggestRoute(RECT, [0.5, 0.6]), [0.5, 0.6])).to.be.at.least(0.25);
    });

    it('keeps the distance around a corner that reaches into the room', () => {
        const route = suggestRoute(L, [0.5, 5.5]);
        expect(orientation(route)).to.be.lessThan(0);
        for (const d of distances(route, L)) {
            // the way cuts off a little of the arc around the corner
            expect(d).to.be.within(0.36, 0.51);
        }
        expect(near(route, [2.5, 2.5])).to.be.within(0.4, 0.5);
    });

    it('measured from the surface of a wall between two rooms', () => {
        const wall: RouteWall = { a: [0, 0], b: [0, 4], thickness: 0.2, exterior: false };
        const left = (walls: RouteWall[]): number =>
            Math.min(...suggestRoute(RECT, [2.5, 2], [], walls).map(p => p[0]));
        expect(left([])).to.be.closeTo(0.45, 0.02);
        expect(left([wall])).to.be.closeTo(0.55, 0.02);
        expect(left([{ ...wall, exterior: true }])).to.be.closeTo(0.45, 0.02);
        // one of another room
        expect(left([{ ...wall, a: [-3, 0], b: [0, 0] }])).to.be.closeTo(0.45, 0.02);
    });

    it('leads around furniture at the wall and passes by furniture in the middle', () => {
        const wardrobe = box(1.5, 0, 3, 0.8);
        const route = suggestRoute(RECT, [0.5, 3.5], [wardrobe]);
        for (const d of distances(route, RECT, [wardrobe])) {
            expect(d).to.be.within(0.38, 0.52);
        }
        expect(near(route, [2.25, 1.25])).to.be.lessThan(0.7);
        const table = box(2, 1.6, 3, 2.4);
        const free = suggestRoute(RECT, [0.5, 3.5]);
        expect(suggestRoute(RECT, [0.5, 3.5], [table])).to.deep.equal(free);
    });

    it('a bed with a gap behind it: both sides, not through the gap', () => {
        const room = box(0, 0, 3.4, 4.2);
        const bed = box(0.7, 1.6, 2.7, 3.8);
        const anchor: Point = [1.7, 0.4];
        const route = suggestRoute(room, anchor, [bed]);
        expect(crossings(route, anchor)).to.equal(0);
        expect(Math.min(...distances(route, room, [bed]))).to.be.at.least(0.1);
        expect(near(route, [0.35, 3.6])).to.be.lessThan(0.5);
        expect(near(route, [3.05, 3.6])).to.be.lessThan(0.5);
        expect(wayOf(route).some(([x, y]) => y > 3.8 && x > 1 && x < 2.4)).to.equal(false);
    });

    it('a narrow place between two parts: both are visited, the way back does not cross the way there', () => {
        // 0.9 m between the parts, as wide as the distance to both walls
        const hall: Point[] = [
            [0, 0],
            [3, 0],
            [3, 0.6],
            [3.4, 0.6],
            [3.4, 0],
            [6, 0],
            [6, 1.5],
            [0, 1.5],
        ];
        const anchor: Point = [0.4, 0.4];
        const route = suggestRoute(hall, anchor);
        expect(crossings(route, anchor)).to.equal(0);
        expect(Math.min(...distances(route, hall))).to.be.at.least(0.2);
        expect(Math.max(...route.map(p => p[0]))).to.be.greaterThan(5);
        expect(Math.min(...route.map(p => p[0]))).to.be.lessThan(1);
        const passing = wayOf(route).filter(([x]) => x > 3.1 && x < 3.3);
        const ys = passing.map(p => p[1]);
        expect(Math.max(...ys) - Math.min(...ys)).to.be.at.least(0.2);
    });

    it('narrow, tiny and huge rooms', () => {
        const corridor = box(0, 0, 4, 0.8);
        const route = suggestRoute(corridor, [0.2, 0.2]);
        expect(route.length).to.be.at.least(2);
        expect(route.every(p => insidePolygon(p, corridor))).to.equal(true);
        expect(suggestRoute([RECT[0], RECT[1]], [0, 0])).to.deep.equal([]);
        expect(suggestRoute(box(0, 0, 0.3, 0.3), [0, 0])).to.deep.equal([]);
        expect(suggestRoute(RECT, [1, 1], [box(-1, -1, 6, 5)])).to.deep.equal([]);
        expect(suggestRoute(box(0, 0, 60, 40), [1, 1]).length).to.be.within(2, ROUTE_MAX);
    });

    it('which furniture is in the way', () => {
        const piece = (w: number, d: number, height: number): boolean => blocksWay({ points: box(0, 0, w, d), height });
        expect(piece(2, 2.2, 0.84), 'bed').to.equal(true);
        expect(piece(1.6, 0.9, 0.75), 'table').to.equal(true);
        expect(piece(0.6, 0.6, 1.7), 'fridge').to.equal(true);
        expect(piece(0.61, 0.4, 0.5), 'nightstand').to.equal(false);
        expect(piece(2.8, 0.4, 0.8), 'sideboard').to.equal(false);
    });
});
