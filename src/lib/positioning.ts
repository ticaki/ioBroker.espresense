/**
 * Position estimation from noisy BLE distance measurements.
 *
 * Pure functions / classes without adapter dependencies so they can be unit tested.
 */

export type Vec3 = [number, number, number];

export type Measurement = {
    /** Position of the receiving node (ESPresense board) in metres. */
    pos: Vec3;
    /** Estimated distance from the node to the device in metres. */
    distance: number;
};

export type PositionResult = {
    position: Vec3;
    /** Root mean square of the distance residuals in metres (0 = all measurements agree perfectly). */
    rmse: number;
    /** Number of measurements used. */
    used: number;
    /** True if only x/y were solved (z fixed to the mean node height). */
    planar: boolean;
};

const MIN_DISTANCE = 0.3;
/** Distances above this (m) are capped; nothing real is 1000 km away and it keeps the math finite. */
const MAX_DISTANCE = 1e6;

function distance3(a: Vec3, b: Vec3): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function norm(v: Vec3): number {
    return Math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
}

/**
 * Checks whether all nodes lie (almost) in one horizontal plane or are too few for a 3D fix.
 *
 * @param points node positions
 * @param tolerance max. height difference in metres that still counts as one plane
 */
function isPlanar(points: Vec3[], tolerance = 0.5): boolean {
    if (points.length < 4) {
        return true;
    }
    const zs = points.map(p => p[2]);
    return Math.max(...zs) - Math.min(...zs) < tolerance;
}

/**
 * Solve a small symmetric linear system A x = b (n <= 3) with Gaussian elimination.
 *
 * @param A matrix (will be copied)
 * @param b right hand side
 * @returns solution or null if singular
 */
function solveLinear(A: number[][], b: number[]): number[] | null {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
        let pivot = col;
        for (let r = col + 1; r < n; r++) {
            if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) {
                pivot = r;
            }
        }
        if (Math.abs(M[pivot][col]) < 1e-12) {
            return null;
        }
        [M[col], M[pivot]] = [M[pivot], M[col]];
        for (let r = 0; r < n; r++) {
            if (r !== col) {
                const f = M[r][col] / M[col][col];
                for (let c = col; c <= n; c++) {
                    M[r][c] -= f * M[col][c];
                }
            }
        }
    }
    return M.map((row, i) => row[n] / row[i]);
}

/**
 * Weighted non-linear least squares multilateration (Levenberg-Marquardt).
 *
 * Minimises sum w_i * (|x - p_i| - d_i)^2 with w_i = 1 / d_i^2, so near nodes (whose distance
 * estimate is far more reliable for BLE) dominate. Works with 3 nodes in 2D and >= 4 nodes that
 * are not coplanar in 3D.
 *
 * @param measurements node positions with measured distances
 * @param initial optional start value (e.g. last known position)
 * @returns the estimated position or null if fewer than 3 usable measurements exist
 */
export function multilaterate(measurements: Measurement[], initial?: Vec3): PositionResult | null {
    const ms = measurements
        .filter(m => Number.isFinite(m.distance) && m.distance >= 0 && m.pos.every(v => Number.isFinite(v)))
        // cap absurd distances so squared residuals cannot overflow to Infinity
        .map(m => ({ pos: m.pos, distance: Math.min(m.distance, MAX_DISTANCE) }));
    if (ms.length < 3) {
        return null;
    }
    const planar = isPlanar(ms.map(m => m.pos));
    const dims = planar ? 2 : 3;
    const zFixed = ms.reduce((s, m) => s + m.pos[2], 0) / ms.length;
    const weights = ms.map(m => 1 / Math.max(m.distance, MIN_DISTANCE) ** 2);

    // Start points: the given value (last position), the weighted centroid and the centroid shifted to
    // each side. With nodes on one line (a hallway) the centroid lies on the line, which is a saddle
    // point of the cost function; the shifted starts reach both mirror solutions.
    const ws = weights.reduce((a, b) => a + b, 0);
    const centroid: Vec3 = [0, 0, 0];
    ms.forEach((m, i) => {
        for (let k = 0; k < 3; k++) {
            centroid[k] += (m.pos[k] * weights[i]) / ws;
        }
    });
    const spread = Math.max(1, ms.reduce((s, m) => s + m.distance, 0) / ms.length);
    const starts: Vec3[] = [];
    if (initial && initial.every(v => Number.isFinite(v))) {
        starts.push([...initial]);
    }
    starts.push(centroid);
    for (const [dx, dy, dz] of [
        [0, 1, 0],
        [0, -1, 0],
        [1, 0, 0],
        [-1, 0, 0],
        ...(dims === 3 ? [[0, 0, 1] as const, [0, 0, -1] as const] : []),
    ]) {
        starts.push([centroid[0] + dx * spread, centroid[1] + dy * spread, centroid[2] + dz * spread]);
    }

    let best: { x: Vec3; cost: number } | null = null;
    for (const start of starts) {
        const x0: Vec3 = [...start];
        if (planar) {
            x0[2] = zFixed;
        }
        const res = solveFrom(ms, weights, x0, dims);
        if (!best || res.cost < best.cost - 1e-12) {
            best = res;
        }
        if (best.cost < 1e-12) {
            break;
        }
    }
    const x = best!.x;
    const rmse = Math.sqrt(
        ms.reduce((s, m) => {
            const r = norm([x[0] - m.pos[0], x[1] - m.pos[1], x[2] - m.pos[2]]) - m.distance;
            return s + r * r;
        }, 0) / ms.length,
    );
    return { position: x, rmse, used: ms.length, planar };
}

/**
 * Levenberg-Marquardt iterations from one start point.
 *
 * @param ms measurements
 * @param weights weight per measurement
 * @param start start point (z already fixed for 2D)
 * @param dims 2 or 3 solved coordinates
 * @returns solution and its weighted cost
 */
