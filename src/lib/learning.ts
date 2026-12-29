/**
 * Learned rooms and positions: recording of points and walks, storage, check and use.
 *
 * Everything that touches ioBroker goes through LearningHost, so the logic can be tested with a simulated clock.
 */

import { isDeepStrictEqual } from 'node:util';
import {
    FingerprintModel,
    MIN_POINTS,
    MIN_RECEIVERS,
    MIN_ROOMS,
    trustOf,
    type Estimate,
    type FingerprintResult,
    type FloorOf,
    type LearnedPoint,
    type LikelyPlace,
    type Signals,
} from './fingerprint';
import { pointsFor } from './extrapolate';
import { AREA_SHARE, AREA_SHARPNESS, likelyArea } from './likely-area';
import type { HouseOptions } from './house-source';
import type { PlanFollow } from './plan-follow';
import { planCache, WallModel, type ReceiverPlace } from './wall-model';
import {
    clampIntoRoom,
    nearestOnPolygon,
    pointsForArea,
    roomAt,
    suggestPlaces,
    type House,
    type HouseRoom,
    type Point,
} from './house-plan';
import { blocksWay, suggestRoute } from './route';
import { LearnedRoom, type LearnedRoomOptions, type LearnedRoomState } from './learned-room';
import { NOT_HOME } from './room-assignment';
import { weightedVariance } from './rssi-filter';
import type { SignalReport, SignalTracker } from './signal-tracker';
import {
    carryHeight,
    coordinate,
    countReports,
    MAX_WALKS,
    renameDecisions,
    renameList,
    renameWalkReceiver,
    routePoints,
    WALK_MAX_DECISIONS,
    WALK_MAX_MARKS,
    WALK_MAX_SAMPLES,
    WALK_MAX_STEPS,
    WALK_MIN_MS,
    WALK_STEP_KINDS,
    walkInfo,
    walkNote,
    walkTimes,
    type Walk,
    type WalkAnchor,
    type WalkDecision,
    type WalkMark,
    type WalkSample,
    type WalkStep,
    type WalkStepKind,
} from './walks';
import {
    isReady,
    parseRoomTest,
    renameConfused,
    roomState,
    sharesAgain,
    TEST_CARRIED_MS,
    TEST_LEAD_MS,
    TEST_STILL_MS,
    TEST_TICK_MS,
    verdictAgain,
    verdictOf,
    withoutRecord,
    type RoomState,
    type RoomTest,
    type TestPart,
    type TestResult,
} from './room-test';
import {
    noteReport,
    noteTick,
    receiversChanged,
    renameInRecord,
    TestRun,
    type ReceiverSpot,
    type TestRecord,
} from './test-record';
import { groupMarks, sameMark } from './same-mark';
import { chooseWindows, placesOf, renameHead, walkHead, type WalkHead } from './walk-places';
import {
    CHECK_WALK_PLACES,
    neighboursOf,
    roomQuality,
    samePlaceAs,
    type RoomCheck,
    type RoomQuality,
} from './room-quality';

/** Duration of a recording: the mean of a lying device is exact to a few tenths of a dB after 30 s already */
export const RECORD_MS = 30_000;
const MAX_POINTS = 500;
const MAX_ROOMS = 100;
const MAX_TARGET = 20;
const MAX_SAMPLES = 5000;
/** Signals of the device chosen in the admin are collected this long after the last request. */
const WATCH_MS = 120_000;
/** Calibrate the uncertainty this long after the last change, so that a series of changes is calibrated once. */
const CALIBRATE_DELAY_MS = 10_000;
/** Fewer results of leaving out a point are no calibration. */
const CALIBRATE_MIN = 5;
/** The device should lie within the uncertainty in this share of the cases. */
const CALIBRATE_SHARE = 2 / 3;
/** Standard deviation assumed for very few packets (dB). */
const FEW_PACKETS_SD = 5;
/** The pattern changed by more than this between the parts of a recording: the device was moved (dB). */
const MOVED_DB = 8;
/** Fewer packets per receiver are too few for a good point. */
const GOOD_PACKETS = 4;
/** A second room that fits nearly as well: at most this much worse. */
const NARROW = 1.15;

export type RoomSize = 'small' | 'medium' | 'large';

export type LearnRoom = {
    id: string;
    name: string;
    /** false: a room without an own receiver, it only exists because of the learned points */
    receiver: boolean;
    size: RoomSize;
    /** planned number of points */
    target: number;
    /** id of this room in the floor plan of home3d */
    planRoom?: string;
};

export type ReceiverInfo = { id: string; name: string; position?: [number, number]; floor?: string };

export type Quality = 'good' | 'few' | 'moved';

export type StoredPoint = LearnedPoint & {
    time: number;
    device: string;
    quality: Quality;
};

export type LearnStep = 'prepare' | 'rooms' | 'record' | 'check' | 'enable';

/** Place of a recording: fixed from its start on */
type Place = {
    room: string;
    x: number;
    y: number;
    floor?: string;
    /** height above the ground of the floor (m) */
    z?: number;
    /** point that is recorded again */
    replaces?: string;
};

/** Place in a room where the way of a guided walk starts and ends */
export type RouteStart = { x: number; y: number; floor?: string };

/** Way of the device in the guided walks of a room, it starts and ends at a learned point or simply at a place */
export type Route = {
    room: string;
    /** id of the learned point */
    anchor?: string;
    /** the place, only without a learned point; it is no learned point and never compared with */
    start?: RouteStart;
    /** waypoints without the start, in the direction of the first round */
    points: [number, number][];
};

/** Decision for one device: learned points and walks together, or only the nearest receiver */
export type DeviceUse = {
    /** cleaned device id */
    device: string;
    on: boolean;
    /** test: switched on by the adapter after the final test, user: by hand */
    by: 'test' | 'user';
};

export type LearnData = {
    version: 1;
    /** learned rooms are used for every device without a decision of its own (devices) */
    enabled: boolean;
    /** the same devices are also compared with places taken from the recorded walks */
    useWalks?: boolean;
    /** devices with a decision of their own */
    devices?: DeviceUse[];
    /**
     * The adapter may switch learned rooms on after the final test although `enabled` is off. false: switched off by
     * hand; missing: a file of an earlier version, there it is not known why they are off
     */
    auto?: boolean;
    rooms: LearnRoom[];
    points: StoredPoint[];
    /** at most one per room */
    routes?: Route[];
    /** where the guided way was left */
    session?: { device: string; step: LearnStep; room?: string };
    /** recorded, waiting for the decision of the user */
    pending?: StoredPoint & { replaces?: string };
    /** recording in progress; still there after a restart = interrupted */
    recording?: Place & { device: string };
    /** walk in progress; still there after a restart = lost */
    walking?: WalkNote;
    /** last result of the final test per device and room */
    tests?: RoomTest[];
    /** a walk was started: weak readings are needed from then on, see node-range.ts */
    weak?: boolean;
    /** receivers that are not on the map, as the user said, e.g. in an attic the plan does not have */
    offMap?: string[];
};

/** Everything signals are compared with: the recordings one choice allows, prepared */
type Comparison = {
    /** places of the walks, never stored */
    walkPoints: StoredPoint[];
    /** learned points and places of the walks */
    points: StoredPoint[];
    /** they are enough to compare rooms */
    enough: boolean;
    model: FingerprintModel;
    /** with the points of other devices converted for one device, see extrapolate.ts */
    models: Map<string, FingerprintModel>;
};

/** A final test in progress, see room-test.ts; only in memory */
type Testing = {
    room: string;
    device: string;
    /** ms at the start */
    start: number;
    /** raw values so far */
    record: TestRecord;
    /** evaluates them: the device may not use the learned rooms yet */
    run: TestRun;
    /** something was changed meanwhile: the first part was compared with something else */
    mixed?: boolean;
};

/** A single measurement: reports of the receivers not older than this. At rest nodes report only every few seconds. */
export const RAW_MS = 10_000;

/** What is left of a walk that was interrupted by a restart */
export type WalkNote = { room: string; device: string; start: number };

const percent = (share: number): string => `${Math.round(share * 100)} %`;

/**
 * @param result of a test
 * @returns share of the time the learned room was right, for the log
 */
const recognised = (result: TestResult): string => {
    const { learned, still, carried } = result;
    const parts = still && carried;
    return `${percent(learned)} of the time${parts ? ` (lying ${percent(still.learned)}, carried ${percent(carried.learned)})` : ''}`;
};

export type LearnError =
    | 'invalid'
    | 'noRoom'
    | 'roomExists'
    | 'tooMany'
    | 'busy'
    | 'nothingPending'
    | 'noDevice'
    | 'notEnough'
    | 'notReady'
    | 'tooShort'
    | 'otherRoom'
    | 'otherDevice'
    | 'noRoute'
    | 'notLearned'
    | 'roomNotLearned'
    | 'tooFewReceivers'
    | 'testRunning'
    | 'notHeard';

/** So long a device has to sound like outside before it is shown */
const OUTSIDE_MS = 10_000;

export type LearningHost = {
    log: Pick<ioBroker.Logger, 'debug' | 'info' | 'warn'>;
    now(): number;
    later(callback: () => void, ms: number): void;
    save(data: LearnData): void;
    /** every walk has its own file */
    saveWalk(walk: Walk): void;
    /**
     * Read a stored walk, change it and store it again, after everything that was asked for before: its reports are not
     * kept in memory. done gets the changed walk, undefined if that failed; never before this returns.
     */
    changeWalk(id: string, change: (walk: Walk) => void, done: (walk: Walk | undefined) => void): void;
    deleteWalk(id: string): void;
    /** every final test has its own file too */
    saveTest(record: TestRecord): void;
    deleteTest(id: string): void;
    /** on: all receivers report as fast as they can, off: as configured */
    boost(on: boolean): void;
    /** id for the name of a room; empty if there is none */
    roomId(name: string): string;
    /** ids below rooms. that are in use */
    roomIds(): string[];
    /** create or rename the objects of a room without receiver */
    writeRoom(room: LearnRoom): void;
    /** the room was removed from the list; the objects of a room without receiver have to go */
    removeRoom(room: LearnRoom): void;
    /** floor plan in the coordinates of the nodes, if there is one */
    house(): House | undefined;
    houseOptions(): HouseOptions;
    /** position of a receiver in the plan */
    placeOf(receiver: string): { x: number; y: number; z?: number; floor?: string } | undefined;
    receivers(): ReceiverInfo[];
    /** floor on which a receiver hangs, also if it did not report yet */
    floorOf(receiver: string): string | undefined;
    /** room of ioBroker of a receiver or learned room */
    enumOf(id: string): string | undefined;
    /** choose the room of ioBroker of a learned room */
    assign(id: string, enumId: string): boolean;
    /** the receiver hangs on another floor: its room of ioBroker has to be found again */
    release(id: string): void;
    /** single measurements of this device are needed, whatever was learned; missing: of none */
    measures?(device: string): boolean;
    /** room by distance, NOT_HOME if the device is not there */
    roomByDistance(device: string): string;
    /** rooms, points or the switch changed: evaluate all devices again */
    changed(): void;
};

type Sample = SignalReport & { receiver: string };
type Recording = Place & { device: string; start: number; end: number; samples: Sample[] };
/** A walk in progress, only in memory: it is lost with a restart */
type Walking = {
    room: string;
    device: string;
    note: string;
    /** in the future as long as the user is on the way to the room */
    start: number;
    /** it ends by itself */
    end: number;
    samples: Map<string, WalkSample[]>;
    smoothed: Set<string>;
    count: number;
    decisions: WalkDecision[];
    marks: WalkMark[];
    anchor?: WalkAnchor;
    steps: WalkStep[];
};

/** Result of leaving out every point once */
export type CheckResult = {
    points: { id: string; room: string; found?: string; error?: number; narrow?: string }[];
    /** rooms that are mixed up, most frequent first */
    confused: { rooms: [string, string]; count: number; narrow: number }[];
    /** rooms with a single point: nothing is left to compare */
    single: string[];
    /** planned rooms without points */
    empty: string[];
    /** receivers that some points do not know, e.g. because they were added later */
    unknownReceivers: { receiver: string; points: number }[];
    /** typical (median) position error in metres */
    error?: number;
    /** with a floor plan: does it help to consider the walls? */
    plan?: { walls: CheckSummary; noWalls: CheckSummary };
};

export type CheckSummary = { right: number; total: number; error?: number };

/** The check leaves out at most this many points, more would only take longer. */
const CHECK_POINTS = 60;
const CHECK_CELL_SIZE = 0.75;

/** Room of the floor plan for the admin */
export type PlanRoom = {
    id: string;
    name: string;
    floor?: string;
    /** m² */
    area: number;
    /** recommended number of points */
    points: number;
    /** shaft or niche, not worth learning */
    small: boolean;
    /** learned room */
    room?: string;
    /** receiver whose room this probably is, if it was not taken over yet */
    receiver?: string;
    /** all receivers hanging in it */
    receivers: string[];
    /** good places for the next points */
    places: [number, number][];
};

/** A receiver this close to a wall belongs to the side of its room (m). */
const WALL_REACH = 0.3;

/** Smaller rooms are shafts and niches (m²). */
const SMALL_AREA = 1.5;

/**
 * Compare names of rooms, "NSPanel Küche" is the kitchen.
 *
 * @param room name of a room
 * @param other name of a room or receiver
 * @returns true if they mean the same
 */
function sameName(room: string, other: string): boolean {
    const words = (v: string): string[] =>
        v
            .toLowerCase()
            .replace(/ae/g, 'ä')
            .replace(/oe/g, 'ö')
            .replace(/ue/g, 'ü')
            .split(/[^\p{L}\p{N}]+/u)
            .filter(w => w && w !== 'nspanel');
    return words(room).join(' ') === words(other).join(' ');
}

/**
 * @param points learned points and places of walks
 * @returns true if they are enough to compare rooms
 */
const enough = (points: LearnedPoint[]): boolean =>
    points.length >= MIN_POINTS && new Set(points.map(p => p.room)).size >= MIN_ROOMS;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
const round1 = (v: number): number => Math.round(v * 10) / 10;
// height of a learned point: 0 to 3 m in steps of 5 cm
const pointHeight = (v: unknown): number | undefined =>
    typeof v === 'number' && v >= 0 && v <= 3 ? Math.round(v * 20) / 20 : undefined;
const heightIn = (v: unknown): { z?: number } => {
    const z = isRecord(v) ? pointHeight(v.z) : undefined;
    return z === undefined ? {} : { z };
};

const SIZES: RoomSize[] = ['small', 'medium', 'large'];
const STEPS: LearnStep[] = ['prepare', 'rooms', 'record', 'check', 'enable'];

const emptyData = (): LearnData => ({ version: 1, enabled: false, rooms: [], points: [] });

/**
 * Read stored data. Everything unusable is dropped.
 *
 * @param raw parsed file
 * @returns the data, undefined if it is no such file at all
 */
