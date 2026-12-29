/**
 * Floor plan of the adapter home3d (3D Home): read, check and place it in the coordinates of the nodes.
 *
 * The file format is internal to home3d and may change, therefore everything is checked and nothing is taken over
 * partly. Pure logic without adapter dependencies so it can be unit tested.
 */

export type Point = [number, number];

export type HouseRoom = {
    id: string;
    name: string;
    points: Point[];
    /** m² */
    area: number;
    /** room of ioBroker (enum.rooms.*), if one is linked in home3d */
    enumId?: string;
    floor?: string;
};

export type HouseWall = {
    a: Point;
    b: Point;
    /** metres */
    thickness: number;
    /** nobody lives on the other side */
    exterior: boolean;
    floor?: string;
};

export type HouseOpening = { a: Point; b: Point; kind: 'door' | 'window'; floor?: string };

export type HouseObstacle = {
    id: string;
    type: string;
    name: string;
    /** corners */
    points: Point[];
    /** metres */
    height: number;
    floor?: string;
};

export type HouseFloor = {
    id: string;
    name: string;
    /** height of its ground above the zero level of home3d (m) */
    elevation: number;
    /** height of its rooms (m) */
    height: number;
};

/**
 * The plan with all floors. Metres, y upwards like the positions of the nodes. Everything knows its floor, x and y are
 * the same on all floors.
 */
export type House = {
    rooms: HouseRoom[];
    walls: HouseWall[];
    openings: HouseOpening[];
    obstacles: HouseObstacle[];
    /** all furniture, only for drawing; missing in plans stored by a version that did not read it */
    furniture?: HouseObstacle[];
    /** floors with rooms from the bottom to the top; missing in plans stored by a version that only knew one */
    floors?: HouseFloor[];
    /** floor the place of the plan refers to; everything without a floor of its own belongs to it */
    base?: string;
    /** lower left corner of this floor in the coordinates of home3d (y upwards), only as long as the plan is not placed */
    corner?: Point;
};

/** Where the plan lies: lower left corner in metres and rotation in quarter turns to the left. */
export type HousePlacement = { x: number; y: number; turns: number };

/** A plan that can be chosen; floor = the one that is proposed as base */
export type HouseChoice = { plan: string; floor: string; name: string; floors: { id: string; name: string }[] };

const MAX_ROOMS = 100;
const MAX_FLOORS = 50;
const MAX_POINTS = 200;
const MAX_ITEMS = 2000;
const MAX_SIZE = 500;
/** Corners closer than this are the same one (m). */
const SAME = 0.02;
/** Thickness if the plan does not say it (m). */
const DEFAULT_EXTERIOR = 0.24;
const DEFAULT_INTERIOR = 0.12;
const DEFAULT_HEIGHT = 2.5;
/** A thicker free wall is no wall: neighbouring houses and garages are drawn like this (m). */
const MAX_THICKNESS = 2;
/** Lower furniture does not stand between a receiver at the wall and a device (m). */
const OBSTACLE_HEIGHT = 1.2;
const OBSTACLE_AREA = 0.2;
/** Things that are drawn, but are no obstacle */
const NO_OBSTACLE =
    /lamp|light|rug|stairwell|parking|awning|camera|wifi|switch|socket|curtain|window|door|plant|frame/i;

/** Smaller things do not help to find the way (m²). */
const FURNITURE_AREA = 0.1;
/** Things that are drawn in home3d, but are no furniture: lights, things at the wall, ground, plants */
const NO_FURNITURE =
    /lamp|light|(^|_)(led|rug|carpet|door|window|switch|socket)(_|$)|wall_panel|ac_unit|parking|awning|camera|wifi|curtain|plant|picture|photo/i;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

class PlanError extends Error {}

function fail(text: string): never {
    throw new PlanError(text);
}

function record(v: unknown, what: string): Json {
    return isRecord(v) ? v : fail(`${what} is missing`);
}

function list(v: unknown, what: string, max: number, optional = false): unknown[] {
    if (optional && (v === undefined || v === null)) {
        return [];
    }
    if (!Array.isArray(v) || v.length > max) {
        return fail(`${what} is no list or too long`);
    }
    return v;
}

function num(v: unknown, what: string, min = -MAX_SIZE, max = MAX_SIZE): number {
    return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fail(`${what} is no valid number`);
}

