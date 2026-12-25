/**
 * Raw signal strengths of the devices at all receivers, and which receivers are working.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import type { Signals } from './fingerprint';
import { RssiFilter } from './rssi-filter';

/** A single report of a receiver */
export type SignalReport = {
    /** raw signal strength without any correction in dBm */
    rssi: number;
    /** number of packets behind it */
    n: number;
    /** time of the last packet */
    t: number;
};

/**
 * Level below which an ESPresense node does not report a device: it is silent about devices it calculates to be farther
 * away than its max_distance, and that distance comes from the signal strength alone.
 *
 * @param rssi1m signal strength in 1 m the node uses for the device (dBm)
 * @param absorption path loss exponent of the node
 * @param maxDistance max_distance of the node in m, 0 = off
 * @param rxOffset correction of the receiver in dB, added by the node before it calculates the distance
 * @returns raw signal strength in dBm, undefined if the node reports everything or a value is unknown
 */
export function nodeFloor(
    rssi1m: number | undefined,
    absorption: number | undefined,
    maxDistance: number | undefined,
    rxOffset = 0,
): number | undefined {
    if (
        rssi1m === undefined ||
        absorption === undefined ||
        maxDistance === undefined ||
        ![rssi1m, absorption, maxDistance, rxOffset].every(Number.isFinite) ||
        maxDistance <= 0 ||
        absorption <= 0
    ) {
        return undefined;
    }
    return Math.round((rssi1m - 10 * absorption * Math.log10(maxDistance) - rxOffset) * 10) / 10;
}

/** A receiver without any message for this long does not work, even if nobody reported it as offline. */
const RECEIVER_TIMEOUT_MS = 5 * 60_000;

type Receiver = { online: boolean; since: number; last: number };
type Device = {
    since: number;
    last: number;
    /** raw: the report at `last` as it came */
    receivers: Map<string, { filter: RssiFilter; last: number; raw: number }>;
};

export class SignalTracker {
    private readonly receivers = new Map<string, Receiver>();
    private readonly devices = new Map<string, Device>();

    /**
     * @param staleMs a receiver without a report for this long does not hear the device
     * @param windowMs smoothing of reports that are not smoothed yet
     * @param works additional condition for a receiver, e.g. the scanner of a panel is switched on
     * @param now clock
     * @param limit level below which a receiver itself does not report a device, see nodeFloor
     */
    constructor(
        private readonly staleMs: number,
        private readonly windowMs: number,
        private readonly works: (receiver: string) => boolean = () => true,
        private readonly now: () => number = Date.now,
        private readonly limit: (deviceId: string, receiver: string) => number | undefined = () => undefined,
    ) {}

    /**
     * Level below which the receiver itself does not report the device now.
     *
     * @param deviceId cleaned device id
     * @param receiver room id
     * @returns dBm, undefined = no limit known
     */
    floor(deviceId: string, receiver: string): number | undefined {
        const floor = this.limit(deviceId, receiver);
        return floor !== undefined && Number.isFinite(floor) ? floor : undefined;
    }

    /**
     * A receiver announced itself as online or offline.
     *
     * @param receiver room id
     * @param online its status
     * @param since when it changed, if that was not just now
     */
    setOnline(receiver: string, online: boolean, since?: number): void {
        const now = this.now();
        const entry = this.receivers.get(receiver);
        if (!entry) {
            this.receivers.set(receiver, { online, since: since ?? now, last: now });
            return;
        }
        if (entry.online !== online || now - entry.last > RECEIVER_TIMEOUT_MS) {
            entry.online = online;
            entry.since = since ?? now;
        }
        entry.last = now;
    }

    /**
     * Any other message of a receiver. It may be stored by the broker, so it does not make a receiver online.
     *
     * @param receiver room id
     */
    seen(receiver: string): void {
        const entry = this.receivers.get(receiver);
        if (entry?.online) {
            this.setOnline(receiver, true);
        }
    }

    /**
     * The receiver no longer exists or belongs to somebody else.
     *
     * @param receiver room id
     */
    removeReceiver(receiver: string): void {
        this.receivers.delete(receiver);
        for (const device of this.devices.values()) {
            device.receivers.delete(receiver);
        }
    }