export function parseLearnData(raw: unknown): LearnData | undefined {
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.rooms) || !Array.isArray(raw.points)) {
        return undefined;
    }
    const data = emptyData();
    data.enabled = raw.enabled === true;
    if (raw.useWalks === true) {
        data.useWalks = true;
    }
    if (raw.weak === true) {
        data.weak = true;
    }
    if (typeof raw.auto === 'boolean') {
        data.auto = raw.auto;
    }
    const offMap = (Array.isArray(raw.offMap) ? raw.offMap : []).map(text).filter(id => !!id);
    if (offMap.length) {
        data.offMap = [...new Set(offMap)];
    }
    for (const d of Array.isArray(raw.devices) ? (raw.devices as unknown[]) : []) {
        const device = isRecord(d) ? text(d.device) : '';
        if (isRecord(d) && device && !data.devices?.some(o => o.device === device)) {
            const by = d.by === 'test' ? 'test' : 'user';
            (data.devices ??= []).push({ device, on: d.on === true, by });
        }
    }
    for (const r of raw.rooms as unknown[]) {
        if (isRecord(r) && text(r.id) && !data.rooms.some(o => o.id === r.id)) {
            data.rooms.push({
                id: text(r.id),
                name: text(r.name) || text(r.id),
                receiver: r.receiver === true,
                size: SIZES.includes(r.size as RoomSize) ? (r.size as RoomSize) : 'medium',
                target: Math.min(Math.max(Math.round(Number(r.target)) || 0, 0), MAX_TARGET),
                ...(text(r.planRoom) ? { planRoom: text(r.planRoom) } : {}),
            });
        }
    }
    const point = (p: unknown): StoredPoint | undefined => {
        if (!isRecord(p) || !text(p.id) || !isRecord(p.signals) || !data.rooms.some(r => r.id === p.room)) {
            return undefined;
        }
        const [x, y] = [coordinate(p.x), coordinate(p.y)];
        if (x === undefined || y === undefined) {
            return undefined;
        }
        const signals: Signals = {};
        for (const [receiver, s] of Object.entries(p.signals)) {
            if (isRecord(s) && s.heard === false) {
                signals[receiver] = { heard: false };
            } else if (isRecord(s) && [s.rssi, s.sd, s.n].every(v => typeof v === 'number' && Number.isFinite(v))) {
                signals[receiver] = { heard: true, rssi: s.rssi as number, sd: s.sd as number, n: s.n as number };
            }
            if (signals[receiver] && isRecord(s) && typeof s.floor === 'number' && Number.isFinite(s.floor)) {
                signals[receiver].floor = s.floor;
            }
        }
        return {
            id: text(p.id),
            room: p.room as string,
            x,
            y,
            ...floorIn(p),
            ...heightIn(p),
            signals,
            time: Number(p.time) || 0,
            device: text(p.device),
            quality: p.quality === 'few' || p.quality === 'moved' ? p.quality : 'good',
        };
    };
    data.points = (raw.points as unknown[]).map(point).filter(p => p !== undefined);
    for (const r of Array.isArray(raw.routes) ? (raw.routes as unknown[]) : []) {
        const points = isRecord(r) ? routePoints(r.points) : undefined;
        if (
            !isRecord(r) ||
            !points ||
            !data.rooms.some(o => o.id === r.room) ||
            data.routes?.some(o => o.room === r.room)
        ) {
            continue;
        }
        const start = r.anchor === undefined ? routeStartIn(r.start) : undefined;
        if (start || data.points.some(p => p.id === r.anchor)) {
            const from = start ? { start } : { anchor: r.anchor as string };
            (data.routes ??= []).push({ room: r.room as string, ...from, points });
        }
    }
    const pending = point(raw.pending);
    if (pending) {
        data.pending = { ...pending, ...replacesOf(raw.pending) };
    }
    if (isRecord(raw.session) && text(raw.session.device)) {
        data.session = {
            device: text(raw.session.device),
            step: STEPS.includes(raw.session.step as LearnStep) ? (raw.session.step as LearnStep) : 'prepare',
            ...(text(raw.session.room) ? { room: text(raw.session.room) } : {}),
        };
    }
    if (isRecord(raw.recording) && data.rooms.some(r => r.id === (raw.recording as Place).room)) {
        const [x, y] = [coordinate(raw.recording.x), coordinate(raw.recording.y)];
        if (x !== undefined && y !== undefined) {
            data.recording = {
                room: raw.recording.room as string,
                x,
                y,
                ...floorIn(raw.recording),
                ...heightIn(raw.recording),
                device: text(raw.recording.device),
                ...replacesOf(raw.recording),
            };
        }
    }
    const { walking } = raw;
    const walked = isRecord(walking) ? walking.room : undefined;
    if (isRecord(walking) && text(walking.device) && (walked === NOT_HOME || data.rooms.some(r => r.id === walked))) {
        data.walking = {
            room: walking.room as string,
            device: text(walking.device),
            start: Number(walking.start) || 0,
        };
    }
    const tests = (Array.isArray(raw.tests) ? raw.tests : []).flatMap((t: unknown): RoomTest[] => {
        const test = parseRoomTest(t);
        return test && data.rooms.some(r => r.id === test.room) ? [test] : [];
    });
    if (tests.length) {
        data.tests = tests;
    }
    return data;
}

function floorIn(v: Record<string, unknown>): { floor?: string } {
    return text(v.floor) ? { floor: text(v.floor) } : {};
}

function routeStartIn(v: unknown): RouteStart | undefined {
    const [x, y] = isRecord(v) ? [coordinate(v.x), coordinate(v.y)] : [];
    return x === undefined || y === undefined ? undefined : { x, y, ...floorIn(v as Record<string, unknown>) };
}

function replacesOf(v: unknown): { replaces?: string } {
    const id = isRecord(v) ? text(v.replaces) : '';
    return id ? { replaces: id } : {};
}

/**
 * Summarise a recording.
 *
 * @param samples all reports
 * @param start start of the recording
 * @param end its end
 * @param silent receivers that were working all the time
 * @returns signals per receiver and the quality
 */
export function summarize(
    samples: Sample[],
    start: number,
    end: number,
    silent: string[],
): { signals: Signals; quality: Quality } {
    const signals: Signals = {};
    for (const receiver of silent) {
        signals[receiver] = { heard: false };
    }
    /** mean per third of the time, receivers with values in all of them */
    const parts: number[][] = [];
    const mean = (list: Sample[]): number =>
        list.reduce((sum, s) => sum + s.rssi * s.n, 0) / list.reduce((sum, s) => sum + s.n, 0);
    let packets: number[] = [];
    for (const receiver of new Set(samples.map(s => s.receiver))) {
        const own = samples.filter(s => s.receiver === receiver);
        const n = own.reduce((sum, s) => sum + s.n, 0);
        const sd = Math.sqrt(weightedVariance(own.map(s => ({ value: s.rssi, weight: s.n }))));
        signals[receiver] = {
            heard: true,
            rssi: round1(mean(own)),
            sd: round1(n < 3 ? Math.max(sd, FEW_PACKETS_SD) : sd),
            n,
        };
        packets.push(n);
        const thirds = [0, 1, 2].map(i =>
            own.filter(s => Math.min(Math.floor(((s.t - start) / (end - start)) * 3), 2) === i),
        );
        if (thirds.every(list => list.reduce((sum, s) => sum + s.n, 0) >= 2)) {
            parts.push(thirds.map(mean));
        }
    }
    packets = packets.sort((a, b) => b - a);
    // turning around changes the values too, but not as much at all receivers as walking to another place
    const change = (a: number, b: number): number =>
        Math.sqrt(parts.reduce((sum, p) => sum + (p[a] - p[b]) ** 2, 0) / parts.length);
    const moved = parts.length >= 2 && Math.max(change(0, 1), change(1, 2), change(0, 2)) > MOVED_DB;
    const few = packets.length < 2 || packets[1] < GOOD_PACKETS || Object.keys(signals).length < MIN_RECEIVERS;
    return { signals, quality: few ? 'few' : moved ? 'moved' : 'good' };
}

export class Learning {
    private data: LearnData = emptyData();
    /** see chosen; undefined: something changed, it is made again when it is needed */
    private built: Comparison | undefined = {
        walkPoints: [],
        points: [],
        enough: false,
        model: new FingerprintModel([]),
        models: new Map(),
    };
    /** points and walks together, made when it is needed */
    private everything: Comparison | undefined;
    /** devices that sound like the walks outside, since when */
    private readonly outsideSince = new Map<string, number>();
    /** the same and the places of the walks outside, only for fitsNotHome; null: there are none */
    private outside: Pick<Comparison, 'points' | 'models'> | null | undefined;
    /** the learned points alone are enough to compare rooms */
    private pointsEnough = false;
    /** what does not change as long as the plan stays, with and without its walls */
    private planCaches = { walls: planCache(), open: planCache() };
    /** receivers the model without points was made for */
    private modelReceivers = 0;
    /** there is a floor without learned points: receivers that appear there change the model */
    private openFloor = false;
    private recording: Recording | undefined;
    private walking: Walking | undefined;
    private testing: Testing | undefined;
    /** why the last test has no result, for the admin */
    private testFailed: { device: string; room: string; error: string; part?: TestPart } | undefined;
    /** raw values of the stored tests by id */
    private readonly records = new Map<string, TestRecord>();
    /** evaluating the stored tests again, see calibration */
    private recalculation: 'idle' | 'due' | 'running' | 'again' = 'idle';
    private stopped = false;
    private storedWalks: WalkHead[] = [];
    /** walks whose windows are taken from their reports again */
    private rereading = 0;
    /** see chooseWindows; that takes a moment with many walks, so it is only done again if one of them changed */
    private readonly chosenWindows = new Map<string, { from: unknown[]; windows: number[][] | undefined }>();
    /** factor of the uncertainty, see calibrate() */
    private uncertaintyScale = 1;
    /** how well the rooms are found again, see calibrate(); empty until that ran */
    private quality = new Map<string, RoomQuality>();
    /** learned points that are found in another room without themselves -> that room */
    private conflicts = new Map<string, string>();
    private calibration: 'idle' | 'due' | 'running' | 'again' = 'idle';
    /** result of the last recording, for the admin: the point is already stored */
    private last: { id: string; room: string; quality: Quality; signals: Signals; replaced: boolean } | undefined;
    /** the plan was corrected before the learned points were loaded, e.g. while the adapter was not running */
    private waitingFollow: PlanFollow | undefined;
    private rooms = new Map<string, LearnedRoom>();
    private watched: { device: string; until: number } | undefined;
    private revision = 1;
    private ready = false;
    /** rooms of the floor plan for the admin, valid for one revision */
    private planRoomCache: { revision: number; rooms: PlanRoom[] } | undefined;

    constructor(
        private readonly host: LearningHost,
        private readonly tracker: SignalTracker,
        private readonly options: LearnedRoomOptions,
    ) {}

    /**
     * Take over the stored data.
     *
     * @param data the data, undefined if there is none
     */
    load(data: LearnData | undefined): void {
        this.data = data ?? emptyData();
        const { points, enabled, useWalks } = this.data;
        if (!points.length && !this.storedWalks.length && !enabled && !useWalks) {
            // nothing learned yet, so nobody switched it off either
            this.data.auto ??= true;
        }
        // left behind if the adapter was stopped at the wrong moment
        this.pruneRecords();
        this.rebuild();
        this.ready = true;
        // random start, so that an open admin page notices a restart
        this.revision = Math.floor(this.host.now() / 1000);
        if (this.data.recording) {
            this.host.log.info('The recording of a point was interrupted by a restart, please repeat it');
        }
        if (this.data.walking) {
            this.host.log.info(
                `The walk in ${this.data.walking.room} was interrupted by a restart and is lost, please repeat it`,
            );
        }
        if (this.waitingFollow) {
            this.followPlan(this.waitingFollow);
            this.waitingFollow = undefined;
        }
        // recorded by a version that waited for the user to take it over
        if (this.data.pending) {
            this.accept({});
        }
        this.houseChanged();
    }

    /**
     * Take over the stored walks, before load(): a plan that was corrected meanwhile moves their marks too.
     *
     * @param walks all readable ones
     */
    loadWalks(walks: WalkHead[]): void {
        this.storedWalks = [...walks].sort((a, b) => a.start - b.start);
        this.revision++;
        if (walks.length) {
            this.host.log.info(`${walks.length} recorded walks`);
        }
    }

    get walks(): readonly WalkHead[] {
        return this.storedWalks;
    }

    /**
     * Take over the raw values of the final tests, before load().
     *
     * @param records all readable ones
     */
    loadTests(records: TestRecord[]): void {
        for (const record of records) {
            this.records.set(record.id, record);
        }
    }

    /** The adapter stops: a walk in progress is lost, the receivers go back to their rate. */
    shutdown(): void {
        // the note of the walk stays: the next start reports it
        this.stopWalking();
        this.stopped = true;
    }

    /** Learned rooms are used for the devices without a decision of their own. */
    get active(): boolean {
        return !!this.usedFor('');
    }

    /** Tell in the log what is used. Only once everything is loaded: the model has to be made for it. */
    logUse(): void {
        const { points } = this.data;
        if (points.length) {
            this.host.log.info(
                `${points.length} learned points in ${new Set(points.map(p => p.room)).size} rooms, ${this.active ? 'used for rooms and positions' : 'not used'}`,
            );
        }
    }

    private useOf(device: string): DeviceUse | undefined {
        return this.data.devices?.find(d => d.device === device);
    }

    /**
     * What was learned and is used for a device.
     *
     * @param device cleaned device id
     * @returns undefined if it is switched off or not enough
     */
    private learnedFor(device: string): Comparison | undefined {
        const use = this.useOf(device);
        if (!(use?.on ?? this.data.enabled)) {
            return undefined;
        }
        const from = use ? this.all : this.chosen;
        return from.enough && from.model.usable ? from : undefined;
    }

    /**
     * What decides on room and position of a device.
     *
     * @param device cleaned device id
     * @returns undefined if only the distances do
     */
    private usedFor(device: string): Comparison | undefined {
        const computed = this.withoutPoints && !this.pointsEnough && this.chosen.model.usable;
        return this.learnedFor(device) ?? (computed ? this.chosen : undefined);
    }

    /** What is checked for the quality of the rooms: that what is used, if only for some devices */
    private get checked(): Comparison {
        return this.data.devices?.some(d => d.on) ? this.all : this.chosen;
    }

    /** Points and walks together, whatever is switched on. */
    private get all(): Comparison {
        if (this.data.useWalks) {
            return this.chosen;
        }
        if (!this.everything) {
            // made first, it sets modelReceivers
            const { chosen } = this;
            const receivers = this.modelReceivers;
            const walkPoints = this.placesOfWalks();
            this.everything = walkPoints.length ? this.compareWith(walkPoints) : chosen;
            // a new receiver since the other one was made: both have to be made again
            this.modelReceivers = receivers;
        }
        return this.everything;
    }

    /**
     * What the switches for all devices allow: the learned points, and the walks if they are used. Several changes in a
     * row, as at the start, make it only once.
     */
    private get chosen(): Comparison {
        this.built ??= this.compareWith(this.data.useWalks ? this.placesOfWalks() : []);
        return this.built;
    }

    private compareWith(walkPoints: StoredPoint[]): Comparison {
        const points = [...this.groupedPoints, ...walkPoints];
        const model = this.createModel(points);
        model.uncertaintyScale = this.uncertaintyScale;
        return { walkPoints, points, enough: enough(points), model, models: new Map() };
    }

    /** The user allowed to use the plan before anything was learned. */
    private get withoutPoints(): boolean {
        return !!this.host.house() && this.host.houseOptions().withoutPoints === true;
    }

    /** Nodes shall report weak devices too: since the first walk, or as learned rooms are used. */
    get needsWeak(): boolean {
        return this.data.weak === true || this.data.enabled || this.data.devices?.some(d => d.on) === true;
    }

    /** Devices with recordings: those with points in the order of their first one, then those with walks only */
    get recordedDevices(): string[] {
        const { points } = this.data;
        const walks = [...this.storedWalks].sort((a, b) => a.start - b.start);
        return [...new Set([...[...points].sort((a, b) => a.time - b.time), ...walks].map(r => r.device))];
    }

    get learnRooms(): readonly LearnRoom[] {
        return this.data.rooms;
    }

    /**
     * Room that has no receiver and only exists because it was learned.
     *
     * @param id cleaned room id
     * @returns true if it is one
     */
    isStandalone(id: string): boolean {
        return this.data.rooms.some(r => r.id === id && !r.receiver);
    }

    /**
     * Signals of this device are needed.
     *
     * @param device cleaned device id
     * @returns true if they are
     */
    wants(device: string): boolean {
        return (
            !!this.usedFor(device) ||
            !!this.withOutside ||
            this.host.measures?.(device) === true ||
            this.recording?.device === device ||
            this.walking?.device === device ||
            this.testing?.device === device ||
            (this.watched?.device === device && this.host.now() < this.watched.until)
        );
    }

    /**
     * Report of a receiver, before anything is merged or smoothed by the adapter.
     *
     * @param device cleaned device id
     * @param receiver room id
     * @param report raw values
     * @param smoothed the receiver smooths itself
     */
    add(device: string, receiver: string, report: SignalReport, smoothed: boolean): void {
        if (!this.wants(device)) {
            return;
        }
        this.tracker.add(device, receiver, report, smoothed);
        if (this.testing?.device === device) {
            noteReport(this.testing.record, receiver, { ...report, at: this.host.now() }, smoothed);
        }
        const recording = this.recording;
        if (
            recording?.device === device &&
            report.t >= recording.start &&
            report.t <= recording.end &&
            recording.samples.length < MAX_SAMPLES
        ) {
            recording.samples.push({ ...report, receiver });
        }
        const walking = this.walking;
        if (
            walking?.device === device &&
            report.t >= walking.start &&
            report.t <= walking.end &&
            walking.count < WALK_MAX_SAMPLES
        ) {
            const list = walking.samples.get(receiver) ?? [];
            list.push([Math.round(report.t - walking.start), round1(report.rssi), report.n]);
            walking.samples.set(receiver, list);
            walking.count++;
            if (smoothed) {
                walking.smoothed.add(receiver);
            }
        }
    }

