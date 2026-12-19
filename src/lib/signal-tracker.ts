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

/** A receiver without any message for this long does not work, even if nobody reported it as offline. */
const RECEIVER_TIMEOUT_MS = 5 * 60_000;

type Receiver = { online: boolean; since: number; last: number };
type Device = { since: number; last: number; receivers: Map<string, { filter: RssiFilter; last: number }> };

export class SignalTracker {
    private readonly receivers = new Map<string, Receiver>();
    private readonly devices = new Map<string, Device>();

    /**
     * @param staleMs a receiver without a report for this long does not hear the device
     * @param windowMs smoothing of reports that are not smoothed yet
     * @param works additional condition for a receiver, e.g. the scanner of a panel is switched on
     * @param now clock
     */
    constructor(
        private readonly staleMs: number,
        private readonly windowMs: number,
        private readonly works: (receiver: string) => boolean = () => true,
        private readonly now: () => number = Date.now,
    ) {}

    /**
     * A receiver announced itself as online or offline.
     *
     * @param receiver room id
     * @param online its status
     */
    setOnline(receiver: string, online: boolean): void {
        const now = this.now();
        const entry = this.receivers.get(receiver);
        if (!entry) {
            this.receivers.set(receiver, { online, since: now, last: now });
            return;
        }
        if (entry.online !== online || now - entry.last > RECEIVER_TIMEOUT_MS) {
            entry.online = online;
            entry.since = now;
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
            entry = { filter: new RssiFilter(smoothed ? this.windowMs / 3 : this.windowMs), last: report.t };
            device.receivers.set(receiver, entry);
        }
        entry.filter.add(report);
        entry.last = Math.max(entry.last, report.t);
    }

    /**
     * Current signals of a device. Receivers that are offline, or not online for long enough to say that they do not
     * hear the device, are missing.
     *
     * @param deviceId cleaned device id
     * @returns the signals
     */
    signals(deviceId: string): Signals {
        const result: Signals = {};
        const device = this.devices.get(deviceId);
        if (!device) {
            return result;
        }
        const limit = this.now() - this.staleMs;
        for (const receiver of this.receivers.keys()) {
            if (!this.isOnline(receiver)) {
                continue;
            }
            const entry = device.receivers.get(receiver);
            if (entry && entry.last >= limit) {
                result[receiver] = { heard: true, rssi: entry.filter.value, sd: 0, n: 1 };
            } else if (this.onlineSince(receiver, limit) && device.since <= limit) {
                result[receiver] = { heard: false };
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
