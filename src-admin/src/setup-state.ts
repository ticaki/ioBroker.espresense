/** What is done and what comes next in the setup: derived from what the adapter knows, nothing of it is stored. */

import type { DeviceUse, LearnRoom, LearnStatus, PlanRoom, TestResult } from './learn';

export type StepId = 'connect' | 'device' | 'map' | 'rooms' | 'test';
export const SETUP_STEPS: StepId[] = ['connect', 'device', 'map', 'rooms', 'test'];

/** The step to unfold when the setup is opened by a link on another tab, and what of it is meant */
export const setupTarget: { step?: StepId; notHome?: boolean } = {};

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
    receivers: {
        id: string;
        name: string;
        online: boolean;
        placed: boolean;
        /** the user said that it has no place on this map */
        offMap?: boolean;
    }[];
    /** devices are chosen and saved */
    chosen: boolean;
    map?: MapKind;
    learn?: LearnStatus;
    rooms: SetupRoom[];
    use?: DeviceUse;
    tests: TestResult[];
    /** devices the final test is for: the chosen ones, without a choice the one that is being learned */
    devices: string[];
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

/**
 * How far a device is with the final test. good = on and every room fits; partly = on, but not every room; untested = no
 * test yet; open = some rooms are left; failed = all tested, not better than the nearest receiver; off = the user does not
 * want it.
 */
export type DeviceStand = 'good' | 'partly' | 'untested' | 'open' | 'failed' | 'off';

/**
 * How far a device is with the final test. The adapter only names devices with recordings, tests or a decision.
 *
 * @param learn state of learning
 * @param device cleaned device id
 */
export function deviceStand(
    learn: Pick<LearnStatus, 'devices' | 'tests' | 'enabled'>,
    device: string,
): { stand: DeviceStand; open: number; total: number } {
    const use = learn.devices.find(d => d.device === device);
    const tests = learn.tests.filter(t => t.device === device);
    const rooms = use?.rooms ?? learn.devices[0]?.rooms ?? [];
    const open = use ? rooms.filter(r => ['record', 'test', 'retest'].includes(r.state)).length : rooms.length;
    const stand = (): DeviceStand => {
        if (use?.on ?? learn.enabled) {
            return rooms.length > 0 && rooms.every(r => roomFits({ use, tests }, r.room)) ? 'good' : 'partly';
        }
        if (use?.by === 'user') {
            return 'off';
        }
        return !tests.length ? 'untested' : open ? 'open' : 'failed';
    };
    return { stand: stand(), open, total: rooms.length };
}

/** Device and room of every test that fits, for the devices given */
export const fittingTests = (
    learn: Pick<LearnStatus, 'devices' | 'tests'>,
    devices: string[],
): { device: string; room: string }[] =>
    devices.flatMap(device => {
        const use = learn.devices.find(d => d.device === device);
        const tests = learn.tests.filter(t => t.device === device);
        return tests.filter(t => roomFits({ use, tests }, t.room)).map(({ room }) => ({ device, room }));
    });

/**
 * Rooms whose test does not fit any more because of a new recording. Those that have to be tested again are no such
 * rooms, nothing is known of them.
 *
 * @param learn state of learning, after the tests were calculated again
 * @param before what fitted before
 */
export function spoiledRooms(
    learn: Pick<LearnStatus, 'devices' | 'tests'>,
    before: { device: string; room: string }[],
): string[] {
    const now = fittingTests(learn, [...new Set(before.map(b => b.device))]);
    const state = (device: string, room: string): string | undefined =>
        learn.devices.find(d => d.device === device)?.rooms.find(r => r.room === room)?.state;
    return [
        ...new Set(
            before
                .filter(b => !now.some(n => n.device === b.device && n.room === b.room))
                .filter(b => ['worse', 'same', 'better'].includes(state(b.device, b.room) ?? ''))
                .map(b => b.room),
        ),
    ];
}

/**
 * Is a room on the map? One without a receiver is taken to be on an image, in a plan of 3D Home its outline is missing.
 *
 * @param facts what is known
 * @param room learned room
 */
export function onMap(facts: SetupFacts, room: string): 'yes' | 'no' | 'unsure' {
    const { learn, map } = facts;
    if (map === undefined || map === 'none') {
        return 'no';
    }
    const own = learn?.rooms.find(r => r.id === room)?.enumId;
    const receivers = facts.receivers.filter(
        r => r.id === room || (!!own && !!learn?.receivers.some(l => l.id === r.id && l.enumId === own)),
    );
    if (learn?.planRooms?.some(p => p.room === room) || receivers.some(r => r.placed)) {
        return 'yes';
    }
    if (!receivers.length) {
        return map === 'image' ? 'yes' : 'unsure';
    }
    // an image has no outlines: the user may only not have placed the receiver yet
    return map === 'house' || receivers.every(r => r.offMap) ? 'no' : 'unsure';
}

/** Finished only if it is for every chosen device; one the user does not want to learn does not count. */
function testState(learn: LearnStatus, devices: string[]): StepState {
    const stands = devices.map(d => deviceStand(learn, d).stand).filter(s => s !== 'off');
    return stands.length > 0 && stands.every(s => s === 'good')
        ? 'done'
        : stands.includes('partly')
          ? 'partly'
          : 'open';
}

/** Enough receivers to learn rooms; right after a start not all of them have reported yet */
export const enoughReceivers = (facts: SetupFacts): boolean =>
    !facts.learn || facts.learn.setup.enough || facts.receivers.length >= facts.learn.setup.needed;

export function stepStates(facts: SetupFacts): Record<StepId, StepState> {
    const { learn } = facts;
    const connect = facts.alive && !!facts.connected && facts.receivers.length > 0;
    const enough = enoughReceivers(facts);
    const placed = facts.receivers.filter(r => r.placed).length;
    const unplaced = facts.receivers.filter(r => !r.placed && !r.offMap).length;
    const map: StepState =
        facts.map === undefined
            ? 'open'
            : facts.map === 'none' || (!unplaced && placed > 0)
              ? 'done'
              : placed >= (learn?.setup.needed ?? 3)
                ? 'partly'
                : 'open';
    const rooms: StepState =
        facts.rooms.length < (learn?.needed.rooms ?? 2) || facts.rooms.some(r => r.missing) ? 'open' : 'done';
    const test = learn ? testState(learn, facts.devices) : 'open';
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