function str(v: unknown, what: string): string {
    return typeof v === 'string' && v ? v.slice(0, 100) : fail(`${what} is missing`);
}

/**
 * z grows downwards in home3d, y upwards here
 *
 * @param v the point as it is in the file
 * @param what name of the value for the error message
 */
function point(v: unknown, what: string): Point {
    const p = list(v, what, 2);
    return [num(p[0], what), -num(p[1], what)];
}

/**
 * Area of a polygon.
 *
 * @param points corners
 * @returns m²
 */
export function polygonArea(points: Point[]): number {
    let sum = 0;
    points.forEach(([x0, y0], i) => {
        const [x1, y1] = points[(i + 1) % points.length];
        sum += x0 * y1 - x1 * y0;
    });
    return Math.abs(sum) / 2;
}

/**
 * Does a point lie inside a polygon?
 *
 * @param p the point
 * @param points corners
 * @returns true if it does
 */
export function insidePolygon(p: Point, points: Point[]): boolean {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i];
        const [xj, yj] = points[j];
        if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
            inside = !inside;
        }
    }
    return inside;
}

/**
 * Nearest point of a line.
 *
 * @param p the point
 * @param a start of the line
 * @param b its end
 * @returns the nearest point
 */
export function nearestOnLine(p: Point, a: Point, b: Point): Point {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(Math.max(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0), 1) : 0;
    return [a[0] + t * dx, a[1] + t * dy];
}

/**
 * Nearest point on the outline of a polygon.
 *
 * @param p the point
 * @param points corners
 * @returns the nearest point and its distance
 */
export function nearestOnPolygon(p: Point, points: Point[]): { point: Point; distance: number } {
    let best = { point: p, distance: Infinity };
    points.forEach((a, i) => {
        const q = nearestOnLine(p, a, points[(i + 1) % points.length]);
        const distance = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (distance < best.distance) {
            best = { point: q, distance };
        }
    });
    return best;
}

function plansOf(raw: unknown): Json {
    const data = record(raw, 'content');
    if (data.version !== 2) {
        fail(`version ${JSON.stringify(data.version)?.slice(0, 20)} is unknown`);
    }
    return record(data.plans, 'plans');
}

function floorsOf(plan: unknown, id: string): unknown[] {
    const building = record(record(plan, `plan ${id}`).building, 'building');
    if (building.version !== 1) {
        fail(`building version ${JSON.stringify(building.version)?.slice(0, 20)} is unknown`);
    }
    return list(building.floors, 'floors', MAX_FLOORS);
}

const nameOf = (v: unknown, fallback: string): string => (typeof v === 'string' && v ? v.slice(0, 100) : fallback);

/**
 * Floors with rooms: the others (garden, roof) are not needed.
 *
 * @param plan a plan of home3d
 * @param id its id
 * @returns the floors with their raw data, lowest first
 */
function usedFloors(plan: unknown, id: string): (HouseFloor & { raw: Json })[] {
    return floorsOf(plan, id)
        .map(f => record(f, 'floor'))
        .filter(raw => list(raw.rooms, 'rooms', MAX_ROOMS).length)
        .map(raw => ({
            id: str(raw.id, 'floor id'),
            name: nameOf(raw.name, 'floor'),
            elevation: num(raw.elevation ?? 0, 'elevation of the floor'),
            height: num(raw.height ?? DEFAULT_HEIGHT, 'height of the floor', 0, 50) || DEFAULT_HEIGHT,
            raw,
        }))
        .sort((a, b) => a.elevation - b.elevation);
}

/**
 * All plans with rooms.
 *
 * @param raw parsed file of home3d
 * @returns the plans; throws if the file cannot be understood
 */
export function houseChoices(raw: unknown): HouseChoice[] {
    return Object.entries(plansOf(raw)).flatMap(([plan, data]) => {
        const floors = usedFloors(data, plan);
        if (!floors.length) {
            return [];
        }
        const name = nameOf(isRecord(data) ? data.name : undefined, plan);
        const base = floors.reduce((a, b) => (Math.abs(b.elevation) < Math.abs(a.elevation) ? b : a));
        return [
            {
                plan,
                floor: base.id,
                name: `${name}: ${floors.map(f => f.name).join(', ')}`,
                floors: floors.map(f => ({ id: f.id, name: f.name })),
            },
        ];
    });
}