    /**
     * Room and position of a device from the learned points.
     *
     * @param device cleaned device id
     * @param byDistance room by distance
     * @returns undefined if the learned points are not used
     */
    decide(device: string, byDistance: string): LearnedRoomState | undefined {
        if (
            this.built &&
            (this.openFloor || (this.withoutPoints && !this.pointsEnough)) &&
            this.tracker.receiverIds.length !== this.modelReceivers
        ) {
            this.rebuild();
        }
        const from = this.usedFor(device);
        const state = from && this.evaluate(device, byDistance, from);
        if (from && byDistance !== NOT_HOME && this.fitsNotHome(device)) {
            this.outsideSince.set(device, this.outsideSince.get(device) ?? this.host.now());
        } else {
            this.outsideSince.delete(device);
        }
        if (this.walking?.device === device) {
            this.noteDecision(this.walking, state?.room ?? byDistance, state?.learned ? 1 : 0);
        }
        return state;
    }

    /**
     * The device is received, but has been sounding like the walks outside for a while: at a window it does for a moment.
     *
     * @param device cleaned device id
     * @returns true if it does; only for showing it
     */
    private soundsOutside(device: string): boolean {
        const since = this.outsideSince.get(device);
        return since !== undefined && this.host.now() - since >= OUTSIDE_MS;
    }

    private noteDecision(walking: Walking, room: string, learned: 0 | 1): void {
        const { decisions, start, end } = walking;
        const last = decisions[decisions.length - 1];
        const now = this.host.now();
        const time = now - start;
        const changed = last?.[1] !== room || last[2] !== learned;
        if (changed && time >= 0 && now <= end && decisions.length < WALK_MAX_DECISIONS) {
            decisions.push([time, room, learned]);
        }
    }

    /** Rooms and the walks outside (room NOT_HOME). Nothing but fitsNotHome may use it. */
    private get withOutside(): Pick<Comparison, 'points' | 'models'> | undefined {
        if (this.outside === undefined) {
            const walks = this.storedWalks.filter(w => w.room === NOT_HOME);
            const { enough: known, points } = walks.length ? this.all : { enough: false, points: [] };
            const places = known ? this.comparedPlaces(walks, () => ({ room: NOT_HOME })) : [];
            this.outside = places.length ? { points: [...points, ...places], models: new Map() } : null;
        }
        return this.outside ?? undefined;
    }

    /**
     * Does the device sound like the walks recorded outside, more than like any room? Without smoothing and inertia: the
     * last report of every receiver counts. This says nothing about the room and changes nothing.
     *
     * @param device cleaned device id
     * @returns undefined if nothing was recorded outside, less than two rooms are learned or too few receivers report
     */
    fitsNotHome(device: string): boolean | undefined {
        const from = this.withOutside;
        if (!from) {
            return undefined;
        }
        let model = from.models.get(device);
        if (!model) {
            // measured only: the floor plan knows nothing about the outside
            model = new FingerprintModel(pointsFor(from.points, device).points);
            from.models.set(device, model);
        }
        const best = model.match(this.tracker.signals(device, RAW_MS))?.rooms[0];
        return best && best.room === NOT_HOME;
    }

    /**
     * What the last report of every receiver says, without smoothing and inertia, compared with everything there is:
     * points, walks and the rooms computed from the floor plan. Also if learned rooms are switched off for the device.
     *
     * @param device cleaned device id
     * @param enough the rooms that can be recognised are enough
     * @returns the room that fits best; outside: none of them fits, or the walks outside fit better; unclear: too few
     *   receivers; undefined if there is nothing to compare with
     */
    measure(
        device: string,
        enough: (rooms: ReadonlySet<string>) => boolean,
    ): { room: string } | 'outside' | 'unclear' | undefined {
        const from = this.all;
        if (!from.model.usable || !enough(from.model.rooms)) {
            return undefined;
        }
        const best = this.modelFor(device, from).match(this.tracker.signals(device, RAW_MS))?.rooms[0];
        if (!best) {
            return 'unclear';
        }
        return trustOf(best.deviation) === 0 || this.fitsNotHome(device) ? 'outside' : { room: best.room };
    }

    private evaluate(device: string, byDistance: string, from: Comparison): LearnedRoomState {
        let room = this.rooms.get(device);
        if (!room) {
            room = new LearnedRoom(this.options);
            this.rooms.set(device, room);
        }
        const state = room.update(
            byDistance,
            this.modelFor(device, from).match(this.tracker.signals(device)),
            this.host.now(),
        );
        const planRoom = state.estimate && this.planRoomOf(state.room);
        if (state.estimate && planRoom) {
            // rooms are not always convex: the mean of two places can lie on the other side of a wall
            const [x, y] = clampIntoRoom([state.estimate.x, state.estimate.y], planRoom);
            return { ...state, estimate: { ...state.estimate, x, y } };
        }
        return state;
    }

    /**
     * Forget a device that is gone.
     *
     * @param device cleaned device id
     */
    forget(device: string): void {
        this.rooms.delete(device);
        this.outsideSince.delete(device);
    }

    /**
     * Explain the current decision for the log.
     *
     * @param device cleaned device id
     * @param state the decision
     * @returns one line
     */
    explain(device: string, state: LearnedRoomState): string {
        const signals = this.tracker.signals(device);
        const result = this.modelFor(device, this.usedFor(device) ?? this.chosen).match(signals);
        const heard = Object.entries(signals).map(([r, s]) => `${r} ${s.heard ? Math.round(s.rssi) : 'not heard'}`);
        const rooms = result?.rooms.slice(0, 3).map(r => `${r.room} ${r.deviation.toFixed(2)}`);
        const points = state.estimate?.points
            .slice(0, 4)
            .map(
                p =>
                    `${p.point.id} [${p.point.x},${p.point.y}] ${Math.round(p.weight * 100)} % deviation ${p.deviation.toFixed(2)}`,
            );
        return `${state.learned ? `room ${state.room}` : 'not used'}, trust ${state.trust.toFixed(2)}; signals: ${heard.join(', ') || 'none'}; rooms: ${rooms?.join(', ') ?? 'not comparable'}; points: ${points?.join(', ') ?? 'none'}`;
    }

    /**
     * Where the device lies in about 9 of 10 cases, for the plan of the admin.
     *
     * @param device cleaned device id
     * @returns outlines on the likeliest floor; undefined if the position does not come from what was learned
     */
    private areaOf(device: string): { floor?: string; outlines: Point[][] } | undefined {
        const from = this.usedFor(device);
        const result =
            from && this.host.roomByDistance(device) !== NOT_HOME && !this.soundsOutside(device)
                ? this.modelFor(device, from).match(this.tracker.signals(device))
                : undefined;
        if (!result || trustOf(result.rooms[0].deviation) === 0) {
            return undefined;
        }
        const floors = new Map<string | undefined, { weight: number; places: LikelyPlace[] }>();
        const known = new Map<string, string | undefined>();
        const places = result.likely(AREA_SHARPNESS).flatMap(p => (p.rough ? this.wholeRoom(p) : p));
        if (places.reduce((sum, p) => sum + p.weight, 0) < 0.5) {
            // nobody knows where the likeliest rooms are: the others would mislead
            return undefined;
        }
        for (const place of places) {
            if (!known.has(place.room)) {
                known.set(place.room, this.floorOf(place.room));
            }
            const floor = known.get(place.room);
            const entry = floors.get(floor) ?? { weight: 0, places: [] };
            entry.weight += place.weight;
            entry.places.push(place);
            floors.set(floor, entry);
        }
        if (!floors.size) {
            return undefined;
        }
        const [floor, best] = [...floors].reduce((a, b) => (b[1].weight > a[1].weight ? b : a));
        const outlines = likelyArea(best.places, AREA_SHARE, room => this.planRoomOf(room)?.points);
        return outlines.length ? { floor, outlines } : undefined;
    }

    /**
     * A room that was only walked: evenly around the place that is known of it, or its receiver, as large as it is said to be.
     *
     * @param place the room with its share
     * @returns places with together the same share; none if nothing tells where the room is
     */
    private wholeRoom(place: LikelyPlace): LikelyPlace[] {
        const same = this.belongsTo(place.room);
        const at =
            place.rough === 'near'
                ? [place.x, place.y]
                : this.host.receivers().find(r => r.position && this.belongsTo(r.id) === same)?.position;
        if (!at) {
            return [];
        }
        const size = this.data.rooms.find(r => this.canonical(r.id) === place.room)?.size;
        const radius = size === 'small' ? 1 : size === 'large' ? 2.5 : 1.7;
        const steps = [-1, -0.5, 0, 0.5, 1];
        const spots = steps.flatMap(x => steps.map(y => [x, y])).filter(([x, y]) => Math.hypot(x, y) <= 1);
        return spots.map(([x, y]) => ({
            room: place.room,
            x: at[0] + x * radius,
            y: at[1] + y * radius,
            weight: place.weight / spots.length,
        }));
    }

    // ---------------------------------------------------------------- receivers

    /**
     * A receiver with this room id exists: a room learned without receiver has one now.
     *
     * @param id cleaned room id
     * @returns true if the room was one without receiver
     */
    receiverAppeared(id: string): boolean {
        const room = this.data.rooms.find(r => r.id === id && !r.receiver);
        if (!room) {
            return false;
        }
        this.host.log.info(`The learned room ${id} has a receiver now`);
        room.receiver = true;
        this.store();
        return true;
    }

    /**
     * The receiver was removed. A learned room with points or walks goes on without receiver, any other one goes.
     *
     * @param id cleaned room id
     * @returns the room if it stays, its objects have to be created again
     */
    receiverRemoved(id: string): LearnRoom | undefined {
        if (!this.ready) {
            return undefined;
        }
        const { data } = this;
        for (const test of data.tests ?? []) {
            // what it said is missing from now on
            if (this.recordOf(test)?.receivers.includes(id)) {
                test.stale = true;
            }
        }
        this.setOffMap({ id, off: false });
        const room = data.rooms.find(r => r.id === id && r.receiver);
        const used =
            !!room &&
            [...data.points, ...this.storedWalks, data.pending, data.recording, this.recording, this.walking].some(
                p => p?.room === id,
            );
        if (room && used) {
            room.receiver = false;
            this.host.log.info(`The learned room ${id} has no receiver any more`);
        } else if (room) {
            data.rooms = data.rooms.filter(r => r !== room);
            if (data.session?.room === id) {
                data.session.room = undefined;
            }
            if (data.walking?.room === id) {
                data.walking = undefined;
            }
            this.pruneRoutes();
            this.dropTests(id);
        }
        this.store();
        this.host.changed();
        return used ? room : undefined;
    }

    /**
     * The room of a receiver got another id.
     *
     * @param from old id
     * @param to new id
     */
    renameReceiver(from: string, to: string): void {
        const { rooms, points, pending, recording, session } = this.data;
        this.tracker.removeReceiver(from);
        const walked = this.renameInWalks(from, to);
        this.renameInTests(from, to);
        if (this.data.offMap?.includes(from)) {
            this.data.offMap = renameList(this.data.offMap, from, to);
            this.store(false);
        }
        const mistaken = (this.data.tests ?? []).filter(t => renameConfused(t, from, to)).length > 0;
        if (!rooms.some(r => r.id === from) && !points.some(p => p.signals[from]) && !mistaken) {
            if (walked) {
                this.walksChanged();
            }
            return;
        }
        if (rooms.some(r => r.id === to)) {
            this.data.rooms = rooms.filter(r => r.id !== from);
        }
        for (const room of rooms) {
            if (room.id === from) {
                // the name was the old id or the name of the receiver
                room.name = room.name === from ? to : room.name;
                room.id = to;
            }
        }
        for (const point of [...points, ...(pending ? [pending] : [])]) {
            point.room = point.room === from ? to : point.room;
            if (point.signals[from]) {
                point.signals[to] = point.signals[from];
                delete point.signals[from];
            }
        }
        for (const place of [recording, session, this.data.walking, this.recording, this.testing]) {
            if (place?.room === from) {
                place.room = to;
            }
        }
        this.moveWalks(from, to);
        this.moveRoutes(from, to);
        this.moveTests(from, to);
        this.store();
    }

    /**
     * Walks know receivers without a learned room too.
     *
     * @param from old id of the receiver
     * @param to new id
     * @returns true if a stored walk knew the receiver
     */
    private renameInWalks(from: string, to: string): boolean {
        const changed = this.storedWalks.filter(w => renameHead(w, from, to));
        for (const walk of changed) {
            this.changeWalk(walk, w => renameWalkReceiver(w, from, to), true);
        }
        if (changed.length) {
            this.revision++;
        }
        const walking = this.walking;
        if (!walking) {
            return changed.length > 0;
        }
        renameDecisions(walking.decisions, from, to);
        const list = walking.samples.get(from);
        if (list) {
            walking.samples.set(
                to,
                [...(walking.samples.get(to) ?? []), ...list].sort((a, b) => a[0] - b[0]),
            );
            walking.samples.delete(from);
        }
        if (walking.smoothed.delete(from)) {
            walking.smoothed.add(to);
        }
        return changed.length > 0;
    }

    /**
     * The walks of a room go to another id, also what was decided during all walks.
     *
     * @param from old id of the room
     * @param to new id
     */
    private moveWalks(from: string, to: string): void {
        for (const walk of this.storedWalks) {
            if (walk.room !== from && !walk.decided.includes(from)) {
                continue;
            }
            const room = walk.room === from ? to : walk.room;
            walk.room = room;
            walk.decided = renameList(walk.decided, from, to);
            this.changeWalk(walk, w => {
                w.room = room;
                renameDecisions(w.decisions ?? [], from, to);
            });
        }
        if (this.walking) {
            renameDecisions(this.walking.decisions, from, to);
            if (this.walking.room === from) {
                this.walking.room = to;
            }
        }
    }

    /**
     * Change the file of a walk like the walk in memory.
     *
     * @param walk the walk, changed already
     * @param change the same change for its file
     * @param windows its windows depend on it
     */
    private changeWalk(walk: WalkHead, change: (walk: Walk) => void, windows = false): void {
        this.rereading += windows ? 1 : 0;
        this.host.changeWalk(walk.id, change, changed => {
            if (!windows) {
                return;
            }
            if (changed) {
                walk.places = walkHead(changed).places;
            }
            if (!--this.rereading && !this.stopped) {
                this.walksChanged();
            }
        });
    }

    // ---------------------------------------------------------------- admin

    private store(rebuild = true): void {
        this.revision++;
        if (rebuild) {
            this.rebuild();
        }
        this.host.save(this.data);
    }

