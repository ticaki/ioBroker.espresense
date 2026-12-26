/**
 * Proposal for the route of a guided walk: along the walls and the furniture of a room, seen on the plan clockwise.
 *
 * The free floor is a grid of distances to the next wall. The route is the line with the wanted distance around it: such
 * a line never crosses itself, keeps its distance around corners that reach into the room and leads around furniture.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import { insidePolygon, nearestOnPolygon, type Point } from './house-plan';

/** Waypoints of a route, without its anchor */
export const ROUTE_MIN = 2;
export const ROUTE_MAX = 60;
/** Distance from the surface of walls and furniture (m) */
export const ROUTE_DISTANCE = 0.45;
/** In narrow places the route comes closer to the walls, but not closer than this (m). */
const NEAREST = 0.15;
/** Way there and way back stay this far apart, from the middle between the walls (m). */
const HALF_GAP = 0.15;
/** Nobody fits through a gap with less than this from the middle to the walls (m). */
const PASSABLE = 0.28;
/** From a narrow place on the distance grows slowly, otherwise the way into it would be closed (m per m). */
const WIDEN = 0.2;
/** Distance of the waypoints along a wall (m) */
const SPACING = 1.25;
/** Corners closer to each other are one (m): more would cut off the corners of furniture in narrow places. */
const SAME = 0.15;
/** Corners closer than this to the next one are left out if that changes the way by less than BEND (m). */
const CLOSE = 0.35;
const BEND = 0.09;
/** A waypoint closer to the anchor is left out (m). */
const AT_ANCHOR = 0.25;
/** The route may differ from the exact line by this much (m). */
const TOLERANCE = 0.05;
/** Over lower furniture the device can be held with an outstretched arm (m) ... */
const TALL = 1;
/** ... unless it is as large as this (m²) and not only a narrow board along the wall (m). */
const LARGE_AREA = 1;
const LARGE_DEPTH = 0.6;
/** Grid: wanted step and most steps along the longer side of a room */
const STEP = 0.05;
const MAX_STEPS = 150;

/** A wall as in the floor plan: walls between rooms are drawn along their middle, outer walls along their inner side */
export type RouteWall = { a: Point; b: Point; thickness: number; exterior: boolean };

const round = (v: number): number => Math.round(v * 100) / 100;
const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Twice the signed area: positive = counter-clockwise with the y axis upwards, as the plan is drawn.
 *
 * @param points corners
 * @returns m² times two
 */
export function orientation(points: Point[]): number {
    return points.reduce((sum, [x0, y0], i) => {
        const [x1, y1] = points[(i + 1) % points.length];
        return sum + x0 * y1 - x1 * y0;
    }, 0);
}

/**
 * Does the route have to lead around a piece of furniture?
 *
 * @param piece the furniture
 * @param piece.points its four corners
 * @param piece.height its height (m)
 * @returns false if one can reach over it
 */
export function blocksWay({ points, height }: { points: Point[]; height: number }): boolean {
    if (height >= TALL || points.length < 4) {
        return true;
    }
    const [a, b] = [distance(points[0], points[1]), distance(points[1], points[2])];
    return a * b >= LARGE_AREA && Math.min(a, b) > LARGE_DEPTH;
}

/**
 * Do two lines cross? Touching is no crossing.
 *
 * @param a start of the first line
 * @param b its end
 * @param c start of the second line
 * @param d its end
 * @returns true if they cross
 */
function crosses(a: Point, b: Point, c: Point, d: Point): boolean {
    const side = (p: Point, q: Point, r: Point): number =>
        Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

type Grid = { x0: number; y0: number; step: number; nx: number; ny: number };

/**
 * Distance of every node of the grid to the next wall or furniture.
 *
 * @param grid the grid
 * @param room outline of the room
 * @param furniture outlines of furniture
 * @param walls walls of the floor
 * @returns metres, negative where nobody can stand
 */
function freeDistance(grid: Grid, room: Point[], furniture: Point[][], walls: RouteWall[]): Float64Array {
    const free = new Float64Array(grid.nx * grid.ny).fill(-1);
    // the others belong to other rooms
    const own = walls.filter(
        w => !w.exterior && [w.a, w.b].every(p => insidePolygon(p, room) || nearestOnPolygon(p, room).distance < 0.05),
    );
    for (let i = 0; i < free.length; i++) {
        const p: Point = [grid.x0 + (i % grid.nx) * grid.step, grid.y0 + Math.floor(i / grid.nx) * grid.step];
        if (!insidePolygon(p, room) || furniture.some(f => insidePolygon(p, f))) {
            continue;
        }
        free[i] = Math.min(
            nearestOnPolygon(p, room).distance,
            ...furniture.map(f => nearestOnPolygon(p, f).distance),
            ...own.map(w => nearestOnPolygon(p, [w.a, w.b]).distance - w.thickness / 2),
        );
    }
    return free;
}

/**
 * Nodes of the grid around a node.
 *
 * @param grid the grid
 * @param radius metres
 * @returns function that calls back for every node within the radius
 */
function neighbourhood(grid: Grid, radius: number): (i: number, use: (j: number, distance: number) => void) => void {
    const reach = Math.floor(radius / grid.step);
    const steps: [number, number, number][] = [];
    for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
            const d = Math.hypot(dx, dy) * grid.step;
            if (d < radius) {
                steps.push([dx, dy, d]);
            }
        }
    }
    return (i, use) => {
        const [x, y] = [i % grid.nx, Math.floor(i / grid.nx)];
        for (const [dx, dy, d] of steps) {
            if (x + dx >= 0 && x + dx < grid.nx && y + dy >= 0 && y + dy < grid.ny) {
                use(i + dx + dy * grid.nx, d);
            }
        }
    };
}

