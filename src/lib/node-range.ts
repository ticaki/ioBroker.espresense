/**
 * `max_distance` of the ESPresense nodes for learned rooms.
 *
 * A node does not report a device it calculates to be farther away than this, walls make that distance much too large.
 * Learned rooms need these weak readings, so the adapter switches the setting off (0), once per node. After that it
 * belongs to the user, who may limit it again.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

/** set: send 0 to the node; remember: it is off already; none: leave the node alone */
export type NodeRangeAction = 'set' | 'remember' | 'none';

/**
 * @param node cleaned room id
 * @param value reported `max_distance`
 * @param enabled learned rooms are switched on
 * @param isPanel the room is a NSPanel, the adapter handles its settings itself
 * @param done the default was applied to this node before
 */
export function nodeRangeAction(
    node: string,
    value: number,
    enabled: boolean,
    isPanel: boolean,
    done: boolean,
): NodeRangeAction {
    if (!enabled || done || isPanel || node === '*' || !Number.isFinite(value)) {
        return 'none';
    }
    return value === 0 ? 'remember' : 'set';
}
