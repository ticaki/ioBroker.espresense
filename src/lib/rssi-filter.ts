/**
 * Smoothing of the RSSI reports of one device at one panel, and the distance derived from them.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

export type RssiSample = {
    /** time of the last packet in ms */
    t: number;
    /** median RSSI in dBm */
    rssi: number;
    /** number of packets */
    n: number;
};

/** Values farther away from the median are outliers, in dB. */
const OUTLIER_DB = 5;
/** Up to this deviation the slow smoothing is used, in dB ... */
const CALM_DB = 3;
/** ... and from this one on the new value is taken at once. */
const JUMP_DB = 6;

/**
 * Median of weighted values.
 *
 * @param values value and weight
 * @returns the value at half of the total weight, the mean of two if it lies between them; NaN without values
 */
export function weightedMedian(values: { value: number; weight: number }[]): number {
    const sorted = values.filter(v => v.weight > 0).sort((a, b) => a.value - b.value);
    const half = sorted.reduce((sum, v) => sum + v.weight, 0) / 2;
    let sum = 0;
    for (let i = 0; i < sorted.length; i++) {
        sum += sorted[i].weight;
        if (sum > half) {
            return sorted[i].value;
        }
        if (sum === half) {
            return (sorted[i].value + sorted[i + 1].value) / 2;
        }
    }
    return NaN;
}

/**
 * Variance of weighted values.
 *
 * @param values value and weight
 * @returns the variance, 0 without values
 */
export function weightedVariance(values: { value: number; weight: number }[]): number {
    const total = values.reduce((sum, v) => sum + v.weight, 0);
    if (total <= 0) {
        return 0;
    }
    const mean = values.reduce((sum, v) => sum + v.value * v.weight, 0) / total;
    return values.reduce((sum, v) => sum + v.weight * (v.value - mean) ** 2, 0) / total;
}

/**
 * Distance from a signal strength (log-distance path loss model).
 *
 * @param rssi1m RSSI in 1 m
 * @param rssi corrected RSSI
 * @param absorption path loss exponent
 * @returns distance in m
 */
export function rssiToDistance(rssi1m: number, rssi: number, absorption: number): number {
    return 10 ** ((rssi1m - rssi) / (10 * absorption));
}

/**
 * Mean around the weighted median of a time window (drops outliers), followed by an exponential smoothing that
 * gets faster with the deviation: calm for a lying device, about half a window for a change of the room.
 */
export class RssiFilter {
    private samples: RssiSample[] = [];
    private smoothed: number | undefined;
    private updatedAt = 0;

    /** @param windowMs length of the window */
    constructor(private readonly windowMs: number) {}

    /**
     * Add a report.
     *
     * @param sample the report; older ones than the last are sorted in
     */
    add(sample: RssiSample): void {
        this.samples.push(sample);
        this.samples.sort((a, b) => a.t - b.t);
        const latest = this.samples[this.samples.length - 1].t;
        this.samples = this.samples.filter(s => s.t > latest - this.windowMs);
        const target = this.center;
        if (this.smoothed === undefined) {
            this.smoothed = target;
        } else {
            const deviation = Math.abs(target - this.smoothed);
            const speed = Math.min(Math.max((deviation - CALM_DB) / (JUMP_DB - CALM_DB), 0), 1);
            const tau = (this.windowMs / 2) * (1 - speed);
            const dt = Math.max(latest - this.updatedAt, 0);
            this.smoothed += (target - this.smoothed) * (tau > 0 ? 1 - Math.exp(-dt / tau) : 1);
        }
        this.updatedAt = latest;
    }

    /** Smoothed RSSI without any correction, NaN before the first report. */
    get value(): number {
        return this.smoothed ?? NaN;
    }

    /** Median of the window. */
    get median(): number {
        return weightedMedian(this.samples.map(s => ({ value: s.rssi, weight: s.n })));
    }

    /** Mean of the values near the median: without outliers, but finer than the whole numbers of the reports. */
    private get center(): number {
        const median = this.median;
        const near = this.samples.filter(s => Math.abs(s.rssi - median) <= OUTLIER_DB);
        const weight = near.reduce((sum, s) => sum + s.n, 0);
        return weight ? near.reduce((sum, s) => sum + s.rssi * s.n, 0) / weight : median;
    }

    /** Variance of the RSSI values in the window. */
    get variance(): number {
        return weightedVariance(this.samples.map(s => ({ value: s.rssi, weight: s.n })));
    }

    /**
     * Variance of the distances in the window.
     *
     * @param toDistance RSSI without correction -> distance
     * @returns the variance
     */
    distanceVariance(toDistance: (rssi: number) => number): number {
        return weightedVariance(this.samples.map(s => ({ value: toDistance(s.rssi), weight: s.n })));
    }

    /**
     * Mean time between two packets in the window.
     *
     * @param reportMs time covered by a single report, used as long as there is only one
     * @returns the interval in ms
     */
    interval(reportMs: number): number {
        const first = this.samples[0];
        const last = this.samples[this.samples.length - 1];
        if (!first) {
            return 0;
        }
        if (last.t === first.t) {
            return reportMs / this.samples.reduce((sum, s) => sum + s.n, 0);
        }
        return (last.t - first.t) / this.samples.slice(1).reduce((sum, s) => sum + s.n, 0);
    }
}
