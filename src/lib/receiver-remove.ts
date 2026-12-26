/**
 * Removing an ESPresense node that does not exist any more: which messages the broker still stores for it.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

/** states below rooms.<id> the adapter creates itself, the node has no topic for them */
const OWN_STATES = [
    'devices',
    'max_distance_ioBroker',
    'occupancy',
    'positionsArray',
    'restart',
    'roomEnum',
    'unreach',
];

/**
 * Names under which the node reports, without a received message its cleaned id.
 *
 * @param id cleaned room id
 * @param seen received topics espresense/rooms/<name>/...
 * @returns the names
 */
export function nodeNames(id: string, seen: Iterable<string>): string[] {
    const names = new Set([...seen].map(topic => topic.split('/')[2]));
    return names.size ? [...names] : [id];
}

/**
 * Topics of a node whose stored messages have to be deleted: all received ones, and one for every state the node
 * filled, also in earlier runs. Nested states like telemetry come in one message.
 *
 * @param id cleaned room id
 * @param stateIds state ids without namespace
 * @param seen received topics espresense/rooms/<name>/...
 * @returns sorted topics
 */
export function receiverTopics(id: string, stateIds: string[], seen: Iterable<string> = []): string[] {
    const topics = new Set(seen);
    const names = nodeNames(id, topics);
    const prefix = `rooms.${id}.`;
    for (const stateId of stateIds) {
        const key = stateId.startsWith(prefix) ? stateId.slice(prefix.length).split('.')[0] : '';
        if (key && !OWN_STATES.includes(key)) {
            names.forEach(name => topics.add(`espresense/rooms/${name}/${key}`));
        }
    }
    return [...topics].sort();
}
