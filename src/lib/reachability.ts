/**
 * Which receivers (ESPresense nodes and panels) cannot be reached.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

/** A receiver without any message for this long does not work, even if nobody reported it as offline. */
export const RECEIVER_TIMEOUT_MS = 5 * 60_000;

/**
 * A receiver is unreachable as soon as it is reported as offline, and after a while without any message. So a short
 * break of the broker is no failure of all receivers, and one that stopped before the start of the adapter is found too.
 */
export class Reachability {
    /** online: undefined = it did not report yet */
    private readonly receivers = new Map<string, { online: boolean | undefined; last: number }>();

    /**
     * @param now clock
     */
    constructor(private readonly now: () => number = Date.now) {}

    /**
     * A receiver known from an earlier run. From now on it has some time to report.
     *
     * @param receiver room id
     */
    expect(receiver: string): void {
        if (!this.receivers.has(receiver)) {
            this.receivers.set(receiver, { online: undefined, last: this.now() });
        }
    }

    /** All receivers that reported or are expected to. */
    get receiverIds(): string[] {
        return [...this.receivers.keys()];
    }

    /**
     * The receiver was reported as online or offline, or it just reported a device.
     *
     * @param receiver room id
     * @param online its status
     */
    status(receiver: string, online: boolean): void {
        this.receivers.set(receiver, { online, last: this.now() });
    }

    /**
     * Any other message of a receiver. It may be stored by the broker, so it does not make a receiver online.
     *
     * @param receiver room id
     */
    seen(receiver: string): void {
        const entry = this.receivers.get(receiver);
        if (entry?.online) {
            entry.last = this.now();
        }
    }

    /**
     * The receiver no longer exists.
     *
     * @param receiver room id
     */
    forget(receiver: string): void {
        this.receivers.delete(receiver);
    }

    /**
     * @param receiver room id
     * @returns undefined as long as nothing is known about it
     */
    unreachable(receiver: string): boolean | undefined {
        const entry = this.receivers.get(receiver);
        if (!entry) {
            return undefined;
        }
        if (entry.online === false || this.now() - entry.last > RECEIVER_TIMEOUT_MS) {
            return true;
        }
        return entry.online ? false : undefined;
    }
}
