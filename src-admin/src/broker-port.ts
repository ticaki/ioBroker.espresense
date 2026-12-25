/** Port of the built-in broker: when the setup may put its own proposal into the field */

/** Port in the settings of a new instance; any other was chosen by somebody */
export const DEFAULT_PORT = 1883;

/**
 * The usual port may be taken on this computer, so a free one is proposed to whoever just chose the built-in broker.
 * Never anything else: a stored or typed port is already entered in the receivers.
 *
 * @param settings settings as shown, saved or not
 * @param saved settings as stored
 * @param typed the user changed the port on this page
 * @returns true if the port may be replaced by a free one
 */
export function mayProposePort(
    settings: Record<string, unknown> | undefined,
    saved: Record<string, unknown> | undefined,
    typed: boolean,
): boolean {
    return (
        !typed &&
        settings?.MQTTUseServer === true &&
        saved?.MQTTUseServer !== true &&
        Number(settings.MQTTServerPort || DEFAULT_PORT) === DEFAULT_PORT
    );
}
