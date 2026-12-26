import type { Translate, WalkStepKind } from './learn';

/** The device lies this long after the start and after every return to the point (s): 10 s and some time to get there */
const LIE_S = 12;

/** What to do in a guided walk, step by step */
export const WALK_STEP_TEXTS = ['flWalkStep1', 'flWalkStep2', 'flWalkStep3', 'flWalkStep4', 'flWalkStep5'];

/** Button with which the user says that the next step begins */
export const STEP_BUTTONS: Record<WalkStepKind, string> = {
    round: 'flWalkRound',
    lying: 'flWalkLying',
    free: 'flWalkFree',
};

/**
 * Where a guided walk probably is: from the hints of the user and the time.
 *
 * @param elapsed seconds since the start
 * @param steps hints of the user
 */
export function guide(
    elapsed: number,
    steps: [number, WalkStepKind][],
): { current: number; next?: WalkStepKind; countdown: number } {
    const last = steps[steps.length - 1];
    const lying = steps.filter(s => s[1] === 'lying').length;
    if (steps.some(s => s[1] === 'free')) {
        return { current: 5, countdown: 0 };
    }
    if (!last) {
        const countdown = Math.max(Math.ceil(LIE_S - elapsed), 0);
        return { current: countdown ? 1 : 2, next: 'round', countdown };
    }
    if (last[1] === 'round') {
        return { current: lying ? 4 : 2, next: 'lying', countdown: 0 };
    }
    const countdown = Math.max(Math.ceil(LIE_S - (elapsed - last[0] / 1000)), 0);
    return lying < 2
        ? { current: countdown ? 3 : 4, next: 'round', countdown }
        : { current: countdown ? 4 : 5, next: 'free', countdown };
}

/**
 * A step in words, with the buttons that begin and end it: the rounds are only recognised by them.
 *
 * @param step number of the step, from 1 on
 * @param t translation
 * @param next button that is waited for, without it the step is only explained
 */
export function stepText(step: number, t: Translate, next?: WalkStepKind | 'none'): string {
    const begins = step === 2 || step === 4 ? 'round' : step === WALK_STEP_TEXTS.length ? 'free' : undefined;
    const walks = begins === 'round';
    return [
        begins && (!next || next === begins) && t('suPress', { button: t(STEP_BUTTONS[begins]) }),
        t(WALK_STEP_TEXTS[step - 1]),
        walks && (!next || next === 'lying') && t('suPressBack', { button: t(STEP_BUTTONS.lying) }),
    ]
        .filter(Boolean)
        .join(' ');
}
