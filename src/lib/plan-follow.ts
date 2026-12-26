/**
 * The plan was corrected: receivers and learned points hang where they hung before, so they follow the walls next to
 * them. Walls are compared by their place, not by ids: rooms may get other ids, walls may be added, split or removed.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import type { House, HouseFloor, Point } from './house-plan';

/** A wall moved further than this is another wall (m). */
const MAX_SHIFT = 1.5;
/** Walls that run this much in another direction are other walls (radians, about 10°). */
const MAX_ANGLE = 0.18;
/** Walls further away have no say (m). */
const REACH = 5;
/** Below this, the distance to a wall does not count any more (m). */
const EPSILON = 0.05;
/** A shift below this is no change (m). */
const NO_CHANGE = 0.005;

/** Side of a room: a line with the direction towards the inside of its room. */
type Side = {
    a: Point;
    b: Point;
    /** unit vector along the side */
    dir: Point;
    /** unit vector towards the inside of the room */
    inward: Point;
};

/** Side of the plan before with the sides of the corrected plan that may be the same wall */
type Match = { side: Side; targets: Side[] };

export type PlanFollow = {
    /** moved at least one wall */
    moved: boolean;
    /**
     * Where something that hung at p hangs in the corrected plan.
     *
     * @param p position before
     * @param floor its floor before, the base floor without
     * @returns the position and the floor in the corrected plan
     */
    follow(p: Point, floor: string | undefined): { point: Point; floor: string | undefined };
};

const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1];

function sidesOf(house: House, floor: string | undefined): Side[] {
    const sides: Side[] = [];
    for (const room of house.rooms) {
        if ((room.floor ?? house.base) !== floor || room.points.length < 3) {
            continue;
        }
        // counter-clockwise: the inside lies to the left
        let twice = 0;
        room.points.forEach(([x0, y0], i) => {
            const [x1, y1] = room.points[(i + 1) % room.points.length];
            twice += x0 * y1 - x1 * y0;
        });
        const left = twice > 0 ? 1 : -1;
        room.points.forEach((a, i) => {
            const b = room.points[(i + 1) % room.points.length];
            const [dx, dy] = sub(b, a);
            const length = Math.hypot(dx, dy);
            if (length > 0.05) {
                const dir: Point = [dx / length, dy / length];
                sides.push({ a, b, dir, inward: [-dir[1] * left, dir[0] * left] });
            }
        });
    }
    return sides;
}

/**
 * Sides of the corrected plan that may be the same wall: same direction, same inside, overlapping, near.
 *
 * @param side side before
 * @param after sides of the corrected plan on the same floor
 * @returns the candidates; empty if the wall is gone
 */
function candidates(side: Side, after: Side[]): Side[] {
    const length = Math.hypot(...sub(side.b, side.a));
    return after.filter(target => {
        if (dot(side.inward, target.inward) < Math.cos(MAX_ANGLE)) {
            return false;
        }
        const ta = dot(sub(target.a, side.a), side.dir);
        const tb = dot(sub(target.b, side.a), side.dir);
        const overlap = Math.min(Math.max(ta, tb), length) - Math.max(Math.min(ta, tb), 0);
        return (
            overlap > 0.05 && [side.a, side.b].some(p => Math.abs(dot(sub(p, target.a), target.inward)) <= MAX_SHIFT)
        );
    });
}

/**
 * The same wall at one place of a side: a wall can be corrected in parts, e.g. for a niche.
 *
 * @param foot place on the side before
 * @param match the side and its candidates
 * @returns signed shift along the inward normal of the corrected wall; undefined if the wall is gone there
 */
function shiftAt(foot: Point, match: Match): { shift: number; normal: Point } | undefined {
    let best: { shift: number; normal: Point } | undefined;
    for (const target of match.targets) {
        const length = Math.hypot(...sub(target.b, target.a));
        const t = dot(sub(foot, target.a), target.dir);
        if (t < -0.05 || t > length + 0.05) {
            continue;
        }
        const shift = -dot(sub(foot, target.a), target.inward);
        if (Math.abs(shift) <= MAX_SHIFT && (!best || Math.abs(shift) < Math.abs(best.shift))) {
            best = { shift, normal: target.inward };
        }
    }
    return best;
}

