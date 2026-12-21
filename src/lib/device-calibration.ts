/**
 * One-time calibration of a device: it lies at one spot in 8 positions, display up and down, its top pointing in four
 * directions. Every device is calibrated at the same spot, the position of the spot does not matter. The mean over the 8
 * positions per receiver is the signature of the device there; the difference of two signatures is how much louder one
 * device is than the other. The spread over the 8 positions shows how much the device depends on how it lies.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import type { Signals } from './fingerprint';

export const CALIBRATION_STEPS = 8;
/** Duration of one position (ms); a lying device is quiet. */
export const CALIBRATION_STEP_MS = 25_000;
/** A receiver has to hear the device in this many positions to count. */
const HEARD_IN = 6;
/** Fewer receivers that count are no calibration. */
const MIN_RECEIVERS = 3;

export type DeviceCalibration = {
    /** signals per position, null = not recorded yet */
    steps: (Signals | null)[];
    /** mean RSSI per receiver over the positions; set once all positions are recorded */
    signature?: { [receiver: string]: number };
    /** spread over the positions (dB) */
    spread?: number;
    /** time of the last position */
    time?: number;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const round1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * Read stored calibrations.
 *
 * @param raw stored value
 * @returns valid calibrations
 */
export function parseCalibrations(raw: unknown): { [device: string]: DeviceCalibration } {
    const result: { [device: string]: DeviceCalibration } = {};
    if (!isRecord(raw)) {
        return result;
    }
    for (const [device, c] of Object.entries(raw).slice(0, 50)) {
        if (!isRecord(c) || !Array.isArray(c.steps)) {
            continue;
        }
        const steps: (Signals | null)[] = Array.from({ length: CALIBRATION_STEPS }, (_, i) => {
            const s = (c.steps as unknown[])[i];
            if (!isRecord(s)) {
                return null;
            }
            const signals: Signals = {};
            for (const [receiver, v] of Object.entries(s)) {
                if (isRecord(v) && v.heard === false) {
                    signals[receiver] = { heard: false };
                } else if (isRecord(v) && [v.rssi, v.sd, v.n].every(n => typeof n === 'number' && Number.isFinite(n))) {
                    signals[receiver] = { heard: true, rssi: v.rssi as number, sd: v.sd as number, n: v.n as number };
                }
            }
            return signals;
        });
        result[device] = { steps, ...(Number.isFinite(c.time) ? { time: c.time as number } : {}), ...summary(steps) };
    }
    return result;
}

/**
 * Signature and spread, as soon as all positions are recorded.
 *
 * @param steps signals per position
 * @returns undefined values if not complete or heard by too few receivers
 */
export function summary(steps: (Signals | null)[]): Pick<DeviceCalibration, 'signature' | 'spread'> {
    if (steps.length < CALIBRATION_STEPS || steps.some(s => !s)) {
        return {};
    }
    const receivers = new Set(steps.flatMap(s => Object.keys(s ?? {})));
    const signature: { [receiver: string]: number } = {};
    let variance = 0;
    for (const receiver of receivers) {
        const values = steps.flatMap(s => {
            const v = s?.[receiver];
            return v?.heard ? [v.rssi] : [];
        });
        if (values.length < HEARD_IN) {
            continue;
        }
        const mean = values.reduce((a, b) => a + b, 0) / values.length;
        signature[receiver] = round1(mean);
        variance += values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
    }
    const count = Object.keys(signature).length;
    if (count < MIN_RECEIVERS) {
        return {};
    }
    return { signature, spread: round1(Math.sqrt(variance / count)) };
}

/**
 * How much louder a device is than another one, both calibrated at the same spot.
 *
 * @param device signature of the device
 * @param reference signature of the other one
 * @returns dB; undefined if fewer than three receivers heard both
 */
export function offsetBetween(
    device: { [receiver: string]: number },
    reference: { [receiver: string]: number },
): number | undefined {
    const common = Object.keys(device).filter(r => reference[r] !== undefined);
    if (common.length < MIN_RECEIVERS) {
        return undefined;
    }
    return round1(common.reduce((sum, r) => sum + device[r] - reference[r], 0) / common.length);
}