/**
 * The narrowest nodes of the ways between wider parts.
 *
 * Nodes are added from the widest to the narrowest; where two parts meet that were separate until then, is a narrow place.
 *
 * @param grid the grid
 * @param free distance to the next wall
 * @returns the nodes
 */
function narrowPlaces(grid: Grid, free: Float64Array): number[] {
    const parent = new Int32Array(free.length).fill(-1);
    const widest = Float64Array.from(free);
    const rootOf = (i: number): number => {
        let root = i;
        while (parent[root] !== root) {
            root = parent[root] = parent[parent[root]];
        }
        return root;
    };
    const result: number[] = [];
    const nodes = [...free.keys()].filter(i => free[i] >= PASSABLE).sort((a, b) => free[b] - free[a]);
    for (const i of nodes) {
        parent[i] = i;
        // the grid has a border of nodes outside the room: every node with free floor has all its neighbours
        for (const j of [i - 1, i + 1, i - grid.nx, i + grid.nx]) {
            if (parent[j] < 0) {
                continue;
            }
            const [a, b] = [rootOf(i), rootOf(j)];
            if (a === b) {
                continue;
            }
            // both parts are wider: more than the roughness of the grid
            if (Math.min(widest[a], widest[b]) > free[i] + grid.step * 0.75) {
                result.push(i);
            }
            const [big, small] = widest[a] >= widest[b] ? [a, b] : [b, a];
            parent[small] = big;
        }
    }
    return result;
}

/**
 * How far every node lies inside the area that is surrounded by the route.
 *
 * @param grid the grid
 * @param free distance to the next wall
 * @returns metres, negative outside
 */
function insideRoute(grid: Grid, free: Float64Array): Float64Array {
    const wide = ROUTE_DISTANCE + HALF_GAP;
    const wantedAt = (half: number): number => Math.min(Math.max(half - HALF_GAP, NEAREST), ROUTE_DISTANCE);
    // half the width of the place a node belongs to: the largest circle between the walls that contains it
    const width = Float64Array.from(free);
    const around = neighbourhood(grid, wide);
    free.forEach((own, i) => {
        const radius = Math.min(own, wide);
        if (radius >= PASSABLE) {
            around(i, (j, d) => {
                if (d < radius && width[j] < radius && free[j] >= 0) {
                    width[j] = radius;
                }
            });
        }
    });
    const wanted = new Float64Array(free.length).fill(ROUTE_DISTANCE);
    free.forEach((own, i) => {
        if (width[i] >= PASSABLE && own >= wantedAt(width[i])) {
            wanted[i] = wantedAt(width[i]);
        }
    });
    for (const i of narrowPlaces(grid, free)) {
        wanted[i] = Math.min(wanted[i], wantedAt(free[i]));
    }
    // from there on it grows slowly: once over the grid in both directions
    const [side, diagonal] = [grid.step * WIDEN, grid.step * WIDEN * Math.SQRT2];
    const { nx } = grid;
    const ease = (i: number, back: number): void => {
        for (const [j, more] of [
            [i - back, side],
            [i - back * nx, side],
            [i - back * nx - 1, diagonal],
            [i - back * nx + 1, diagonal],
        ]) {
            if (j >= 0 && j < wanted.length) {
                wanted[i] = Math.min(wanted[i], wanted[j] + more);
            }
        }
    };
    for (let i = 0; i < wanted.length; i++) {
        ease(i, 1);
    }
    for (let i = wanted.length - 1; i >= 0; i--) {
        ease(i, -1);
    }
    const inside = free.map((own, i) => own - wanted[i]);
    // so close to a wall there has to be a place to stand next to it, otherwise it is a gap nobody fits into
    const beside = neighbourhood(grid, PASSABLE);
    free.forEach((own, i) => {
        if (own < PASSABLE && inside[i] >= 0) {
            let best = -grid.step;
            beside(i, (j, d) => {
                if (free[j] >= PASSABLE) {
                    best = Math.max(best, inside[j] - d);
                }
            });
            inside[i] = Math.min(inside[i], best);
        }
    });
    return inside;
}

