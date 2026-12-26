/**
 * All devices heard lately, for the selection in the admin. Kept in memory, the state `deviceDB` is only the copy for
 * the next start.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

/** the state is brought up to date at least this often, the time of the last report only needs to be roughly right */
export const DEVICE_LIST_INTERVAL_MS = 10 * 60_000;
/** a device not heard for this long is removed */
export const DEVICE_LIST_KEEP_MS = 5 * 60_000;

export type DeviceEntry = { name: string; lc: number };

export class DeviceList {
    devices: { [id: string]: DeviceEntry } = Object.create(null);
    private cycleStart: number;

    /**
     * @param now current time in ms
     */
    constructor(now: number = Date.now()) {
        this.cycleStart = now;
    }

    /**
     * Take over the list of an earlier run.
     *
     * @param json value of the state
     * @param now current time in ms
     */
    load(json: string, now: number = Date.now()): void {
        this.devices = Object.assign(Object.create(null), JSON.parse(json));
        this.cycleStart = now;
    }

    /**
     * A device reported.
     *
     * @param id device id
     * @param name its name
     * @param now current time in ms
     * @returns true if the list has to be written: new device or new name
     */
    see(id: string, name: string, now: number = Date.now()): boolean {
        const before = this.devices[id];
        this.devices[id] = { name, lc: now };
        return before?.name !== name;
    }

    /**
     * Is a device received at the moment? Devices the user did not choose have no states that would tell it.
     *
     * @param id device id
     * @param withinMs its last report is not older than this
     * @param now current time in ms
     * @returns true if it is
     */
    isReceived(id: string, withinMs: number, now: number = Date.now()): boolean {
        const device = this.devices[id];
        return !!device && now - device.lc <= withinMs;
    }

    /**
     * Remove the devices not heard lately.
     *
     * @param now current time in ms
     */
    prune(now: number = Date.now()): void {
        for (const [id, device] of Object.entries(this.devices)) {
            if (device.lc < now - DEVICE_LIST_KEEP_MS) {
                delete this.devices[id];
            }
        }
    }

    /**
     * Regular clean up.
     *
     * @param now current time in ms
     * @returns true every DEVICE_LIST_INTERVAL_MS, after old devices are removed: the list has to be written
     */
    maintain(now: number = Date.now()): boolean {
        if (now - this.cycleStart < DEVICE_LIST_INTERVAL_MS && now >= this.cycleStart) {
            return false;
        }
        this.cycleStart = now;
        this.prune(now);
        return true;
    }
}
