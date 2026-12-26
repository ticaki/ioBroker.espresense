/**
 * Expected signal strengths at every place of the floor plan: distance, walls, doors, windows and furniture, corrected by
 * the learned points. With it places between and beside the learned points can be estimated.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import type { LearnedPoint } from './fingerprint';
import { elevationOf, insidePolygon, nearestOnPolygon, type House, type HouseRoom, type Point } from './house-plan';

/** A receiver without known position only gets the differences between the learned points. z = height above its floor */
export type ReceiverPlace = { id: string; place?: { x: number; y: number; z?: number; floor?: string } };

/** How much a piece of furniture holds back */
export type ObstacleLevel = 'empty' | 'normal' | 'full';

/** Expected signal strength per receiver */
export type Expected = {
    [receiver: string]: {
        rssi: number;
        variance: number;
        /** additional variance for weaker signals: there may be obstacles nobody knows of */
        hidden: number;
    };
};

export type Cell = { room: string; x: number; y: number; expected: Expected };

/** Value that is assumed before anything was learned, and how far it may be wrong. */
type Prior = { value: number; sd: number };

/** Signal strength in 1 m of an unknown device (dBm) */
const LOUDNESS: Prior = { value: -60, sd: 10 };
/** Exponent of the distance without obstacles */
const EXPONENT: Prior = { value: 2, sd: 0.3 };
/** Reception of a single receiver compared with the others (dB) */
const OFFSET: Prior = { value: 0, sd: 3 };
/** Loss per metre of material (dB/m), so that a slanting way through a wall costs more */
const INTERIOR: Prior = { value: 30, sd: 25 };
const EXTERIOR: Prior = { value: 50, sd: 25 };
/** Loss per opening (dB). 4 cm of chipboard, open or closed; coated glass reflects nearly everything. */
const DOOR: Prior = { value: 1.5, sd: 1.5 };
const WINDOW: Prior = { value: 12, sd: 6 };
/** Loss per ceiling (dB): from a wooden one to concrete with underfloor heating */
const CEILING: Prior = { value: 15, sd: 7 };
/** Loss per metre of furniture (dB/m) */
const OBSTACLE: Record<ObstacleLevel, Prior> = {
    empty: { value: 2, sd: 3 },
    normal: { value: 8, sd: 6 },
    full: { value: 20, sd: 10 },
};
/** A way along a wall does not cost more than this many times its thickness. */
const MAX_SLANT = 3;
/** Usual height of a device (m) */
const DEVICE_HEIGHT = 1;
const RECEIVER_HEIGHT = 1.2;
/** Deviations of neighbouring places are similar: size (dB), range (m), and how much of it remains behind a wall */
const FIELD_SD = 4.5;
const FIELD_RANGE = 1.6;
const FIELD_OTHER_ROOM = 0.4;
/** Uncertainty of a learned value (dB) */
const POINT_SD = 2;
/**
 * Unknown obstacles can only weaken a signal. Far from learned points it may be weaker by this much, but hardly
 * stronger: every signal limits the distance (dB).
 */
const HIDDEN_SD = 8;
/** Distance of the places (m) */
const CELL_SIZE = 0.5;
/** Metal and water hold back much more than wood. */
const METAL = /fridge|freezer|water_heater|boiler|battery|server|rack|meter|oven|safe|aquarium/i;

/** property and its factor. A list: it is gone through for every place, which a Map only does with a new array per entry */
type Features = [property: string, factor: number][];
/** What stands on one floor, picked out once: it is needed for every place and receiver */
type FloorPlan = {
    /** with its index in the plan and its length */
    walls: { index: number; wall: House['walls'][number]; length: number }[];
    openings: { door: boolean; line: Point[] }[];
    obstacles: House['obstacles'];
    elevation: number;
};
type Solve = (b: number[], x?: number[]) => number[];
type Spot = { x: number; y: number; floor: string | undefined; room: HouseRoom | undefined };
/** Places spread over a room, and the influences at each of them per receiver */
type Grid = { spots: Spot[]; features: Map<string, Features[]> };
/** What only depends on the plan and where the receivers hang: all models for the same plan can share it. */
export type PlanCache = {
    /** per room and distance of the places */
    grids: Map<HouseRoom, Map<number, Grid>>;
    /** influences at other places, per receiver and place */
    features: Map<string, Features>;
};