/**
 * Only the largest connected part stays.
 *
 * @param grid the grid
 * @param inside values, positive inside; changed by this function
 */
function largestPart(grid: Grid, inside: Float64Array): void {
    const part = new Int32Array(inside.length);
    let best = { id: 0, size: 0 };
    let id = 0;
    for (let start = 0; start < inside.length; start++) {
        if (inside[start] < 0 || part[start]) {
            continue;
        }
        part[start] = ++id;
        const queue = [start];
        for (let n = 0; n < queue.length; n++) {
            const i = queue[n];
            const x = i % grid.nx;
            for (const j of [x > 0 ? i - 1 : -1, x < grid.nx - 1 ? i + 1 : -1, i - grid.nx, i + grid.nx]) {
                if (j >= 0 && j < inside.length && inside[j] >= 0 && !part[j]) {
                    part[j] = id;
                    queue.push(j);
                }
            }
        }
        if (queue.length > best.size) {
            best = { id, size: queue.length };
        }
    }
    inside.forEach((v, i) => {
        if (v >= 0 && part[i] !== best.id) {
            inside[i] = -grid.step;
        }
    });
}

/**
 * The outer border of the area.
 *
 * @param grid the grid
 * @param inside values, positive inside
 * @returns closed line, clockwise; empty without an area
 */
function border(grid: Grid, inside: Float64Array): Point[] {
    // every line between two neighbouring nodes that the border crosses: its place and the line it goes to next
    const places = new Map<string, Point>();
    const next = new Map<string, string>();
    const cut = (i: number, j: number): string => {
        const [a, b] = i < j ? [i, j] : [j, i];
        const key = `${a}-${b}`;
        if (!places.has(key)) {
            const k = inside[a] / (inside[a] - inside[b]);
            const at = (n: number): Point => [n % grid.nx, Math.floor(n / grid.nx)];
            const [p, q] = [at(a), at(b)];
            places.set(key, [
                grid.x0 + (p[0] + (q[0] - p[0]) * k) * grid.step,
                grid.y0 + (p[1] + (q[1] - p[1]) * k) * grid.step,
            ]);
        }
        return key;
    };
    for (let y = 0; y < grid.ny - 1; y++) {
        for (let x = 0; x < grid.nx - 1; x++) {
            const i = x + y * grid.nx;
            // counter-clockwise around the cell
            const cell = [i, i + 1, i + 1 + grid.nx, i + grid.nx];
            const isIn = cell.map(n => inside[n] >= 0);
            for (let k = 0; k < 4; k++) {
                // every run of corners inside is cut off from the others: the area lies to the right of the border
                if (!isIn[k] || isIn[(k + 3) % 4]) {
                    continue;
                }
                let end = k;
                while (isIn[(end + 1) % 4]) {
                    end++;
                }
                next.set(cut(cell[(k + 3) % 4], cell[k]), cut(cell[end % 4], cell[(end + 1) % 4]));
            }
        }
    }
    let best: Point[] = [];
    while (next.size) {
        const line: Point[] = [];
        let key: string | undefined = next.keys().next().value;
        while (key !== undefined && next.has(key)) {
            line.push(places.get(key) as Point);
            const following: string | undefined = next.get(key);
            next.delete(key);
            key = following;
        }
        if (Math.abs(orientation(line)) > Math.abs(orientation(best))) {
            best = line;
        }
    }
    return orientation(best) > 0 ? best.reverse() : best;
}

/**
 * Leave out corners of an open line that hardly change it (Douglas-Peucker).
 *
 * @param line the line
 * @returns its remaining corners, first and last one included
 */
function simplify(line: Point[]): Point[] {
    const [a, b] = [line[0], line[line.length - 1]];
    let far = { i: 0, d: 0 };
    for (let i = 1; i < line.length - 1; i++) {
        const d = nearestOnPolygon(line[i], [a, b]).distance;
        if (d > far.d) {
            far = { i, d };
        }
    }
    return far.d > TOLERANCE
        ? [...simplify(line.slice(0, far.i + 1)).slice(0, -1), ...simplify(line.slice(far.i))]
        : [a, b];
}

/**
 * Corners of the closed line.
 *
 * @param line border of the area
 * @returns its corners without those close to each other
 */
