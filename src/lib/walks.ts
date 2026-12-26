/**
 * Walks: every report of every receiver while a device is carried around one room. If the user wants it, places for the
 * comparison are taken from them, see walk-places.ts.
 */

import { ROUTE_MAX, ROUTE_MIN } from './route';

/** Shorter walks are not stored */
export const WALK_MIN_MS = 20_000;
/** A walk ends and is stored by itself after this time */
export const WALK_MAX_MS = 30 * 60_000;
/** Seconds between the start in the admin and the first report that counts: time to go into the room */
export const WALK_DELAYS_S = [0, 20, 60];
/** Reports of one walk: ten receivers with six reports a second each for the whole time */
export const WALK_MAX_SAMPLES = 120_000;
/** Changes of the recognised room within one walk */
export const WALK_MAX_DECISIONS = 5000;
export const MAX_WALKS = 200;
/** "I am here now" of the user within one walk */
export const WALK_MAX_MARKS = 500;
/** Hints of the user about what happens now */
export const WALK_MAX_STEPS = 50;
export const WALK_STEP_KINDS = ['round', 'lying', 'free'] as const;

/** ms since the start, rssi rounded to 0.1 dB, number of packets */
export type WalkSample = [ms: number, rssi: number, n: number];
/** ms since the start, room id, 1 = from learned points / 0 = room by distance */
export type WalkDecision = [ms: number, room: string, learned: 0 | 1];

/** ms since the start, place in the coordinates of the learned points */
export type WalkMark = [ms: number, x: number, y: number];

/** round = walking along the walls, lying = the device lies on the anchor, free = moving anywhere */
export type WalkStepKind = (typeof WALK_STEP_KINDS)[number];
/** ms since the start */
export type WalkStep = [ms: number, kind: WalkStepKind];
/** Where a guided walk started; copied, a learned point may be moved or deleted later */
export type WalkAnchor = {
    /** id of the learned point, missing if it was only a place */
    point?: string;
    x: number;
    y: number;
    floor?: string;
    /** waypoints of the route without the anchor, in the direction of the first round */
    route?: [number, number][];
    /** height at which the device was carried along the route (m) */
    height?: number;
};

export type Walk = {
    version: 1;
    /** `w${start.toString(36)}`, also the name of its file */
    id: string;
    /** room id like the one of the points (data.rooms[].id) */
    room: string;
    device: string;
    /** ms */
    start: number;
    /** ms */
    end: number;
    note?: string;
    /** receivers that worked during the whole walk: only for them silence means "not heard" */
    working: string[];
    /** receivers that smooth themselves */
    smoothed: string[];
    /**
     * receivers that did not report the device below a level of their own (dBm), e.g. a node with max_distance: below
     * it silence does not mean "not heard"
     */
    floors?: { [receiver: string]: number };
    /** per receiver, in the order of time */
    samples: { [receiver: string]: WalkSample[] };
    /** what the adapter said during the walk, only the changes */
    decisions?: WalkDecision[];
    /** where the user said to be, in the order of time */
    marks?: WalkMark[];
    anchor?: WalkAnchor;
    /** voluntary, in the order of time */
    steps?: WalkStep[];
};

/** A walk without its raw values, for the admin */
export type WalkInfo = {
    id: string;
    room: string;
    device: string;
    start: number;
    seconds: number;
    note?: string;
    /** reports per receiver */
    reports: { [receiver: string]: number };
    /** number of places marked by the user */
    marks: number;
    /** a guided walk along a route */
    anchored: boolean;
    /** carrying height of a guided walk */
    height?: number;
    /** recognised rounds of a guided walk; without any there are no places along its route */
    rounds: number;
};

/**
 * A coordinate of the floor plan.
 *
 * @param v anything
 * @returns rounded to cm, undefined if it is none
 */
export const coordinate = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1000 ? Math.round(v * 100) / 100 : undefined;

/**
 * Height of the device in a guided walk.
 *
 * @param v metres
 * @returns rounded to 10 cm, undefined if it is none
 */
export const carryHeight = (v: unknown): number | undefined =>
    typeof v === 'number' && v >= 0 && v <= 2.5 ? Math.round(v * 10) / 10 : undefined;

/**
 * Waypoints of a route.
 *
 * @param v list of [x, y]
 * @returns the rounded places, undefined if it is no usable route
 */
