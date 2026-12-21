/**
 * Learned rooms and positions: recording of points, storage, check and use.
 *
 * Everything that touches ioBroker goes through LearningHost, so the logic can be tested with a simulated clock.
 */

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
    type Signals,
} from './fingerprint';
import {
    CALIBRATION_STEP_MS,
    CALIBRATION_STEPS,
    offsetBetween,
    parseCalibrations,
    summary,
    type DeviceCalibration,
} from './device-calibration';
import { pointsFor } from './extrapolate';
import type { HouseOptions } from './house-source';
import type { PlanFollow } from './plan-follow';
import { WallModel, type FeatureCache, type ReceiverPlace } from './wall-model';
import {
    clampIntoRoom,
    nearestOnPolygon,
    pointsForArea,
    roomAt,
    suggestPlaces,
    type House,
    type HouseRoom,
} from './house-plan';
import { LearnedRoom, type LearnedRoomOptions, type LearnedRoomState } from './learned-room';
import { NOT_HOME } from './room-assignment';
import { weightedVariance } from './rssi-filter';
import type { SignalReport, SignalTracker } from './signal-tracker';

export const RECORD_MS = 60_000;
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
    /** point that is recorded again */
    replaces?: string;
};

export type LearnData = {
    version: 1;
    enabled: boolean;
    rooms: LearnRoom[];
    points: StoredPoint[];
    /** where the guided way was left */
    session?: { device: string; step: LearnStep; room?: string };
    /** recorded, waiting for the decision of the user */
    pending?: StoredPoint & { replaces?: string };
    /** recording in progress; still there after a restart = interrupted */
    recording?: Place & { device: string };
    /** one-time calibration of the devices, see device-calibration.ts */
    calibrations?: { [device: string]: DeviceCalibration };
};

export type LearnError =
    'invalid' | 'noRoom' | 'roomExists' | 'tooMany' | 'busy' | 'nothingPending' | 'noDevice' | 'notEnough' | 'notReady';

export type LearningHost = {
    log: Pick<ioBroker.Logger, 'debug' | 'info' | 'warn'>;
    now(): number;
    later(callback: () => void, ms: number): void;
    save(data: LearnData): void;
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
    /** room by distance, NOT_HOME if the device is not there */
    roomByDistance(device: string): string;
    /** rooms, points or the switch changed: evaluate all devices again */
    changed(): void;
};

type Sample = SignalReport & { receiver: string };
type Recording = Place & { device: string; start: number; end: number; samples: Sample[] };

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

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const coordinate = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1000 ? Math.round(v * 100) / 100 : undefined;
const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
const round1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * Summary of a calibration per position.
 *
 * @param steps signals per position
 * @param signature mean per receiver
 * @returns difference to the mean (dB) and receivers that heard it, per position
 */
function positionsOf(
    steps: (Signals | null)[],
    signature: { [receiver: string]: number },
): { diff: number; heard: number }[] {
    return steps.map(step => {
        const diffs = Object.entries(signature).flatMap(([r, mean]) => {
            const s = step?.[r];
            return s?.heard ? [s.rssi - mean] : [];
        });
        return {
            diff: diffs.length ? round1(diffs.reduce((a, b) => a + b, 0) / diffs.length) : 0,
            heard: diffs.length,
        };
    });
}

/**
 * Signals as if the device were louder or quieter.
 *
 * @param signals the signals
 * @param db added to every value that was heard
 * @returns new signals; the same object without change
 */
function shifted(signals: Signals, db: number): Signals {
    if (!db) {
        return signals;
    }
    return Object.fromEntries(
        Object.entries(signals).map(([r, s]) => [r, s.heard ? { ...s, rssi: round1(s.rssi + db) } : s]),
    );
}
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
        }
        return {
            id: text(p.id),
            room: p.room as string,
            x,
            y,
            ...floorIn(p),
            signals,
            time: Number(p.time) || 0,
            device: text(p.device),
            quality: p.quality === 'few' || p.quality === 'moved' ? p.quality : 'good',
        };
    };
    data.points = (raw.points as unknown[]).map(point).filter(p => p !== undefined);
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
                device: text(raw.recording.device),
                ...replacesOf(raw.recording),
            };
        }
    }
    const calibrations = parseCalibrations(raw.calibrations);
    if (Object.keys(calibrations).length) {
        data.calibrations = calibrations;
    }
    return data;
}