function cornersOf(line: Point[]): Point[] {
    // starting at real corners: the outermost ones
    const outermost = (from: (p: Point) => number): number =>
        line.reduce((best, p, i) => (from(p) > from(line[best]) ? i : best), 0);
    const first = outermost(p => p[0] + p[1] * 0.37);
    const turned = [...line.slice(first), ...line.slice(0, first)];
    const second = turned.reduce(
        (best, p, i) => (distance(p, turned[0]) > distance(turned[best], turned[0]) ? i : best),
        0,
    );
    const corners = [
        ...simplify(turned.slice(0, second + 1)).slice(0, -1),
        ...simplify([...turned.slice(second), turned[0]]).slice(0, -1),
    ];
    const result: Point[] = [];
    for (const p of corners) {
        if (!result.length || distance(result[result.length - 1], p) >= SAME) {
            result.push(p);
        }
    }
    while (result.length > 1 && distance(result[0], result[result.length - 1]) < SAME) {
        result.pop();
    }
    while (result.length > ROUTE_MIN + 1) {
        let least = { i: -1, bend: BEND };
        result.forEach((p, i) => {
            const [before, after] = [result[(i || result.length) - 1], result[(i + 1) % result.length]];
            if (Math.min(distance(p, before), distance(p, after)) < CLOSE) {
                const bend = nearestOnPolygon(p, [before, after]).distance;
                least = bend < least.bend ? { i, bend } : least;
            }
        });
        if (least.i < 0) {
            break;
        }
        result.splice(least.i, 1);
    }
    return result;
}

const subdivide = (corners: Point[], spacing: number): Point[] =>
    corners.flatMap((a, i) => {
        const b = corners[(i + 1) % corners.length];
        const parts = Math.max(Math.ceil(distance(a, b) / spacing), 1);
        return Array.from({ length: parts }, (_, k): Point => [
            round(a[0] + ((b[0] - a[0]) * k) / parts),
            round(a[1] + ((b[1] - a[1]) * k) / parts),
        ]);
    });

/**
 * Cut the closed route open where the way from and to the anchor is short and crosses neither the route nor a wall.
 *
 * @param points closed route
 * @param anchor place the route starts and ends at
 * @param room outline of the room
 * @returns the route, first the waypoint after the anchor
 */
function openAt(points: Point[], anchor: Point, room: Point[]): Point[] {
    const count = points.length;
    const at = (i: number): Point => points[i % count];
    const crossings = (to: Point, cutAt: number): number =>
        points.filter((p, i) => i !== cutAt && crosses(anchor, to, p, at(i + 1))).length +
        room.filter((p, i) => crosses(anchor, to, p, room[(i + 1) % room.length])).length;
    let best = { start: 0, cost: Infinity };
    for (let i = 0; i < count; i++) {
        const [end, start] = [at(i), at(i + 1)];
        const cost =
            (crossings(start, i) + crossings(end, i)) * 1000 +
            // equally long: start with the closer one
            distance(anchor, start) * 1.01 +
            distance(anchor, end);
        if (cost < best.cost) {
            best = { start: (i + 1) % count, cost };
        }
    }
    const route = [...points.slice(best.start), ...points.slice(0, best.start)];
    // the anchor itself is no waypoint
    if (route.length > ROUTE_MIN && distance(route[0], anchor) < AT_ANCHOR) {
        route.shift();
    }
    if (route.length > ROUTE_MIN && distance(route[route.length - 1], anchor) < AT_ANCHOR) {
        route.pop();
    }
    return route;
}

/**
 * Waypoints along the walls, starting next to the anchor and clockwise on the plan.
 *
 * @param room corners of the room
 * @param anchor place the route starts and ends at, not part of the result
 * @param furniture outlines of furniture, the route leads around it
 * @param walls walls of the floor, for their thickness
 * @returns the waypoints, empty if the room gives none
 */
export function suggestRoute(
    room: Point[],
    anchor: Point,
    furniture: Point[][] = [],
    walls: RouteWall[] = [],
): Point[] {
    if (room.length < 3) {
        return [];
    }
    const [xs, ys] = [room.map(p => p[0]), room.map(p => p[1])];
    const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
    const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
    const step = Math.max(STEP, Math.max(w, h) / MAX_STEPS);
    const grid: Grid = {
        x0: x0 - step,
        y0: y0 - step,
        step,
        nx: Math.ceil(w / step) + 3,
        ny: Math.ceil(h / step) + 3,
    };
    const inside = insideRoute(grid, freeDistance(grid, room, furniture, walls));
    largestPart(grid, inside);
    const line = border(grid, inside);
    if (line.length < 3) {
        return [];
    }
    const corners = cornersOf(line);
    let points = subdivide(corners, SPACING);
    for (let spacing = SPACING * 1.5; points.length > ROUTE_MAX && spacing < 100; spacing *= 1.5) {
        points = subdivide(corners, spacing);
    }
    points = points.slice(0, ROUTE_MAX);
    return points.length < ROUTE_MIN + 1 ? [] : openAt(points, anchor, room);
}
