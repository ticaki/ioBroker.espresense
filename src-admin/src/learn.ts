/** Answers of the adapter about learned points, see src/lib/learning.ts and src/lib/calibration.ts */

import type { House, HousePlacement } from '../../src/lib/house-plan';
import type { RoomQuality } from '../../src/lib/room-quality';
import type { ObstacleLevel } from '../../src/lib/wall-model';

export type RoomSize = 'small' | 'medium' | 'large';
export type Quality = 'good' | 'few' | 'moved';
export type LearnStep = 'prepare' | 'rooms' | 'record' | 'check' | 'enable';
export const LEARN_STEPS: LearnStep[] = ['prepare', 'rooms', 'record', 'check', 'enable'];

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
}

/** Way of the device in the guided walks of a room, see src/lib/learning.ts */
export interface Route {
    room: string;
    anchor: string;
    points: [number, number][];
}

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
    enabled: boolean;
    /** also compare with places taken from the recorded walks */
    useWalks: boolean;
    /** number of these places in the models */
    walkPlaces: number;
    usable: boolean;
    needed: { points: number; rooms: number; receivers: number };
    rooms: LearnRoom[];
    points: LearnPoint[];
    walks: WalkInfo[];
    routes: Route[];
    /** walk in progress, times in seconds */
    walking?: {
        room: string;
        device: string;
        elapsed: number;
        max: number;
        reports: Record<string, number>;
        marks: [number, number][];
        /** learned point a guided walk started at */
        anchor?: {
            point: string;
            x: number;
            y: number;
            floor?: string;
            route?: [number, number][];
            height?: number;
        };
        /** [ms since the start, what the user said happens] */
        steps: [number, WalkStepKind][];
    };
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
    receivers: { id: string; state: 'offline' | 'waiting' | 'heard' | 'silent'; rssi?: number; enumId?: string }[];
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

export const DEFAULT_TARGET: Record<RoomSize, number> = { small: 2, medium: 3, large: 6 };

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
    status?.pending?.device ??
    status?.interrupted?.device ??
    status?.session?.device;

/**
 * Progress over all rooms; additional points of one room do not hide missing ones in another.
 *
 * @param status state of learning
 * @param device count only the points recorded with this device
 */
export function progress(status: LearnStatus, device?: string): { done: number; total: number } {
    let done = 0;
    let total = 0;
    for (const room of status.rooms) {
        done += Math.min(pointsIn(status, room.id, device), room.target);
        total += room.target;
    }
    return { done, total };
}

/**
 * Room for the next point: the given one as long as something is missing there, then the next one.
 *
 * @param status state of learning
 * @param current room of the last point
 * @param device count only the points recorded with this device
 */
export function nextRoom(status: LearnStatus, current?: string, device?: string): string | undefined {
    const open = (id: string): boolean => {
        const room = status.rooms.find(r => r.id === id);
        return !!room && pointsIn(status, id, device) < room.target;
    };
    if (current && open(current)) {
        return current;
    }
    const index = status.rooms.findIndex(r => r.id === current);
    const order = [...status.rooms.slice(index + 1), ...status.rooms.slice(0, index + 1)];
    return order.find(r => open(r.id))?.id;
}

/**
 * No red, yellow or green: these say how well a room is found. Not the orange of the calculated positions and not the
 * colour of the marker.
 */
const COLORS = ['#1e88e5', '#8e24aa', '#00838f', '#6d4c41', '#f48fb1', '#546e7a', '#1a237e', '#4dd0e1'];

/**
 * Colour of the points recorded with a device. The order of the first recordings counts, so that a new device does not
 * change the colours of the others.
 *
 * @param points all learned points
 * @returns colour per device
 */
export function deviceColors(points: LearnPoint[]): Map<string, string> {
    const devices = [...new Set([...points].sort((a, b) => a.time - b.time).map(p => p.device))];
    return new Map(devices.map((id, i) => [id, COLORS[i % COLORS.length]]));
}

/** Recorded at the same place with two devices the points connect both (see src/lib/extrapolate.ts). */
export const samePlace = (a: { x: number; y: number }, b: { x: number; y: number }): boolean =>
    Math.abs(a.x - b.x) < 0.011 && Math.abs(a.y - b.y) < 0.011;

/** From so many points on another device has something to teach. */
const TEACHER_POINTS = 3;

/**
 * Another device that knows the rooms better: its points are converted, only a few have to be recorded at the same place.
 *
 * @param points all learned points
 * @param device the device that is being learned
 * @returns the device with the most points and how many places both share, undefined if there is none
 */
export function teacherOf(points: LearnPoint[], device: string): { device: string; shared: number } | undefined {
    const own = points.filter(p => p.device === device);
    const others = [...new Set(points.map(p => p.device))]
        .filter(id => id !== device)
        .map(id => ({ id, points: points.filter(p => p.device === id) }))
        .sort((a, b) => b.points.length - a.points.length);
    const best = others[0];
    return best && best.points.length >= TEACHER_POINTS && best.points.length > own.length
        ? { device: best.id, shared: own.filter(p => best.points.some(o => samePlace(o, p))).length }
        : undefined;
}

/** Translate and fill in {placeholders}. */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

const ANSWER_MS = 6000;

/** sendTo that always ends: a phone that was asleep never gets some answers. Throws the error key of the adapter. */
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
        throw new Error(error);
    }
    return answer as T;
}
