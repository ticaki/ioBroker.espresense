/** What is done and what comes next in the setup: derived from what the adapter knows, nothing of it is stored. */

import type { DeviceUse, LearnRoom, LearnStatus, PlanRoom, TestResult } from './learn';

export type StepId = 'connect' | 'device' | 'map' | 'rooms' | 'test';
export const SETUP_STEPS: StepId[] = ['connect', 'device', 'map', 'rooms', 'test'];

/** The step to unfold when the setup is opened by a link on another tab */
export const setupTarget: { step?: StepId } = {};

/** partly = it goes on, but something is missing; locked = a step before is missing */
export type StepState = 'open' | 'partly' | 'done' | 'locked';

export type MapKind = 'house' | 'image' | 'none';

export interface SetupRoom {
    key: string;
    /** learned room; without it is created with the first recording */
    room?: LearnRoom;
    /** receiver without a learned room */
    receiver?: string;
    name: string;
    floor?: string;
    /** nothing recorded in it for the device */
    missing: boolean;
    walks: number;
    seconds: number;
    points: number;
}

export interface SetupFacts {
    alive: boolean;
    connected?: boolean;
    receivers: { id: string; name: string; online: boolean; placed: boolean }[];
    /** devices are chosen and saved */
    chosen: boolean;
    map?: MapKind;
    learn?: LearnStatus;
    rooms: SetupRoom[];
    use?: DeviceUse;
    tests: TestResult[];
}

/**
 * Learned rooms and the rooms of all receivers that have none yet.
 *
 * @param learn state of learning
 * @param use what the adapter says about the rooms for the device
 * @param receiverName name of a receiver
 */
export function setupRooms(
    learn: LearnStatus,
    use: DeviceUse | undefined,
    receiverName: (id: string) => string,
): SetupRoom[] {
    const inPlan = new Set((learn.planRooms ?? []).filter(p => p.room).flatMap(p => p.receivers));
    const enums = new Set(learn.rooms.flatMap(r => (r.enumId ? [r.enumId] : [])));
    const open = learn.receivers.filter(
        (r, i) =>
            !inPlan.has(r.id) &&
            !learn.rooms.some(l => l.id === r.id) &&
            // two receivers in one room: it is learned only once
            !(r.enumId && (enums.has(r.enumId) || learn.receivers.findIndex(o => o.enumId === r.enumId) < i)),
    );
    const state = (id: string): string | undefined => use?.rooms.find(r => r.room === id)?.state;
    return [
        ...learn.rooms.map((room): SetupRoom => {
            const walks = learn.walks.filter(w => w.room === room.id);
            const points = learn.points.filter(p => p.room === room.id).length;
            return {
                key: room.id,
                room,
                name: room.name,
                floor: room.floor,
                missing: state(room.id) === undefined ? !walks.length && !points : state(room.id) === 'record',
                walks: walks.length,
                seconds: walks.reduce((sum, w) => sum + w.seconds, 0),
                points,
            };
        }),
        ...open.map(r => ({
            key: r.id,
            receiver: r.id,
            name: receiverName(r.id),
            missing: true,
            walks: 0,
            seconds: 0,
            points: 0,
        })),
    ];
}

/** Rooms of the floor plan that are not learned yet; the small ones (e.g. a closet) only if they are asked for */
export const openPlanRooms = (learn: LearnStatus | undefined): PlanRoom[] =>
    (learn?.planRooms ?? []).filter(p => !p.room);

/** Rooms the final test still has to visit */
export const untested = (use: DeviceUse | undefined): string[] =>
    (use?.rooms ?? []).filter(r => r.state === 'test' || r.state === 'retest').map(r => r.room);

/** A room is fine if the test found it and the nearest receiver would not have been better. */
export function roomFits(facts: Pick<SetupFacts, 'use' | 'tests'>, room: string): boolean {
    const state = facts.use?.rooms.find(r => r.room === room)?.state;
    return (state === 'better' || state === 'same') && facts.tests.some(t => t.room === room && t.verdict === 'pass');
}

/** Enough receivers to learn rooms; right after a start not all of them have reported yet */
export const enoughReceivers = (facts: SetupFacts): boolean =>
    !facts.learn || facts.learn.setup.enough || facts.receivers.length >= facts.learn.setup.needed;

export function stepStates(facts: SetupFacts): Record<StepId, StepState> {
    const { learn, use } = facts;
    const connect = facts.alive && !!facts.connected && facts.receivers.length > 0;
    const enough = enoughReceivers(facts);
    const placed = facts.receivers.filter(r => r.placed).length;
    const map: StepState =
        facts.map === undefined
            ? 'open'
            : facts.map === 'none' || placed === facts.receivers.length
              ? 'done'
              : placed >= (learn?.setup.needed ?? 3)
                ? 'partly'
                : 'open';
    const rooms: StepState =
        facts.rooms.length < (learn?.needed.rooms ?? 2) || facts.rooms.some(r => r.missing) ? 'open' : 'done';
    const all = use?.rooms ?? [];
    const test: StepState =
        all.length > 0 && all.every(r => roomFits(facts, r.room)) && use?.on ? 'done' : use?.on ? 'partly' : 'open';
    // without a valid broker the adapter knows nothing about devices and rooms
    const locked = (state: StepState): StepState => (enough && learn ? state : 'locked');
    return {
        connect: connect ? 'done' : 'open',
        device: facts.chosen ? 'done' : learn ? 'open' : 'locked',
        map: locked(map),
        rooms: locked(rooms),
        test: locked(rooms === 'open' && !learn?.testable ? 'locked' : test),
    };
}

/** The step that is unfolded without a choice of the user */
export function nextStep(states: Record<StepId, StepState>): StepId | undefined {
    return SETUP_STEPS.find(s => states[s] === 'open');
}
