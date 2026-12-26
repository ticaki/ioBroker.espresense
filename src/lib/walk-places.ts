/**
 * Places for comparing, taken from a recorded walk: one per short time window. Guided rounds also tell where in the room
 * the device was. Only the windows stay in memory, the reports are in the file of the walk. Pure logic without adapter
 * dependencies.
 */

import type { LearnedPoint, Signals } from './fingerprint';
import { countReports, renameList, type Walk, type WalkSample } from './walks';

/** Length of the time window of one place */
export const WALK_PLACE_MS = 5000;
/** Places of one walk at most, longer walks get longer windows: enough for WALK_MAX_MS */
export const WALK_MAX_PLACES = 360;
/**
 * Places of all walks together that are compared with, some 100 walks of 4 min. A comparison of a device takes some 8 ms
 * with so many, and there is one per device every few seconds.
 */
export const MAX_COMPARED_PLACES = 5000;
/**
 * Windows of the same room and device that are this similar say the same (dB, root mean square over the receivers): the
 * mean of a few seconds differs that much even if the device lies still.
 */
const SIMILAR_DB = 3;
/** Level of a receiver that does not hear the device, for that */
const NOT_HEARD_DB = -98;
/** Windows with a known place are only similar if they are this close to each other (m) */
const SIMILAR_M = 0.5;
/** A window is compared with so many earlier ones at most: 200 walks of 30 min would block the adapter otherwise */
const SIMILAR_TO = 500;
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
type Span = { from: number; to: number };
/** back = walked in the opposite direction */
type Round = Span & { back: boolean };
type Profile = { [receiver: string]: number };

/** The time windows of a walk, taken from its reports */
export type WalkWindows = {
    /** number and middle (ms since the start) of every window in which enough receivers hear the device */
    windows: [index: number, middle: number][];
    receivers: string[];
    /**
     * CELL numbers per window and receiver: number of reports (0 = not heard, -1 = nothing is known), rssi and deviation
     * in 0.1 dB. As objects they would take the tenfold.
     */
    levels: Int16Array;
    rounds: Round[];
    /** the device lay at the anchor */
    lying: Span[];
};
const CELL = 3;

/** What stays in memory of a stored walk: everything but its reports and decisions */
export type WalkHead = Omit<Walk, 'samples' | 'decisions'> & {
    /** reports per receiver */
    reports: { [receiver: string]: number };
    /** rooms among the decisions */
    decided: string[];
    places: WalkWindows;
};

/**
 * Place of the first report of a time span. A long walk has thousands of reports and hundreds of windows, so they are
 * neither all looked at nor copied: a span is the reports from one place up to another.
 *
 * @param list reports in the order of time
 * @param ms start of the span
 * @returns index of the first report at that time or later
 */
function firstOf(list: WalkSample[], ms: number): number {
    let low = 0;
    let high = list.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (list[mid][0] < ms) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
}

