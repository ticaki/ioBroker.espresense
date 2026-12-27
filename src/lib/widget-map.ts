/**
 * What the widget for vis shows: the plan with its floors and the devices, without receivers.
 *
 * The plan is prepared here, so that the widget only has to draw. Pure logic without adapter dependencies so it can be
 * unit tested.
 */

import { iconSvg, type DeviceLook } from './device-looks';
import { middleOfOpening, middleOfWall, roomCentre, type House, type Point } from './house-plan';

/** Background picture, see src-admin/src/sketch.ts */
export type WidgetSketch = {
    /** file of the instance */
    file: string;
    /** centre (m) */
    x: number;
    y: number;
    /** metres */
    width: number;
    /** degrees, clockwise */
    rotation: number;
    opacity: number;
    /** height / width */
    aspect: number;
};

/** The plan in the coordinates of the nodes: metres, y upwards. Everything without a floor belongs to the base floor. */
export type WidgetPlan = {
    /** from the bottom to the top, empty if there is nothing to choose */
    floors: { id: string; name: string }[];
    base?: string;
    rooms: { name: string; points: Point[]; label: Point; area: number; floor?: string }[];
    /** middle lines, as they are drawn */
    walls: { a: Point; b: Point; thickness: number; exterior: boolean; floor?: string }[];
    openings: { a: Point; b: Point; kind: 'door' | 'window'; floor?: string }[];
    furniture: { points: Point[]; floor?: string }[];
    sketch?: WidgetSketch;
};

/** A device as it looks */
export type WidgetLook = { id: string; name: string; color: string; icon: string };

/** Where a device is; without x and y nothing is known of its place */
export type WidgetDevice = { id: string; x?: number; y?: number; floor?: string; room?: string };

export type WidgetAnswer = {
    /** plan and looks are only sent if the widget has another revision */
    rev: string;
    plan?: WidgetPlan;
    looks?: WidgetLook[];
    devices: WidgetDevice[];
};

const cm = (v: number): number => Math.round(v * 100) / 100;
const point = ([x, y]: Point): Point => [cm(x), cm(y)];

/**
 * Read the stored placement of the background picture.
 *
 * @param raw parsed JSON of floorplan/sketch.json
 * @returns undefined if it is unusable
 */
export function parseSketch(raw: unknown): WidgetSketch | undefined {
    const v = (raw ?? {}) as Record<string, unknown>;
    const { file, x, y, width, rotation, opacity, aspect } = v;
    const numbers = [x, y, width, rotation, opacity, aspect];
    if (
        typeof file !== 'string' ||
        !/^floorplan\/[\w.-]+$/.test(file) ||
        !numbers.every(n => typeof n === 'number' && Number.isFinite(n)) ||
        !((width as number) > 0) ||
        !((aspect as number) > 0)
    ) {
        return undefined;
    }
    return { file, x, y, width, rotation, opacity, aspect } as WidgetSketch;
}

/**
 * The plan as the widget draws it.
 *
 * @param house plan in the coordinates of the nodes
 * @param sketch background picture
 * @returns rooms, walls, doors and windows of all floors
 */
export function widgetPlan(house: House | undefined, sketch?: WidgetSketch): WidgetPlan {
    const plan: WidgetPlan = { floors: [], rooms: [], walls: [], openings: [], furniture: [] };
    if (sketch) {
        plan.sketch = sketch;
    }
    if (!house) {
        return plan;
    }
    const several = (house.floors?.length ?? 0) > 1;
    if (several) {
        plan.floors = house.floors!.map(({ id, name }) => ({ id, name }));
        plan.base = house.base;
    }
    // a plan with one floor is shown as a whole
    const floorOf = (o: { floor?: string }): { floor?: string } => (several && o.floor ? { floor: o.floor } : {});
    const same = (a: { floor?: string }, b: { floor?: string }): boolean => !several || a.floor === b.floor;
    for (const r of house.rooms) {
        plan.rooms.push({
            name: r.name,
            points: r.points.map(point),
            label: point(roomCentre(r.points)),
            area: cm(r.area),
            ...floorOf(r),
        });
    }
    for (const w of house.walls) {
        const outlines = house.rooms.filter(r => same(r, w)).map(r => r.points);
        const [a, b] = middleOfWall(w, outlines);
        plan.walls.push({ a: point(a), b: point(b), thickness: w.thickness, exterior: w.exterior, ...floorOf(w) });
    }
    for (const o of house.openings) {
        const outlines = house.rooms.filter(r => same(r, o)).map(r => r.points);
        const [a, b] = middleOfOpening(
            o,
            house.walls.filter(w => same(w, o)),
            outlines,
        );
        plan.openings.push({ a: point(a), b: point(b), kind: o.kind, ...floorOf(o) });
    }
    for (const f of house.furniture ?? []) {
        plan.furniture.push({ points: f.points.map(point), ...floorOf(f) });
    }
    return plan;
}

/** Keeps the prepared plan until something changes, and tells by a revision whether the widget has it already. */
export class WidgetMap {
    private house: House | undefined;
    private sketch = '';
    private plan: WidgetPlan = widgetPlan(undefined);
    private looks = '';
    private count = 0;

    /** @param run differs between two runs of the adapter, so that a widget never keeps a plan of the last run */
    constructor(private readonly run: string) {}

    /**
     * Answer for a widget.
     *
     * @param asked revision the widget has
     * @param house plan in the coordinates of the nodes; a changed plan is another object
     * @param sketch background picture
     * @param looks icon and colour of the devices that are shown
     * @param names their names
     * @param devices where they are
     * @returns the places, plan and looks only if the widget does not have them
     */
    answer(
        asked: unknown,
        house: House | undefined,
        sketch: WidgetSketch | undefined,
        looks: readonly DeviceLook[],
        names: (device: string) => string,
        devices: WidgetDevice[],
    ): WidgetAnswer {
        const sketchText = JSON.stringify(sketch ?? null);
        if (house !== this.house || sketchText !== this.sketch) {
            this.house = house;
            this.sketch = sketchText;
            this.plan = widgetPlan(house, sketch);
            this.count++;
        }
        const shown = looks.map(l => ({ id: l.device, name: names(l.device), color: l.color, icon: l.icon }));
        const looksText = JSON.stringify(shown);
        if (looksText !== this.looks) {
            this.looks = looksText;
            this.count++;
        }
        const rev = `${this.run}-${this.count}`;
        return {
            rev,
            ...(asked === rev
                ? {}
                : { plan: this.plan, looks: shown.map(l => ({ ...l, icon: iconSvg(l.icon, l.color) })) }),
            devices,
        };
    }
}