    /**
     * Command of the admin.
     *
     * @param command name of the command
     * @param message its data
     * @returns the current state or an error
     */
    command(command: string, message: unknown): object {
        const msg = isRecord(message) ? message : {};
        let error: LearnError | undefined;
        if (!this.ready) {
            error = 'notReady';
        } else if (command === 'learnSession') {
            error = this.setSession(msg);
        } else if (command === 'learnArea') {
            return { area: this.areaOf(text(msg.device)) };
        } else if (command === 'learnRoomSave') {
            error = this.saveRoom(msg);
        } else if (command === 'learnRoomDelete') {
            error = this.deleteRoom(msg);
        } else if (command === 'learnStart') {
            error = this.start(msg);
        } else if (command === 'learnCancel') {
            this.cancel();
        } else if (command === 'walkStart') {
            error = this.walkStart(msg);
        } else if (command === 'walkStop') {
            error = this.walkStop();
        } else if (command === 'walkCancel') {
            this.endWalk();
            this.forgetLostWalk();
        } else if (command === 'walkMark') {
            error = this.walkMark(msg);
        } else if (command === 'walkUnmark') {
            error = this.walkUnmark();
        } else if (command === 'walkStep') {
            error = this.walkStep(msg);
        } else if (command === 'routeSave') {
            error = this.routeSave(msg);
        } else if (command === 'routeDelete') {
            error = this.routeDelete(msg);
        } else if (command === 'routeSuggest') {
            const suggestion = this.routeSuggest(msg);
            return typeof suggestion === 'string'
                ? { error: `learnError_${suggestion}` }
                : { ...this.status(msg), suggestion };
        } else if (command === 'testStart') {
            error = this.testStart(msg);
        } else if (command === 'testStop') {
            this.testing = undefined;
            this.testFailed = undefined;
        } else if (command === 'learnPointHeight') {
            error = this.setHeight(msg);
        } else if (command === 'walkDelete') {
            error = this.walkDelete(msg);
        } else if (command === 'learnAccept') {
            error = this.accept(msg);
        } else if (command === 'learnDiscard') {
            this.data.pending = undefined;
            this.data.recording = undefined;
            if (!this.walking) {
                this.data.walking = undefined;
            }
            this.store(false);
        } else if (command === 'learnSkip') {
            error = this.skip(msg);
        } else if (command === 'learnPointDelete') {
            error = this.deletePoint(msg);
        } else if (command === 'learnPointMove') {
            error = this.movePoint(msg);
        } else if (command === 'learnReset') {
            this.reset();
        } else if (command === 'learnEnable') {
            error = this.enable(msg.enabled === true);
        } else if (command === 'learnDeviceEnable') {
            error = this.enableDevice(msg);
        } else if (command === 'learnUseWalks') {
            this.useWalks(msg.on === true);
        } else if (command === 'receiverOffMap') {
            if (this.tracker.receiverIds.includes(text(msg.id))) {
                this.setOffMap(msg);
            } else {
                error = 'invalid';
            }
        } else if (command !== 'learnGet') {
            error = 'invalid';
        }
        return error ? { error: `learnError_${error}` } : this.status(msg);
    }

    // ---------------------------------------------------------------- floor plan

    /**
     * Learned rooms with the same ioBroker room are one room, e.g. two receivers in the living room.
     *
     * @param id learned room
     * @returns the learned room that stands for all of them
     */
    private canonical(id: string): string {
        const enumId = this.host.enumOf(id);
        const same = enumId ? this.data.rooms.filter(r => this.host.enumOf(r.id) === enumId) : [];
        return (same.find(r => r.receiver) ?? same[0])?.id ?? id;
    }

    /** Points with the room that stands for all with the same ioBroker room; the stored ones are not changed. */
    private get groupedPoints(): StoredPoint[] {
        return this.data.points.map(p => ({ ...this.onFloor(p), room: this.canonical(p.room) }));
    }

    /**
     * Model for comparing the signals of a device: where it recorded a point at the place of a point of another device,
     * the other points of that device are converted for it.
     *
     * @param device cleaned device id
     * @param from what may be compared with
     * @returns the model
     */
    private modelFor(device: string, from: Comparison): FingerprintModel {
        let model = from.models.get(device);
        if (!model) {
            const { points, converted } = pointsFor(from.points, device);
            model = converted ? this.createModel(points) : from.model;
            model.uncertaintyScale = this.uncertaintyScale;
            if (converted) {
                this.host.log.debug(`Learned points for ${device}: ${converted} converted from other devices`);
            }
            from.models.set(device, model);
        }
        return model;
    }

    /**
     * Floor of a receiver or learned room.
     *
     * @param id receiver or learned room
     * @returns id of the floor; undefined without a floor plan
     */
    floorOf(id: string): string | undefined {
        return this.knownFloorOf(id) ?? this.host.house()?.base;
    }

    private knownFloorOf(id: string): string | undefined {
        const house = this.host.house();
        const room = house && this.planRoomOf(id);
        if (!house || room) {
            return room?.floor;
        }
        // a room that is not drawn, e.g. the balcony: its points know the floor
        const known = this.data.rooms.find(r => r.id === id);
        if (!known || known.receiver) {
            return this.host.floorOf(id);
        }
        const drawn = (floor: string | undefined): boolean => !!house.floors?.some(f => f.id === floor);
        return (
            this.data.points.find(p => p.room === id && drawn(p.floor))?.floor ??
            this.data.routes?.find(r => r.room === id && drawn(r.start?.floor))?.start?.floor
        );
    }

    /**
     * The room knows best on which floor a point lies: points of earlier versions do not know it themselves.
     *
     * @param p point or recording
     * @returns the same with its floor, if there is a plan
     */
    private onFloor<T extends Place>(p: T): T {
        const house = this.host.house();
        if (!house) {
            return p;
        }
        const known = house.floors?.some(f => f.id === p.floor) ? p.floor : undefined;
        const floor = this.planRoomOf(p.room)?.floor ?? known ?? house.base;
        return floor === undefined ? p : { ...p, floor };
    }

    private placesOfWalks(): StoredPoint[] {
        const points = this.groupedPoints;
        const walks = this.storedWalks.filter(w => this.data.rooms.some(r => r.id === w.room));
        return this.comparedPlaces(walks, walk => {
            const room = this.canonical(walk.room);
            const own = points.filter(p => p.room === room);
            const mean = (value: (p: StoredPoint) => number): number =>
                own.reduce((sum, p) => sum + value(p), 0) / own.length;
            const mark = walk.marks?.[0];
            let at: [number, number] | undefined = own.length
                ? [mean(p => p.x), mean(p => p.y)]
                : walk.anchor
                  ? [walk.anchor.x, walk.anchor.y]
                  : mark && [mark[1], mark[2]];
            const outline = this.planRoomOf(room);
            if (at && outline) {
                // the mean of points of a room that is not convex can lie outside of it
                at = clampIntoRoom(at, outline);
            }
            return { room, ...(at ? { at: { x: at[0], y: at[1] } } : {}) };
        });
    }

    /**
     * Places of walks to compare with.
     *
     * @param walks the walks
     * @param inRoom room the places of a walk belong to, and a place inside it if one is known
     * @returns the places
     */
    private comparedPlaces(
        walks: WalkHead[],
        inRoom: (walk: WalkHead) => { room: string; at?: { x: number; y: number } },
    ): StoredPoint[] {
        const rooms = walks.map(inRoom);
        const from = walks.flatMap((w, i) => [w.places, w.marks, w.anchor, w.device, rooms[i].room]);
        const kind = rooms[0]?.room === NOT_HOME ? NOT_HOME : '';
        let chosen = this.chosenWindows.get(kind);
        if (chosen?.from.length !== from.length || !from.every((v, i) => v === chosen!.from[i])) {
            const groups = new Map(walks.map((w, i) => [w, `${rooms[i].room} ${w.device}`]));
            chosen = { from, windows: chooseWindows(walks, w => groups.get(w)!) };
            this.chosenWindows.set(kind, chosen);
        }
        const { windows } = chosen;
        return walks.flatMap((walk, i) =>
            placesOf(walk, rooms[i].at, windows?.[i]).map((p): StoredPoint => ({
                ...this.onFloor({ ...p, room: rooms[i].room }),
                device: walk.device,
                time: walk.start,
                quality: 'good',
            })),
        );
    }

    /**
     * A walk was added, deleted or changed: that only matters if walks are used.
     *
     * @param room its room, undefined: several
     */
    private walksChanged(room?: string): void {
        this.outside = undefined;
        if (room === NOT_HOME) {
            return; // no room is compared with it
        }
        this.everything = undefined;
        if (this.data.useWalks || this.data.devices?.some(d => d.on)) {
            this.rebuild();
            this.host.changed();
        } else {
            this.recalculateLater();
        }
    }

    private useWalks(on: boolean): void {
        if (on !== (this.data.useWalks === true)) {
            this.data.useWalks = on;
            this.host.log.info(`Recorded walks are ${on ? 'used' : 'no longer used'} for rooms and positions`);
            this.store();
            this.host.changed();
        }
    }

    private rebuild(): void {
        this.built = undefined;
        this.everything = undefined;
        this.outside = undefined;
        this.pointsEnough = enough(this.groupedPoints);
        this.rooms.clear();
        // quality and conflicts stay as they are until they are checked again: else the colours of the rooms would
        // vanish for a while with every change, even one that does not touch the comparison
        if (this.ready) {
            this.calibrateLater();
            this.recalculateLater();
        }
    }

    /** the points changed while calibrating */
    private get changedMeanwhile(): boolean {
        return this.calibration === 'again';
    }

    private calibrateLater(): void {
        if (this.calibration === 'running') {
            this.calibration = 'again';
        } else if (this.calibration === 'idle') {
            this.calibration = 'due';
            this.host.later(() => {
                this.calibrate().catch(e => this.host.log.warn(`Calibrating the uncertainty failed: ${e}`));
            }, CALIBRATE_DELAY_MS);
        }
    }

    /**
     * Every learned point is left out once and found with the others. The uncertainty is scaled so that the error lies
     * within it in two of three cases. Calibrated with the own flat, own receivers and own devices.
     *
     * The same run tells how well each room is found again, with the places of the walks if they are used.
     */
    private async calibrate(): Promise<void> {
        this.calibration = 'running';
        const points = this.groupedPoints;
        const house = this.host.house();
        const { walkPoints: walked, model: full } = this.checked;
        // only real points are checked, but with everything the model compares with
        const all = [...points, ...walked];
        const plain = house ? undefined : new FingerprintModel(all);
        const every = Math.max(Math.ceil(points.length / CHECK_POINTS), 1);
        const ratios: number[] = [];
        const checks: RoomCheck[] = [];
        const conflicts = new Map<string, string>();
        const note = (room: string, result: FingerprintResult | undefined): string | undefined => {
            // nothing left of its own room to compare with: no statement
            if (!result?.rooms.some(r => r.room === room)) {
                return undefined;
            }
            const found = result.rooms[0].room;
            checks.push({ room, found });
            return found;
        };
        for (const [i, p] of points.entries()) {
            if (this.changedMeanwhile) {
                break;
            }
            await new Promise(resolve => setImmediate(resolve));
            // also what was recorded at the same place: the point of another device there would simply find it
            const out = samePlaceAs(p);
            const result = house
                ? this.createModel(all.filter(o => !out(o))).match(p.signals)
                : plain?.match(p.signals, out);
            const found = note(p.room, result);
            if (found !== undefined && found !== p.room) {
                conflicts.set(p.id, found);
            }
            const best = result?.rooms[0];
            const estimate = best && i % every === 0 ? result.estimate(best.room) : undefined;
            if (estimate) {
                ratios.push(Math.hypot(estimate.x - p.x, estimate.y - p.y) / Math.max(estimate.raw, 0.1));
            }
        }
        const nth = Math.max(Math.ceil(walked.length / CHECK_WALK_PLACES), 1);
        const walksOf = new Map<string, Set<string>>();
        for (const p of walked) {
            walksOf.set(p.room, (walksOf.get(p.room) ?? new Set()).add(p.walk ?? ''));
        }
        for (const [i, p] of walked.entries()) {
            if (i % nth || this.changedMeanwhile) {
                continue;
            }
            await new Promise(resolve => setImmediate(resolve));
            // the walls are estimated without walks: one model serves all of them
            // a room with two walks is checked honestly: one walk is found with the other one
            note(p.room, full.match(p.signals, neighboursOf(p, (walksOf.get(p.room)?.size ?? 0) > 1)));
        }
        const again = this.changedMeanwhile;
        this.calibration = 'idle';
        if (again) {
            this.calibrateLater();
            return;
        }
        this.quality = roomQuality(checks);
        this.conflicts = conflicts;
        if (checks.length) {
            // the admin asks for the points again
            this.revision++;
        }
        ratios.sort((a, b) => a - b);
        const scale =
            ratios.length < CALIBRATE_MIN
                ? 1
                : Math.min(Math.max(ratios[Math.ceil(ratios.length * CALIBRATE_SHARE) - 1], 0.3), 5);
        if (Math.abs(scale - this.uncertaintyScale) > 0.005) {
            this.host.log.debug(
                `Uncertainty calibrated with ${ratios.length} learned points: factor ${scale.toFixed(2)} (was ${this.uncertaintyScale.toFixed(2)})`,
            );
            this.uncertaintyScale = scale;
            for (const { model, models } of [this.chosen, ...(this.everything ? [this.everything] : [])]) {
                for (const m of [model, ...models.values()]) {
                    m.uncertaintyScale = scale;
                }
            }
            this.revision++;
        }
    }

    /**
     * ioBroker room that home3d knows for a receiver or learned room.
     *
     * @param id receiver or learned room
     * @returns enum id
     */
    planEnumOf(id: string): string | undefined {
        const house = this.host.house();
        if (!house) {
            return undefined;
        }
        const receiver = this.host.receivers().find(r => r.id === id);
        const learned = this.data.rooms.find(r => r.id === id)?.planRoom;
        const near = house.rooms.filter(r => !receiver || r.floor === receiver.floor);
        const room =
            house.rooms.find(r => r.id === learned) ??
            near.find(r => sameName(r.name, id) || (receiver && sameName(r.name, receiver.name))) ??
            (receiver?.position && roomAt(house, receiver.position, receiver.floor));
        return room?.enumId;
    }

    /**
     * The learned room in the floor plan.
     *
     * @param id room id
     * @returns the room of the plan, if both are known
     */
    planRoomOf(id: string): HouseRoom | undefined {
        const house = this.host.house();
        const learned = this.data.rooms.find(r => r.id === id);
        const enumId = this.host.enumOf(id);
        const room = house?.rooms.find(r => r.id === learned?.planRoom || (enumId && r.enumId === enumId));
        if (room || !house || learned) {
            return room;
        }
        // a receiver that does not stand for a learned room: the one it hangs in
        const receiver = this.host.receivers().find(r => r.id === id);
        return receiver?.position && this.roomNear(house, receiver.position, receiver.floor);
    }

    /**
     * The user says that a receiver is not on the map, or that it is.
     *
     * @param msg receiver and whether it is off the map
     */
    private setOffMap(msg: Record<string, unknown>): void {
        const { offMap = [] } = this.data;
        const id = text(msg.id);
        if (offMap.includes(id) !== (msg.off === true)) {
            const after = msg.off === true ? [...offMap, id] : offMap.filter(r => r !== id);
            this.data.offMap = after.length ? after : undefined;
            this.store(false);
        }
    }

    /**
     * Can the position of a device be told? A room that is recognised but was learned without any place leaves only the
     * distances to the receivers. If the room is not on the map either, they would lead to some place on it.
     *
     * @param state the learned room of the device
     * @returns false if there is no position: the room is only held, or is not on the map and has no learned place
     */
    hasPlace(state: LearnedRoomState): boolean {
        const { room, estimate, noPlace } = state;
        if (estimate || !noPlace) {
            return !!estimate;
        }
        const same = this.belongsTo(room);
        if (this.planRoomOf(room) || this.host.receivers().some(r => r.position && this.belongsTo(r.id) === same)) {
            return true;
        }
        // without any drawn room nobody knows but the user
        return !this.host.house()?.rooms.length && !this.data.offMap?.includes(room);
    }

    private roomNear(house: House, p: [number, number], floor: string | undefined): HouseRoom | undefined {
        const inside = roomAt(house, p, floor);
        if (inside) {
            return inside;
        }
        const near = house.rooms
            .filter(r => r.floor === floor)
            .map(r => ({ r, distance: nearestOnPolygon(p, r.points).distance }))
            .sort((a, b) => a.distance - b.distance)[0];
        return near?.distance <= WALL_REACH ? near.r : undefined;
    }

    /**
     * A receiver was taken to another floor. The learned room it stood for stays where it is, with all its points: from
     * now on another receiver in this room stands for it, or it goes on without one.
     *
     * @param id the receiver
     */
    receiverMoved(id: string): void {
        const house = this.host.house();
        const floor = this.host.floorOf(id);
        const enumId = this.host.enumOf(id);
        const room = this.data.rooms.find(r => r.id === id);
        const linked = enumId ? house?.rooms.find(r => r.enumId === enumId) : undefined;
        const before = house?.rooms.find(r => r.id === room?.planRoom) ?? linked;
        if (!house || !before || before.floor === floor) {
            return;
        }
        if (room) {
            const other = this.host
                .receivers()
                .find(
                    r =>
                        r.id !== id &&
                        r.floor === before.floor &&
                        (enumId
                            ? this.host.enumOf(r.id) === enumId
                            : r.position && roomAt(house, r.position, r.floor) === before),
                );
            const to = other?.id ?? this.freeRoomId(before.name);
            if (to) {
                this.replaceRoom(room, to, !other, enumId);
            }
        }
        this.host.release(id);
        this.host.log.info(`${id} is on another floor now (${floor})`);
    }