type RawRoom = HouseRoom & { thickness: (number | undefined)[]; open: boolean[] };

/**
 * Read a plan with all its floors.
 *
 * @param raw parsed file of home3d
 * @param planId chosen plan
 * @param floorId floor the place of the plan refers to
 * @returns the plan, the lower left corner of this floor is 0,0; throws with the reason if it cannot be understood
 */
export function readHouse(raw: unknown, planId: string, floorId: string): House {
    const plans = plansOf(raw);
    const plan = Object.hasOwn(plans, planId) ? plans[planId] : fail(`plan ${planId} no longer exists`);
    const floors = usedFloors(plan, planId);
    if (!floors.some(f => f.id === floorId)) {
        record(
            floorsOf(plan, planId).find(f => isRecord(f) && f.id === floorId),
            `floor ${floorId}`,
        );
        fail('the floor has no rooms');
    }
    if (new Set(floors.map(f => f.id)).size !== floors.length) {
        fail('two floors have the same id');
    }
    const { settings } = (plan as { building: Json }).building;
    const house: House = { rooms: [], walls: [], openings: [], obstacles: [] };
    const furniture: HouseObstacle[] = [];
    // the ids of the base floor stay as they are, home3d does not promise that others do not repeat them
    for (const { id: floor, raw } of [...floors].sort((a, b) => Number(b.id === floorId) - Number(a.id === floorId))) {
        const part = readFloor(raw, settings);
        const unique = <T extends { id: string }>(items: T[], taken: { id: string }[]): T[] => {
            const ids = new Set(taken.map(t => t.id));
            return items.map(i => ({ ...i, id: ids.has(i.id) ? `${floor}:${i.id}` : i.id, floor }));
        };
        house.rooms.push(...unique(part.rooms, house.rooms));
        house.walls.push(...part.walls.map(w => ({ ...w, floor })));
        house.openings.push(...part.openings.map(o => ({ ...o, floor })));
        house.obstacles.push(...unique(part.obstacles, house.obstacles));
        furniture.push(...unique(part.furniture ?? [], furniture));
    }
    house.furniture = furniture;
    house.base = floorId;
    house.floors = floors.map(({ raw: _raw, ...floor }) => floor);
    return { ...placeHouse(house, { x: 0, y: 0, turns: 0 }), corner: cornerOf(house) };
}

function readFloor(floor: Json, settings: unknown): House {
    const thicknessOf = (key: string, def: number): number => {
        const value = isRecord(settings) ? settings[key] : undefined;
        return value === undefined || value === null ? def : num(value, key, 0, 2);
    };
    const exterior = thicknessOf('wall_exterior', DEFAULT_EXTERIOR);
    const interior = thicknessOf('wall_interior', DEFAULT_INTERIOR);

    const rooms = list(floor.rooms, 'rooms', MAX_ROOMS).map((r): RawRoom => {
        const room = record(r, 'room');
        const id = str(room.id, 'room id');
        const points = list(room.points, `room ${id}`, MAX_POINTS).map(p => point(p, `corner of ${id}`));
        if (points.length < 3 || polygonArea(points) < 0.01) {
            fail(`room ${id} has no area`);
        }
        const thickness = list(room.wall_thickness, 'wall_thickness', MAX_POINTS, true);
        const heights = list(room.wall_heights, 'wall_heights', MAX_POINTS, true);
        return {
            id,
            name: typeof room.name === 'string' && room.name.trim() ? room.name.trim().slice(0, 100) : id,
            points,
            area: polygonArea(points),
            ...(typeof room.area_id === 'string' && room.area_id.startsWith('enum.rooms.')
                ? { enumId: room.area_id.slice(0, 200) }
                : {}),
            thickness: points.map((_p, i) =>
                typeof thickness[i] === 'number' ? num(thickness[i], 'wall_thickness', 0, 2) : undefined,
            ),
            // a height of 0 is an open passage without wall
            open: points.map((_p, i) => heights[i] === 0),
        };
    });
    if (new Set(rooms.map(r => r.id)).size !== rooms.length) {
        fail('two rooms have the same id');
    }
    const walls = wallsOf(rooms, exterior, interior);
    for (const w of list(floor.walls, 'walls', MAX_ITEMS, true)) {
        const wall = record(w, 'wall');
        if (typeof wall.thickness === 'number' && wall.thickness > MAX_THICKNESS) {
            continue;
        }
        walls.push({
            a: point(wall.a, 'wall'),
            b: point(wall.b, 'wall'),
            thickness:
                typeof wall.thickness === 'number' ? num(wall.thickness, 'thickness', 0, MAX_THICKNESS) : interior,
            exterior: false,
        });
    }
    const openings = list(floor.openings, 'openings', MAX_ITEMS, true).map(o =>
        openingOf(record(o, 'opening'), rooms, floor),
    );
    const items = list(floor.furniture, 'furniture', MAX_ITEMS, true);
    const obstacles = items.flatMap(f => obstacleOf(record(f, 'furniture')));
    const furniture = items.flatMap(furnitureOf);
    return {
        rooms: rooms.map(({ thickness: _thickness, open: _open, ...room }) => room),
        walls,
        openings: openings.filter(o => o !== undefined),
        obstacles,
        furniture,
    };
}

