/**
 * Calibration in 2 m distance: either the signal strength of the device or the offset of a receiver.
 *
 * Everything that touches ioBroker or MQTT goes through CalibrationHost, so the logic can be tested without them.
 */

import { weightedMedian } from './rssi-filter';

export const CALIBRATION_MS = 45_000;
/** Finished calibrations are shown in the admin this long. */
const KEEP_MS = 10 * 60_000;
const MAX_KEPT = 20;
const MIN_READINGS = 5;
/** A larger offset is no difference between receivers but a wrong distance or the wrong device (dB). */
const MAX_OFFSET_DB = 25;

/** What is corrected: the device (counts for all receivers) or the receiver (counts for all devices). */
export type CalibrationTarget = 'device' | 'offset';
export type CalibrationError = 'running' | 'notPanel' | 'notConnected' | 'few' | 'noRssi1m' | 'implausible' | 'failed';

export type CalibrationHost = {
    log: Pick<ioBroker.Logger, 'info' | 'warn'>;
    later(callback: () => void, ms: number): void;
    absorption(room: string): number;
    /** offset of a panel; undefined if the room is no panel */
    panelOffset(room: string): number | undefined;
    /** rssi@1m set for this device, if any */
    deviceRssi1m(device: string): number | undefined;
    /** can a result for the device be sent? */
    connected(): boolean;
    applyDevice(device: string, rssi1m: number): Promise<void>;
    applyOffset(room: string, offset: number): Promise<void>;
};

export type CalibrationInfo = {
    device: string;
    room: string;
    target: CalibrationTarget;
    status: 'running' | 'done' | 'failed';
    /** seconds */
    remaining: number;
    total: number;
    readings: number;
    before?: number;
    after?: number;
    error?: CalibrationError;
};

type Run = Omit<CalibrationInfo, 'remaining' | 'total' | 'readings'> & {
    end: number;
    samples: { value: number; weight: number }[];
    /** rssi@1m the receiver uses for the device */
    rssi1m?: number;
};

export class Calibrations {
    private readonly runs = new Map<string, Run>();

    constructor(
        private readonly host: CalibrationHost,
        private readonly now: () => number = Date.now,
    ) {}

    /**
     * Start to collect values.
     *
     * @param device cleaned device id
     * @param room cleaned room id of the receiver 2 m away
     * @param target what is corrected
     * @returns the reason if it is not possible
     */
    start(device: string, room: string, target: CalibrationTarget = 'device'): CalibrationError | undefined {
        const key = `${device}.${room}`;
        this.prune();
        if (this.runs.get(key)?.status === 'running') {
            this.host.log.warn(`Calibration for ${key} is already running`);
            return 'running';
        }
        if (target === 'offset' && this.host.panelOffset(room) === undefined) {
            return 'notPanel';
        }
        const run: Run = { device, room, target, status: 'running', end: this.now() + CALIBRATION_MS, samples: [] };
        this.runs.set(key, run);
        this.host.log.info(
            `Calibration ${key} started: device must be 2 m away from node ${room}, collecting ${CALIBRATION_MS / 1000} s`,
        );
        this.host.later(() => {
            this.finish(key, run).catch(e => {
                run.status = 'failed';
                run.error = 'failed';
                this.host.log.warn(`Calibration ${key} failed: ${e}`);
            });
        }, CALIBRATION_MS);
        return undefined;
    }

    /**
     * Value of a receiver, ignored unless a calibration is running.
     *
     * @param device cleaned device id
     * @param room cleaned room id
     * @param rssi corrected signal strength
     * @param n number of packets behind it
     * @param rssi1m rssi@1m the receiver uses for this device
     */
    add(device: string, room: string, rssi: number, n: number, rssi1m?: number): void {
        const run = this.runs.size ? this.runs.get(`${device}.${room}`) : undefined;
        if (run?.status === 'running') {
            run.samples.push({ value: rssi, weight: n });
            run.rssi1m = rssi1m ?? run.rssi1m;
        }
    }

    private async finish(key: string, run: Run): Promise<void> {
        const { device, room, samples } = run;
        const fail = (error: CalibrationError, text: string): void => {
            run.status = 'failed';
            run.error = error;
            this.host.log.warn(`Calibration ${key} aborted: ${text}`);
        };
        if (samples.length < MIN_READINGS) {
            return fail('few', `only ${samples.length} readings received`);
        }
        const absorption = this.host.absorption(room);
        const median = weightedMedian(samples);
        const loss = 10 * absorption * Math.log10(2);
        const text = `${samples.length} readings, median rssi ${median.toFixed(1)} dBm, absorption ${absorption}`;
        if (run.target === 'offset') {
            const before = this.host.panelOffset(room);
            if (before === undefined) {
                return fail('notPanel', `${room} is no panel`);
            }
            if (run.rssi1m === undefined) {
                return fail('noRssi1m', 'rssi@1m of the device is unknown');
            }
            const after = Math.round(before + run.rssi1m - loss - median);
            if (Math.abs(after) > MAX_OFFSET_DB) {
                return fail('implausible', `${text} -> offset ${after} dB is not plausible`);
            }
            this.host.log.info(`Calibration ${key}: ${text} -> rx_offset_rssi ${after} (was ${before})`);
            await this.host.applyOffset(room, after);
            Object.assign(run, { before, after });
        } else {
            if (!this.host.connected()) {
                return fail('notConnected', 'no connection to the MQTT broker');
            }
            const after = Math.round(median + loss);
            this.host.log.info(`Calibration ${key}: ${text} -> rssi@1m ${after}`);
            const before = this.host.deviceRssi1m(device) ?? run.rssi1m;
            await this.host.applyDevice(device, after);
            Object.assign(run, { before, after });
        }
        run.status = 'done';
    }

    /**
     * The receiver was removed.
     *
     * @param room cleaned room id
     */
    forget(room: string): void {
        for (const [key, run] of this.runs) {
            if (run.room === room) {
                this.runs.delete(key);
            }
        }
    }

    private prune(): void {
        for (const [key, run] of this.runs) {
            if (run.status !== 'running' && (this.now() - run.end > KEEP_MS || this.runs.size > MAX_KEPT)) {
                this.runs.delete(key);
            }
        }
    }

    /** Running and recently finished calibrations. */
    get list(): CalibrationInfo[] {
        this.prune();
        return [...this.runs.values()].map(({ end, samples, rssi1m: _rssi1m, ...run }) => ({
            ...run,
            remaining: run.status === 'running' ? Math.max(Math.ceil((end - this.now()) / 1000), 0) : 0,
            total: CALIBRATION_MS / 1000,
            readings: samples.length,
        }));
    }
}