    private freeRoomId(name: string): string | undefined {
        const id = this.host.roomId(name);
        const taken = [...this.host.roomIds(), ...this.tracker.receiverIds, ...this.data.rooms.map(r => r.id)].map(t =>
            t.toLowerCase(),
        );
        return (
            id && ['', '_2', '_3', '_4'].map(s => id + s).find(i => i !== NOT_HOME && !taken.includes(i.toLowerCase()))
        );
    }

    /**
     * A learned room with all its points gets another id.
     *
     * @param room the room
     * @param to its new id, may be a learned room already
     * @param standalone there is no receiver with this id
     * @param enumId its room of ioBroker
     */
    private replaceRoom(room: LearnRoom, to: string, standalone: boolean, enumId: string | undefined): void {
        const { data } = this;
        const from = room.id;
        if (data.rooms.some(r => r.id === to)) {
            data.rooms = data.rooms.filter(r => r !== room);
        } else {
            room.id = to;
            room.receiver = !standalone;
        }
        for (const place of [
            ...data.points,
            data.pending,
            data.recording,
            data.walking,
            data.session,
            this.recording,
            this.testing,
        ]) {
            if (place?.room === from) {
                place.room = to;
            }
        }
        this.moveWalks(from, to);
        this.moveRoutes(from, to);
        this.moveTests(from, to);
        this.host.log.info(`The learned room ${from} is called ${to} now`);
        if (standalone) {
            this.host.writeRoom(room);
            if (enumId) {
                this.host.assign(to, enumId);
            }
        }
        this.store();
    }

    /** The floor plan, its place or the rooms of ioBroker changed: connect the rooms that are the same. */
    /**
     * The plan was corrected: the learned points were recorded at real places, so they follow the walls next to them.
     * Called before the plan is replaced; houseChanged() comes afterwards.
     *
     * @param plan comparison of the plan before and after
     */
    followPlan(plan: PlanFollow): void {
        if (!this.ready) {
            this.waitingFollow = plan;
            return;
        }
        const follow = <T extends Place>(p: T): T => {
            const { point, floor } = plan.follow([p.x, p.y], this.onFloor(p).floor);
            return { ...p, x: point[0], y: point[1], ...(floor === undefined ? {} : { floor }) };
        };
        // before the points: the floor of a route is the one of its anchor in the plan until now
        for (const route of this.data.routes ?? []) {
            const start = this.startOf(route);
            route.points = route.points.map(p => plan.follow(p, start?.floor).point);
            if (route.start && start) {
                const { point, floor } = plan.follow([start.x, start.y], start.floor);
                route.start = { x: point[0], y: point[1], ...(floor === undefined ? {} : { floor }) };
            }
        }
        this.data.points = this.data.points.map(follow);
        if (this.data.pending) {
            this.data.pending = follow(this.data.pending);
        }
        if (this.data.recording) {
            this.data.recording = follow(this.data.recording);
        }
        if (this.recording) {
            this.recording = follow(this.recording);
        }
        this.followWalks(plan);
        this.followTests(plan);
        this.store(false);
    }

    /**
     * The marks, anchors and routes of the walks are real places too.
     *
     * @param plan comparison of the plan before and after
     */
    private followWalks(plan: PlanFollow): void {
        const follow = (walk: { room: string; marks?: WalkMark[]; anchor?: WalkAnchor }): void => {
            const { floor } = this.onFloor<Place>({ room: walk.room, x: 0, y: 0 });
            if (walk.marks) {
                walk.marks = walk.marks.map(([ms, x, y]) => [ms, ...plan.follow([x, y], floor).point]);
            }
            const { anchor } = walk;
            if (anchor) {
                const moved = plan.follow([anchor.x, anchor.y], anchor.floor ?? floor);
                const [x, y] = moved.point;
                const route = anchor.route?.map(p => plan.follow(p, anchor.floor ?? floor).point);
                walk.anchor = {
                    ...anchor,
                    x,
                    y,
                    ...(moved.floor === undefined ? {} : { floor: moved.floor }),
                    ...(route ? { route } : {}),
                };
            }
        };
        for (const walk of this.storedWalks) {
            if (walk.marks || walk.anchor) {
                follow(walk);
                const { marks, anchor } = walk;
                const moved = { ...(marks ? { marks } : {}), ...(anchor ? { anchor } : {}) };
                this.changeWalk(walk, w => Object.assign(w, moved), true);
            }
        }
        if (this.walking) {
            follow(this.walking);
        }
    }

    houseChanged(): void {
        const house = this.host.house();
        this.revision++;
        this.planCaches = { walls: planCache(), open: planCache() };
        if (!this.ready) {
            return;
        }
        if (!house) {
            this.rebuild();
            return;
        }
        let changed = false;
        const proposals = this.receiversInPlan(house);
        for (const room of this.data.rooms) {
            if (house.rooms.some(r => r.id === room.planRoom)) {
                continue;
            }
            const enumId = this.host.enumOf(room.id);
            const linked = enumId && house.rooms.find(r => r.enumId === enumId);
            const own = this.data.points.filter(p => p.room === room.id);
            const votes = house.rooms
                .filter(r => !this.data.rooms.some(o => o.planRoom === r.id))
                .map(r => ({
                    r,
                    votes: own.filter(p => roomAt(house, [p.x, p.y], this.onFloor(p).floor) === r).length,
                }))
                .sort((a, b) => b.votes - a.votes);
            const found =
                linked ||
                (votes[0] && votes[0].votes * 2 > own.length
                    ? votes[0].r
                    : votes.find(
                          ({ r }) =>
                              (sameName(r.name, room.name) && r.floor === this.floorOf(room.id)) ||
                              proposals.get(r.id) === room.id,
                      )?.r);
            if (found) {
                room.planRoom = found.id;
                changed = true;
            }
        }
        if (changed) {
            this.store();
        } else {
            this.rebuild();
        }
    }

    /**
     * Prepare the comparison. With a floor plan every place of the rooms takes part, not only the learned points.
     *
     * @param points learned points
     * @param walls also estimate the loss of the walls
     * @param size distance of the places in metres
     * @returns the model
     */
    private createModel(
        points: LearnedPoint[],
        walls = this.host.houseOptions().walls === true,
        size?: number,
    ): FingerprintModel {
        const house = this.host.house();
        const rooms = this.data.rooms.flatMap(({ id }) => {
            const room = this.canonical(id) === id ? this.planRoomOf(id) : undefined;
            return room ? [{ id, room }] : [];
        });
        const several = (house?.floors?.length ?? 0) > 1;
        const floors = new Map<string, string | undefined>();
        const floorOf: FloorOf | undefined = several
            ? {
                  room: id => {
                      if (!floors.has(id)) {
                          floors.set(id, this.floorOf(id));
                      }
                      return floors.get(id);
                  },
                  receiver: id => this.host.floorOf(id),
              }
            : undefined;
        this.openFloor = false;
        const withoutPoints = this.withoutPoints;
        // the walls are estimated from the learned points alone: walks are many and their places are rough
        const measured = points.filter(p => !p.walk);
        if (this.host.houseOptions().onlyPoints && measured.length >= MIN_POINTS) {
            return new FingerprintModel(points, [], false, floorOf);
        }
        this.modelReceivers = this.tracker.receiverIds.length;
        if (!house || !rooms.length || !(measured.length || withoutPoints)) {
            return new FingerprintModel(points, [], false, floorOf);
        }
        const ids = new Set(measured.flatMap(p => Object.keys(p.signals)));
        if (withoutPoints) {
            this.tracker.receiverIds.forEach(id => ids.add(id));
        }
        // a floor on which nothing was learned yet: at least the rooms of its receivers, otherwise a device there would be
        // searched on the other floors
        const known = new Set(rooms.map(r => r.room.floor));
        const learned = new Set(measured.map(p => p.floor ?? house.base));
        this.openFloor = several && house.floors?.some(f => !learned.has(f.id)) === true;
        for (const receiver of this.openFloor ? this.host.receivers() : []) {
            const room = this.planRoomOf(receiver.id);
            if (!receiver.position || !room || room.floor !== receiver.floor || learned.has(room.floor)) {
                continue;
            }
            ids.add(receiver.id);
            if (!known.has(room.floor) && !rooms.some(r => r.room === room)) {
                rooms.push({ id: receiver.id, room });
            }
        }
        const receivers = [...ids].map((id): ReceiverPlace => {
            const place = this.host.placeOf(id);
            const room = this.planRoomOf(id);
            if (
                !place ||
                !room ||
                room.floor !== place.floor ||
                nearestOnPolygon([place.x, place.y], room.points).distance > WALL_REACH
            ) {
                return { id, place };
            }
            // it hangs at the wall: a few centimetres must not put it on the other side
            const [x, y] = clampIntoRoom([place.x, place.y], room);
            return { id, place: { ...place, x, y } };
        });
        // without points the walls are all there is
        walls ||= measured.length < MIN_POINTS;
        const plan = walls ? house : { ...house, walls: [], openings: [], obstacles: [] };
        const model = new WallModel(
            plan,
            receivers.filter(r => r.place || measured.length),
            measured,
            this.host.houseOptions().levels,
            walls ? this.planCaches.walls : this.planCaches.open,
        );
        return new FingerprintModel(points, model.cells(rooms, size), withoutPoints, floorOf);
    }

    /**
     * Receiver of every room: the one with the same ioBroker room or name, otherwise one that hangs in it.
     *
     * @param house the plan
     * @returns room of the plan -> receiver
     */
    private receiversInPlan(house: House): Map<string, string> {
        const result = new Map<string, string>();
        const receivers = this.host.receivers();
        const free = (id: string): boolean => ![...result.values()].includes(id);
        for (const room of house.rooms.filter(r => r.enumId)) {
            const found = receivers.find(r => free(r.id) && this.host.enumOf(r.id) === room.enumId);
            if (found) {
                result.set(room.id, found.id);
            }
        }
        for (const room of house.rooms.filter(r => !result.has(r.id))) {
            const found = receivers.find(
                r => r.floor === room.floor && free(r.id) && (sameName(room.name, r.name) || sameName(room.name, r.id)),
            );
            if (found) {
                result.set(room.id, found.id);
            }
        }
        for (const receiver of receivers) {
            const room = receiver.position && roomAt(house, receiver.position, receiver.floor);
            if (room && free(receiver.id) && !result.has(room.id)) {
                result.set(room.id, receiver.id);
            }
        }
        return result;
    }

    /** Rooms of the floor plan with everything the guided way needs. */
    private planRooms(): PlanRoom[] | undefined {
        const house = this.host.house();
        if (!house) {
            return undefined;
        }
        if (this.planRoomCache?.revision !== this.revision) {
            const proposals = this.receiversInPlan(house);
            const positions = this.host.receivers();
            this.planRoomCache = {
                revision: this.revision,
                rooms: house.rooms.map((r): PlanRoom => {
                    const learned = this.data.rooms.find(
                        l => l.planRoom === r.id || (!!r.enumId && this.host.enumOf(l.id) === r.enumId),
                    );
                    const own = learned ? this.groupedPoints.filter(p => p.room === this.canonical(learned.id)) : [];
                    const proposal = proposals.get(r.id);
                    return {
                        id: r.id,
                        name: r.name,
                        floor: r.floor,
                        area: round1(r.area),
                        points: pointsForArea(r.area),
                        small: r.area < SMALL_AREA,
                        room: learned?.id,
                        receiver: this.data.rooms.some(l => l.id === proposal) ? undefined : proposal,
                        receivers: positions
                            .filter(p => p.position && roomAt(house, p.position, p.floor) === r)
                            .map(p => p.id),
                        places: learned
                            ? suggestPlaces(
                                  r,
                                  Math.max(learned.target - own.length, 1),
                                  own.map(p => [p.x, p.y]),
                              )
                            : [],
                    };
                }),
            };
        }
        return this.planRoomCache.rooms;
    }

    /** Learning makes sense with enough receivers only, a node that is just switched off counts too */
    private get setup(): { receivers: number; online: number; needed: number; enough: boolean } {
        const ids = this.tracker.receiverIds;
        return {
            receivers: ids.length,
            online: ids.filter(r => this.tracker.isOnline(r)).length,
            needed: MIN_RECEIVERS,
            enough: ids.length >= MIN_RECEIVERS,
        };
    }

    private status(msg: Record<string, unknown>): object {
        const now = this.host.now();
        const { data, recording } = this;
        const { walking } = this;
        const device = text(msg.device) || recording?.device || walking?.device || this.testing?.device || '';
        if (device) {
            this.watched = { device, until: now + WATCH_MS };
        }
        const signals = device ? this.tracker.signals(device) : {};
        return {
            rev: this.revision,
            setup: this.setup,
            enabled: data.enabled,
            useWalks: data.useWalks === true,
            walkPlaces: this.checked.walkPoints.length,
            devices: this.deviceStates(device),
            outside: [...this.outsideSince.keys()].filter(id => this.soundsOutside(id)),
            usable: this.chosen.enough,
            testable: this.recordedRooms().size >= MIN_ROOMS,
            needed: { points: MIN_POINTS, rooms: MIN_ROOMS, receivers: MIN_RECEIVERS },
            rooms: data.rooms.map(r => ({
                ...r,
                enumId: this.host.enumOf(r.id),
                floor: this.floorOf(r.id),
                quality: this.quality.get(this.canonical(r.id)),
            })),
            // the points can be many: only if they changed
            ...(msg.rev === this.revision
                ? {}
                : {
                      points: data.points.map(p => ({ ...this.onFloor(p), conflict: this.conflicts.get(p.id) })),
                      routes: data.routes ?? [],
                      walks: this.storedWalks.filter(w => w.room !== NOT_HOME).map(walkInfo),
                      notHome: this.storedWalks.filter(w => w.room === NOT_HOME).map(walkInfo),
                  }),
            walking: walking && {
                room: walking.room,
                device: walking.device,
                phase: now < walking.start ? 'delay' : 'walk',
                delay: Math.max(Math.ceil((walking.start - now) / 1000), 0),
                elapsed: Math.floor((this.walkedMs(walking) ?? 0) / 1000),
                remaining: Math.max(Math.ceil((walking.end - Math.max(now, walking.start)) / 1000), 0),
                max: (walking.end - walking.start) / 1000,
                reports: countReports(walking.samples),
                marks: walking.marks.map(([, x, y]) => [x, y]),
                anchor: walking.anchor,
                steps: walking.steps,
            },
            testing: this.testing && this.testStatus(this.testing, now),
            testFailed: this.testFailed,
            tests: (data.tests ?? []).map(t => ({ ...withoutRecord(t), outdated: this.isOutdated(t) })),
            recalculating: this.recalculation !== 'idle',
            session: data.session,
            pending: data.pending && this.onFloor(data.pending),
            last: this.last && data.points.some(p => p.id === this.last?.id) ? this.last : undefined,
            interrupted: recording || !data.recording ? undefined : this.onFloor(data.recording),
            walkInterrupted: walking ? undefined : data.walking,
            recording: recording && {
                room: recording.room,
                x: recording.x,
                y: recording.y,
                floor: this.onFloor(recording).floor,
                replaces: recording.replaces,
                device: recording.device,
                remaining: Math.max(Math.ceil((recording.end - now) / 1000), 0),
                total: RECORD_MS / 1000,
                // messages, not packets: a node sends one for several packets, so the numbers would not be comparable
                reports: Object.fromEntries(
                    this.tracker.receiverIds.map(r => [
                        r,
                        recording.samples.reduce((sum, s) => sum + (s.receiver === r ? 1 : 0), 0),
                    ]),
                ),
            },
            receivers: this.tracker.receiverIds.map(id => {
                const s = signals[id];
                return {
                    id,
                    state: !this.tracker.isOnline(id) ? 'offline' : !s ? 'waiting' : s.heard ? 'heard' : 'silent',
                    rssi: s?.heard ? Math.round(s.rssi) : undefined,
                    enumId: this.host.enumOf(id),
                    ...(this.data.offMap?.includes(id) ? { offMap: true } : {}),
                };
            }),
            live: device && msg.live === true ? this.live(device) : undefined,
            planRooms: this.planRooms(),
        };
    }