export const planCache = (): PlanCache => ({ grids: new Map(), features: new Map() });

/**
 * Usual class of a piece of furniture.
 *
 * @param type its type in home3d
 * @returns the class
 */
export function defaultLevel(type: string): ObstacleLevel {
    return METAL.test(type) ? 'full' : 'normal';
}

/**
 * Do two lines cross?
 *
 * @param a start of the way
 * @param b its end
 * @param c start of the wall
 * @param d its end
 * @returns place on the way (0..1) and on the wall (0..1), undefined if they do not cross
 */
function crossing(a: Point, b: Point, c: Point, d: Point): [number, number] | undefined {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const det = rx * sy - ry * sx;
    if (Math.abs(det) < 1e-12) {
        return undefined;
    }
    const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / det;
    const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / det;
    return t > 0 && t < 1 && u >= 0 && u <= 1 ? [t, u] : undefined;
}

/**
 * Solve a symmetric positive definite system by Cholesky decomposition.
 *
 * @param A matrix, is overwritten with the decomposition
 * @returns function that solves A x = b; x is filled with the result, missing: a new list
 */
function cholesky(A: number[][]): Solve {
    const n = A.length;
    for (let i = 0; i < n; i++) {
        for (let j = 0; j <= i; j++) {
            let sum = A[i][j];
            for (let k = 0; k < j; k++) {
                sum -= A[i][k] * A[j][k];
            }
            A[i][j] = i === j ? Math.sqrt(Math.max(sum, 1e-9)) : sum / A[j][j];
        }
    }
    return (b, x = []) => {
        for (let i = 0; i < n; i++) {
            x[i] = b[i];
            for (let k = 0; k < i; k++) {
                x[i] -= A[i][k] * x[k];
            }
            x[i] /= A[i][i];
        }
        for (let i = n - 1; i >= 0; i--) {
            for (let k = i + 1; k < n; k++) {
                x[i] -= A[k][i] * x[k];
            }
            x[i] /= A[i][i];
        }
        return x;
    };
}

export class WallModel {
    /** estimated value per property, the prior where nothing was learned */
    private readonly values = new Map<string, number>();
    private readonly fields = new Map<string, { spots: Spot[]; weights: number[]; solve: Solve }>();
    /** only used within expectedAt(), which runs for every place and receiver */
    private readonly scratch = { similar: [] as number[], solved: [] as number[] };
    /** receiver and where it hangs, for the cache */
    private readonly keys: string[];
    private readonly plans = new Map<string | undefined, FloorPlan>();
    private readonly priors = new Map<string, Prior>();
    private readonly roomOf = new Map<LearnedPoint, HouseRoom | undefined>();

    /**
     * @param house placed floor plan
     * @param receivers receivers with a known position
     * @param points learned points, may be empty
     * @param levels furniture that was classified by the user
     * @param cache what was calculated before for the same plan
     */
    constructor(
        private readonly house: House,
        private readonly receivers: ReceiverPlace[],
        points: LearnedPoint[],
        private readonly levels: { [obstacle: string]: ObstacleLevel } = {},
        private readonly cache: PlanCache = planCache(),
    ) {
        this.keys = receivers.map(({ id, place: p }) => `${id} ${p?.x} ${p?.y} ${p?.z} ${p?.floor}`);
        for (const p of points) {
            this.roomOf.set(p, this.room([p.x, p.y], this.floorOf(p)));
        }
        this.fit(points);
        receivers.forEach((_, r) => this.learnField(r, points));
    }

    private floorOf(p: { floor?: string }): string | undefined {
        return p.floor ?? this.house.base;
    }

    private room(p: Point, floor: string | undefined): HouseRoom | undefined {
        return this.house.rooms.find(r => r.floor === floor && insidePolygon(p, r.points));
    }