function solveFrom(ms: Measurement[], weights: number[], start: Vec3, dims: number): { x: Vec3; cost: number } {
    let x: Vec3 = [...start];
    const cost = (p: Vec3): number =>
        ms.reduce((s, m, i) => {
            const r = norm([p[0] - m.pos[0], p[1] - m.pos[1], p[2] - m.pos[2]]) - m.distance;
            return s + weights[i] * r * r;
        }, 0);

    let lambda = 1e-2;
    let current = cost(x);
    for (let iter = 0; iter < 100; iter++) {
        const JTJ = Array.from({ length: dims }, () => new Array<number>(dims).fill(0));
        const JTr = new Array<number>(dims).fill(0);
        ms.forEach((m, i) => {
            const diff: Vec3 = [x[0] - m.pos[0], x[1] - m.pos[1], x[2] - m.pos[2]];
            const dist = Math.max(norm(diff), 1e-6);
            const r = dist - m.distance;
            const J = diff.slice(0, dims).map(v => v / dist);
            for (let a = 0; a < dims; a++) {
                JTr[a] += weights[i] * J[a] * r;
                for (let b = 0; b < dims; b++) {
                    JTJ[a][b] += weights[i] * J[a] * J[b];
                }
            }
        });
        const A = JTJ.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-9 : v)));
        const step = solveLinear(
            A,
            JTr.map(v => -v),
        );
        if (!step || !step.every(v => Number.isFinite(v))) {
            break;
        }
        const candidate: Vec3 = [x[0] + step[0], x[1] + step[1], dims === 3 ? x[2] + step[2] : x[2]];
        const c = cost(candidate);
        if (c < current) {
            x = candidate;
            const improvement = current - c;
            current = c;
            lambda = Math.max(lambda / 3, 1e-7);
            if (improvement < 1e-10 && Math.hypot(...step) < 1e-5) {
                break;
            }
        } else {
            lambda *= 4;
            if (lambda > 1e7) {
                break;
            }
        }
    }
    return { x, cost: current };
}

/**
 * Simple per-axis Kalman filter with a random-walk (constant position) model.
 *
 * Process noise grows with elapsed time so a moving person is followed, while single outliers
 * from BLE noise are damped. The measurement noise is derived from the fit residual.
 */
export class PositionFilter {
    private x: Vec3 | null = null;
    private p: Vec3 = [0, 0, 0];
    private lastTs = 0;
    /** Raw position of the previous update if it was far away from the estimate (possible move). */
    private pendingMove: { z: Vec3; away: number } | null = null;

    /**
     * @param processNoise variance growth in m^2 per second (how fast a device may move)
     * @param minMeasurementNoise lower bound of the measurement variance in m^2
     * @param maxMeasurementNoise upper bound of the measurement variance in m^2 (an inconsistent fit must not freeze the filter)
     * @param moveThreshold metres: two consecutive raw positions this far from the estimate and close to each other are a real move
     */
    constructor(
        private processNoise = 0.1,
        private minMeasurementNoise = 1,
        private maxMeasurementNoise = 2.25,
        private moveThreshold = 1,
    ) {}

    /**
     * Feed a new raw position.
     *
     * @param z raw position
     * @param rmse residual of the fit, used as measurement uncertainty
     * @param ts timestamp in ms
     * @returns the filtered position
     */
    update(z: Vec3, rmse: number, ts: number = Date.now()): Vec3 {
        if (!z.every(v => Number.isFinite(v))) {
            // unusable measurement: keep the estimate
            return this.x ? [...this.x] : [...z];
        }
        if (!Number.isFinite(ts)) {
            ts = this.lastTs; // no usable time: treat as "no time passed"
        }
        const r = Math.min(
            Math.max(Number.isFinite(rmse) ? rmse * rmse : this.maxMeasurementNoise, this.minMeasurementNoise),
            this.maxMeasurementNoise,
        );
        if (this.x === null || ts - this.lastTs > 5 * 60_000) {
            return this.reset(z, r, ts);
        }
        const dt = Math.max(0, (ts - this.lastTs) / 1000);
        this.lastTs = ts;

        // Move detection: BLE noise rarely puts two consecutive fixes at the same far-away spot,
        // a person walking does. Jump instead of slowly following.
        const away = distance3(z, this.x);
        if (this.pendingMove && distance3(z, this.pendingMove.z) < Math.max(this.pendingMove.away / 2, 0.75)) {
            const p = this.pendingMove.z;
            return this.reset([(z[0] + p[0]) / 2, (z[1] + p[1]) / 2, (z[2] + p[2]) / 2], r, ts);
        }
        this.pendingMove = away > this.moveThreshold ? { z: [...z], away } : null;

        for (let k = 0; k < 3; k++) {
            const pPred = this.p[k] + this.processNoise * dt;
            const gain = pPred + r > 0 ? pPred / (pPred + r) : 1;
            this.x[k] = this.x[k] + gain * (z[k] - this.x[k]);
            this.p[k] = (1 - gain) * pPred;
        }
        return [...this.x];
    }

    private reset(z: Vec3, r: number, ts: number): Vec3 {
        this.x = [...z];
        this.p = [r, r, r];
        this.lastTs = ts;
        this.pendingMove = null;
        return [...this.x];
    }

    /** Last filtered position or null. */
    get position(): Vec3 | null {
        return this.x ? [...this.x] : null;
    }
}

/**
 * Median of a numeric array (used for calibration).
 *
 * @param values numbers
 * @returns median or NaN for an empty array
 */
export function median(values: number[]): number {
    if (values.length === 0) {
        return NaN;
    }
    const s = [...values].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
