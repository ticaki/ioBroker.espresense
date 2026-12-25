/**
 * Places for comparing, taken from a recorded walk: one per short time window. Guided rounds also tell where in the room
 * the device was. Pure logic without adapter dependencies.
 */

import type { LearnedPoint, Signals } from './fingerprint';
import type { Walk, WalkSample } from './walks';

/** Length of the time window of one place */
export const WALK_PLACE_MS = 5000;
/** Places of one walk at most, longer walks get longer windows: enough for WALK_MAX_MS */
export const WALK_MAX_PLACES = 360;
/**
 * Places of all walks together that are compared with. A comparison of a device takes some 15 ms with so many, and there
 * is one per device every few seconds.
 */
export const MAX_COMPARED_PLACES = 10_000;
/** A receiver silent within a window is looked for this much before and after it: panels report less often */
const AROUND_MS = 10_000;
const MIN_SD = 2;
const MIN_SD_AROUND = 4;
/** A place with fewer receivers that hear the device says too little */
const MIN_HEARD = 2;
/** A mark this close to the anchor means: back at the start of the route (m) */
const AT_ANCHOR = 0.3;
/** Shorter rounds do not count */
const MIN_ROUND_MS = 15_000;
/** A mark tells the place of windows this close to it */
const MARK_MS = 4000;
/**
 * The device lies at the anchor as long as the levels stay this close to those at the moment it is known to lie there
 * (dB, root mean square over the receivers); once clearly or twice in a row slightly above ends it.
 */
const LYING_DB = 3;
const LYING_CLEAR_DB = 4.5;
const LYING_WINDOW_MS = 5000;
const LYING_RECEIVERS = 3;

type Place = [x: number, y: number];
type Position = { x: number; y: number };
type Round = { from: number; to: number; path: Place[] };
type Span = { from: number; to: number };
type Profile = { [receiver: string]: number };

/**
 * Reports of a time span. A long walk has thousands of reports and hundreds of windows, so they are not all looked at.
 *
 * @param list reports in the order of time
 * @param from first ms
 * @param to end, not included
 * @returns the reports in between
 */
