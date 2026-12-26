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

type Features = Map<string, number>;
type Spot = { x: number; y: number; floor: string | undefined; room: HouseRoom | undefined };
/** Influences per receiver and place. They only depend on the plan, so several models can share them. */
export type FeatureCache = Map<string, Features>;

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
    const [rx, ry] = [b[0] - a[0], b[1] - a[1]];
    const [sx, sy] = [d[0] - c[0], d[1] - c[1]];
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
 * @returns function that solves A x = b
 */
function cholesky(A: number[][]): (b: number[]) => number[] {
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
    return b => {
        const x = [...b];
        for (let i = 0; i < n; i++) {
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
    private readonly fields = new Map<
        string,
        { points: LearnedPoint[]; weights: number[]; solve: (b: number[]) => number[] }
    >();
    private readonly roomOf = new Map<LearnedPoint, HouseRoom | undefined>();

    /**
     * @param house placed floor plan
     * @param receivers receivers with a known position
     * @param points learned points, may be empty
     * @param levels furniture that was classified by the user
     * @param cache influences calculated before for the same plan and the same receivers
     */
    constructor(
        private readonly house: House,
        private readonly receivers: ReceiverPlace[],
        points: LearnedPoint[],
        private readonly levels: { [obstacle: string]: ObstacleLevel } = {},
        private readonly cache: FeatureCache = new Map(),
    ) {
        for (const p of points) {
            this.roomOf.set(p, this.room([p.x, p.y], this.floorOf(p)));
        }
        this.fit(points);
        for (const receiver of receivers) {
            this.learnField(receiver, points);
        }
    }

    private floorOf(p: { floor?: string }): string | undefined {
        return p.floor ?? this.house.base;
    }

    private room(p: Point, floor: string | undefined): HouseRoom | undefined {
        return this.house.rooms.find(r => r.floor === floor && insidePolygon(p, r.points));
    }

    private prior(key: string): Prior {
        const [kind, id] = [key[0], key.slice(1)];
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
     * @param receiver the receiver
     * @param place the place
     * @param floor its floor
     * @returns property -> factor
     */
    private features(receiver: ReceiverPlace, place: Point, floor: string | undefined): Features {
        const key = `${receiver.id} ${place[0]} ${place[1]} ${floor ?? ''}`;
        let result = this.cache.get(key);
        if (!result) {
            result = this.calculate(receiver, place, floor);
            this.cache.set(key, result);
        }
        return result;
    }

    private calculate(receiver: ReceiverPlace, place: Point, floor: string | undefined): Features {
        if (!receiver.place) {
            return new Map([
                ['L', 1],
                [`O${receiver.id}`, 1],
            ]);
        }
        const { x, y, z } = receiver.place;
        const from: Point = [x, y];
        const own = this.floorOf(receiver.place);
        const height = (f: string | undefined): number => elevationOf(this.house, f);
        const distance = Math.hypot(
            place[0] - from[0],
            place[1] - from[1],
            height(own) + (z ?? RECEIVER_HEIGHT) - height(floor) - DEVICE_HEIGHT,
        );
        const result: Features = new Map([
            ['L', 1],
            ['N', -10 * Math.log10(Math.max(distance, 0.5))],
            [`O${receiver.id}`, 1],
        ]);
        if (own !== floor) {
            // through the ceiling, and not through the walls that are drawn on one of the floors
            const floors = (this.house.floors ?? []).map(f => f.id);
            const between = Math.abs(floors.indexOf(own ?? '') - floors.indexOf(floor ?? ''));
            return result.set('C', -Math.max(between, 1));
        }
        const flat = Math.hypot(place[0] - from[0], place[1] - from[1]) || 1;
        this.house.walls.forEach((wall, i) => {
            const hit = wall.floor === floor && crossing(from, place, wall.a, wall.b);
            if (!hit) {
                return;
            }
            const at: Point = [from[0] + (place[0] - from[0]) * hit[0], from[1] + (place[1] - from[1]) * hit[0]];
            const opening = this.house.openings.find(
                o => o.floor === floor && nearestOnPolygon(at, [o.a, o.b]).distance < 0.05,
            );
            if (opening) {
                const key = opening.kind === 'door' ? 'D' : 'G';
                result.set(key, (result.get(key) ?? 0) - 1);
                return;
            }
            const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
            const sine =
                Math.abs(
                    (place[0] - from[0]) * (wall.b[1] - wall.a[1]) - (place[1] - from[1]) * (wall.b[0] - wall.a[0]),
                ) /
                (flat * length);
            result.set(`W${i}`, -wall.thickness * Math.min(1 / Math.max(sine, 0.01), MAX_SLANT));
        });
        for (const obstacle of this.house.obstacles.filter(o => o.floor === floor)) {
            const hits = obstacle.points
                .map((p, i) => crossing(from, place, p, obstacle.points[(i + 1) % obstacle.points.length])?.[0])
                .filter(t => t !== undefined);
            if (insidePolygon(from, obstacle.points)) {
                hits.push(0);
            }
            if (insidePolygon(place, obstacle.points)) {
                hits.push(1);
            }
            if (hits.length > 1) {
                result.set(`F${obstacle.id}`, -(Math.max(...hits) - Math.min(...hits)) * flat);
            }
        }
        return result;
    }

    private sum(features: Features): number {
        let result = 0;
        for (const [key, factor] of features) {
            result += factor * (this.values.get(key) ?? this.prior(key).value);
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
            for (const receiver of this.receivers) {
                const s = p.signals[receiver.id];
                if (s?.heard) {
                    const features = this.features(receiver, [p.x, p.y], this.floorOf(p));
                    rows.push({ features, error: s.rssi - this.sum(features) });
                }
            }
        }
        const keys = [...new Set(rows.flatMap(r => [...r.features.keys()]))];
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
     * @param receiver the receiver
     * @param points learned points
     */
    private learnField(receiver: ReceiverPlace, points: LearnedPoint[]): void {
        const known = points.filter(p => p.signals[receiver.id]?.heard);
        if (!known.length) {
            return;
        }
        const spots = known.map(p => this.spotOf(p));
        const K = spots.map((p, i) => spots.map((q, j) => this.similarity(p, q) + (i === j ? POINT_SD ** 2 : 0)));
        const errors = known.map(p => {
            const s = p.signals[receiver.id];
            return s?.heard ? s.rssi - this.sum(this.features(receiver, [p.x, p.y], this.floorOf(p))) : 0;
        });
        const solve = cholesky(K);
        this.fields.set(receiver.id, { points: known, weights: solve(errors), solve });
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
        const spot: Spot = { x: place[0], y: place[1], floor, room };
        const result: Expected = {};
        for (const receiver of this.receivers) {
            let rssi = this.sum(this.features(receiver, place, floor));
            let variance = FIELD_SD ** 2;
            const field = this.fields.get(receiver.id);
            if (field) {
                const k = field.points.map(p => this.similarity(spot, this.spotOf(p)));
                rssi += k.reduce((sum, v, i) => sum + v * field.weights[i], 0);
                const reduced = field.solve(k);
                variance -= k.reduce((sum, v, i) => sum + v * reduced[i], 0);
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
        return rooms.flatMap(({ id, room }) =>
            gridOf(room, size).map(([x, y]): Cell => ({ room: id, x, y, expected: this.expected([x, y], room) })),
        );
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
