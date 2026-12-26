/**
 * Names of states that changed with a version. Objects from before get the new name, one the user gave stays.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

/** Earlier names by the last part of the id: in all languages, and the key if there was no translation */
const FORMER_NAMES: { [state: string]: string[] } = {
    // was taken for "at home", but only tells that the device is received
    presense: [
        'genericStateObjects.presense',
        'Presense',
        'Anwesenheit',
        'Присутствие',
        'Presença',
        'Aanwezigheid',
        'Présence',
        'Presenza',
        'Presencia',
        'Obecność',
        'Присутність',
        '在场',
    ],
};

const lastPart = (id: string): string => id.slice(id.lastIndexOf('.') + 1);
const texts = (name: ioBroker.StringOrTranslated): string[] =>
    typeof name === 'string' ? [name] : Object.values<string>(name);

/**
 * @param id id of a state
 * @returns true if its name changed with a version: an existing object is only renamed by newName()
 */
export const isRenamed = (id: string): boolean => Object.hasOwn(FORMER_NAMES, lastPart(id));

/**
 * New name of an existing object.
 *
 * @param id id of the state
 * @param name name of the object
 * @param current name the adapter gives new objects
 * @returns the new name, undefined if the object keeps its own: it is up to date or was given by the user
 */
export function newName(
    id: string,
    name: ioBroker.StringOrTranslated | undefined,
    current: ioBroker.StringOrTranslated,
): ioBroker.StringOrTranslated | undefined {
    if (!isRenamed(id)) {
        return undefined;
    }
    const wanted = texts(current);
    const former = FORMER_NAMES[lastPart(id)];
    const has = texts(name ?? '').filter(text => !!text);
    if (has.some(text => !former.includes(text) && !wanted.includes(text))) {
        return undefined;
    }
    return has.length === wanted.length && has.every(text => wanted.includes(text)) ? undefined : current;
}