function distanceToSide(p: Point, side: Side): { distance: number; foot: Point } {
    const length = Math.hypot(...sub(side.b, side.a));
    const t = Math.min(Math.max(dot(sub(p, side.a), side.dir), 0), length);
    const foot: Point = [side.a[0] + side.dir[0] * t, side.a[1] + side.dir[1] * t];
    return { distance: Math.hypot(...sub(p, foot)), foot };
}

/**
 * Floor of the corrected plan: the same id, else the same name, else the same height.
 *
 * @param floor floor before
 * @param before plan before
 * @param after corrected plan
 * @returns its id in the corrected plan
 */
function sameFloor(floor: string | undefined, before: House, after: House): string | undefined {
    const old = before.floors?.find(f => f.id === floor);
    const floors: HouseFloor[] = after.floors ?? [];
    if (!old || floors.some(f => f.id === floor)) {
        return floors.some(f => f.id === floor) ? floor : after.base;
    }
    const named = floors.filter(f => f.name === old.name);
    if (named.length === 1) {
        return named[0].id;
    }
    const level = floors.filter(f => Math.abs(f.elevation - old.elevation) < 0.3);
    return level.length === 1 ? level[0].id : floor;
}

/**
 * Compare two versions of the plan.
 *
 * @param before plan before the correction, placed
 * @param after corrected plan, placed in the same coordinates
 * @returns how something that hung in the plan before moves
 */
export function planFollow(before: House, after: House): PlanFollow {
    const matches = new Map<string | undefined, Match[]>();
    let moved = false;
    const floors = before.floors?.length ? before.floors.map(f => f.id) : [before.base];
    for (const floor of floors) {
        const target = sidesOf(after, sameFloor(floor, before, after));
        const found: Match[] = [];
        for (const side of sidesOf(before, floor)) {
            const match = { side, targets: candidates(side, target) };
            if (match.targets.length) {
                found.push(match);
                // corners and the middle are enough to see a change
                const middle: Point = [(side.a[0] + side.b[0]) / 2, (side.a[1] + side.b[1]) / 2];
                moved ||= [side.a, middle, side.b].some(p => Math.abs(shiftAt(p, match)?.shift ?? 0) > NO_CHANGE);
            }
        }
        matches.set(floor, found);
    }
    // the plan was turned or its floors changed: nothing can be followed
    moved ||= floors.some(f => sameFloor(f, before, after) !== f);

    return {
        moved,
        follow: (p, floor) => {
            const on = floor ?? before.base;
            const next = sameFloor(on, before, after);
            const found = matches.get(on) ?? [];
            // shift v with the least squared error to the shifts of the walls, each only along its normal; the near ones
            // count most, a direction without a near wall is decided by the walls further away
            let [sxx, sxy, syy, bx, by, weights] = [0, 0, 0, 0, 0, 0];
            for (const m of found) {
                const { distance, foot } = distanceToSide(p, m.side);
                const there = distance <= REACH ? shiftAt(foot, m) : undefined;
                if (!there) {
                    continue;
                }
                const w = 1 / (distance * distance + EPSILON * EPSILON);
                const [nx, ny] = there.normal;
                const { shift } = there;
                sxx += w * nx * nx;
                sxy += w * nx * ny;
                syy += w * ny * ny;
                bx += w * shift * nx;
                by += w * shift * ny;
                weights += w;
            }
            if (!weights) {
                return { point: p, floor: next };
            }
            // without walls in one direction it stays where it is in this direction
            const lambda = 1e-4;
            const [a, b, d] = [sxx + lambda, sxy, syy + lambda];
            const det = a * d - b * b;
            const vx = (d * bx - b * by) / det;
            const vy = (a * by - b * bx) / det;
            const round = (v: number): number => Math.round(v * 1000) / 1000;
            return { point: [round(p[0] + vx), round(p[1] + vy)], floor: next };
        },
    };
}
