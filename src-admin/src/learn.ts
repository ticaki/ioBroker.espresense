/** Answers of the adapter about learned points, see src/lib/learning.ts and src/lib/calibration.ts */

import { LOOK_COLORS, type DeviceIcon, type DeviceLook } from '../../src/lib/device-looks';
import type { House, HousePlacement } from '../../src/lib/house-plan';
import type { RoomQuality } from '../../src/lib/room-quality';
import type { RoomState, RoomTest, TestPart } from '../../src/lib/room-test';
import type { ObstacleLevel } from '../../src/lib/wall-model';

export type RoomSize = 'small' | 'medium' | 'large';
export type Quality = 'good' | 'few' | 'moved';
/** Remembered by the adapter. The setup only knows "rooms": the question about the plan is answered. */
export type LearnStep = 'prepare' | 'rooms' | 'record' | 'check' | 'enable';

export interface LearnRoom {
    id: string;
    name: string;
    receiver: boolean;
    size: RoomSize;
    target: number;
    /** room of ioBroker */
    enumId?: string;
    floor?: string;
    /** how well the room is found again, missing until checked */
    quality?: RoomQuality;
}

export type Signals = Record<string, { heard: true; rssi: number; sd: number; n: number } | { heard: false }>;

export interface LearnPoint {
    id: string;
    room: string;
    x: number;
    y: number;
    floor?: string;
    /** height above the floor (m) */
    z?: number;
    signals: Signals;
    time: number;
    device: string;
    quality: Quality;
    /** without this point its place is taken for this room */
    conflict?: string;
}

interface Place {
    room: string;
    x: number;
    y: number;
    floor?: string;
    z?: number;
    device: string;
    replaces?: string;
}

export type WalkStepKind = 'round' | 'lying' | 'free';

/** A recorded walk without its raw values, see src/lib/walks.ts */
export interface WalkInfo {
    id: string;
    room: string;
    device: string;
    start: number;
    seconds: number;
    note?: string;
    /** reports per receiver */
    reports: Record<string, number>;
    /** number of places marked by the user */
    marks: number;
    /** a guided walk from a learned point */
    anchored: boolean;
    /** carrying height of a guided walk */
    height?: number;
    /** recognised rounds of a guided walk, without any it tells nothing for the position */
    rounds?: number;
}

/** Way of the device in the guided walks of a room, see src/lib/learning.ts */
export interface Route {
    room: string;
    /** learned point it starts at, only in routes of earlier versions */
    anchor?: string;
    start?: { x: number; y: number; floor?: string };
    points: [number, number][];
}

/** Use of the learned rooms for a device */
export interface DeviceUse {
    device: string;
    /** what was learned is used for it */
    on: boolean;
    by?: 'test' | 'user' | 'all';
    ready: boolean;
    /** everything fits, but it is switched off */
    offer: boolean;
    /** every learned room and every receiver without one */
    rooms: { room: string; state: RoomState }[];
}

/** Result of the final test, see src/lib/room-test.ts */
export type TestResult = RoomTest & { outdated: boolean };

export interface LearnLive {
    byDistance: string;
    room: string;
    learned: boolean;
    trust: number;
    position?: [number, number];
    uncertainty?: number;
    /** best rooms, fit in percent */
    rooms?: { room: string; fit: number }[];
}

/** Room of the floor plan of home3d */
export interface PlanRoom {
    id: string;
    name: string;
    floor?: string;
    area: number;
    /** recommended number of points */
    points: number;
    small: boolean;
    /** learned room */
    room?: string;
    /** receiver to take over together with the room */
    receiver?: string;
    receivers: string[];
    /** good places for the next points */
    places: [number, number][];
}

export interface HouseChoice {
    instance: string;
    project: string;
    plan: string;
    floor: string;
    name: string;
}

/** Floor plan of home3d, see src/lib/house-source.ts */
export interface HouseStatus {
    rev: number;
    problem?: 'missing' | 'unreadable';
    placement?: HousePlacement;
    onlyPoints?: boolean;
    walls?: boolean;
    withoutPoints?: boolean;
    levels?: { [obstacle: string]: ObstacleLevel };
    /** floor per receiver, all others hang on the base floor */
    receivers?: { [receiver: string]: string };
    /** lower left corner of the base floor at 0,0 */
    house?: House;
}