function profileOf(walk: Walk, from: number, to: number): Profile {
    const profile: Profile = {};
    for (const receiver of Object.keys(walk.samples)) {
        const list = walk.samples[receiver];
        const first = firstOf(list, from);
        const end = firstOf(list, to);
        if (end - first >= 2) {
            let sum = 0;
            for (let i = first; i < end; i++) {
                sum += list[i][1];
            }
            profile[receiver] = sum / (end - first);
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
            rounds.push({ from, to: now.from, back: rounds.length % 2 === 1 });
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

/**
 * @param list reports of a receiver
 * @param first index of the first one
 * @param end index after the last one
 * @param minSd deviation at least
 * @returns what they say together
 */
function heard(list: WalkSample[], first: number, end: number, minSd: number): Signals[string] {
    let packets = 0;
    let sum = 0;
    for (let i = first; i < end; i++) {
        packets += list[i][2];
        sum += list[i][1] * list[i][2];
    }
    const mean = sum / packets;
    let squares = 0;
    for (let i = first; i < end; i++) {
        squares += list[i][2] * (list[i][1] - mean) ** 2;
    }
    return {
        heard: true,
        rssi: Math.round(mean * 10) / 10,
        sd: Math.round(Math.max(Math.sqrt(squares / packets), minSd) * 10) / 10,
        n: end - first,
    };
}

function signalsOf(walk: Walk, receivers: string[], from: number, to: number): (Signals[string] | undefined)[] {
    return receivers.map(receiver => {
        const list = walk.samples[receiver] ?? [];
        const within = (margin: number, minSd: number): Signals[string] | undefined => {
            const first = firstOf(list, from - margin);
            const end = firstOf(list, to + margin);
            return end > first ? heard(list, first, end, minSd) : undefined;
        };
        return (
            within(0, MIN_SD) ??
            within(AROUND_MS, MIN_SD_AROUND) ??
            (walk.working.includes(receiver) ? { heard: false } : undefined)
        );
    });
}

const LARGEST = 32_767;
const small = (v: number): number => Math.min(Math.max(Math.round(v), -LARGEST), LARGEST);

/**
 * Time windows of a walk. The only step that needs its reports.
 *
 * @param walk the walk
 * @returns the windows
 */
export function windowsOf(walk: Walk): WalkWindows {
    const duration = walk.end - walk.start;
    let width = WALK_PLACE_MS;
    // a last part shorter than half a window is left out
    let count = Math.floor(duration / width + 0.5);
    if (count > WALK_MAX_PLACES) {
        count = WALK_MAX_PLACES;
        width = duration / count;
    }
    const receivers = [...new Set([...Object.keys(walk.samples), ...walk.working])];
    const windows: WalkWindows['windows'] = [];
    const levels: number[] = [];
    for (let index = 0; index < count; index++) {
        const from = index * width;
        const signals = signalsOf(walk, receivers, from, from + width);
        if (signals.filter(s => s?.heard).length < MIN_HEARD) {
            continue;
        }
        windows.push([index, (from + Math.min(from + width, duration)) / 2]);
        for (const s of signals) {
            levels.push(...(s?.heard ? [small(s.n), small(s.rssi * 10), small(s.sd * 10)] : [s ? 0 : -1, 0, 0]));
        }
    }
    return { windows, receivers, levels: Int16Array.from(levels), ...roundsOf(walk) };
}

/**
 * What stays in memory of a walk.
 *
 * @param walk the walk
 * @returns the walk without its reports
 */
export function walkHead(walk: Walk): WalkHead {
    const { samples, decisions = [], ...head } = walk;
    return {
        ...head,
        reports: countReports(Object.entries(samples)),
        decided: [...new Set(decisions.map(([, room]) => room))],
        places: windowsOf(walk),
    };
}

/**
 * A receiver got another id. If both were known the windows have to be taken from the reports again, until then the
 * stronger one counts.
 *
 * @param head the walk, is changed
 * @param from old id
 * @param to new id
 * @returns true if the walk knew the receiver, also as decided room
 */
export function renameHead(head: WalkHead, from: string, to: string): boolean {
    if (from === to) {
        return false;
    }
    const decided = head.decided.includes(from);
    head.decided = renameList(head.decided, from, to);
    const { receivers, levels, windows } = head.places;
    if (!receivers.includes(from) && !head.smoothed.includes(from)) {
        return decided;
    }
    head.working = renameList(head.working, from, to);
    head.smoothed = renameList(head.smoothed, from, to);
    if (head.reports[from]) {
        head.reports[to] = (head.reports[to] ?? 0) + head.reports[from];
        delete head.reports[from];
    }
    if (head.floors?.[from] !== undefined) {
        head.floors[to] = Math.max(head.floors[to] ?? -Infinity, head.floors[from]);
        delete head.floors[from];
    }
    const merged = renameList(receivers, from, to);
    const columns = merged.map(r => receivers.flatMap((o, i) => ((o === from ? to : o) === r ? [i] : [])));
    const cell = (window: number, column: number): number[] => {
        const start = (window * receivers.length + column) * CELL;
        return [...levels.subarray(start, start + CELL)];
    };
    const louder = (a: number[], b: number[]): number[] =>
        a[0] < 0 || (b[0] > 0 && !(a[0] > 0 && a[1] >= b[1])) ? b : a;
    head.places = {
        ...head.places,
        receivers: merged,
        levels:
            merged.length === receivers.length
                ? levels
                : Int16Array.from(
                      windows.flatMap((_, w) => columns.flatMap(own => own.map(c => cell(w, c)).reduce(louder))),
                  ),
    };
    return true;
}

type Located = Pick<WalkHead, 'places' | 'anchor' | 'marks'>;

/**
 * Where the device was in a window.
 *
 * @param walk the walk
 * @param middle middle of the window
 * @returns undefined if only the room is known
 */
function spotOf(walk: Located, middle: number): (Position & { floor?: string; z?: number }) | undefined {
    const { anchor, marks = [] } = walk;
    const { rounds, lying } = walk.places;
    const floor = anchor?.floor ? { floor: anchor.floor } : {};
    const round = rounds.find(r => middle >= r.from && middle <= r.to);
    if (round && anchor) {
        const path: Place[] = [[anchor.x, anchor.y], ...(anchor.route ?? []), [anchor.x, anchor.y]];
        const [x, y] = along(round.back ? path.reverse() : path, (middle - round.from) / (round.to - round.from));
        return { x, y, ...floor, ...(anchor.height === undefined ? {} : { z: anchor.height }) };
    }
    if (anchor && lying.some(l => middle >= l.from && middle <= l.to)) {
        // put down at the anchor
        return { x: anchor.x, y: anchor.y, ...floor };
    }
    const [mark] = marks
        .filter(([ms]) => Math.abs(ms - middle) <= MARK_MS)
        .sort((a, b) => Math.abs(a[0] - middle) - Math.abs(b[0] - middle));
    return mark && { x: mark[1], y: mark[2] };
}

function signalsAt({ places, floors }: WalkHead, window: number): Signals {
    const { receivers, levels } = places;
    const signals: Signals = {};
    receivers.forEach((receiver, i) => {
        const [n, rssi, sd] = levels.subarray((window * receivers.length + i) * CELL);
        if (n >= 0) {
            const floor = floors?.[receiver];
            signals[receiver] = {
                ...(n ? { heard: true, rssi: rssi / 10, sd: sd / 10, n } : { heard: false }),
                ...(floor === undefined ? {} : { floor }),
            };
        }
    });
    return signals;
}

/**
 * Places of a walk for the comparison. They are never stored, the walk is.
 *
 * @param walk the walk
 * @param fallback a place inside the room, for windows of which only the room is known; undefined if no place in the
 * room is known at all
 * @param chosen only these windows (index in places.windows), missing: all
 * @returns the places
 */
export function placesOf(walk: WalkHead, fallback: Position | undefined, chosen?: number[]): LearnedPoint[] {
    const { windows } = walk.places;
    return (chosen ?? [...windows.keys()]).map(w => {
        const [index, middle] = windows[w];
        const signals = signalsAt(walk, w);
        const place = { id: `${walk.id}:${index}`, room: walk.room, walk: walk.id, at: middle, signals };
        const spot = spotOf(walk, middle);
        return spot
            ? { ...place, ...spot }
            : fallback
              ? { ...place, x: fallback.x, y: fallback.y, vague: true }
              : { ...place, x: 0, y: 0, vague: true, placeless: true };
    });
}

/**
 * The same for a walk with its reports.
 *
 * @param walk the walk
 * @param fallback see placesOf
 * @returns the places
 */
export const walkPlaces = (walk: Walk, fallback: Position | undefined): LearnedPoint[] =>
    placesOf(walkHead(walk), fallback);

/**
 * Evenly fewer entries.
 *
 * @param places entries
 * @param max at most so many
 * @returns the entries, every n-th if there are more
 */
export function thinOut<T>(places: T[], max = MAX_COMPARED_PLACES): T[] {
    return places.length <= max
        ? places
        : Array.from({ length: max }, (_, i) => places[Math.floor((i * places.length) / max)]);
}

/** no value of a level in 0.1 dB */
const UNKNOWN = LARGEST;

/**
 * Windows of walks in the same room with the same device that are not similar to an earlier one. A window goes only if
 * the earlier one knows everything that it does: all its receivers, and its place.
 *
 * @param walks the walks
 * @returns indexes of the windows per walk
 */
function differentWindows(walks: Located[]): number[][] {
    const receivers = [...new Set(walks.flatMap(w => w.places.receivers))];
    const size = receivers.length;
    const total = walks.reduce((sum, w) => sum + w.places.windows.length, 0);
    const kept = new Int16Array(total * size);
    // NaN: only the room is known
    const xs = new Float32Array(total);
    const ys = new Float32Array(total);
    let count = 0;
    return walks.map(walk => {
        const { places } = walk;
        const columns = places.receivers.map(r => receivers.indexOf(r));
        return [...places.windows.keys()].filter(w => {
            // taken as one of the kept ones until a similar one is found
            const own = count * size;
            kept.fill(UNKNOWN, own, own + size);
            let known = 0;
            columns.forEach((column, i) => {
                const [n, rssi] = places.levels.subarray((w * columns.length + i) * CELL);
                if (n >= 0) {
                    kept[own + column] = n ? rssi : NOT_HEARD_DB * 10;
                    known++;
                }
            });
            const spot = spotOf(walk, places.windows[w][1]);
            xs[count] = spot?.x ?? NaN;
            ys[count] = spot?.y ?? NaN;
            const limit = (SIMILAR_DB * 10) ** 2 * known;
            // the last ones first: they are the most likely ones
            for (let k = count - 1; k >= Math.max(count - SIMILAR_TO, 0); k--) {
                if (spot && !(Math.hypot(xs[k] - xs[count], ys[k] - ys[count]) <= SIMILAR_M)) {
                    continue;
                }
                let sum = 0;
                for (let c = 0; c < size && sum <= limit; c++) {
                    const level = kept[own + c];
                    if (level !== UNKNOWN) {
                        const other = kept[k * size + c];
                        sum += other === UNKNOWN ? Infinity : (level - other) ** 2;
                    }
                }
                if (sum <= limit) {
                    return false;
                }
            }
            count++;
            return true;
        });
    });
}

/**
 * Too many long walks would slow down every comparison. Then only windows that differ take part, and if that is not
 * enough evenly fewer of them. Below the limit all of them take part.
 *
 * @param walks the walks
 * @param groupOf walks of the same group (room and device) may stand for each other
 * @param max windows that may take part
 * @returns indexes of the windows per walk, undefined if all of them take part
 */
export function chooseWindows<T extends Located>(
    walks: T[],
    groupOf: (walk: T) => string,
    max = MAX_COMPARED_PLACES,
): number[][] | undefined {
    if (walks.reduce((sum, w) => sum + w.places.windows.length, 0) <= max) {
        return undefined;
    }
    const groups = new Map<string, number[]>();
    walks.forEach((walk, i) => {
        const group = groupOf(walk);
        groups.set(group, [...(groups.get(group) ?? []), i]);
    });
    const different: number[][] = [];
    for (const group of groups.values()) {
        differentWindows(group.map(i => walks[i])).forEach((windows, i) => (different[group[i]] = windows));
    }
    const result = walks.map((): number[] => []);
    for (const [i, window] of thinOut(
        different.flatMap((windows, i) => windows.map((w): [number, number] => [i, w])),
        max,
    )) {
        result[i].push(window);
    }
    return result;
}