function floorIn(v: Record<string, unknown>): { floor?: string } {
    return text(v.floor) ? { floor: text(v.floor) } : {};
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
    private model = new FingerprintModel([]);
    /** influences of the walls, valid for one plan */
    private features: FeatureCache = new Map();
    /** receivers the model without points was made for */
    private modelReceivers = 0;
    /** there is a floor without learned points: receivers that appear there change the model */
    private openFloor = false;
    private recording: Recording | undefined;
    /** models with the points of other devices converted for one device, see extrapolate.ts */
    private models = new Map<string, FingerprintModel>();
    /** factor of the uncertainty, see calibrate() */
    private uncertaintyScale = 1;
    private calibration: 'idle' | 'due' | 'running' | 'again' = 'idle';
    /** the plan was corrected before the learned points were loaded, e.g. while the adapter was not running */
    private waitingFollow: PlanFollow | undefined;
    private rooms = new Map<string, LearnedRoom>();
    private watched: { device: string; until: number } | undefined;
    /** one position of the calibration of a device in progress */
    private calibrating: { device: string; step: number; start: number; end: number; samples: Sample[] } | undefined;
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
        this.rebuild();
        this.ready = true;
        // random start, so that an open admin page notices a restart
        this.revision = Math.floor(this.host.now() / 1000);
        if (this.data.recording) {
            this.host.log.info('The recording of a point was interrupted by a restart, please repeat it');
        }
        if (this.data.points.length) {
            this.host.log.info(
                `${this.data.points.length} learned points in ${new Set(this.data.points.map(p => p.room)).size} rooms, ${this.active ? 'used for rooms and positions' : 'not used'}`,
            );
        }
        if (this.waitingFollow) {
            this.followPlan(this.waitingFollow);
            this.waitingFollow = undefined;
        }
        this.houseChanged();
    }

    /** Learned points decide on rooms and positions. */
    get active(): boolean {
        return this.model.usable && (this.data.enabled || (this.withoutPoints && !this.learned));
    }

    /** Enough was learned to do without the plan. */
    private get learned(): boolean {
        const points = this.groupedPoints;
        return points.length >= MIN_POINTS && new Set(points.map(p => p.room)).size >= MIN_ROOMS;
    }

    /** The user allowed to use the plan before anything was learned. */
    private get withoutPoints(): boolean {
        return !!this.host.house() && this.host.houseOptions().withoutPoints === true;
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
            this.active ||
            this.recording?.device === device ||
            this.calibrating?.device === device ||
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
        const recording = this.recording;
        if (
            recording?.device === device &&
            report.t >= recording.start &&
            report.t <= recording.end &&
            recording.samples.length < MAX_SAMPLES
        ) {
            recording.samples.push({ ...report, receiver });
        }
        const calibrating = this.calibrating;
        if (
            calibrating?.device === device &&
            report.t >= calibrating.start &&
            report.t <= calibrating.end &&
            calibrating.samples.length < MAX_SAMPLES
        ) {
            calibrating.samples.push({ ...report, receiver });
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
            (this.openFloor || (this.withoutPoints && !this.learned)) &&
            this.tracker.receiverIds.length !== this.modelReceivers
        ) {
            this.rebuild();
        }
        return this.active ? this.evaluate(device, byDistance) : undefined;
    }

    private evaluate(device: string, byDistance: string): LearnedRoomState {
        let room = this.rooms.get(device);
        if (!room) {
            room = new LearnedRoom(this.options);
            this.rooms.set(device, room);
        }
        const live = this.liveOf(device);
        const state = room.update(
            byDistance,
            this.modelFor(device).match(live.signals, undefined, live.offsetMax),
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
        const live = this.liveOf(device);
        const result = this.modelFor(device).match(live.signals, undefined, live.offsetMax);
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
     * The room of a receiver got another id.
     *
     * @param from old id
     * @param to new id
     */
    renameReceiver(from: string, to: string): void {
        const { rooms, points, pending, recording, session } = this.data;
        this.tracker.removeReceiver(from);
        if (!rooms.some(r => r.id === from) && !points.some(p => p.signals[from])) {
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
        for (const place of [recording, session, this.recording]) {
            if (place?.room === from) {
                place.room = to;
            }
        }
        this.store();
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
        } else if (command === 'learnRoomSave') {
            error = this.saveRoom(msg);
        } else if (command === 'learnRoomDelete') {
            error = this.deleteRoom(msg);
        } else if (command === 'learnStart') {
            error = this.start(msg);
        } else if (command === 'learnCalibrate') {
            error = this.calibrateStep(msg);
        } else if (command === 'learnCalibrateReset') {
            error = this.resetCalibration(msg);
        } else if (command === 'learnCancel') {
            this.cancel();
        } else if (command === 'learnAccept') {
            error = this.accept(msg);
        } else if (command === 'learnDiscard') {
            this.data.pending = undefined;
            this.data.recording = undefined;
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
        const offsets = this.deviceOffsets();
        return this.data.points.map(p => ({
            ...this.onFloor(p),
            room: this.canonical(p.room),
            signals: shifted(p.signals, -(offsets.get(p.device) ?? 0)),
        }));
    }

    /**
     * Model for comparing the signals of a device: where it recorded a point at the place of a point of another device,
     * the other points of that device are converted for it.
     *
     * @param device cleaned device id
     * @returns the model
     */
    private modelFor(device: string): FingerprintModel {
        let model = this.models.get(device);
        if (!model) {
            const { points, converted } = pointsFor(this.groupedPoints, device);
            model = converted ? this.createModel(points) : this.model;
            model.uncertaintyScale = this.uncertaintyScale;
            if (converted) {
                this.host.log.debug(`Learned points for ${device}: ${converted} converted from other devices`);
            }
            this.models.set(device, model);
        }
        return model;
    }

    /**
     * How much louder each calibrated device is than the first one calibrated. All points and current signals are
     * compared as if they came from that one.
     *
     * @returns dB per device; calibrated devices only
     */
    private deviceOffsets(): Map<string, number> {
        const calibrated = Object.entries(this.data.calibrations ?? {})
            .filter(([, c]) => c.signature)
            .sort(([, a], [, b]) => (a.time ?? 0) - (b.time ?? 0));
        const offsets = new Map<string, number>();
        const reference = calibrated[0]?.[1].signature;
        for (const [device, c] of calibrated) {
            const offset = reference && c.signature ? offsetBetween(c.signature, reference) : undefined;
            if (offset !== undefined) {
                offsets.set(device, offset);
            }
        }
        return offsets;
    }

    /**
     * Current signals of a device as if they came from the reference device, and the offset still allowed.
     *
     * @param device cleaned device id
     * @returns the signals and the offset allowed in the comparison (dB)
     */
    private liveOf(device: string): { signals: Signals; offsetMax: number } {
        const signals = this.tracker.signals(device);
        const offsets = this.deviceOffsets();
        const own = offsets.get(device);
        const spread = this.data.calibrations?.[device]?.spread;
        // only if every point comes from a calibrated device the difference between the devices is known
        const known = own !== undefined && spread !== undefined && this.data.points.every(p => offsets.has(p.device));
        return {
            signals: shifted(signals, -(own ?? 0)),
            offsetMax: known ? Math.min(Math.max(Math.ceil(2 * spread + 2), 3), 10) : 10,
        };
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
        return known && !known.receiver
            ? this.data.points.find(p => p.room === id && house.floors?.some(f => f.id === p.floor))?.floor
            : this.host.floorOf(id);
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

    private rebuild(): void {
        this.model = this.createModel(this.groupedPoints);
        this.model.uncertaintyScale = this.uncertaintyScale;
        this.models.clear();
        this.rooms.clear();
        if (this.ready) {
            this.calibrateLater();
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
     */
    private async calibrate(): Promise<void> {
        this.calibration = 'running';
        const points = this.groupedPoints;
        const house = this.host.house();
        const plain = house ? undefined : new FingerprintModel(points);
        const every = Math.max(Math.ceil(points.length / CHECK_POINTS), 1);
        const ratios: number[] = [];
        for (const [i, p] of points.entries()) {
            if (i % every || this.changedMeanwhile) {
                continue;
            }
            await new Promise(resolve => setImmediate(resolve));
            const result = house
                ? this.createModel(points.filter(o => o !== p)).match(p.signals)
                : plain?.match(p.signals, p.id);
            const best = result?.rooms[0];
            const estimate = best && result.estimate(best.room);
            if (estimate) {
                ratios.push(Math.hypot(estimate.x - p.x, estimate.y - p.y) / Math.max(estimate.raw, 0.1));
            }
        }
        const again = this.changedMeanwhile;
        this.calibration = 'idle';
        if (again) {
            this.calibrateLater();
            return;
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
            this.model.uncertaintyScale = scale;
            for (const model of this.models.values()) {
                model.uncertaintyScale = scale;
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
        for (const place of [...data.points, data.pending, data.recording, data.session, this.recording]) {
            if (place?.room === from) {
                place.room = to;
            }
        }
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
        this.store(false);
    }

    houseChanged(): void {
        const house = this.host.house();
        this.revision++;
        this.features = new Map();
        if (!this.ready) {
            return;
        }
        this.rebuild();
        if (!house) {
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
        if (this.host.houseOptions().onlyPoints && points.length >= MIN_POINTS) {
            return new FingerprintModel(points, [], false, floorOf);
        }
        this.modelReceivers = this.tracker.receiverIds.length;
        if (!house || !rooms.length || !(points.length || withoutPoints)) {
            return new FingerprintModel(points);
        }
        const ids = new Set(points.flatMap(p => Object.keys(p.signals)));
        if (withoutPoints) {
            this.tracker.receiverIds.forEach(id => ids.add(id));
        }
        // a floor on which nothing was learned yet: at least the rooms of its receivers, otherwise a device there would be
        // searched on the other floors
        const known = new Set(rooms.map(r => r.room.floor));
        const learned = new Set(points.map(p => p.floor ?? house.base));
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
        walls ||= points.length < MIN_POINTS;
        const plan = walls ? house : { ...house, walls: [], openings: [], obstacles: [] };
        const model = new WallModel(
            plan,
            receivers.filter(r => r.place || points.length),
            points,
            this.host.houseOptions().levels,
            walls ? this.features : new Map(),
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

    private status(msg: Record<string, unknown>): object {
        const now = this.host.now();
        const { data, recording } = this;
        const device = text(msg.device) || recording?.device || '';
        if (device) {
            this.watched = { device, until: now + WATCH_MS };
        }
        const signals = device ? this.tracker.signals(device) : {};
        return {
            rev: this.revision,
            enabled: data.enabled,
            usable: this.learned,
            needed: { points: MIN_POINTS, rooms: MIN_ROOMS, receivers: MIN_RECEIVERS },
            rooms: data.rooms.map(r => ({ ...r, enumId: this.host.enumOf(r.id), floor: this.floorOf(r.id) })),
            // the points can be many: only if they changed
            ...(msg.rev === this.revision ? {} : { points: data.points.map(p => this.onFloor(p)) }),
            session: data.session,
            pending: data.pending && this.onFloor(data.pending),
            interrupted: recording || !data.recording ? undefined : this.onFloor(data.recording),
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
                };
            }),
            live: device && msg.live === true ? this.live(device) : undefined,
            calibration: this.calibrationStatus(now),
            planRooms: this.planRooms(),
        };
    }

    private live(device: string): object {
        const byDistance = this.host.roomByDistance(device);
        const state = this.evaluate(device, byDistance);
        const live = this.liveOf(device);
        const result = this.modelFor(device).match(live.signals, undefined, live.offsetMax);
        return {
            byDistance,
            room: state.learned ? state.room : byDistance,
            learned: state.learned,
            trust: state.trust,
            ...positionOf(state.estimate),
            rooms: result && shares(result),
            points: state.estimate?.points.slice(0, 4).map(p => p.point.id),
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
        const id = text(msg.id);
        const known = this.data.rooms.find(r => r.id === id);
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
        const planRoom = this.host.house()?.rooms.find(r => r.id === msg.planRoom);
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

    private deleteRoom(msg: Record<string, unknown>): LearnError | undefined {
        const room = this.data.rooms.find(r => r.id === msg.id);
        if (!room) {
            return 'noRoom';
        }
        if (this.recording?.room === room.id) {
            return 'busy';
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
        if (data.session?.room && gone.has(data.session.room)) {
            data.session.room = undefined;
        }
        this.store();
        this.host.changed();
        for (const room of rooms) {
            this.host.removeRoom(room);
        }
    }

    private reset(): void {
        this.recording = undefined;
        this.data.recording = undefined;
        this.data.pending = undefined;
        this.data.session = undefined;
        this.data.enabled = false;
        this.host.log.info(`All learned points deleted (${this.data.points.length})`);
        this.dropRooms([...this.data.rooms]);
    }

    private deletePoint(msg: Record<string, unknown>): LearnError | undefined {
        const before = this.data.points.length;
        this.data.points = this.data.points.filter(p => p.id !== msg.id);
        if (before === this.data.points.length) {
            return 'invalid';
        }
        this.store();
        this.host.changed();
        return undefined;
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
        this.data.points = this.data.points.map(p => (p === point ? { ...p, ...place } : p));
        this.host.log.debug(`Learned point ${point.id} moved to ${place.room} [${place.x},${place.y}]`);
        this.store();
        this.host.changed();
        return undefined;
    }

    private enable(enabled: boolean): LearnError | undefined {
        if (enabled && !this.learned) {
            return 'notEnough';
        }
        if (enabled !== this.data.enabled) {
            this.data.enabled = enabled;
            this.host.log.info(`Learned points are ${enabled ? 'used' : 'no longer used'} for rooms and positions`);
            this.store();
            this.host.changed();
        }
        return undefined;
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
        if (this.recording || this.calibrating) {
            return 'busy';
        }
        const device = text(msg.device);
        if (!device) {
            return 'noDevice';
        }
        const old = msg.replaces === undefined ? undefined : this.data.points.find(p => p.id === msg.replaces);
        if (msg.replaces !== undefined && !old) {
            return 'invalid';
        }
        // a point that is recorded again stays where it is unless another place is given
        const chosen = old && msg.x === undefined ? old : this.placeOf(old ? { ...msg, room: old.room } : msg);
        if (typeof chosen === 'string') {
            return chosen;
        }
        const { room, x, y, floor } = chosen;
        if (!old && this.data.points.length >= MAX_POINTS) {
            return 'tooMany';
        }
        const start = this.host.now();
        const place: Place = { room, x, y, ...(floor ? { floor } : {}), ...(old ? { replaces: old.id } : {}) };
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

    private calibrationStatus(now: number): object {
        const offsets = this.deviceOffsets();
        const { calibrating } = this;
        const reference = [...offsets.entries()].find(([, o]) => o === 0)?.[0];
        return {
            steps: CALIBRATION_STEPS,
            running: calibrating && {
                device: calibrating.device,
                step: calibrating.step,
                remaining: Math.max(Math.ceil((calibrating.end - now) / 1000), 0),
                total: CALIBRATION_STEP_MS / 1000,
            },
            reference,
            devices: Object.fromEntries(
                Object.entries(this.data.calibrations ?? {}).map(([device, c]) => [
                    device,
                    {
                        done: c.steps.flatMap((s, i) => (s ? [i] : [])),
                        offset: offsets.get(device),
                        spread: c.spread,
                        failed: c.steps.every(s => s) && !c.signature,
                        time: c.time,
                        receivers: c.signature ? Object.keys(c.signature).length : undefined,
                        // per position: how much louder than the mean of all positions, and how many receivers heard it
                        positions: c.signature && positionsOf(c.steps, c.signature),
                    },
                ]),
            ),
        };
    }

    /**
     * Record one position of the calibration of a device.
     *
     * @param msg device and step (0 to 7)
     * @returns an error
     */
    private calibrateStep(msg: Record<string, unknown>): LearnError | undefined {
        if (this.recording || this.calibrating) {
            return 'busy';
        }
        const device = text(msg.device);
        const step = Number(msg.step);
        if (!device) {
            return 'noDevice';
        }
        if (!Number.isInteger(step) || step < 0 || step >= CALIBRATION_STEPS) {
            return 'invalid';
        }
        const start = this.host.now();
        const calibrating = { device, step, start, end: start + CALIBRATION_STEP_MS, samples: [] };
        this.calibrating = calibrating;
        this.revision++;
        this.host.log.debug(`Calibrating ${device}: position ${step + 1} of ${CALIBRATION_STEPS} started`);
        this.host.later(() => this.finishCalibrationStep(calibrating), CALIBRATION_STEP_MS + 1500);
        return undefined;
    }

    private finishCalibrationStep(calibrating: NonNullable<Learning['calibrating']>): void {
        if (this.calibrating !== calibrating) {
            return;
        }
        this.calibrating = undefined;
        const { device, step, start, end, samples } = calibrating;
        const working = this.tracker.receiverIds.filter(r => this.tracker.onlineSince(r, start));
        const { signals } = summarize(samples, start, end, working);
        const calibrations = (this.data.calibrations ??= {});
        const before = calibrations[device]?.steps ?? Array.from({ length: CALIBRATION_STEPS }, () => null);
        const steps = before.map((s, i) => (i === step ? signals : s));
        calibrations[device] = { steps, time: end, ...summary(steps) };
        const done = calibrations[device];
        if (steps.every(s => s)) {
            const offset = this.deviceOffsets().get(device);
            this.host.log.info(
                done.signature
                    ? `Device ${device} calibrated: ${offset === undefined ? 'no common receivers with the reference device' : `${offset > 0 ? '+' : ''}${offset} dB compared with the reference device`}, spread ${done.spread} dB over the positions`
                    : `Device ${device} could not be calibrated: heard by fewer than 3 receivers in most positions`,
            );
        }
        // the points of this device are compared differently now
        this.store();
        this.host.changed();
    }

    private resetCalibration(msg: Record<string, unknown>): LearnError | undefined {
        const device = text(msg.device);
        if (!device || !this.data.calibrations?.[device]) {
            return 'invalid';
        }
        if (this.calibrating?.device === device) {
            this.calibrating = undefined;
        }
        delete this.data.calibrations[device];
        this.store();
        this.host.changed();
        return undefined;
    }

    private cancel(): void {
        this.calibrating = undefined;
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
        const { room, x, y, floor, device, start, end, samples, replaces } = recording;
        const working = this.tracker.receiverIds.filter(r => this.tracker.onlineSince(r, start));
        const { signals, quality } = summarize(samples, start, end, working);
        this.data.pending = {
            id: replaces ?? `p${start.toString(36)}`,
            room,
            x,
            y,
            ...(floor ? { floor } : {}),
            signals,
            quality,
            time: end,
            device,
            ...(replaces ? { replaces } : {}),
        };
        this.store(false);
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
        const plain = house ? undefined : new FingerprintModel(points);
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
                    const others = points.filter(o => o !== p);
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