    private live(device: string): object {
        const byDistance = this.host.roomByDistance(device);
        // nothing is used yet: show what it would be like
        const from = this.usedFor(device) ?? (this.chosen.enough ? this.chosen : this.all);
        const state = this.evaluate(device, byDistance, from);
        const result = this.modelFor(device, from).match(this.tracker.signals(device));
        return {
            byDistance,
            room: state.learned ? state.room : byDistance,
            learned: state.learned,
            trust: state.trust,
            ...positionOf(state.estimate),
            rooms: result && shares(result),
            points: state.estimate?.points
                .filter(p => !p.point.walk)
                .slice(0, 4)
                .map(p => p.point.id),
        };
    }

    private setSession(msg: Record<string, unknown>): LearnError | undefined {
        const device = text(msg.device) || this.data.session?.device;
        if (!device) {
            return 'noDevice';
        }
        const step = STEPS.includes(msg.step as LearnStep) ? (msg.step as LearnStep) : this.data.session?.step;
        const room = text(msg.room) || this.data.session?.room;
        this.data.session = {
            device,
            step: step ?? 'prepare',
            ...(room && this.data.rooms.some(r => r.id === room) ? { room } : {}),
        };
        this.store(false);
        return undefined;
    }

    private saveRoom(msg: Record<string, unknown>): LearnError | undefined {
        const name = text(msg.name);
        const size = SIZES.includes(msg.size as RoomSize) ? (msg.size as RoomSize) : undefined;
        const target = Number.isFinite(msg.target)
            ? Math.min(Math.max(Math.round(msg.target as number), 0), MAX_TARGET)
            : undefined;
        const planRoom = this.host.house()?.rooms.find(r => r.id === msg.planRoom);
        // a new room called like a receiver is the room of this receiver
        const id = text(msg.id) || this.receiverCalled(name, planRoom);
        const known = msg.id ? this.data.rooms.find(r => r.id === id) : undefined;
        if (known) {
            const renamed = !!name && name !== known.name;
            Object.assign(known, {
                name: name || known.name,
                size: size ?? known.size,
                target: target ?? known.target,
            });
            if (renamed && !known.receiver) {
                this.host.writeRoom(known);
            }
            this.store(false);
            return undefined;
        }
        if (this.data.rooms.length >= MAX_ROOMS) {
            return 'tooMany';
        }
        const room: LearnRoom = { id, name: name || id, receiver: true, size: size ?? 'medium', target: target ?? 3 };
        // the same room under another name must not be learned a second time
        const enumId = text(msg.enumId) || (id && this.host.enumOf(id)) || planRoom?.enumId;
        if (enumId && this.data.rooms.some(r => this.host.enumOf(r.id) === enumId)) {
            return 'roomExists';
        }
        if (planRoom) {
            if (this.data.rooms.some(r => r.planRoom === planRoom.id)) {
                return 'roomExists';
            }
            room.planRoom = planRoom.id;
            room.target = pointsForArea(planRoom.area);
            room.size = room.target < 3 ? 'small' : room.target < 5 ? 'medium' : 'large';
        }
        if (id) {
            // only a receiver that exists, otherwise its id would be taken over unchecked
            if (![...this.tracker.receiverIds, ...this.host.roomIds()].includes(id)) {
                return 'noRoom';
            }
        } else {
            room.receiver = false;
            room.id = this.host.roomId(name);
            if (!room.id || room.id === NOT_HOME) {
                return 'invalid';
            }
            const taken = [...this.host.roomIds(), ...this.tracker.receiverIds, ...this.data.rooms.map(r => r.id)];
            if (taken.some(t => t.toLowerCase() === room.id.toLowerCase())) {
                return 'roomExists';
            }
            this.host.writeRoom(room);
        }
        this.data.rooms.push(room);
        this.store(!!room.planRoom);
        if (text(msg.enumId) && this.host.enumOf(room.id) !== text(msg.enumId)) {
            this.host.assign(room.id, text(msg.enumId));
        }
        return undefined;
    }

    /**
     * Receiver a new room belongs to because both have the same name.
     *
     * @param name name of the room
     * @param planRoom the room in the floor plan, if it was chosen there
     * @returns id of the receiver, empty if there is none or its room is learned already
     */
    private receiverCalled(name: string, planRoom: HouseRoom | undefined): string {
        const wanted = this.host.roomId(name).toLowerCase();
        // the same name on another floor is another room
        const receivers = this.host.receivers().filter(r => !planRoom || r.floor === planRoom.floor);
        const found =
            (wanted && receivers.find(r => r.id.toLowerCase() === wanted)) ||
            (wanted && receivers.find(r => sameName(name, r.name) || sameName(name, r.id)));
        return found && !this.data.rooms.some(r => r.id === found.id) ? found.id : '';
    }

    private deleteRoom(msg: Record<string, unknown>): LearnError | undefined {
        if (msg.id === NOT_HOME) {
            if (this.walking?.room === NOT_HOME) {
                return 'busy';
            }
            this.deleteWalks(w => w.room === NOT_HOME);
            this.walksChanged(NOT_HOME);
            return undefined;
        }
        const room = this.data.rooms.find(r => r.id === msg.id);
        if (!room) {
            return 'noRoom';
        }
        if (this.recording?.room === room.id || this.walking?.room === room.id) {
            return 'busy';
        }
        if (this.testing?.room === room.id) {
            return 'testRunning';
        }
        this.dropRooms([room]);
        return undefined;
    }

    private dropRooms(rooms: LearnRoom[]): void {
        const gone = new Set(rooms.map(r => r.id));
        const { data } = this;
        data.rooms = data.rooms.filter(r => !gone.has(r.id));
        data.points = data.points.filter(p => !gone.has(p.room));
        if (data.pending && gone.has(data.pending.room)) {
            data.pending = undefined;
        }
        if (data.recording && gone.has(data.recording.room)) {
            data.recording = undefined;
        }
        if (data.walking && gone.has(data.walking.room)) {
            data.walking = undefined;
        }
        if (data.session?.room && gone.has(data.session.room)) {
            data.session.room = undefined;
        }
        if (this.walking && gone.has(this.walking.room)) {
            this.endWalk();
        }
        if (this.testing && gone.has(this.testing.room)) {
            this.testing = undefined;
        }
        gone.forEach(id => this.dropTests(id));
        this.deleteWalks(w => gone.has(w.room));
        this.pruneRoutes();
        this.store();
        this.host.changed();
        for (const room of rooms) {
            this.host.removeRoom(room);
        }
    }

    private reset(): void {
        this.recording = undefined;
        this.endWalk();
        // also those of rooms that are not known any more
        this.deleteWalks(() => true);
        this.data.recording = undefined;
        this.data.walking = undefined;
        this.data.pending = undefined;
        this.data.session = undefined;
        this.data.enabled = false;
        this.data.useWalks = undefined;
        this.data.weak = undefined;
        this.data.devices = undefined;
        this.data.auto = true;
        this.host.log.info(`All learned points deleted (${this.data.points.length})`);
        this.dropRooms([...this.data.rooms]);
    }

    private deletePoint(msg: Record<string, unknown>): LearnError | undefined {
        const point = this.data.points.find(p => p.id === msg.id);
        if (!point) {
            return 'invalid';
        }
        this.data.points = this.data.points.filter(p => p !== point);
        this.outdateTests(point.room, point.time);
        this.pruneRoutes();
        this.store();
        this.host.changed();
        return undefined;
    }

    private setHeight(msg: Record<string, unknown>): LearnError | undefined {
        const point = this.data.points.find(p => p.id === msg.id);
        const z = pointHeight(msg.z);
        if (!point || (z === undefined && msg.z !== undefined && msg.z !== null)) {
            return 'invalid';
        }
        const { z: _before, ...rest } = point;
        const next = z === undefined ? rest : { ...rest, z };
        this.data.points = this.data.points.map(p => (p === point ? next : p));
        this.store();
        this.host.changed();
        return undefined;
    }

    // ---------------------------------------------------------------- routes

    /** A route needs its room, and its learned point in this room if it starts at one. */
    private pruneRoutes(): void {
        const { routes, rooms, points } = this.data;
        this.data.routes = routes?.filter(route => {
            const anchor = points.find(p => p.id === route.anchor);
            return (
                rooms.some(r => r.id === route.room) &&
                (!!route.start || (!!anchor && this.canonical(anchor.room) === this.canonical(route.room)))
            );
        });
    }

    /**
     * Where a route starts.
     *
     * @param route the route
     * @returns the place with its floor in the plan, undefined if its learned point is gone
     */
    private startOf(route: Route): RouteStart | undefined {
        const from = route.start ?? this.data.points.find(p => p.id === route.anchor);
        if (!from) {
            return undefined;
        }
        const { x, y, floor } = this.onFloor<Place>({
            room: route.room,
            x: from.x,
            y: from.y,
            ...(from.floor ? { floor: from.floor } : {}),
        });
        return { x, y, ...(floor === undefined ? {} : { floor }) };
    }

    private moveRoutes(from: string, to: string): void {
        const { routes } = this.data;
        const taken = routes?.some(r => r.room === to);
        this.data.routes = routes?.filter(r => !(taken && r.room === from));
        for (const route of this.data.routes ?? []) {
            route.room = route.room === from ? to : route.room;
        }
    }

    /**
     * Route of a room.
     *
     * @param room room id
     * @returns the route; rooms that are one room share it
     */
    private routeOf(room: string): Route | undefined {
        return this.data.routes?.find(r => this.canonical(r.room) === this.canonical(room));
    }

    /**
     * Room and start of a route as the admin names them.
     *
     * @param msg room and anchor (id of a learned point) or x, y, floor
     * @returns a route without waypoints and its start on the floor, or why they cannot be used
     */
    private routeStart(msg: Record<string, unknown>): { route: Omit<Route, 'points'>; start: RouteStart } | LearnError {
        const room = this.data.rooms.find(r => r.id === msg.room)?.id;
        if (!room) {
            return 'noRoom';
        }
        if (msg.anchor === undefined || msg.anchor === '') {
            const place = this.placeInside(room, msg);
            if (typeof place === 'string') {
                return place;
            }
            const { x, y, floor } = place;
            const start = { x, y, ...(floor ? { floor } : {}) };
            return { route: { room, start }, start };
        }
        const anchor = this.data.points.find(p => p.id === msg.anchor);
        if (!anchor || this.canonical(anchor.room) !== this.canonical(room)) {
            return 'invalid';
        }
        return { route: { room, anchor: anchor.id }, start: this.onFloor(anchor) };
    }

    private routeSave(msg: Record<string, unknown>): LearnError | undefined {
        const from = this.routeStart(msg);
        if (typeof from === 'string') {
            return from;
        }
        const { route, start } = from;
        const points = routePoints(msg.points);
        if (!points) {
            return 'invalid';
        }
        const house = this.host.house();
        const own = this.planRoomOf(route.room);
        const elsewhere = (p: [number, number]): boolean => {
            const at = house && roomAt(house, p, start.floor);
            // rooms touch each other: a little beyond the own outline is still this room
            return !!at && at.id !== own?.id && !(own && nearestOnPolygon(p, own.points).distance <= WALL_REACH);
        };
        if (points.some(elsewhere)) {
            return 'otherRoom';
        }
        const before = this.routeOf(route.room);
        this.data.routes = [...(this.data.routes ?? []).filter(r => r !== before), { ...route, points }];
        this.store(false);
        return undefined;
    }

    private routeDelete(msg: Record<string, unknown>): LearnError | undefined {
        const route = this.routeOf(text(msg.room));
        if (!route) {
            return 'invalid';
        }
        this.data.routes = this.data.routes?.filter(r => r !== route);
        this.store(false);
        return undefined;
    }

    /**
     * Proposal for a route, nothing is stored.
     *
     * @param msg as for routeSave, without the waypoints
     * @returns the proposal, no points without an outline of the room; or an error
     */
    private routeSuggest(msg: Record<string, unknown>): Route | LearnError {
        const from = this.routeStart(msg);
        if (typeof from === 'string') {
            return from;
        }
        const { route, start } = from;
        const outline = this.planRoomOf(route.room);
        const house = this.host.house();
        const here = <T extends { floor?: string }>(items: T[] = []): T[] =>
            items.filter(i => i.floor === outline?.floor);
        // plans stored by an older version only know the tall furniture
        const furniture = here([...(house?.obstacles ?? []), ...(house?.furniture ?? [])]).filter(blocksWay);
        let points: [number, number][] = [];
        // with less of it if nothing is left to walk on, e.g. between the stairs of a staircase
        for (const blocks of [furniture, here(house?.obstacles), []]) {
            points = outline
                ? suggestRoute(
                      outline.points,
                      [start.x, start.y],
                      blocks.map(f => f.points),
                      here(house?.walls),
                  )
                : [];
            if (points.length) {
                break;
            }
        }
        return { ...route, points };
    }

    /**
     * Place and room of a point. The floor plan knows better than the choice in which room the place lies.
     *
     * @param msg x, y, floor and room as chosen by the user
     * @returns the place or why it cannot be used
     */
    private placeOf(msg: Record<string, unknown>): { room: string; x: number; y: number; floor?: string } | LearnError {
        const x = coordinate(msg.x);
        const y = coordinate(msg.y);
        if (x === undefined || y === undefined) {
            return 'invalid';
        }
        const house = this.host.house();
        // without a choice the point stays on the floor of its room
        const floor = house?.floors?.some(f => f.id === msg.floor)
            ? (msg.floor as string)
            : this.floorOf(text(msg.room));
        const planRoom = house && roomAt(house, [x, y], floor);
        const room = (planRoom && this.planRooms()?.find(r => r.id === planRoom.id)?.room) ?? text(msg.room);
        // outside of all rooms: the room has to be on the same floor
        if (!this.data.rooms.some(r => r.id === room) || (this.knownFloorOf(room) ?? floor) !== floor) {
            return 'noRoom';
        }
        return { room, x, y, ...(floor ? { floor } : {}) };
    }

    /**
     * A place that has to lie in a certain room.
     *
     * @param room the room
     * @param msg x, y, floor
     * @returns the place or why it cannot be used
     */
    private placeInside(
        room: string,
        msg: Record<string, unknown>,
    ): Exclude<ReturnType<Learning['placeOf']>, string> | LearnError {
        const place = this.placeOf({ ...msg, room });
        if (typeof place === 'string') {
            return place === 'noRoom' ? 'otherRoom' : place;
        }
        // placeOf keeps the chosen room in a room of the plan that was not learned
        const house = this.host.house();
        const own = this.planRoomOf(room);
        const at = house && roomAt(house, [place.x, place.y], place.floor);
        return this.canonical(place.room) !== this.canonical(room) || (own && at && at.id !== own.id)
            ? 'otherRoom'
            : place;
    }

    /**
     * The user was at another place than marked: the values stay, only the place is corrected.
     *
     * @param msg id, x, y
     * @returns error
     */
    private movePoint(msg: Record<string, unknown>): LearnError | undefined {
        const point = this.data.points.find(p => p.id === msg.id);
        if (!point) {
            return 'invalid';
        }
        const place = this.placeOf({ ...msg, room: point.room });
        if (typeof place === 'string') {
            return place;
        }
        // points recorded at the same place with other devices are one mark on the plan: they move along
        const mark = new Set(groupMarks(this.data.points).find(g => g.includes(point)));
        this.data.points = this.data.points.map(p => (mark.has(p) ? { ...p, ...place } : p));
        this.pruneRoutes();
        this.host.log.debug(`Learned point ${point.id} moved to ${place.room} [${place.x},${place.y}]`);
        this.store();
        this.host.changed();
        return undefined;
    }

    /**
     * By hand for all devices, also for those with a decision of their own.
     *
     * @param enabled use the learned rooms
     * @returns error
     */
    private enable(enabled: boolean): LearnError | undefined {
        if (enabled && !this.chosen.enough) {
            return 'notEnough';
        }
        if (enabled !== this.data.enabled || this.data.devices?.some(d => d.on !== enabled)) {
            this.data.enabled = enabled;
            this.data.devices = this.data.devices?.map(d => (d.on === enabled ? d : { ...d, on: enabled, by: 'user' }));
            if (!enabled) {
                this.data.auto = false;
            }
            this.host.log.info(`Learned points are ${enabled ? 'used' : 'no longer used'} for rooms and positions`);
            this.store();
            this.host.changed();
        }
        return undefined;
    }

    /**
     * By hand for one device.
     *
     * @param msg device, enabled
     * @returns error
     */
    private enableDevice(msg: Record<string, unknown>): LearnError | undefined {
        const device = text(msg.device);
        if (!device) {
            return 'noDevice';
        }
        if (typeof msg.enabled !== 'boolean') {
            return 'invalid';
        }
        if (msg.enabled && !this.all.enough) {
            return 'notLearned';
        }
        this.decideFor({ device, on: msg.enabled, by: 'user' });
        return undefined;
    }