    private planOf(floor: string | undefined): FloorPlan {
        let plan = this.plans.get(floor);
        if (!plan) {
            const { walls, openings, obstacles } = this.house;
            plan = {
                walls: walls.flatMap((wall, index) =>
                    wall.floor === floor
                        ? [{ index, wall, length: Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]) }]
                        : [],
                ),
                openings: openings
                    .filter(o => o.floor === floor)
                    .map(o => ({ door: o.kind === 'door', line: [o.a, o.b] })),
                obstacles: obstacles.filter(o => o.floor === floor),
                elevation: elevationOf(this.house, floor),
            };
            this.plans.set(floor, plan);
        }
        return plan;
    }

    private prior(key: string): Prior {
        let prior = this.priors.get(key);
        if (!prior) {
            prior = this.usual(key[0], key.slice(1));
            this.priors.set(key, prior);
        }
        return prior;
    }

    private usual(kind: string, id: string): Prior {
        switch (kind) {
            case 'L':
                return LOUDNESS;
            case 'N':
                return EXPONENT;
            case 'O':
                return OFFSET;
            case 'W':
                return this.house.walls[Number(id)].exterior ? EXTERIOR : INTERIOR;
            case 'D':
                return DOOR;
            case 'C':
                return CEILING;
            case 'G':
                return WINDOW;
            default:
                return OBSTACLE[
                    this.levels[id] ?? defaultLevel(this.house.obstacles.find(o => o.id === id)?.type ?? '')
                ];
        }
    }

    /**
     * Everything that has an influence on the signal between a receiver and a place.
     *
     * @param r index of the receiver
     * @param place the place
     * @param floor its floor
     * @returns properties with their factors
     */
    private features(r: number, place: Point, floor: string | undefined): Features {
        const key = `${this.keys[r]} ${place[0]} ${place[1]} ${floor ?? ''}`;
        let result = this.cache.features.get(key);
        if (!result) {
            result = this.calculate(this.receivers[r], place, floor);
            this.cache.features.set(key, result);
        }
        return result;
    }

    private gridIn(room: HouseRoom, size: number): Grid {
        const sizes = this.cache.grids.get(room) ?? new Map<number, Grid>();
        this.cache.grids.set(room, sizes);
        let grid = sizes.get(size);
        if (!grid) {
            const spots = gridOf(room, size).map(([x, y]): Spot => ({ x, y, floor: room.floor, room }));
            grid = { spots, features: new Map() };
            sizes.set(size, grid);
        }
        return grid;
    }

    /**
     * The same as features() for all places of a room.
     *
     * @param r index of the receiver
     * @param grid the places
     * @returns the influences per place
     */
    private featuresIn(r: number, grid: Grid): Features[] {
        let result = grid.features.get(this.keys[r]);
        if (!result) {
            result = grid.spots.map(s => this.calculate(this.receivers[r], [s.x, s.y], s.floor));
            grid.features.set(this.keys[r], result);
        }
        return result;
    }

    private calculate(receiver: ReceiverPlace, place: Point, floor: string | undefined): Features {
        if (!receiver.place) {
            return [
                ['L', 1],
                [`O${receiver.id}`, 1],
            ];
        }
        const { x, y, z } = receiver.place;
        const from: Point = [x, y];
        const own = this.floorOf(receiver.place);
        const plan = this.planOf(floor);
        const distance = Math.hypot(
            place[0] - from[0],
            place[1] - from[1],
            this.planOf(own).elevation + (z ?? RECEIVER_HEIGHT) - plan.elevation - DEVICE_HEIGHT,
        );
        const result: Features = [
            ['L', 1],
            ['N', -10 * Math.log10(Math.max(distance, 0.5))],
            [`O${receiver.id}`, 1],
        ];
        if (own !== floor) {
            // through the ceiling, and not through the walls that are drawn on one of the floors
            const floors = (this.house.floors ?? []).map(f => f.id);
            const between = Math.abs(floors.indexOf(own ?? '') - floors.indexOf(floor ?? ''));
            result.push(['C', -Math.max(between, 1)]);
            return result;
        }
        const flat = Math.hypot(place[0] - from[0], place[1] - from[1]) || 1;
        for (const { index, wall, length } of plan.walls) {
            const hit = crossing(from, place, wall.a, wall.b);
            if (!hit) {
                continue;
            }
            const at: Point = [from[0] + (place[0] - from[0]) * hit[0], from[1] + (place[1] - from[1]) * hit[0]];
            const opening = plan.openings.find(o => nearestOnPolygon(at, o.line).distance < 0.05);
            if (opening) {
                const key = opening.door ? 'D' : 'G';
                const before = result.find(f => f[0] === key);
                if (before) {
                    before[1]--;
                } else {
                    result.push([key, -1]);
                }
                continue;
            }
            const sine =
                Math.abs(
                    (place[0] - from[0]) * (wall.b[1] - wall.a[1]) - (place[1] - from[1]) * (wall.b[0] - wall.a[0]),
                ) /
                (flat * length);
            result.push([`W${index}`, -wall.thickness * Math.min(1 / Math.max(sine, 0.01), MAX_SLANT)]);
        }
        for (const { id, points } of plan.obstacles) {
            // first and last hit on the way, 0..1
            let hits = 0;
            let first = Infinity;
            let last = -Infinity;
            for (let i = 0; i < points.length; i++) {
                const hit = crossing(from, place, points[i], points[(i + 1) % points.length]);
                if (hit) {
                    hits++;
                    first = Math.min(first, hit[0]);
                    last = Math.max(last, hit[0]);
                }
            }
            if (insidePolygon(from, points)) {
                hits++;
                first = 0;
                last = Math.max(last, 0);
            }
            if (insidePolygon(place, points)) {
                hits++;
                first = Math.min(first, 1);
                last = 1;
            }
            if (hits > 1) {
                result.push([`F${id}`, -(last - first) * flat]);
            }
        }
        return result;
    }

    private sum(features: Features): number {
        let result = 0;
        for (let i = 0; i < features.length; i++) {
            const feature = features[i];
            result += feature[1] * (this.values.get(feature[0]) ?? this.prior(feature[0]).value);
        }
        return result;
    }

    /**
     * Estimate the properties from the learned points. Each one only moves away from its usual value as far as the
     * points demand it, so a few points cannot produce nonsense.
     *
     * @param points learned points
     */
    private fit(points: LearnedPoint[]): void {
        const rows: { features: Features; error: number }[] = [];
        for (const p of points) {
            this.receivers.forEach(({ id }, r) => {
                const s = p.signals[id];
                if (s?.heard) {
                    const features = this.features(r, [p.x, p.y], this.floorOf(p));
                    rows.push({ features, error: s.rssi - this.sum(features) });
                }
            });
        }
        const keys = [...new Set(rows.flatMap(r => r.features.map(f => f[0])))];
        if (!keys.length) {
            return;
        }
        const index = new Map(keys.map((k, i) => [k, i]));
        const A = keys.map((k, i) => keys.map((_k, j) => (i === j ? 1 / this.prior(k).sd ** 2 : 0)));
        const b = keys.map(() => 0);
        const weight = 1 / (FIELD_SD ** 2 + POINT_SD ** 2);
        for (const { features, error } of rows) {
            for (const [k, u] of features) {
                const i = index.get(k) as number;
                b[i] += weight * u * error;
                for (const [l, v] of features) {
                    A[i][index.get(l) as number] += weight * u * v;
                }
            }
        }
        const solution = cholesky(A)(b);
        keys.forEach((k, i) => {
            const value = this.prior(k).value + solution[i];
            // nothing makes a signal stronger than without it
            this.values.set(k, 'WDGFC'.includes(k[0]) ? Math.max(value, 0) : value);
        });
        const exponent = this.values.get('N');
        if (exponent !== undefined) {
            this.values.set('N', Math.min(Math.max(exponent, 1.5), 3.5));
        }
    }

    private similarity(a: Spot, b: Spot): number {
        if (a.floor !== b.floor) {
            return 0;
        }
        const d2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        return FIELD_SD ** 2 * Math.exp(-d2 / (2 * FIELD_RANGE ** 2)) * (a.room === b.room ? 1 : FIELD_OTHER_ROOM);
    }

    private spotOf(p: LearnedPoint): Spot {
        return { x: p.x, y: p.y, floor: this.floorOf(p), room: this.roomOf.get(p) };
    }

    /**
     * What the properties do not explain at the learned points also applies to their surroundings.
     *
     * @param r index of the receiver
     * @param points learned points
     */
    private learnField(r: number, points: LearnedPoint[]): void {
        const { id } = this.receivers[r];
        const known = points.filter(p => p.signals[id]?.heard);
        if (!known.length) {
            return;
        }
        const spots = known.map(p => this.spotOf(p));
        const K = spots.map((p, i) => spots.map((q, j) => this.similarity(p, q) + (i === j ? POINT_SD ** 2 : 0)));
        const errors = known.map(p => {
            const s = p.signals[id];
            return s?.heard ? s.rssi - this.sum(this.features(r, [p.x, p.y], this.floorOf(p))) : 0;
        });
        const solve = cholesky(K);
        this.fields.set(id, { spots, weights: solve(errors), solve });
    }

    /**
     * Expected signal strengths at a place.
     *
     * @param place the place
     * @param room its room
     * @returns value and variance per receiver
     */
    expected(place: Point, room = this.room(place, this.house.base)): Expected {
        const floor = room ? room.floor : this.house.base;
        return this.expectedAt({ x: place[0], y: place[1], floor, room }, r => this.features(r, place, floor));
    }

    private expectedAt(spot: Spot, featuresOf: (r: number) => Features): Expected {
        const result: Expected = {};
        for (let r = 0; r < this.receivers.length; r++) {
            const receiver = this.receivers[r];
            let rssi = this.sum(featuresOf(r));
            let variance = FIELD_SD ** 2;
            const field = this.fields.get(receiver.id);
            if (field) {
                const { similar, solved } = this.scratch;
                const n = field.spots.length;
                for (let i = 0; i < n; i++) {
                    similar[i] = this.similarity(spot, field.spots[i]);
                }
                field.solve(similar, solved);
                let learned = 0;
                let explained = 0;
                for (let i = 0; i < n; i++) {
                    learned += similar[i] * field.weights[i];
                    explained += similar[i] * solved[i];
                }
                rssi += learned;
                variance -= explained;
            }
            variance = Math.max(variance, 0);
            result[receiver.id] = { rssi, variance, hidden: (HIDDEN_SD / FIELD_SD) ** 2 * variance };
        }
        return result;
    }

    /**
     * Places spread evenly over rooms.
     *
     * @param rooms rooms of the plan and the id they get
     * @param size distance of the places in metres
     * @returns the places with their expected signals
     */
    cells(rooms: { id: string; room: HouseRoom }[], size = CELL_SIZE): Cell[] {
        return rooms.flatMap(({ id, room }) => {
            const grid = this.gridIn(room, size);
            const features = this.receivers.map((_, r) => this.featuresIn(r, grid));
            return grid.spots.map((spot, i): Cell => ({
                room: id,
                x: spot.x,
                y: spot.y,
                expected: this.expectedAt(spot, r => features[r][i]),
            }));
        });
    }

    /** Estimated properties for the log and tests. */
    get properties(): { [key: string]: number } {
        return Object.fromEntries(this.values);
    }
}

/**
 * Places spread evenly inside a room, at least one.
 *
 * @param room the room
 * @param size distance in metres
 * @returns the places
 */
export function gridOf(room: HouseRoom, size = CELL_SIZE): Point[] {
    const xs = room.points.map(p => p[0]);
    const ys = room.points.map(p => p[1]);
    const steps = (min: number, max: number): number[] => {
        const n = Math.max(Math.round((max - min) / size), 1);
        return Array.from({ length: n }, (_, i) => min + ((i + 0.5) * (max - min)) / n);
    };
    const result = steps(Math.min(...xs), Math.max(...xs)).flatMap(x =>
        steps(Math.min(...ys), Math.max(...ys))
            .map((y): Point => [x, y])
            .filter(p => insidePolygon(p, room.points)),
    );
    return result.length ? result : [room.points[0]];
}
