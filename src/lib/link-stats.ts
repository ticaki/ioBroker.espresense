/**
 * Hourly signal level between receivers (node or panel heard by node or panel): slow changes show humidity, moved
 * furniture and the like.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

const HOUR_MS = 3_600_000;
const MAX_LINKS = 500;
/** An hour with fewer readings says too little: with the usual scatter of 4-5 dB the value would be off by more than 1 dB */
const MIN_READINGS = 40;

export type LinkHour = {
    sender: string;
    receiver: string;
    /** mean of the middle half, dBm with one decimal */
    rssi: number;
    /** number of readings */
    n: number;
};

type Histogram = { n: number; bins: Map<number, number> };

type Link = { sender: string; receiver: string; lastHour: number; hours: Map<number, Histogram> };

/**
 * Mean without the lowest and highest quarter: somebody walking through the link pushes single readings far down.
 *
 * @param histogram readings in steps of 0.1 dB
 * @returns the mean in dBm with one decimal
 */
function middleMean(histogram: Histogram): number {
    const { n, bins } = histogram;
    const low = n / 4;
    const high = n - low;
    let seen = 0;
    let sum = 0;
    for (const [bin, count] of [...bins].sort((a, b) => a[0] - b[0])) {
        // part of this step that belongs to the middle half
        sum += bin * Math.max(0, Math.min(seen + count, high) - Math.max(seen, low));
        seen += count;
    }
    return Math.round(sum / (high - low)) / 10;
}

/** Collects the readings of every link per clock hour. */
export class LinkStats {
    private links = new Map<string, Link>();

    /**
     * @param minReadings an hour with fewer readings is not reported
     */
    constructor(private readonly minReadings = MIN_READINGS) {}

    /**
     * One reading of a link.
     *
     * @param sender cleaned id of the sending receiver
     * @param receiver cleaned room id
     * @param rssi dBm without receiver offset
     * @param t time of the reading
     */
    add(sender: string, receiver: string, rssi: number, t: number): void {
        if (!(rssi >= -127 && rssi < 20)) {
            return;
        }
        const hour = Math.floor(t / HOUR_MS);
        const key = `${sender}/${receiver}`;
        let link = this.links.get(key);
        if (!link) {
            if (this.links.size >= MAX_LINKS) {
                return;
            }
            link = { sender, receiver, lastHour: hour, hours: new Map() };
            this.links.set(key, link);
        }
        link.lastHour = Math.max(link.lastHour, hour);
        let histogram = link.hours.get(hour);
        if (!histogram) {
            histogram = { n: 0, bins: new Map() };
            link.hours.set(hour, histogram);
        }
        const bin = Math.round(rssi * 10);
        histogram.n++;
        histogram.bins.set(bin, (histogram.bins.get(bin) ?? 0) + 1);
    }

    /**
     * Hours that are over, each one only once.
     *
     * @param now current time
     * @returns the hours with enough readings, oldest first per link
     */
    take(now: number): LinkHour[] {
        const current = Math.floor(now / HOUR_MS);
        const result: LinkHour[] = [];
        for (const [key, link] of this.links) {
            for (const [hour, histogram] of [...link.hours].sort((a, b) => a[0] - b[0])) {
                if (hour >= current) {
                    continue;
                }
                link.hours.delete(hour);
                if (histogram.n >= this.minReadings) {
                    const { sender, receiver } = link;
                    result.push({ sender, receiver, rssi: middleMean(histogram), n: histogram.n });
                }
            }
            if (current - link.lastHour > 1) {
                this.links.delete(key);
            }
        }
        return result;
    }

    /**
     * The receiver was removed: its links in both directions are gone.
     *
     * @param receiver cleaned room id
     */
    remove(receiver: string): void {
        for (const [key, link] of this.links) {
            if (link.receiver === receiver || link.sender === `node_${receiver}`) {
                this.links.delete(key);
            }
        }
    }

    /** Number of links, for tests. */
    get size(): number {
        return this.links.size;
    }
}