export function routePoints(v: unknown): [number, number][] | undefined {
    if (!Array.isArray(v) || v.length < ROUTE_MIN || v.length > ROUTE_MAX) {
        return undefined;
    }
    const points = v.flatMap((p): [number, number][] => {
        const [x, y] = Array.isArray(p) && p.length === 2 ? [coordinate(p[0]), coordinate(p[1])] : [];
        return x === undefined || y === undefined ? [] : [[x, y]];
    });
    return points.length === v.length ? points : undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
const names = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map(text).filter(Boolean))] : []);
const isTime = (v: unknown): boolean => typeof v === 'number' && v >= 0 && v <= WALK_MAX_MS;
const isSample = (v: unknown): v is WalkSample =>
    Array.isArray(v) && v.length === 3 && isTime(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]) && v[2] > 0;
const isDecision = (v: unknown): v is WalkDecision =>
    Array.isArray(v) && v.length === 3 && isTime(v[0]) && !!text(v[1]) && (v[2] === 0 || v[2] === 1);

const isMark = (v: unknown, length: number): v is WalkMark =>
    Array.isArray(v) &&
    v.length === 3 &&
    isTime(v[0]) &&
    (v[0] as number) <= length &&
    coordinate(v[1]) !== undefined &&
    coordinate(v[2]) !== undefined;

const isStep = (v: unknown, length: number): v is WalkStep =>
    Array.isArray(v) &&
    v.length === 2 &&
    isTime(v[0]) &&
    (v[0] as number) <= length &&
    WALK_STEP_KINDS.includes(v[1] as WalkStepKind);

function parseAnchor(v: unknown): WalkAnchor | undefined {
    if (!isRecord(v)) {
        return undefined;
    }
    const [point, floor] = [text(v.point), text(v.floor)];
    const [x, y] = [coordinate(v.x), coordinate(v.y)];
    const [route, height] = [routePoints(v.route), carryHeight(v.height)];
    return (point || v.point === undefined) && x !== undefined && y !== undefined
        ? {
              ...(point ? { point } : {}),
              x,
              y,
              ...(floor ? { floor } : {}),
              ...(route ? { route } : {}),
              ...(height === undefined ? {} : { height }),
          }
        : undefined;
}

/**
 * When a walk starts and ends by itself.
 *
 * @param msg times in s as the admin sends them
 * @param msg.delay one of WALK_DELAYS_S, 0 if missing
 * @param msg.duration the longest possible one if missing
 * @param now current time in ms
 * @returns start and end in ms, undefined if a value cannot be used
 */
export function walkTimes(
    msg: { delay?: unknown; duration?: unknown },
    now: number,
): { start: number; end: number } | undefined {
    const { delay = 0, duration = WALK_MAX_MS / 1000 } = msg;
    if (typeof delay !== 'number' || !WALK_DELAYS_S.includes(delay)) {
        return undefined;
    }
    const length = typeof duration === 'number' ? Math.round(duration * 1000) : NaN;
    if (!(length >= WALK_MIN_MS && length <= WALK_MAX_MS)) {
        return undefined;
    }
    const start = now + delay * 1000;
    return { start, end: start + length };
}

/**
 * Free text of a walk.
 *
 * @param value anything
 * @returns at most 100 characters, empty if there is none
 */
export const walkNote = (value: unknown): string => text(value);

/**
 * Read a stored walk. Unusable reports, decisions, marks, steps and anchor are dropped.
 *
 * @param raw parsed file
 * @returns the walk, undefined if it is none
 */