/**
 * One wall for every edge, also if two rooms share it or only a part of it.
 *
 * @param rooms the rooms
 * @param exterior usual thickness of outer walls
 * @param interior usual thickness between rooms
 * @returns the walls
 */
function wallsOf(rooms: RawRoom[], exterior: number, interior: number): HouseWall[] {
    const corners = rooms.flatMap(r => r.points);
    const parts: { a: Point; b: Point; room: string; thickness?: number; open: boolean }[] = [];
    for (const room of rooms) {
        room.points.forEach((a, i) => {
            const b = room.points[(i + 1) % room.points.length];
            const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (length < SAME) {
                return;
            }
            // cut where corners of other rooms lie on the edge
            const cuts = corners
                .filter(c => {
                    const q = nearestOnLine(c, a, b);
                    return Math.hypot(c[0] - q[0], c[1] - q[1]) < SAME;
                })
                .map(c => ((c[0] - a[0]) * (b[0] - a[0]) + (c[1] - a[1]) * (b[1] - a[1])) / length)
                .filter(t => t > SAME && t < length - SAME)
                .concat(0, length)
                .sort((u, v) => u - v);
            for (let k = 1; k < cuts.length; k++) {
                if (cuts[k] - cuts[k - 1] >= SAME) {
                    const at = (t: number): Point => [
                        a[0] + ((b[0] - a[0]) * t) / length,
                        a[1] + ((b[1] - a[1]) * t) / length,
                    ];
                    parts.push({
                        a: at(cuts[k - 1]),
                        b: at(cuts[k]),
                        room: room.id,
                        thickness: room.thickness[i],
                        open: room.open[i],
                    });
                }
            }
        });
    }
    const near = (p: Point, q: Point): boolean => Math.hypot(p[0] - q[0], p[1] - q[1]) < 2 * SAME;
    const walls: HouseWall[] = [];
    const used = new Set<number>();
    parts.forEach((part, i) => {
        if (used.has(i)) {
            return;
        }
        const j = parts.findIndex(
            (o, k) =>
                k > i &&
                !used.has(k) &&
                o.room !== part.room &&
                ((near(o.a, part.a) && near(o.b, part.b)) || (near(o.a, part.b) && near(o.b, part.a))),
        );
        const other = j >= 0 ? parts[j] : undefined;
        if (other) {
            used.add(j);
        }
        if (part.open || other?.open) {
            return;
        }
        const set = [part.thickness, other?.thickness].filter(t => t !== undefined && t > 0) as number[];
        walls.push({
            a: part.a,
            b: part.b,
            thickness: set.length ? Math.max(...set) : other ? interior : exterior,
            exterior: !other,
        });
    });
    return walls;
}

