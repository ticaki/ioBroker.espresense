/**
 * When learned points are one mark on the plan: used by the plan, the dialog of a point and the adapter when moving.
 */

/** Points this close (m) on the same floor and in the same room are one mark */
export const SAME_MARK_M = 0.05;

type MarkPlace = { x: number; y: number; floor?: string; room?: string };

/**
 * @param a a point
 * @param b another point
 * @returns true if they are recorded at the same place
 */
export const sameMark = (a: MarkPlace, b: MarkPlace): boolean =>
    a.floor === b.floor && a.room === b.room && Math.hypot(a.x - b.x, a.y - b.y) <= SAME_MARK_M + 1e-9;

/**
 * @param points all points
 * @returns the marks: a point belongs to a mark if it is close to one of its members
 */
export function groupMarks<T extends MarkPlace>(points: T[]): T[][] {
    let groups: T[][] = [];
    for (const point of points) {
        const near = groups.filter(g => g.some(o => sameMark(o, point)));
        groups = [...groups.filter(g => !near.includes(g)), [...near.flat(), point]];
    }
    return groups;
}
