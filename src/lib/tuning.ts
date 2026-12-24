/**
 * How quickly the adapter reacts: one profile for nodes, NSPanels and the adapter itself.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

export type Tuning = {
    /** report interval in ms */
    skipMs: number;
    /** smoothing of the signal strength in ms */
    windowMs: number;
    /** report earlier if the distance changed by this many metres */
    distance: number;
    /** messages are collected for this many seconds before the adapter calculates */
    handleS: number;
};

/**
 * `default` are the values of the node firmware, the nodes are reset to them. The other profiles keep its proportions:
 * the smoothing window holds three reports, the adapter calculates after every second one. With other numbers a window
 * holds two or three reports in turns, which makes the values unsteady by itself.
 */
const PROFILES: Record<string, Tuning> = {
    default: { skipMs: 5000, windowMs: 15_000, distance: 0.5, handleS: 10 },
    balanced: { skipMs: 3000, windowMs: 9000, distance: 0.5, handleS: 6 },
    fast: { skipMs: 2000, windowMs: 6000, distance: 0.3, handleS: 4 },
};

const limit = (value: unknown, def: number, min: number, max: number): number =>
    Math.min(Math.max(Number.isFinite(Number(value)) ? Number(value) : def, min), max);

type TuningConfig = Pick<
    ioBroker.AdapterConfig,
    'nodeTuning' | 'nodeSkipMs' | 'nodeRssiWindowMs' | 'nodeSkipDistance' | 'MQTTHandleInterval'
>;

/**
 * Values of the configured profile.
 *
 * @param config configuration of the instance
 * @returns the values, undefined if the adapter does not manage them
 */
export function tuningOf(config: Partial<TuningConfig>): Tuning | undefined {
    if (config.nodeTuning === 'custom') {
        return {
            skipMs: Math.round(limit(config.nodeSkipMs, 0, 0, 3_000_000)),
            windowMs: Math.round(limit(config.nodeRssiWindowMs || 15_000, 15_000, 100, 60_000)),
            distance: limit(config.nodeSkipDistance, 0, 0, 10),
            handleS: Math.max(Number(config.MQTTHandleInterval) || 0, 0),
        };
    }
    return config.nodeTuning ? PROFILES[config.nodeTuning] : undefined;
}

/**
 * Settings for the nodes. The profile `default` removes the values set by the adapter.
 *
 * @param config configuration of the instance
 * @returns payload per setting, undefined = send nothing
 */
export function nodeSettings(config: Partial<TuningConfig>): Record<string, string> | undefined {
    const tuning = tuningOf(config);
    if (!tuning) {
        return undefined;
    }
    const reset = config.nodeTuning === 'default';
    return {
        skip_ms: reset ? '' : String(tuning.skipMs),
        rssi_window_ms: reset ? '' : String(tuning.windowMs),
        skip_distance: reset ? '' : String(tuning.distance),
    };
}