function openingOf(o: Json, rooms: RawRoom[], floor: Json): HouseOpening | undefined {
    const kind = o.type === 'door' ? 'door' : o.type === 'window' ? 'window' : undefined;
    let line: [Point, Point] | undefined;
    if (typeof o.wall === 'string' && o.wall) {
        const wall = list(floor.walls, 'walls', MAX_ITEMS, true).find(w => isRecord(w) && w.id === o.wall);
        line = isRecord(wall) ? [point(wall.a, 'wall'), point(wall.b, 'wall')] : undefined;
    } else {
        const points = rooms.find(r => r.id === o.room_id)?.points;
        const edge = num(o.edge, 'edge of an opening', 0, MAX_POINTS);
        line = points?.[edge] && [points[edge], points[(edge + 1) % points.length]];
    }
    if (!kind || !line) {
        return undefined; // garage doors count as wall
    }
    const [a, b] = line;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const offset = num(o.offset, 'offset of an opening');
    const half = num(o.width, 'width of an opening', 0, 50) / 2;
    const at = (t: number): Point => {
        const share = length ? Math.min(Math.max(t / length, 0), 1) : 0;
        return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
    };
    return { a: at(offset - half), b: at(offset + half), kind };
}

function obstacleOf(f: Json): HouseObstacle[] {
    const type = typeof f.type === 'string' ? f.type.slice(0, 100) : '';
    const [w, d, height] = [
        num(f.w, 'furniture', 0, 100),
        num(f.d, 'furniture', 0, 100),
        num(f.h, 'furniture', 0, 100),
    ];
    if (height < OBSTACLE_HEIGHT || w * d < OBSTACLE_AREA || NO_OBSTACLE.test(type)) {
        return [];
    }
    return [shapeOf(f, type, w, d, height)];
}

/**
 * Furniture for the drawing: an entry that cannot be read is left out, it must not spoil the plan.
 *
 * @param f entry of home3d
 * @returns its outline, empty if it is none
 */
function furnitureOf(f: unknown): HouseObstacle[] {
    if (!isRecord(f)) {
        return [];
    }
    const type = typeof f.type === 'string' ? f.type.slice(0, 100) : '';
    try {
        const [w, d, height] = [
            num(f.w, 'furniture', 0, 100),
            num(f.d, 'furniture', 0, 100),
            num(f.h, 'furniture', 0, 100),
        ];
        return w * d < FURNITURE_AREA || NO_FURNITURE.test(type) ? [] : [shapeOf(f, type, w, d, height)];
    } catch {
        return [];
    }
}

function shapeOf(f: Json, type: string, w: number, d: number, height: number): HouseObstacle {
    const [x, z] = [num(f.x, 'furniture'), num(f.z, 'furniture')];
    const angle = (num(f.rotation ?? 0, 'furniture', -3600, 3600) * Math.PI) / 180;
    const corner = (sx: number, sz: number): Point => {
        const [lx, lz] = [(sx * w) / 2, (sz * d) / 2];
        return [x + lx * Math.cos(angle) - lz * Math.sin(angle), -(z + lx * Math.sin(angle) + lz * Math.cos(angle))];
    };
    return {
        id: str(f.id, 'furniture id'),
        type,
        name: typeof f.name === 'string' && f.name ? f.name.slice(0, 100) : '',
        points: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
        height,
    };
}

const mapHouse = (house: House, f: (p: Point) => Point): House => ({
    rooms: house.rooms.map(r => ({ ...r, points: r.points.map(f) })),
    walls: house.walls.map(w => ({ ...w, a: f(w.a), b: f(w.b) })),
    openings: house.openings.map(o => ({ ...o, a: f(o.a), b: f(o.b) })),
    obstacles: house.obstacles.map(o => ({ ...o, points: o.points.map(f) })),
    ...(house.furniture ? { furniture: house.furniture.map(o => ({ ...o, points: o.points.map(f) })) } : {}),
    ...(house.floors ? { floors: house.floors } : {}),
    ...(house.base ? { base: house.base } : {}),
});

const turn = ([x, y]: Point, turns: number): Point => {
    let p: Point = [x, y];
    for (let i = 0; i < ((turns % 4) + 4) % 4; i++) {
        p = [-p[1], p[0]];
    }
    return p;
};

/**
 * Lower left corner of the base floor after a rotation.
 *
 * @param house the plan
 * @param turns quarter turns to the left
 * @returns the corner
 */
function cornerOf(house: House, turns = 0): Point {
    const points = floorView(house, house.base)
        .rooms.flatMap(r => r.points)
        .map(p => turn(p, turns));
    return [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1]))];
}

/**
 * Everything on one floor.
 *
 * @param house the plan
 * @param floor id of the floor
 * @returns the plan without the other floors; a plan that only knows one is returned unchanged
 */