    private decideFor(use: DeviceUse): void {
        this.data.devices = [...(this.data.devices ?? []).filter(d => d.device !== use.device), use];
        this.host.log.info(
            `Learned points and walks are ${use.on ? 'used' : 'not used'} for the rooms of ${use.device}${use.by === 'test' ? ': all rooms were tested' : ''}`,
        );
        this.store();
        this.host.changed();
    }

    private skip(msg: Record<string, unknown>): LearnError | undefined {
        const room = this.data.rooms.find(r => r.id === msg.room);
        if (!room) {
            return 'noRoom';
        }
        const count = this.data.points.filter(p => p.room === room.id).length;
        const replaces = this.data.pending?.replaces ?? this.data.recording?.replaces;
        if (!replaces) {
            room.target = Math.max(count, room.target - 1);
        }
        this.data.pending = undefined;
        this.data.recording = undefined;
        this.store(false);
        return undefined;
    }

    // ---------------------------------------------------------------- recording

    private start(msg: Record<string, unknown>): LearnError | undefined {
        if (this.recording || this.walking) {
            return 'busy';
        }
        if (this.testing) {
            return 'testRunning';
        }
        this.last = undefined;
        const device = text(msg.device);
        if (!device) {
            return 'noDevice';
        }
        const old = msg.replaces === undefined ? undefined : this.data.points.find(p => p.id === msg.replaces);
        if (msg.replaces !== undefined && !old) {
            return 'invalid';
        }
        // recorded again with another device it would replace what this device has measured there
        if (old && old.device !== device) {
            return 'otherDevice';
        }
        // a point that is recorded again stays where it is unless another place is given
        const chosen = old && msg.x === undefined ? old : this.placeOf(old ? { ...msg, room: old.room } : msg);
        if (typeof chosen === 'string') {
            return chosen;
        }
        const { room, x, y, floor } = chosen;
        if (msg.z !== undefined && msg.z !== null && pointHeight(msg.z) === undefined) {
            return 'invalid';
        }
        // recorded again it keeps its height unless a new one is given
        const z = pointHeight(msg.z) ?? old?.z;
        if (!old && this.data.points.length >= MAX_POINTS) {
            return 'tooMany';
        }
        const start = this.host.now();
        const place: Place = {
            room,
            x,
            y,
            ...(floor ? { floor } : {}),
            ...(z === undefined ? {} : { z }),
            ...(old ? { replaces: old.id } : {}),
        };
        const recording: Recording = { ...place, device, start, end: start + RECORD_MS, samples: [] };
        this.recording = recording;
        this.data.pending = undefined;
        this.data.recording = { ...place, device };
        this.store(false);
        this.host.log.debug(`Learning ${room} [${x},${y}] with ${device}: recording started`);
        // a little longer: the last reports are still on their way
        this.host.later(() => this.finish(recording), RECORD_MS + 1500);
        return undefined;
    }

    private cancel(): void {
        this.recording = undefined;
        this.data.recording = undefined;
        this.store(false);
    }

    private finish(recording: Recording): void {
        if (this.recording !== recording) {
            return; // cancelled
        }
        this.recording = undefined;
        this.data.recording = undefined;
        const { room, x, y, floor, z, device, start, end, samples, replaces } = recording;
        const working = this.tracker.receiverIds.filter(r => this.tracker.onlineSince(r, start));
        const { signals, quality } = summarize(samples, start, end, working);
        for (const [receiver, signal] of Object.entries(signals)) {
            // what the receiver itself did not report while recording, e.g. a node with max_distance
            const limit = this.tracker.floor(device, receiver);
            if (limit !== undefined) {
                signal.floor = limit;
            }
        }
        this.data.pending = {
            id: replaces ?? `p${start.toString(36)}`,
            room,
            x,
            y,
            ...(floor ? { floor } : {}),
            ...(z === undefined ? {} : { z }),
            signals,
            quality,
            time: end,
            device,
            ...(replaces ? { replaces } : {}),
        };
        // taken over at once: a point that is not wanted is recorded again or deleted
        this.accept({});
        this.last = { id: replaces ?? `p${start.toString(36)}`, room, quality, signals, replaced: !!replaces };
        this.host.log.debug(
            `Learning ${room} [${x},${y}]: ${quality}, ${Object.entries(signals)
                .map(([r, s]) => `${r} ${s.heard ? `${s.rssi} dBm ±${s.sd} (${s.n})` : 'not heard'}`)
                .join(', ')}`,
        );
    }

    private accept(msg: Record<string, unknown>): LearnError | undefined {
        const { pending } = this.data;
        if (!pending) {
            return 'nothingPending';
        }
        // the marker may still be corrected before the point is taken over
        const place = msg.x === undefined ? pending : this.placeOf({ ...msg, room: pending.room });
        if (typeof place === 'string') {
            return place;
        }
        const { replaces, ...recorded } = pending;
        const { room, x, y, floor } = place;
        const point = { ...recorded, room, x, y, ...(floor ? { floor } : {}) };
        this.data.points = [...this.data.points.filter(p => p.id !== replaces && p.id !== point.id), point];
        this.data.pending = undefined;
        this.store();
        this.host.changed();
        return undefined;
    }

    // ---------------------------------------------------------------- walks

    private walkStart(msg: Record<string, unknown>): LearnError | undefined {
        if (this.recording || this.walking) {
            return 'busy';
        }
        if (this.testing) {
            return 'testRunning';
        }
        const device = text(msg.device);
        if (!device) {
            return 'noDevice';
        }
        // outside is no room: it is only used while a device leaves, see fitsNotHome
        const outside = msg.room === NOT_HOME;
        const room = outside ? NOT_HOME : this.data.rooms.find(r => r.id === msg.room)?.id;
        if (!room) {
            return 'noRoom';
        }
        if (this.storedWalks.length >= MAX_WALKS) {
            return 'tooMany';
        }
        const anchor = this.walkAnchor(room, msg);
        if (outside && anchor) {
            return 'invalid';
        }
        if (typeof anchor === 'string') {
            return anchor;
        }
        const now = this.host.now();
        const times = walkTimes(msg, now);
        if (!times) {
            return 'invalid';
        }
        const { start, end } = times;
        const walking: Walking = {
            room,
            device,
            note: walkNote(msg.note),
            start,
            end,
            samples: new Map(),
            smoothed: new Set(),
            count: 0,
            decisions: [],
            marks: [],
            ...(anchor ? { anchor } : {}),
            steps: [],
        };
        this.walking = walking;
        this.data.walking = { room, device, start };
        if (!outside) {
            this.data.weak = true;
        }
        this.store(false);
        // during the delay already: the receivers need a moment to take it over
        this.host.boost(true);
        this.host.log.debug(
            `Walk in ${room} with ${device}: starts in ${(start - now) / 1000} s, at most ${(end - start) / 1000} s`,
        );
        // a little longer: the last reports are still on their way
        this.host.later(
            () => {
                if (this.walking === walking) {
                    this.finishWalk(walking, end);
                }
            },
            end - now + 1500,
        );
        return undefined;
    }

    /**
     * Start of a guided walk, on the stored route of its room.
     *
     * @param room the room
     * @param msg point (id of a learned point) or x, y, floor; height
     * @returns undefined for a free walk, or why the walk cannot be guided
     */
    private walkAnchor(room: string, msg: Record<string, unknown>): WalkAnchor | undefined | LearnError {
        const byPoint = msg.point !== undefined && msg.point !== '';
        if (!byPoint && msg.x === undefined && msg.y === undefined) {
            return undefined;
        }
        const from = this.routeStart({ ...msg, room, anchor: byPoint ? msg.point : undefined });
        if (typeof from === 'string') {
            return from;
        }
        const route = this.routeOf(room);
        const start = route && this.startOf(route);
        if (!start || (byPoint ? route.anchor !== msg.point : !sameMark(start, from.start))) {
            return 'noRoute';
        }
        const height = carryHeight(msg.height);
        if (height === undefined) {
            return 'invalid';
        }
        return {
            ...(route.anchor === undefined ? {} : { point: route.anchor }),
            ...start,
            route: route.points.map(([x, y]) => [x, y]),
            height,
        };
    }

    private walkStop(): LearnError | undefined {
        const walking = this.walking;
        if (!walking) {
            return undefined; // ended by itself
        }
        const now = this.host.now();
        if (now - walking.start < WALK_MIN_MS) {
            this.endWalk();
            return 'tooShort';
        }
        this.finishWalk(walking, Math.min(now, walking.end));
        return undefined;
    }

    /** Every end of a walk goes through here. */
    private stopWalking(): boolean {
        if (!this.walking) {
            return false;
        }
        this.walking = undefined;
        this.revision++;
        this.host.boost(false);
        return true;
    }

    /** Every end but a restart: there is nothing left to report. */
    private endWalk(): void {
        if (this.stopWalking()) {
            this.forgetLostWalk();
        }
    }

    private forgetLostWalk(): void {
        if (this.data.walking && !this.walking) {
            this.data.walking = undefined;
            this.store(false);
        }
    }

    /**
     * Time within the walk, for what the user says meanwhile.
     *
     * @param walking the walk
     * @returns ms since its start, undefined if it did not start yet
     */
    private walkedMs(walking: Walking): number | undefined {
        const now = this.host.now();
        return now < walking.start ? undefined : Math.min(now, walking.end) - walking.start;
    }

    /**
     * The user says where the device is now.
     *
     * @param msg x, y, floor
     * @returns error
     */
    private walkMark(msg: Record<string, unknown>): LearnError | undefined {
        const walking = this.walking;
        const time = walking && this.walkedMs(walking);
        if (!walking || time === undefined) {
            return 'invalid';
        }
        if (walking.marks.length >= WALK_MAX_MARKS) {
            return 'tooMany';
        }
        const place = walking.room === NOT_HOME ? 'invalid' : this.placeInside(walking.room, msg);
        if (typeof place === 'string') {
            return place;
        }
        walking.marks.push([time, place.x, place.y]);
        return undefined;
    }

    private walkUnmark(): LearnError | undefined {
        if (!this.walking) {
            return 'invalid';
        }
        this.walking.marks.pop();
        return undefined;
    }

    /**
     * Hint of the user, no order is expected. Rounds are only made of "lying" hints and of marks at the anchor (see
     * roundsOf in walk-places.ts): without both, a guided walk has no places along its route. Only how long the device
     * lies around such a moment is found in the signals.
     *
     * @param msg kind
     * @returns error
     */
    private walkStep(msg: Record<string, unknown>): LearnError | undefined {
        const walking = this.walking;
        const time = walking && this.walkedMs(walking);
        const kind = msg.kind as WalkStepKind;
        if (!walking || time === undefined || !WALK_STEP_KINDS.includes(kind)) {
            return 'invalid';
        }
        if (walking.steps.length >= WALK_MAX_STEPS) {
            return 'tooMany';
        }
        walking.steps.push([time, kind]);
        return undefined;
    }

    private finishWalk(walking: Walking, end: number): void {
        this.endWalk();
        const { room, device, note, start, samples, smoothed, count, decisions, marks, anchor, steps } = walking;
        const floors = this.tracker.receiverIds
            .map((r): [string, number | undefined] => [r, this.tracker.floor(device, r)])
            .filter((entry): entry is [string, number] => entry[1] !== undefined);
        const walk: Walk = {
            version: 1,
            id: `w${start.toString(36)}`,
            room,
            device,
            start,
            end,
            ...(note ? { note } : {}),
            working: this.tracker.receiverIds.filter(r => this.tracker.onlineSince(r, start)),
            smoothed: [...smoothed],
            ...(floors.length ? { floors: Object.fromEntries(floors) } : {}),
            // panels send their values with their own time: not necessarily in order
            samples: Object.fromEntries([...samples].map(([r, list]) => [r, list.sort((a, b) => a[0] - b[0])])),
            ...(decisions.length ? { decisions } : {}),
            ...(marks.length ? { marks } : {}),
            ...(anchor ? { anchor } : {}),
            ...(steps.length ? { steps } : {}),
        };
        this.storedWalks.push(walkHead(walk));
        this.host.saveWalk(walk);
        this.walksChanged(room);
        this.host.log.debug(
            `Walk in ${room} with ${device}: ${count} reports in ${Math.round((end - start) / 1000)} s`,
        );
    }

    private walkDelete(msg: Record<string, unknown>): LearnError | undefined {
        const walk = this.storedWalks.find(w => w.id === msg.id);
        if (!walk) {
            return 'invalid';
        }
        this.deleteWalks(w => w.id === msg.id);
        if (this.data.tests) {
            this.host.save(this.data);
        }
        this.walksChanged(walk.room);
        return undefined;
    }

    private deleteWalks(which: (walk: WalkHead) => boolean): void {
        const gone = this.storedWalks.filter(which);
        if (!gone.length) {
            return;
        }
        this.storedWalks = this.storedWalks.filter(w => !gone.includes(w));
        this.revision++;
        for (const walk of gone) {
            this.host.deleteWalk(walk.id);
            this.outdateTests(walk.room, walk.end);
        }
    }

    // ---------------------------------------------------------------- final test, see room-test.ts

    /**
     * Learned room a receiver belongs to.
     *
     * @param id receiver or learned room
     * @returns the learned room that stands for all with the same ioBroker room or room of the plan, else the id itself
     */
    private belongsTo(id: string): string {
        const room = this.canonical(id);
        if (this.data.rooms.some(r => r.id === room)) {
            return room;
        }
        const plan = this.planRoomOf(id);
        const learned = plan && this.data.rooms.find(r => this.planRoomOf(r.id) === plan);
        return learned ? this.canonical(learned.id) : id;
    }

    /**
     * Learned rooms with a recording.
     *
     * @returns ids, one for all rooms that are the same
     */
    private recordedRooms(): Set<string> {
        const known = new Set(this.data.rooms.map(r => r.id));
        return new Set(
            [...this.data.points, ...this.storedWalks].filter(p => known.has(p.room)).map(p => this.canonical(p.room)),
        );
    }

    private testStart(msg: Record<string, unknown>): LearnError | undefined {
        if (this.recording || this.walking) {
            return 'busy';
        }
        if (this.testing) {
            return 'testRunning';
        }
        const device = text(msg.device);
        if (!device) {
            return 'noDevice';
        }
        const room = this.data.rooms.find(r => r.id === msg.room)?.id;
        if (!room) {
            return 'noRoom';
        }
        if (this.setup.online < MIN_RECEIVERS) {
            return 'tooFewReceivers';
        }
        if (!this.recordedRooms().has(this.canonical(room))) {
            return 'roomNotLearned';
        }
        if (!this.all.enough) {
            return 'notLearned';
        }
        const start = this.host.now();
        const floors = this.tracker.receiverIds.flatMap((r): [string, number][] => {
            const floor = this.tracker.floor(device, r);
            return floor === undefined ? [] : [[r, floor]];
        });
        const record: TestRecord = {
            version: 1,
            id: `t${start.toString(36)}`,
            room,
            device,
            start,
            stillUntil: TEST_LEAD_MS + TEST_STILL_MS,
            receivers: [...this.tracker.receiverIds],
            places: {},
            smoothed: [],
            ...(floors.length ? { floors: Object.fromEntries(floors) } : {}),
            reports: [],
            online: [],
            ticks: [],
        };
        const testing: Testing = { room, device, start, record, run: this.runOf(record) };
        this.testing = testing;
        this.testFailed = undefined;
        this.host.log.debug(`Test of ${room} with ${device}: started`);
        this.testTick(testing);
        return undefined;
    }

    /**
     * Evaluate the device under test like decide() does, with everything that was recorded, switched on or not.
     *
     * @param testing the test
     */
    private testTick(testing: Testing): void {
        if (this.testing !== testing) {
            return; // stopped
        }
        const now = this.host.now();
        noteTick(testing.record, now, this.host.roomByDistance(testing.device), this.tracker);
        testing.run.step();
        if (now >= testing.start + TEST_LEAD_MS + TEST_STILL_MS + TEST_CARRIED_MS) {
            this.finishTest(testing);
        } else {
            this.host.later(() => this.testTick(testing), TEST_TICK_MS);
        }
    }

