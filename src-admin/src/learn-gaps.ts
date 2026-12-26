/** Rooms where recordings are missing, for the text below the plan */

type InRoom = { room: string };

/** as many checks as a rating needs, MIN_CHECKS in room-quality.ts: every point is one */
const ENOUGH = 10;

/**
 * @param status state of learning
 * @param status.rooms all rooms that were set up
 * @param status.points learned points of all devices
 * @param status.walks recorded walks of all devices
 * @param rating what is known about how well a room is recognised, undefined: nothing
 * @returns none: rooms without any recording; thin: a few points only and no walk, too little to tell anything
 */
export function learnGaps(
    status: { rooms: { id: string }[]; points: InRoom[]; walks: InRoom[] },
    rating: (room: string) => { few?: boolean } | undefined,
): { none: string[]; thin: string[] } {
    const { points, walks } = status;
    if (!points.length) {
        // rooms without a walk are shown in the setup
        return { none: [], thin: [] };
    }
    const none: string[] = [];
    const thin: string[] = [];
    for (const { id } of status.rooms) {
        const rated = rating(id);
        const n = points.filter(p => p.room === id).length;
        if (!rated && !n) {
            none.push(id);
        } else if (n && (rated ? rated.few : n < ENOUGH) && !walks.some(w => w.room === id)) {
            thin.push(id);
        }
    }
    return { none, thin };
}