export function floorView(house: House, floor: string | undefined): House {
    if (!house.floors || house.floors.length < 2) {
        return house;
    }
    const on = (o: { floor?: string }): boolean => o.floor === floor;
    return {
        ...house,
        rooms: house.rooms.filter(on),
        walls: house.walls.filter(on),
        openings: house.openings.filter(on),
        obstacles: house.obstacles.filter(on),
        ...(house.furniture ? { furniture: house.furniture.filter(on) } : {}),
    };
}

/**
 * Height of the ground of a floor.
 *
 * @param house the plan
 * @param floor id of the floor
 * @returns metres above the zero level of home3d
 */
export function elevationOf(house: House | undefined, floor: string | undefined): number {
    const floors = house?.floors;
    return (floors?.find(f => f.id === floor) ?? floors?.find(f => f.id === house?.base))?.elevation ?? 0;
}

/**
 * Put the plan into the coordinates of the nodes.
 *
 * @param house the plan
 * @param placement where the lower left corner of its base floor lies
 * @returns the plan in world coordinates
 */
export function placeHouse(house: House, placement: HousePlacement): House {
    const [x0, y0] = cornerOf(house, placement.turns);
    const round = (v: number): number => Math.round(v * 1000) / 1000;
    return mapHouse(house, p => {
        const [x, y] = turn(p, placement.turns);
        return [round(x - x0) + placement.x, round(y - y0) + placement.y];
    });
}

/**
 * Where the origin of home3d lies in the coordinates of the nodes. All floors share it.
 *
 * @param house plan with the lower left corner of its base floor at 0,0
 * @param placement where it lies
 * @returns the origin; undefined if the plan was stored by a version that did not know it
 */
export function originOf(house: House, placement: HousePlacement): Point | undefined {
    if (!house.corner) {
        return undefined;
    }
    const [x, y] = turn([-house.corner[0], -house.corner[1]], placement.turns);
    const [x0, y0] = cornerOf(house, placement.turns);
    return [x - x0 + placement.x, y - y0 + placement.y];
}

/**
 * Position in the coordinates of home3d.
 *
 * @param p position in the coordinates of the nodes
 * @param origin origin of home3d, see originOf
 * @param turns rotation of the plan
 * @returns x and z in metres, z downwards
 */
export function toHome3d(p: Point, origin: Point, turns: number): Point {
    const [x, y] = turn([p[0] - origin[0], p[1] - origin[1]], -turns);
    const round = (v: number): number => Math.round(v * 100) / 100 || 0;
    return [round(x), round(-y)];
}

/**
 * Room at a place.
 *
 * @param house placed plan
 * @param p the place
 * @param floor its floor
 * @returns the room, undefined outside
 */
export function roomAt(house: House, p: Point, floor = house.base): HouseRoom | undefined {
    return house.rooms.find(r => r.floor === floor && insidePolygon(p, r.points));
}

/**
 * Move a position into a room.
 *
 * @param p the position
 * @param room the room
 * @returns the position itself if it lies in the room, otherwise the nearest one a little inside
 */
export function clampIntoRoom(p: Point, room: HouseRoom): Point {
    if (insidePolygon(p, room.points)) {
        return p;
    }
    const { point: edge, distance } = nearestOnPolygon(p, room.points);
    // a step across the wall; in a sharp corner this may lead out again
    for (const step of [0.2, 0.05]) {
        const k = distance > 0 ? step / distance : 0;
        const q: Point = [edge[0] + (edge[0] - p[0]) * k, edge[1] + (edge[1] - p[1]) * k];
        if (insidePolygon(q, room.points)) {
            return q;
        }
    }
    return edge;
}

/**
 * Recommended number of points for a room.
 *
 * @param area m²
 * @returns number of points
 */
export function pointsForArea(area: number): number {
    return area < 5 ? 2 : area < 12 ? 3 : area < 20 ? 5 : Math.min(Math.max(Math.ceil(area / 5), 5), 8);
}

/**
 * Places for the next points: spread over the room, away from the walls and from the points that exist.
 *
 * @param room the room
 * @param count number of places
 * @param existing points recorded already
 * @returns the places, most useful first
 */