    isOnline(receiver: string): boolean {
        const entry = this.receivers.get(receiver);
        return !!entry?.online && this.now() - entry.last <= RECEIVER_TIMEOUT_MS && this.works(receiver);
    }

    /**
     * @param receiver room id
     * @returns since when it works without interruption, undefined if it does not
     */
    onlineFrom(receiver: string): number | undefined {
        return this.isOnline(receiver) ? this.receivers.get(receiver)?.since : undefined;
    }

    /**
     * An empty tracker that smooths like this one, to evaluate stored reports.
     *
     * @param now its clock
     * @param limit see constructor
     * @returns the tracker
     */
    fresh(now: () => number, limit: (deviceId: string, receiver: string) => number | undefined): SignalTracker {
        return new SignalTracker(this.staleMs, this.windowMs, () => true, now, limit);
    }

    /** All receivers seen since the start. */
    get receiverIds(): string[] {
        return [...this.receivers.keys()];
    }

    /**
     * Was the receiver working all the time since then?
     *
     * @param receiver room id
     * @param since time
     * @returns true if silence means that it did not hear the device
     */
    onlineSince(receiver: string, since: number): boolean {
        return this.isOnline(receiver) && (this.receivers.get(receiver)?.since ?? Infinity) <= since;
    }

    /**
     * Add a report.
     *
     * @param deviceId cleaned device id
     * @param receiver room id
     * @param report the report
     * @param smoothed true if the receiver itself already smooths (ESPresense node)
     */
    add(deviceId: string, receiver: string, report: SignalReport, smoothed: boolean): void {
        const now = this.now();
        let device = this.devices.get(deviceId);
        if (!device) {
            device = { since: now, last: now, receivers: new Map() };
            this.devices.set(deviceId, device);
        }
        device.last = now;
        let entry = device.receivers.get(receiver);
        if (!entry || report.t - entry.last > this.staleMs) {
            entry = { filter: new RssiFilter(smoothed ? this.windowMs / 3 : this.windowMs), last: report.t, raw: 0 };
            device.receivers.set(receiver, entry);
        }
        entry.filter.add(report);
        if (report.t >= entry.last) {
            entry.raw = report.rssi;
        }
        entry.last = Math.max(entry.last, report.t);
    }

    /**
     * Current signals of a device. Receivers that are offline, or not online for long enough to say that they do not
     * hear the device, are missing.
     *
     * @param deviceId cleaned device id
     * @param rawMs only the last report of each receiver counts, as it came and not older than this; missing: smoothed
     * @returns the signals
     */
    signals(deviceId: string, rawMs?: number): Signals {
        const result: Signals = {};
        const device = this.devices.get(deviceId);
        if (!device) {
            return result;
        }
        const limit = this.now() - Math.min(rawMs ?? this.staleMs, this.staleMs);
        for (const receiver of this.receivers.keys()) {
            if (!this.isOnline(receiver)) {
                continue;
            }
            const entry = device.receivers.get(receiver);
            const floor = this.floor(deviceId, receiver);
            if (entry && entry.last >= limit) {
                const rssi = rawMs === undefined ? entry.filter.value : entry.raw;
                result[receiver] = { heard: true, rssi, sd: 0, n: 1 };
            } else if (this.onlineSince(receiver, limit) && device.since <= limit) {
                result[receiver] = { heard: false };
            }
            if (floor !== undefined && result[receiver]) {
                result[receiver].floor = floor;
            }
        }
        return result;
    }

    /** Forget devices that are gone. Call regularly. */
    prune(): void {
        for (const [id, device] of this.devices) {
            if (this.now() - device.last > 2 * this.staleMs) {
                this.devices.delete(id);
            }
        }
        for (const [id, receiver] of this.receivers) {
            if (this.now() - receiver.last > 24 * 60 * 60_000) {
                this.removeReceiver(id);
            }
        }
    }

    /** Sizes of the tables, for tests. */
    get sizes(): { devices: number; receivers: number } {
        return { devices: this.devices.size, receivers: this.receivers.size };
    }
}