export function parseWalk(raw: unknown): Walk | undefined {
    if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.samples)) {
        return undefined;
    }
    const { id, start, end } = raw;
    const [room, device, note] = [text(raw.room), text(raw.device), text(raw.note)];
    // the id names the file
    if (typeof id !== 'string' || !/^w[0-9a-z]{1,20}$/.test(id) || !room || !device) {
        return undefined;
    }
    if (typeof start !== 'number' || typeof end !== 'number' || !(end >= start && end - start <= WALK_MAX_MS)) {
        return undefined;
    }
    let left = WALK_MAX_SAMPLES;
    const samples = Object.entries(raw.samples).flatMap(([receiver, list]): [string, WalkSample[]][] => {
        const usable = Array.isArray(list) ? list.filter(isSample).slice(0, left) : [];
        left -= usable.length;
        return usable.length ? [[receiver, usable.sort((a, b) => a[0] - b[0])]] : [];
    });
    const decisions = Array.isArray(raw.decisions) ? raw.decisions.filter(isDecision).slice(0, WALK_MAX_DECISIONS) : [];
    const marks = (Array.isArray(raw.marks) ? raw.marks : [])
        .filter(m => isMark(m, end - start))
        .slice(0, WALK_MAX_MARKS)
        .map(([ms, x, y]): WalkMark => [ms, coordinate(x)!, coordinate(y)!])
        .sort((a, b) => a[0] - b[0]);
    const anchor = parseAnchor(raw.anchor);
    const steps = (Array.isArray(raw.steps) ? raw.steps : [])
        .filter(s => isStep(s, end - start))
        .slice(0, WALK_MAX_STEPS)
        .sort((a, b) => a[0] - b[0]);
    const floors = Object.entries(isRecord(raw.floors) ? raw.floors : {}).filter(
        (entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]),
    );
    return {
        version: 1,
        id,
        room,
        device,
        start,
        end,
        ...(note ? { note } : {}),
        working: names(raw.working),
        smoothed: names(raw.smoothed),
        ...(floors.length ? { floors: Object.fromEntries(floors.slice(0, 200)) } : {}),
        samples: Object.fromEntries(samples),
        ...(decisions.length ? { decisions } : {}),
        ...(marks.length ? { marks } : {}),
        ...(anchor ? { anchor } : {}),
        ...(steps.length ? { steps } : {}),
    };
}

/**
 * Number of reports per receiver.
 *
 * @param samples raw values per receiver
 * @returns receiver -> number
 */
export function countReports(samples: Iterable<[string, WalkSample[]]>): { [receiver: string]: number } {
    return Object.fromEntries([...samples].map(([receiver, list]) => [receiver, list.length]));
}

/**
 * A walk without its raw values.
 *
 * @param walk the walk
 * @returns what the admin shows
 */
export function walkInfo(
    walk: Omit<Walk, 'samples' | 'decisions'> & Pick<WalkInfo, 'reports'> & { places: { rounds: unknown[] } },
): WalkInfo {
    const { id, room, device, start, end, note, reports, marks, anchor, places } = walk;
    return {
        id,
        room,
        device,
        start,
        seconds: Math.round((end - start) / 1000),
        ...(note ? { note } : {}),
        reports,
        marks: marks?.length ?? 0,
        anchored: !!anchor,
        ...(anchor?.height === undefined ? {} : { height: anchor.height }),
        rounds: places.rounds.length,
    };
}

/**
 * An id changed.
 *
 * @param list ids
 * @param from old id
 * @param to new id
 * @returns the list with the new id, once
 */
export const renameList = (list: string[], from: string, to: string): string[] => [
    ...new Set(list.map(id => (id === from ? to : id))),
];

/**
 * A room got another id.
 *
 * @param decisions decisions of a walk, are changed
 * @param from old id
 * @param to new id
 * @returns true if the room was among them
 */
export function renameDecisions(decisions: WalkDecision[], from: string, to: string): boolean {
    let changed = false;
    for (const decision of decisions) {
        if (decision[1] === from && from !== to) {
            decision[1] = to;
            changed = true;
        }
    }
    return changed;
}

/**
 * A receiver got another id. The decisions know it as room by distance.
 *
 * @param walk the walk, is changed
 * @param from old id
 * @param to new id
 * @returns true if the walk knew the receiver
 */
export function renameWalkReceiver(walk: Walk, from: string, to: string): boolean {
    if (from === to) {
        return false;
    }
    const decided = renameDecisions(walk.decisions ?? [], from, to);
    if (!walk.samples[from] && !walk.working.includes(from) && !walk.smoothed.includes(from)) {
        return decided;
    }
    walk.working = renameList(walk.working, from, to);
    walk.smoothed = renameList(walk.smoothed, from, to);
    if (walk.samples[from]) {
        walk.samples[to] = [...(walk.samples[to] ?? []), ...walk.samples[from]].sort((a, b) => a[0] - b[0]);
        delete walk.samples[from];
    }
    if (walk.floors?.[from] !== undefined) {
        walk.floors[to] = Math.max(walk.floors[to] ?? -Infinity, walk.floors[from]);
        delete walk.floors[from];
    }
    return true;
}