export function suggestPlaces(room: HouseRoom, count: number, existing: Point[] = []): Point[] {
    const xs = room.points.map(p => p[0]);
    const ys = room.points.map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const step = Math.max(0.1, Math.max(x1 - x0, y1 - y0) / 60);
    const grid: { p: Point; wall: number }[] = [];
    for (let x = x0 + step / 2; x < x1; x += step) {
        for (let y = y0 + step / 2; y < y1; y += step) {
            if (insidePolygon([x, y], room.points)) {
                grid.push({ p: [x, y], wall: nearestOnPolygon([x, y], room.points).distance });
            }
        }
    }
    const widest = Math.max(0, ...grid.map(g => g.wall));
    const usable = grid.filter(g => g.wall >= Math.min(0.7, widest * 0.5));
    const chosen: Point[] = [];
    while (chosen.length < count && usable.length) {
        const taken = [...existing, ...chosen];
        // the middle first, then as far as possible from everything that exists
        const score = (g: (typeof usable)[number]): number =>
            taken.length
                ? Math.min(...taken.map(t => Math.hypot(t[0] - g.p[0], t[1] - g.p[1]))) + 0.3 * g.wall
                : g.wall;
        const best = usable.reduce((a, b) => (score(b) > score(a) ? b : a));
        chosen.push([Math.round(best.p[0] * 100) / 100, Math.round(best.p[1] * 100) / 100]);
    }
    return chosen;
}

export type PlanWall = { a: Point; b: Point; thickness: number; exterior: boolean };

/**
 * Middle line of an outer wall for the drawing. The plan has its inner side: drawn along that line half of the wall would
 * cover the room. Longer at the corners of the building, so that two outer walls meet there.
 *
 * @param wall wall of the floor plan
 * @param rooms outlines of the rooms of this floor
 * @returns its ends; those of the plan for walls between rooms
 */
export function middleOfWall(wall: PlanWall, rooms: Point[][]): [Point, Point] {
    const { a, b, thickness, exterior } = wall;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!exterior || !(length > 0)) {
        return [a, b];
    }
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const at = (from: Point, along: number, across: number): Point => [
        from[0] + ux * along - uy * across,
        from[1] + uy * along + ux * across,
    ];
    const inRoom = (p: Point): boolean => rooms.some(r => insidePolygon(p, r));
    const left = inRoom(at(a, length / 2, 0.05));
    if (left === inRoom(at(a, length / 2, -0.05))) {
        return [a, b]; // no room or one on both sides
    }
    const out = ((left ? -1 : 1) * thickness) / 2;
    const longer = (from: Point, direction: 1 | -1): number =>
        inRoom(at(from, direction * 0.05, out)) || inRoom(at(from, direction * 0.05, -Math.sign(out) * 0.05))
            ? 0
            : direction * thickness;
    return [at(a, longer(a, -1), out), at(b, longer(b, 1), out)];
}

/**
 * Doors and windows of an outer wall lie in its middle, too.
 *
 * @param opening ends of the door or window
 * @param opening.a one end
 * @param opening.b the other one
 * @param walls walls of this floor
 * @param rooms outlines of the rooms of this floor
 * @returns its ends for the drawing
 */
export function middleOfOpening(opening: { a: Point; b: Point }, walls: PlanWall[], rooms: Point[][]): [Point, Point] {
    const { a, b } = opening;
    const centre: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const wall = walls.find(w => {
        const [x, y] = nearestOnLine(centre, w.a, w.b);
        return w.exterior && Math.hypot(x - centre[0], y - centre[1]) < 0.05;
    });
    if (!wall) {
        return [a, b];
    }
    // across the wall by as much as the wall itself
    const [start, end] = middleOfWall(wall, rooms);
    const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
    const [nx, ny] = [-(wall.b[1] - wall.a[1]) / length, (wall.b[0] - wall.a[0]) / length];
    const across = ((start[0] + end[0]) / 2 - wall.a[0]) * nx + ((start[1] + end[1]) / 2 - wall.a[1]) * ny;
    const move = (p: Point): Point => [p[0] + nx * across, p[1] + ny * across];
    return [move(a), move(b)];
}

/**
 * A point inside the room for its name, the plan may contain L-shaped rooms.
 *
 * @param points outline of the room
 * @returns the place of the name
 */
export function roomCentre(points: Point[]): Point {
    const n = points.length;
    const centre: Point = [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
    return insidePolygon(centre, points)
        ? centre
        : (suggestPlaces({ id: '', name: '', area: 0, points }, 1)[0] ?? centre);
}
