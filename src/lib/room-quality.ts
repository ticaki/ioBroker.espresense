/**
 * How well each room is found again when what was recorded there is left out once, see Learning. Pure logic without
 * adapter dependencies.
 */

import type { LearnedPoint } from './fingerprint';

/** Places of a walk this close in time to the checked one are left out as well: they are nearly the same */
export const NEIGHBOUR_MS = 30_000;
/** Places of walks that are checked at most, of more only every n-th one */
export const CHECK_WALK_PLACES = 300;
/** Recorded this close to each other (m) is the same place: another device there, or the device lying there in a walk */
export const SAME_PLACE_M = 0.5;
/** Fewer checks say next to nothing: 4 of 4 only means "more than about half" */
export const MIN_CHECKS = 10;

export type RoomQuality = {
    /** share of the checks that found the room, 0..1 */
    share: number;
    /** number of checks */
    n: number;
    /** room that the others were taken for most often */
    confused?: string;
    /** too few checks to say anything */
    few?: boolean;
};

/** One left out point or place: its room and the room it was found in */
export type RoomCheck = { room: string; found: string };

/**
 * @param place a place of a walk
 * @param whole leave out the whole walk: possible if the room has another one
 * @returns true for the places to leave out while this one is searched
 */
export function neighboursOf(place: LearnedPoint, whole = false): (other: LearnedPoint) => boolean {
    return other => other.walk === place.walk && (whole || Math.abs((other.at ?? 0) - (place.at ?? 0)) < NEIGHBOUR_MS);
}

/**
 * @param point a learned point
 * @returns true for what has to be left out while this point is searched: itself and everything recorded at the same
 * place, else the point of another device there would find it
 */
export function samePlaceAs(point: LearnedPoint): (other: LearnedPoint) => boolean {
    return other =>
        other.id === point.id ||
        (!other.vague &&
            other.floor === point.floor &&
            Math.hypot(other.x - point.x, other.y - point.y) <= SAME_PLACE_M);
}

/**
 * @param checks results of all checks
 * @returns quality per room, only of rooms that were checked
 */
export function roomQuality(checks: RoomCheck[]): Map<string, RoomQuality> {
    const rooms = new Map<string, { right: number; n: number; wrong: Map<string, number> }>();
    for (const { room, found } of checks) {
        const entry = rooms.get(room) ?? { right: 0, n: 0, wrong: new Map<string, number>() };
        rooms.set(room, entry);
        entry.n++;
        if (found === room) {
            entry.right++;
        } else {
            entry.wrong.set(found, (entry.wrong.get(found) ?? 0) + 1);
        }
    }
    return new Map(
        [...rooms].map(([room, { right, n, wrong }]): [string, RoomQuality] => {
            const [confused] = [...wrong].sort((a, b) => b[1] - a[1]);
            return [
                room,
                {
                    share: right / n,
                    n,
                    ...(confused ? { confused: confused[0] } : {}),
                    ...(n < MIN_CHECKS ? { few: true } : {}),
                },
            ];
        }),
    );
}
