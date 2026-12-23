/**
 * Proposal for the route of a guided walk: along the walls of a room, seen on the plan clockwise.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import { insidePolygon, nearestOnPolygon, type Point } from './house-plan';

/** Waypoints of a route, without its anchor */
export const ROUTE_MIN = 2;
export const ROUTE_MAX = 60;
/** Distance from the walls: wanted one and smaller ones for narrow rooms (m) */
const OFFSETS = [0.5, 0.3, 0.15];
/** Closer than this share of the offset to any wall is no place for a waypoint. */
const NEAREST = 0.6;
/** Distance of the waypoints along a wall (m) */
const SPACING = 1.25;
/** Waypoints closer to each other are one (m). */
const SAME = 0.35;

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
 * The outline moved inwards.
 *
 * @param corners clockwise, without edges of length zero
 * @param offset distance (m)
 * @returns one corner for every corner of the room
 */
function inset(corners: Point[], offset: number): Point[] {
    const edges = corners.map((a, i) => {
        const b = corners[(i + 1) % corners.length];
        const length = distance(a, b);
        const dir: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        // clockwise: the inside lies to the right
        return { dir, normal: [dir[1], -dir[0]] as Point };
    });
    return corners.map((corner, i) => {
        const before = edges[(i + edges.length - 1) % edges.length];
        const after = edges[i];
        const cos = before.normal[0] * after.normal[0] + before.normal[1] * after.normal[1];
        // where the two moved walls meet; in a very sharp corner this would be far away
        const k = offset / Math.max(1 + cos, 0.4);
        return [
            corner[0] + (before.normal[0] + after.normal[0]) * k,
            corner[1] + (before.normal[1] + after.normal[1]) * k,
        ];
    });
}

function along(corners: Point[], offset: number, spacing: number, obstacles: Point[][], room: Point[]): Point[] {
    const usable = (p: Point): boolean =>
        insidePolygon(p, room) &&
        nearestOnPolygon(p, room).distance >= offset * NEAREST &&
        !obstacles.some(o => insidePolygon(p, o));
    const moved = inset(corners, offset);
    const found: { p: Point; corner: boolean }[] = [];
    moved.forEach((a, i) => {
        const b = moved[(i + 1) % moved.length];
        const parts = Math.max(Math.ceil(distance(a, b) / spacing), 1);
        for (let k = 0; k < parts; k++) {
            const p: Point = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts];
            if (usable(p)) {
                found.push({ p, corner: k === 0 });
            }
        }
    });
    // close together: the corner stays
    const result: typeof found = [];
    for (const next of found) {
        const last = result[result.length - 1];
        if (!last || distance(last.p, next.p) >= SAME) {
            result.push(next);
        } else if (next.corner && !last.corner) {
            result[result.length - 1] = next;
        }
    }
    if (result.length > 1 && distance(result[0].p, result[result.length - 1].p) < SAME) {
        result.pop();
    }
    return result.map(r => [round(r.p[0]), round(r.p[1])]);
}

/**
 * Waypoints along the walls, starting next to the anchor and clockwise on the plan.
 *
 * @param room corners of the room
 * @param anchor place the route starts and ends at, not part of the result
 * @param obstacles outlines of tall furniture
 * @returns the waypoints, empty if the room gives none
 */
export function suggestRoute(room: Point[], anchor: Point, obstacles: Point[][] = []): Point[] {
    let corners = room.filter((p, i) => distance(p, room[(i + 1) % room.length]) > 0.01);
    if (corners.length < 3) {
        return [];
    }
    if (orientation(corners) > 0) {
        corners = [...corners].reverse();
    }
    for (const offset of OFFSETS) {
        let spacing = SPACING;
        let points = along(corners, offset, spacing, obstacles, room);
        while (points.length > ROUTE_MAX && spacing < 100) {
            spacing *= 1.5;
            points = along(corners, offset, spacing, obstacles, room);
        }
        points = points.slice(0, ROUTE_MAX);
        if (points.length < ROUTE_MIN + 1) {
            continue;
        }
        const start = points.reduce(
            (best, p, i) => (distance(p, anchor) < distance(points[best], anchor) ? i : best),
            0,
        );
        const route = [...points.slice(start), ...points.slice(0, start)];
        // the anchor itself is no waypoint
        return distance(route[0], anchor) < SAME ? route.slice(1) : route;
    }
    return [];
}