function between(list: WalkSample[], from: number, to: number): WalkSample[] {
    const first = (ms: number): number => {
        let [low, high] = [0, list.length];
        while (low < high) {
            const mid = (low + high) >> 1;
            if (list[mid][0] < ms) {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        return low;
    };
    return list.slice(first(from), first(to));
}

function profileOf(walk: Walk, from: number, to: number): Profile {
    const profile: Profile = {};
    for (const [receiver, list] of Object.entries(walk.samples)) {
        const own = between(list, from, to);
        if (own.length >= 2) {
            profile[receiver] = own.reduce((sum, [, rssi]) => sum + rssi, 0) / own.length;
        }
    }
    return profile;
}

function difference(a: Profile, b: Profile): number {
    const both = Object.keys(a).filter(r => b[r] !== undefined);
    return both.length < LYING_RECEIVERS
        ? NaN
        : Math.sqrt(both.reduce((sum, r) => sum + (a[r] - b[r]) ** 2, 0) / both.length);
}

/**
 * How long the device lies at the anchor around a moment at which it is known to lie there. Whoever starts the walk or
 * taps "back at the point" at the computer has put it down before and picks it up afterwards: that time is no part of a
 * round.
 *
 * @param walk the walk
 * @param at the moment
 * @returns the time span, at least the moment itself
 */
function lyingAround(walk: Walk, at: number): Span {
    const duration = walk.end - walk.start;
    const half = LYING_WINDOW_MS / 2;
    // at the very start and end only one side of the moment exists
    const centre = Math.min(Math.max(at, half), Math.max(duration - half, half));
    const reference = profileOf(walk, centre - half - 500, centre + half + 500);
    const reach = (direction: 1 | -1): number => {
        let last = at;
        let above = 0;
        for (let t = at + direction * 1000; t >= 0 && t <= duration; t += direction * 1000) {
            const d = difference(profileOf(walk, t - half, t + half), reference);
            if (Number.isNaN(d) || d > LYING_CLEAR_DB || (d > LYING_DB && ++above >= 2)) {
                break;
            }
            if (d <= LYING_DB) {
                above = 0;
                last = t;
            }
        }
        return last;
    };
    return { from: reach(-1), to: reach(1) };
}

/**
 * Rounds of a guided walk: each one ends back at the anchor, they go there and back in turns.
 *
 * @param walk the walk
 * @returns the rounds in the order of time, and the times the device lay at the anchor
 */
function roundsOf(walk: Walk): { rounds: Round[]; lying: Span[] } {
    const { anchor, marks = [], steps = [] } = walk;
    if (!anchor?.route || anchor.route.length < 2) {
        return { rounds: [], lying: [] };
    }
    const free = steps.find(([, kind]) => kind === 'free')?.[0] ?? Infinity;
    const atAnchor = [
        ...steps.filter(([, kind]) => kind === 'lying').map(([ms]) => ms),
        ...marks.filter(([, x, y]) => Math.hypot(x - anchor.x, y - anchor.y) <= AT_ANCHOR).map(([ms]) => ms),
    ]
        .filter(ms => ms < free)
        .sort((a, b) => a - b);
    const path: Place[] = [[anchor.x, anchor.y], ...anchor.route, [anchor.x, anchor.y]];
    const back = [...path].reverse();
    const rounds: Round[] = [];
    // a guided walk starts at the anchor
    const lying: Span[] = atAnchor.length ? [lyingAround(walk, 0)] : [];
    for (const at of atAnchor) {
        const previous = lying[lying.length - 1];
        const now = lyingAround(walk, at);
        if (now.from <= previous.to) {
            // still the same stay
            previous.to = Math.max(previous.to, now.to);
            continue;
        }
        const begun = steps.filter(([ms, kind]) => kind === 'round' && ms >= previous.to && ms < now.from);
        const from = begun.length ? begun[begun.length - 1][0] : previous.to;
        if (now.from - from >= MIN_ROUND_MS) {
            rounds.push({ from, to: now.from, path: rounds.length % 2 ? back : path });
        }
        lying.push(now);
    }
    return { rounds, lying };
}

/**
 * Place on a way walked at a steady pace.
 *
 * @param path places of the way
 * @param share 0..1 of its length
 * @returns the place
 */
function along(path: Place[], share: number): Place {
    const lengths = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
    let rest = share * lengths.reduce((sum, l) => sum + l, 0);
    let i = 0;
    while (i < lengths.length - 1 && rest > lengths[i]) {
        rest -= lengths[i++];
    }
    const part = lengths[i] ? Math.min(rest / lengths[i], 1) : 0;
    const mix = (k: 0 | 1): number => Math.round((path[i][k] + (path[i + 1][k] - path[i][k]) * part) * 100) / 100;
    return [mix(0), mix(1)];
}

function heard(reports: WalkSample[], minSd: number): Signals[string] {
    const packets = reports.reduce((sum, [, , n]) => sum + n, 0);
    const mean = reports.reduce((sum, [, rssi, n]) => sum + rssi * n, 0) / packets;
    const sd = Math.sqrt(reports.reduce((sum, [, rssi, n]) => sum + n * (rssi - mean) ** 2, 0) / packets);
    return {
        heard: true,
        rssi: Math.round(mean * 10) / 10,
        sd: Math.round(Math.max(sd, minSd) * 10) / 10,
        n: reports.length,
    };
}

function signalsOf(walk: Walk, from: number, to: number): Signals {
    const signals: Signals = {};
    for (const receiver of new Set([...Object.keys(walk.samples), ...walk.working])) {
        const list = walk.samples[receiver] ?? [];
        const within = (margin: number): WalkSample[] => between(list, from - margin, to + margin);
        const own = within(0);
        const around = own.length ? [] : within(AROUND_MS);
        if (own.length) {
            signals[receiver] = heard(own, MIN_SD);
        } else if (around.length) {
            signals[receiver] = heard(around, MIN_SD_AROUND);
        } else if (walk.working.includes(receiver)) {
            signals[receiver] = { heard: false };
        } else {
            continue;
        }
        const floor = walk.floors?.[receiver];
        if (floor !== undefined) {
            signals[receiver].floor = floor;
        }
    }
    return signals;
}

/**
 * Places of a walk for the comparison. They are never stored, the walk is.
 *
 * @param walk the walk
 * @param fallback a place inside the room, for windows of which only the room is known; undefined if no place in the
 * room is known at all
 * @returns the places
 */
export function walkPlaces(walk: Walk, fallback: Position | undefined): LearnedPoint[] {
    const duration = walk.end - walk.start;
    let width = WALK_PLACE_MS;
    // a last part shorter than half a window is left out
    let count = Math.floor(duration / width + 0.5);
    if (count > WALK_MAX_PLACES) {
        count = WALK_MAX_PLACES;
        width = duration / count;
    }
    const { rounds, lying } = roundsOf(walk);
    const { anchor, marks = [] } = walk;
    return Array.from({ length: count }, (_, index): LearnedPoint | undefined => {
        const from = index * width;
        const signals = signalsOf(walk, from, from + width);
        if (Object.values(signals).filter(s => s.heard).length < MIN_HEARD) {
            return undefined;
        }
        const middle = (from + Math.min(from + width, duration)) / 2;
        const place = { id: `${walk.id}:${index}`, room: walk.room, walk: walk.id, at: middle, signals };
        const round = rounds.find(r => middle >= r.from && middle <= r.to);
        if (round && anchor) {
            const [x, y] = along(round.path, (middle - round.from) / (round.to - round.from));
            return {
                ...place,
                x,
                y,
                ...(anchor.floor ? { floor: anchor.floor } : {}),
                ...(anchor.height === undefined ? {} : { z: anchor.height }),
            };
        }
        if (anchor && lying.some(l => middle >= l.from && middle <= l.to)) {
            // put down at the anchor
            return { ...place, x: anchor.x, y: anchor.y, ...(anchor.floor ? { floor: anchor.floor } : {}) };
        }
        const [mark] = marks
            .filter(([ms]) => Math.abs(ms - middle) <= MARK_MS)
            .sort((a, b) => Math.abs(a[0] - middle) - Math.abs(b[0] - middle));
        if (mark) {
            return { ...place, x: mark[1], y: mark[2] };
        }
        return fallback
            ? { ...place, x: fallback.x, y: fallback.y, vague: true }
            : { ...place, x: 0, y: 0, vague: true, placeless: true };
    }).filter(p => p !== undefined);
}

/**
 * Too many long walks would slow down every comparison: then only every n-th place of all walks takes part.
 *
 * @param places places of all walks
 * @param max places that may take part
 * @returns the places, evenly thinned out if there are more
 */
export function thinOut<T>(places: T[], max = MAX_COMPARED_PLACES): T[] {
    return places.length <= max
        ? places
        : Array.from({ length: max }, (_, i) => places[Math.floor((i * places.length) / max)]);
}
