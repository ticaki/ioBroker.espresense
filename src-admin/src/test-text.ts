/** What the final test says about a room, in words: the same in the setup and on the floor plan */

import { EQUAL_SHARE, PASS_SHARE, type TestPart } from '../../src/lib/room-test';
import { learnDevice, type LearnStatus, type TestResult, type Translate } from './learn';

const PARTS: TestPart[] = ['still', 'carried'];

/** Rounded down: the number must not contradict the verdict. */
export const percent = (share: number, lang: string): string =>
    (Math.floor(share * 100 + 1e-9) / 100).toLocaleString(lang, { style: 'percent' });

/** The share that decides: both parts have to pass, results from before there were parts have only one. */
export const decidingShare = (test: TestResult): number =>
    test.still && test.carried ? Math.min(test.still.learned, test.carried.learned) : test.learned;

/**
 * The part that did not pass. Lying first: the recognition reacts slowly, so a mistake made there reaches into the time
 * the device is carried.
 */
export const weakPart = (test: TestResult): TestPart | undefined =>
    PARTS.find(p => (test[p]?.learned ?? 1) < PASS_SHARE);

/** The part in which the nearest receiver is clearly better, as in roomState() of src/lib/room-test.ts */
export const worsePart = (test: TestResult): TestPart | undefined =>
    PARTS.find(p => {
        const shares = test[p];
        return !!shares && Math.round((shares.learned - shares.nearest) * 100) / 100 < -2 * EQUAL_SHARE;
    });

/** Why the room is worse than without what was learned */
export function worseText(test: TestResult, t: Translate, lang: string): string {
    const part = worsePart(test);
    return part
        ? t(`suWorse_${part}`, { share: percent(test[part]?.nearest ?? 0, lang) })
        : t('suNearest', { share: percent(test.nearest, lang) });
}

/** How often the room was right, lying and carried */
export const sharesText = (test: TestResult, t: Translate, lang: string): string =>
    test.still && test.carried
        ? t('suShares', { still: percent(test.still.learned, lang), carried: percent(test.carried.learned, lang) })
        : t('suShare', { share: percent(test.learned, lang) });

/**
 * The result that counts for a room: of the device that is being learned, else the one with the lowest share.
 *
 * @param status state of learning
 * @param room id of the room
 * @returns undefined if it was not tested or has to be tested again
 */
export function testOf(status: LearnStatus, room: string): TestResult | undefined {
    const enumOf = (id: string): string | undefined => status.rooms.find(r => r.id === id)?.enumId;
    const own = enumOf(room);
    const tests = status.tests
        .filter(r => !r.outdated && (r.room === room || (!!own && enumOf(r.room) === own)))
        .sort((a, b) => decidingShare(a) - decidingShare(b));
    return tests.find(r => r.device === learnDevice(status)) ?? tests[0];
}