    /**
     * Evaluation of a test, while it runs or later: the same reports and the same learned rooms give the same result.
     *
     * @param record its raw values
     * @returns the evaluation, nothing of it is done yet
     */
    private runOf(record: TestRecord): TestRun {
        return new TestRun(record, this.tracker, this.options, {
            match: signals => this.modelFor(record.device, this.all).match(signals),
            roomOf: id => this.belongsTo(id),
        });
    }

    private finishTest({ room: tested, device, record, run, mixed }: Testing): void {
        this.testing = undefined;
        const { tally } = run;
        const { result } = tally;
        if (!result) {
            this.testFailed = { device, room: tested, error: 'learnError_notHeard', part: tally.unheard };
            this.host.log.debug(
                `Test of ${tested} with ${device}: received only ${tally.heard} of ${tally.ticks} times${tally.unheard === 'still' ? ', too rarely while it lay' : ''}`,
            );
            return;
        }
        const room = this.canonical(tested);
        const same = (t: { room: string; device: string }): boolean =>
            t.device === device && this.canonical(t.room) === room;
        const verdict = verdictOf(result, this.walksOf({ room, device }), this.data.tests?.find(same));
        this.data.tests = [
            ...(this.data.tests ?? []).filter(t => !same(t)),
            { device, room, time: this.host.now(), ...result, verdict, record: record.id },
        ];
        record.places = this.receiverPlaces();
        this.records.set(record.id, record);
        this.host.saveTest(record);
        this.pruneRecords();
        this.host.log.info(
            `Test of ${room} with ${device}: recognised ${recognised(result)}, by the nearest receiver ${percent(result.nearest)}${result.confused ? `, taken for ${result.confused} most often` : ''}`,
        );
        this.store(false);
        if (mixed) {
            this.recalculateLater();
        }
        if (this.recalculation === 'idle') {
            this.enableTested(device);
        }
    }

    private recordOf(test: RoomTest): TestRecord | undefined {
        return test.record === undefined ? undefined : this.records.get(test.record);
    }

    /** Only the raw values of the last test per device and room are kept. */
    private pruneRecords(): void {
        for (const id of [...this.records.keys()]) {
            if (!this.data.tests?.some(t => t.record === id)) {
                this.records.delete(id);
                this.host.deleteTest(id);
            }
        }
    }

    private receiverPlaces(): { [receiver: string]: ReceiverSpot } {
        return Object.fromEntries(
            this.host
                .receivers()
                .flatMap(({ id, position, floor }): [string, ReceiverSpot][] =>
                    position ? [[id, { x: position[0], y: position[1], ...(floor ? { floor } : {}) }]] : [],
                ),
        );
    }

    /** What the tests are compared with was changed: evaluate them again, once for a series of changes. */
    private recalculateLater(): void {
        if (this.testing) {
            this.testing.mixed = true;
        }
        if (this.recalculation === 'running') {
            this.recalculation = 'again';
        } else if (this.recalculation === 'idle' && this.data.tests?.some(t => this.recordOf(t))) {
            this.recalculation = 'due';
            this.host.later(() => {
                this.recalculate().catch(e => {
                    this.recalculation = 'idle';
                    this.host.log.warn(`Evaluating the tests again failed: ${e}`);
                });
            }, CALIBRATE_DELAY_MS);
        }
    }

    /** Evaluate the stored tests with what is learned now, in small steps: the adapter goes on working in between. */
    private async recalculate(): Promise<void> {
        this.recalculation = 'running';
        // changed by rebuild() while this waits
        const again = (): boolean => (this.recalculation as string) === 'again';
        const results: [RoomTest, TestResult][] = [];
        for (const test of this.data.tests ?? []) {
            const record = this.recordOf(test);
            if (!record || this.isOutdated(test)) {
                continue;
            }
            const run = this.runOf(record);
            do {
                await new Promise(resolve => setImmediate(resolve));
                if (this.stopped) {
                    return;
                }
            } while (!again() && run.step());
            const { result } = run.tally;
            if (result) {
                results.push([test, result]);
            }
        }
        const repeat = again();
        this.recalculation = 'idle';
        if (repeat) {
            this.recalculateLater();
            return;
        }
        let changed = false;
        for (const [test, result] of results) {
            // tested again meanwhile
            if (!this.data.tests?.includes(test)) {
                continue;
            }
            const shares = sharesAgain(result, test);
            const after: RoomTest = { ...test, ...shares, verdict: verdictAgain(shares, this.walksOf(test), test) };
            if (!shares.confused) {
                delete after.confused;
            }
            if (!isDeepStrictEqual(after, test)) {
                this.host.log.debug(
                    `Test of ${test.room} with ${test.device} evaluated again: recognised ${recognised(after)}, was ${recognised(test)}`,
                );
                this.data.tests = this.data.tests.map(t => (t === test ? after : t));
                changed = true;
            }
        }
        if (changed) {
            this.store(false);
        }
        // right after a start the receivers are not known yet
        if (this.setup.online >= MIN_RECEIVERS) {
            for (const device of new Set(this.data.tests?.map(t => t.device))) {
                this.enableTested(device);
            }
        }
    }

    private walksOf(test: { room: string; device: string }): number {
        const room = this.canonical(test.room);
        return this.storedWalks.filter(w => w.device === test.device && this.canonical(w.room) === room).length;
    }

    /**
     * After the final test the learned rooms are switched on for the device, if they are better for it than the nearest
     * receiver. What was switched off by hand stays off, the admin only offers it.
     *
     * @param device the device that was tested
     */
    private enableTested(device: string): void {
        const use = this.useOf(device);
        // for all devices on by the old switch: from now on this device is compared with points and walks together
        const allowed = !use && (this.data.enabled || this.data.auto === true);
        if (allowed && isReady(this.roomStates(device).map(r => r.state))) {
            this.decideFor({ device, on: true, by: 'test' });
        }
    }

    /**
     * What is missing before the learned rooms are switched on for a device.
     *
     * @param device cleaned device id
     * @param recorded rooms with recordings
     * @returns every learned room and every receiver without one; rooms that are the same count once
     */
    private roomStates(device: string, recorded = this.recordedRooms()): { room: string; state: RoomState }[] {
        const tested = (this.data.tests ?? []).filter(t => t.device === device);
        // right after a start only the tests know all receivers
        const receivers = [...this.tracker.receiverIds, ...tested.flatMap(t => this.usableRecord(t)?.receivers ?? [])];
        const rooms = new Set([
            ...this.data.rooms.map(r => this.canonical(r.id)),
            ...receivers.map(r => this.belongsTo(r)),
        ]);
        return [...rooms].map(room => {
            const test = this.data.tests?.find(t => t.device === device && this.canonical(t.room) === room);
            return { room, state: roomState(recorded.has(room), test, !!test && this.isOutdated(test)) };
        });
    }

    /**
     * Use of the learned rooms per device, for the admin.
     *
     * @param device device chosen in the admin
     * @returns this one and all with recordings, tests or a decision of their own
     */
    private deviceStates(device: string): object[] {
        const { devices = [], tests = [], points } = this.data;
        const walks = this.storedWalks.filter(w => w.room !== NOT_HOME);
        const known = new Set([...devices, ...tests, ...points, ...walks].map(d => d.device));
        if (device) {
            known.add(device);
        }
        known.delete('');
        const recorded = this.recordedRooms();
        return [...known].map(id => {
            const use = this.useOf(id);
            const on = !!this.learnedFor(id);
            const rooms = this.roomStates(id, recorded);
            const ready = isReady(rooms.map(r => r.state));
            return {
                device: id,
                on,
                by: use?.by ?? (this.data.enabled ? 'all' : undefined),
                ready,
                offer: ready && !on,
                rooms,
            };
        });
    }

    private testStatus({ room, device, start, run: { tally } }: Testing, now: number): object {
        const until = (ms: number): number => Math.max(Math.ceil((start + ms - now) / 1000), 0);
        const still = TEST_LEAD_MS + TEST_STILL_MS;
        const end = still + TEST_CARRIED_MS;
        const phase =
            now < start + TEST_LEAD_MS
                ? { phase: 'lead', remaining: until(TEST_LEAD_MS), total: TEST_LEAD_MS / 1000 }
                : now < start + still
                  ? { phase: 'still', remaining: until(still), total: TEST_STILL_MS / 1000 }
                  : { phase: 'carried', remaining: until(end), total: TEST_CARRIED_MS / 1000 };
        return {
            room,
            device,
            ...phase,
            remainingAll: until(end),
            heard: tally.heard,
            learned: tally.learned,
            nearest: tally.nearest,
        };
    }

    /**
     * @param test a stored result
     * @returns its raw values, undefined as well if they cannot stand for it any more
     */
    private usableRecord(test: RoomTest): TestRecord | undefined {
        return test.stale ? undefined : this.recordOf(test);
    }

    /**
     * The result is not true any more and cannot be calculated again: the receivers are not the same as in the test, or
     * its raw values are missing and something was recorded since. Every room competes with every other one.
     *
     * @param test the result
     * @returns true if the room should be tested again
     */
    private isOutdated(test: RoomTest): boolean {
        const record = this.usableRecord(test);
        if (record) {
            return !this.all.enough || receiversChanged(record, this.tracker.receiverIds, this.receiverPlaces());
        }
        const known = new Set(this.data.rooms.map(r => r.id));
        return (
            test.stale === true ||
            this.data.points.some(p => p.time > test.time) ||
            this.storedWalks.some(w => w.end > test.time && known.has(w.room))
        );
    }

    /**
     * A recording is deleted: tests of its room that were made with it say nothing any more, unless they can be evaluated
     * again.
     *
     * @param room room of the recording
     * @param recorded time of the recording
     */
    private outdateTests(room: string, recorded: number): void {
        for (const test of this.data.tests ?? []) {
            const made = test.time >= recorded && this.canonical(test.room) === this.canonical(room);
            if (made && !this.recordOf(test)) {
                test.stale = true;
            }
        }
    }

    private dropTests(room: string): void {
        this.data.tests = this.data.tests?.filter(t => t.room !== room);
        this.pruneRecords();
    }

    private moveTests(from: string, to: string): void {
        for (const test of this.data.tests ?? []) {
            test.room = test.room === from ? to : test.room;
            renameConfused(test, from, to);
            const record = this.recordOf(test);
            if (record && record.room !== test.room) {
                record.room = test.room;
                this.host.saveTest(record);
            }
        }
        if (this.testing?.record.room === from) {
            this.testing.record.room = to;
        }
    }

    private renameInTests(from: string, to: string): void {
        for (const test of this.data.tests ?? []) {
            const record = this.recordOf(test);
            const renamed = record && renameInRecord(record, from, to);
            if (renamed) {
                this.host.saveTest(record);
            }
            if (renamed === 'both') {
                test.stale = true;
                this.store(false);
            }
        }
        if (this.testing) {
            renameInRecord(this.testing.record, from, to);
        }
    }

    /**
     * The receivers follow the walls of a corrected plan, that does not mean that they were moved.
     *
     * @param plan comparison of the plan before and after
     */
    private followTests(plan: PlanFollow): void {
        for (const record of this.records.values()) {
            for (const [receiver, { x, y, floor }] of Object.entries(record.places)) {
                const moved = plan.follow([x, y], floor);
                const place = { x: moved.point[0], y: moved.point[1] };
                record.places[receiver] = { ...place, ...(moved.floor === undefined ? {} : { floor: moved.floor }) };
            }
            this.host.saveTest(record);
        }
    }

    // ---------------------------------------------------------------- check

    /**
     * Leave out every point once and look what the others say about it. With a floor plan this takes some time, therefore
     * the adapter goes on working in between.
     *
     * @returns the result, with a floor plan also with and without walls
     */
    async check(): Promise<{ check: CheckResult } | { error: string }> {
        if (!this.ready) {
            return { error: 'learnError_notReady' };
        }
        const walls = this.host.houseOptions().walls === true;
        const check = await this.checkVariant(walls);
        const places = this.host.house() && !this.host.houseOptions().onlyPoints;
        if (places && this.data.rooms.some(r => this.planRoomOf(r.id)) && check.points.length) {
            const other = await this.checkVariant(!walls);
            const summary = (c: CheckResult): CheckSummary => {
                const checked = c.points.filter(p => p.found !== undefined);
                return {
                    right: checked.filter(p => p.found === p.room).length,
                    total: checked.length,
                    error: c.error,
                };
            };
            check.plan = {
                walls: summary(walls ? check : other),
                noWalls: summary(walls ? other : check),
            };
        }
        return { check };
    }

    private async checkVariant(walls: boolean): Promise<CheckResult> {
        const points = this.groupedPoints;
        const rooms = this.data.rooms.filter(r => this.canonical(r.id) === r.id);
        const house = this.host.house();
        const count = (room: string): number => points.filter(p => p.room === room).length;
        // rooms of the plan can be recognised without any point of their own
        const places = !this.host.houseOptions().onlyPoints;
        const checkable = (room: string): boolean => count(room) > 1 || (places && !!this.planRoomOf(room));
        const all = [...points, ...this.checked.walkPoints];
        const plain = house ? undefined : new FingerprintModel(all);
        const every = Math.max(Math.ceil(points.length / CHECK_POINTS), 1);
        const pairs = new Map<string, { rooms: [string, string]; count: number; narrow: number }>();
        const note = (a: string, b: string, kind: 'count' | 'narrow'): void => {
            const pair: [string, string] = a < b ? [a, b] : [b, a];
            const entry = pairs.get(pair.join('|')) ?? { rooms: pair, count: 0, narrow: 0 };
            entry[kind]++;
            pairs.set(pair.join('|'), entry);
        };
        const errors: number[] = [];
        const result: CheckResult['points'] = [];
        for (const [i, p] of points.entries()) {
            let match: FingerprintResult | undefined;
            if (checkable(p.room) && i % every === 0) {
                if (house) {
                    await new Promise(resolve => setImmediate(resolve));
                    const others = all.filter(o => o !== p);
                    match = this.createModel(others, walls, CHECK_CELL_SIZE).match(p.signals);
                } else {
                    match = plain?.match(p.signals, p.id);
                }
            }
            const best = match?.rooms[0];
            if (!match || !best) {
                result.push({ id: p.id, room: p.room });
                continue;
            }
            const position = match.estimate(best.room);
            const error = position && round1(Math.hypot(position.x - p.x, position.y - p.y));
            if (error !== undefined) {
                errors.push(error);
            }
            const second = match.rooms[1];
            const narrow =
                best.room === p.room && second && second.deviation < best.deviation * NARROW ? second.room : undefined;
            if (best.room !== p.room) {
                note(p.room, best.room, 'count');
            } else if (narrow) {
                note(p.room, narrow, 'narrow');
            }
            result.push({ id: p.id, room: p.room, found: best.room, error, narrow });
        }
        errors.sort((a, b) => a - b);
        const receivers = this.tracker.receiverIds.filter(r => this.tracker.isOnline(r));
        return {
            points: result,
            confused: [...pairs.values()].sort((a, b) => b.count - a.count || b.narrow - a.narrow),
            single: rooms.filter(r => count(r.id) === 1 && !checkable(r.id)).map(r => r.id),
            empty: rooms.filter(r => count(r.id) === 0).map(r => r.id),
            unknownReceivers: receivers
                .map(receiver => ({ receiver, points: points.filter(p => !p.signals[receiver]).length }))
                .filter(r => r.points > 0),
            error: errors.length ? errors[errors.length >> 1] : undefined,
        };
    }
}

/**
 * Best rooms for the admin: how likely they are compared with each other, all low if none fits.
 *
 * @param result the comparison
 * @returns room and share in percent
 */
function shares(result: FingerprintResult): { room: string; fit: number }[] {
    const best = result.rooms[0].deviation;
    const weights = result.rooms.map(r => Math.exp(-result.receivers * (r.deviation ** 2 - best ** 2)));
    const total = weights.reduce((sum, w) => sum + w, 0);
    return result.rooms
        .slice(0, 4)
        .map((r, i) => ({ room: r.room, fit: Math.round((100 * trustOf(best) * weights[i]) / total) }));
}

/**
 * Position for the admin.
 *
 * @param estimate the estimate, if any
 * @returns rounded values
 */
function positionOf(estimate: Estimate | undefined): { position?: [number, number]; uncertainty?: number } {
    return estimate
        ? {
              position: [round1(estimate.x * 10) / 10, round1(estimate.y * 10) / 10],
              uncertainty: round1(estimate.uncertainty),
          }
        : {};
}