export interface LearnStatus {
    rev: number;
    /** connected with the MQTT broker */
    connected?: boolean;
    setup: { receivers: number; online: number; needed: number; enough: boolean };
    /** old switch for all devices without an entry of their own */
    enabled: boolean;
    devices: DeviceUse[];
    usable: boolean;
    /** enough rooms with recordings for a test */
    testable: boolean;
    needed: { points: number; rooms: number; receivers: number };
    rooms: LearnRoom[];
    points: LearnPoint[];
    walks: WalkInfo[];
    /** walks where the device is still received but nobody is at home; the room is NOT_HOME */
    notHome: WalkInfo[];
    routes: Route[];
    /** devices that are received, but have been sounding like the walks outside for some seconds */
    outside?: string[];
    /** walk in progress, times in seconds */
    walking?: {
        room: string;
        device: string;
        /** delay = it starts in a moment */
        phase: 'delay' | 'walk';
        /** until it starts */
        delay: number;
        elapsed: number;
        /** until it ends by itself */
        remaining: number;
        max: number;
        reports: Record<string, number>;
        marks: [number, number][];
        /** where a guided walk started */
        anchor?: {
            point?: string;
            x: number;
            y: number;
            floor?: string;
            route?: [number, number][];
            height?: number;
        };
        /** [ms since the start, what the user said happens] */
        steps: [number, WalkStepKind][];
    };
    /** a restart of the adapter ended this walk */
    walkInterrupted?: { room: string; device: string; start: number };
    /** test in progress: time to go there and put the device down, then it lies, then it is carried around */
    testing?: {
        room: string;
        device: string;
        phase: 'lead' | TestPart;
        /** of the phase */
        remaining: number;
        total: number;
        /** until the end of the test */
        remainingAll: number;
        heard: number;
        learned: number;
        nearest: number;
    };
    testFailed?: { room: string; device: string; error: string; part?: TestPart };
    tests: TestResult[];
    /** tests are calculated again after a recording */
    recalculating?: boolean;
    session?: { device: string; step: LearnStep; room?: string };
    pending?: LearnPoint & { replaces?: string };
    /** result of the last recording; the point is already stored */
    last?: {
        id: string;
        room: string;
        quality: LearnPoint['quality'];
        signals: LearnPoint['signals'];
        replaced: boolean;
    };
    interrupted?: Place;
    recording?: Place & { remaining: number; total: number; reports: Record<string, number> };
    receivers: {
        id: string;
        state: 'offline' | 'waiting' | 'heard' | 'silent';
        rssi?: number;
        enumId?: string;
        /** has no place on the map, said by the user */
        offMap?: boolean;
    }[];
    live?: LearnLive;
    planRooms?: PlanRoom[];
}

/** Rooms of ioBroker and the receivers in them, see src/lib/room-enums.ts */
export interface EnumInfo {
    rooms: { id: string; name: string; label: string }[];
    receivers: Record<string, { value: string; chosen: boolean; valid: boolean }>;
}

export interface LearnCheck {
    points: { id: string; room: string; found?: string; error?: number; narrow?: string }[];
    confused: { rooms: [string, string]; count: number; narrow: number }[];
    single: string[];
    empty: string[];
    unknownReceivers: { receiver: string; points: number }[];
    error?: number;
    /** with a floor plan: does it help to consider the walls? */
    plan?: { walls: CheckSummary; noWalls: CheckSummary };
}

export interface CheckSummary {
    right: number;
    total: number;
    error?: number;
}

export interface CalibrationInfo {
    device: string;
    room: string;
    target: 'device' | 'offset';
    status: 'running' | 'done' | 'failed';
    remaining: number;
    total: number;
    readings: number;
    before?: number;
    after?: number;
    error?: string;
}

/**
 * A number as the language of the page writes it, e.g. with a decimal comma.
 *
 * @param value the number
 * @param lang language of the page
 * @param min decimals shown at least
 * @param max decimals shown at most
 */
export const formatNumber = (value: number, lang: string, min = 0, max = 3): string =>
    value.toLocaleString(lang, { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: false });

/**
 * Points of a room
 *
 * @param status state of learning
 * @param room id of the room
 * @param device only the points recorded with this device, all if not set
 */
export const pointsIn = (status: LearnStatus, room: string, device?: string): number =>
    status.points.filter(p => p.room === room && (!device || p.device === device)).length;

/** The device that is being learned: the one of a running or waiting recording, else the chosen one. */
export const learnDevice = (status: LearnStatus | undefined): string | undefined =>
    status?.recording?.device ??
    status?.walking?.device ??
    status?.testing?.device ??
    status?.pending?.device ??
    status?.interrupted?.device ??
    status?.session?.device;

/** Answer to lookGet and lookSave, see src/lib/device-looks.ts */
export interface Looks {
    /** devices that have their icon and colour for good */
    looks: DeviceLook[];
    proposals: (DeviceLook & { asked: string; stored: boolean })[];
    icons: DeviceIcon[];
    colors: string[];
}

export type Look = Pick<DeviceLook, 'icon' | 'color'>;

/** A device that has no look (yet) */
export const NO_LOOK: Look = { icon: 'phone', color: LOOK_COLORS[5] };

/** Is anything that was learned used? */
export const learnedUsed = (status: LearnStatus | undefined): boolean =>
    !!status && (status.enabled || status.devices.some(d => d.on));

/** Recorded at the same place with two devices the points connect both (see src/lib/extrapolate.ts). */
export const samePlace = (a: { x: number; y: number }, b: { x: number; y: number }): boolean =>
    Math.abs(a.x - b.x) < 0.011 && Math.abs(a.y - b.y) < 0.011;

/** Translate and fill in {placeholders}. */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

const ANSWER_MS = 6000;

/**
 * sendTo that always ends: a phone that was asleep never gets some answers. Throws the error key of the adapter; while
 * its learning is not ready it still says whether it is connected.
 */
export async function ask<T>(
    socket: { sendTo(instance: string, command: string, data: unknown): Promise<unknown> },
    instance: string,
    command: string,
    data: Record<string, unknown> = {},
): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await Promise.race([
        socket.sendTo(instance, command, data).catch(() => undefined),
        new Promise<undefined>(resolve => {
            timer = setTimeout(() => resolve(undefined), ANSWER_MS);
        }),
    ]);
    clearTimeout(timer);
    if (!answer || typeof answer !== 'object') {
        throw new Error('learnError_noAnswer');
    }
    const error = (answer as { error?: unknown }).error;
    if (typeof error === 'string') {
        throw Object.assign(new Error(error), { connected: (answer as { connected?: unknown }).connected });
    }
    return answer as T;
}
