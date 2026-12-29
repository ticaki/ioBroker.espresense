/**
 * Who is at home, with one or several entrances. A device leaves when it is not received any more after it was in a room
 * with a door to the outside, and arrives when it is received after a door was opened. A device that only falls silent
 * inside stays at home. With a door sensor, a device that was received regularly until the door was opened and falls silent
 * within a minute after it was closed left as well, in whatever room it was seen last.
 *
 * Works with single measurements: somebody who leaves may be in the hallway for a moment only. Replaces presence.ts as
 * soon as entrances are configured. Pure logic without adapter dependencies.
 */

import { distanceM, homeByDistance, positionOf, radiusOf, type Coordinates, type Gps } from './home-gps';

/** One way out of the flat */
export type Entrance = {
    name: string;
    /** receivers, learned rooms or rooms of ioBroker from which it leads outside */
    rooms: string[];
    /** states of its door, open = true or > 0 */
    sensors: string[];
    /** open = false or 0 */
    invert?: boolean;
};

/** take: the state decides alone; require: a change needs the state to say the same; off: ignored */
export type Weight = 'take' | 'require' | 'off';

/**
 * A state that says whether the user of a device is at home: true = at home. With gps it is a position or its latitude,
 * and near home = at home.
 */
export type HomeState = { device: string; state: string; away: Weight; present: Weight; gps?: Gps };

/** What a single measurement says; unclear: too few receivers */
export type Place = { room: string } | 'outside' | 'unclear';

/** The device was in a room with a door to the outside: silence means that it left. */
export type Marker = {
    at: number;
    /** keys of the rooms of its entrance: being there does not pause it, but ends it later */
    rooms: string[];
    /** most of the last measurements are inside since then: silence does not mean anything */
    inside?: number;
};

/** What the adapter found out itself, without the states of the user */
export type StoredHome = {
    home: boolean;
    at: number;
    marker?: Marker;
    shown?: Shown;
    /** a button was pressed: a state that decides alone is ignored until it is no longer value */
    pressed?: { at: number; value?: boolean };
    /** set away by button while it was received: it cannot arrive before it was silent once */
    untilGone?: true;
};
/** The room of a device in ioBroker: the learned room or receiver, and the nearest receiver */
export type Shown = { room: string; node: string };
/** What a position said last, and since when: its coordinates change all the time */
type Located = { home: boolean; at: number };
export type HomeData = {
    version: 1;
    devices: { [device: string]: StoredHome };
    positions?: { [key: string]: Located };
};

export type HomeEvent = 'arrived' | 'left';

export type HomeHost = {
    log: { debug(text: string): void; info(text: string): void; warn(text: string): void };
    now(): number;
    later(run: () => void, ms: number): void;
    /** the last single measurement */
    place(device: string): Place;
    /** what identifies a room, for entries of the configuration as well as for measured rooms */
    key(room: string): string;
    /** what ioBroker says about the device since the last run */
    before(device: string): { home?: boolean; shown?: Shown };
    /** the device may be home or away now: call update() */
    changed(device: string): void;
    save(data: HomeData): void;
    /** the room of a device follows its signals this much later at most */
    roomDelayMs(): number;
    /** without a report for this long the signal is gone */
    staleMs(): number;
    /** where home is, by the settings of ioBroker */
    readonly position?: Coordinates;
};

/** A door is still open for the way through the hallway this long after it was closed */
export const DOOR_MS = 60_000;
/** Opening a door also counts for the last measurement if it is not older */
export const BEFORE_DOOR_MS = 10_000;
/** Received regularly: at least one report in each of so many sections */
const SECTION_MS = 10_000;
const SECTIONS = 3;
/** The majority of so many measurements tells whether the device is inside */
const WINDOW = 5;
const MAJORITY = 3;
/** Inside for this long: it did not leave. Twice as long in a room of the entrance, since its door was closed */
export const INSIDE_MS = 30_000;
/** After a start: a device that was at home left if it is not received for this long and a door was opened meanwhile */
export const RESTART_MS = 5 * 60_000;
/** Measurements while they can change something, and otherwise */
export const MEASURE_MS = 1000;
export const IDLE_MS = 5000;
/** The marker alone is stored at most this often; coming and going at once */
export const SAVE_MS = 60_000;
/** The coordinates of a position are written one after the other */
export const POSITION_MS = 2000;

const texts = (v: unknown): string[] =>
    Array.isArray(v) ? [...new Set(v.map(t => (typeof t === 'string' ? t.trim() : '')).filter(Boolean))] : [];

/**
 * @param raw native.entrances
 * @returns the usable ones: those with a room
 */
export function parseEntrances(raw: unknown): Entrance[] {
    return (Array.isArray(raw) ? raw : []).flatMap((e): Entrance[] => {
        const { name, rooms, sensors, invert } = (e ?? {}) as { [key in keyof Entrance]?: unknown };
        const usable = texts(rooms);
        return usable.length
            ? [
                  {
                      name: (typeof name === 'string' && name.trim()) || usable[0],
                      rooms: usable,
                      sensors: texts(sensors),
                      ...(invert === true ? { invert } : {}),
                  },
              ]
            : [];
    });
}

/**
 * @param raw native.insideSeconds
 * @returns the time inside after which a device did not leave (ms)
 */
export function insideMs(raw: unknown): number {
    const seconds = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
    return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 10), 600) * 1000 : INSIDE_MS;
}

/**
 * @param raw native.homeStates
 * @param clean id of a device below devices.
 * @returns the usable ones, one per device
 */
export function parseHomeStates(raw: unknown, clean: (id: string) => string = id => id): HomeState[] {
    const weight = (v: unknown, missing: Weight): Weight =>
        v === 'take' || v === 'require' || v === 'off' ? v : missing;
    const states = new Map<string, HomeState>();
    for (const e of Array.isArray(raw) ? raw : []) {
        const { device, state, away, present, gps } = (e ?? {}) as { [key in keyof HomeState]?: unknown };
        if (typeof device === 'string' && device.trim() && typeof state === 'string' && state.trim()) {
            const { longitude, accuracy, radius } = (gps ?? {}) as { [key in keyof Gps]?: unknown };
            const [east] = texts([longitude]);
            const [uncertain] = texts([accuracy]);
            const id = clean(device.trim());
            const own: HomeState = {
                device: id,
                state: state.trim(),
                away: weight(away, 'take'),
                present: weight(present, 'off'),
                ...(gps
                    ? {
                          gps: {
                              ...(east ? { longitude: east } : {}),
                              ...(uncertain ? { accuracy: uncertain } : {}),
                              radius: radiusOf(radius),
                          },
                      }
                    : {}),
            };
            states.set(id, states.get(id) ?? own);
        }
    }
    return [...states.values()];
}

/**
 * @param raw parsed file
 * @returns the data, undefined if it is unusable
 */
export function parseHomeData(raw: unknown): HomeData | undefined {
    const { version, devices, positions } = (raw ?? {}) as { [key in keyof HomeData]?: unknown };
    if (version !== 1 || typeof devices !== 'object' || !devices) {
        return undefined;
    }
    const located = Object.entries((positions ?? {}) as { [key: string]: Partial<Located> | null }).flatMap(
        ([key, p]): [string, Located][] =>
            typeof p?.home === 'boolean' && typeof p.at === 'number' ? [[key, { home: p.home, at: p.at }]] : [],
    );
    return {
        version,
        ...(located.length ? { positions: Object.fromEntries(located) } : {}),
        devices: Object.fromEntries(
            Object.entries(devices as { [id: string]: Partial<StoredHome> | null }).flatMap(([id, d]) => {
                if (typeof d?.home !== 'boolean' || typeof d.at !== 'number') {
                    return [];
                }
                const { at, rooms, inside } = d.marker ?? {};
                const marker = typeof at === 'number' && { at, rooms: texts(rooms) };
                const { room, node } = d.shown ?? {};
                const { at: pressedAt, value } = d.pressed ?? {};
                const pressed = typeof pressedAt === 'number' && {
                    at: pressedAt,
                    ...(typeof value === 'boolean' ? { value } : {}),
                };
                return [
                    [
                        id,
                        {
                            home: d.home,
                            at: d.at,
                            ...(marker
                                ? { marker: { ...marker, ...(typeof inside === 'number' ? { inside } : {}) } }
                                : {}),
                            ...(typeof room === 'string' && typeof node === 'string' ? { shown: { room, node } } : {}),
                            ...(pressed ? { pressed } : {}),
                            ...(d.untilGone === true ? { untilGone: true as const } : {}),
                        },
                    ],
                ];
            }),
        ),
    };
}

/**
 * @param value value of a state
 * @returns true for true, numbers above 0 and texts that mean the same
 */
export function isOn(value: unknown): boolean {
    return typeof value === 'string'
        ? ['open', 'true', 'on'].includes(value.trim().toLowerCase()) || Number(value) > 0
        : value === true || (typeof value === 'number' && value > 0);
}

type Written = { val: unknown; ack: boolean };

/**
 * A state that works as button was written.
 *
 * @param id id of the state without namespace
 * @param state what was written
 * @returns undefined if it is none of the buttons; home is undefined if it was not pressed: confirmed, or not true
 */
export function homeButton(id: string, state: Written): { device: string; home?: boolean } | undefined {
    const [, device, button] = /^devices\.([^.]+)\.(setHome|setAway)$/.exec(id) ?? [];
    return button ? { device, ...(state.val === true && !state.ack ? { home: button === 'setHome' } : {}) } : undefined;
}

export type HomeStatus = {
    entrances: {
        name: string;
        /** it has a sensor that works */
        sensor: boolean;
        open: boolean;
        /** sensors without a state */
        missing: string[];
    }[];
    devices: {
        device: string;
        home: boolean;
        reason: string;
        /** what the adapter found out itself, without the state of the user */
        own: boolean;
        /** time of the last change of own */
        since: number;
        marker: 'none' | 'running' | 'paused';
        /** seconds since the marker was set */
        markerAge?: number;
        /** seconds until it is deleted if nothing changes; missing: not as long as a door is open or without sensor */
        markerLeft?: number;
        /** this change waits for the state of the user */
        waiting?: HomeEvent;
        /** a button was pressed: the state of the user is ignored until it changes */
        overridden?: true;
        /** set away by button: it cannot arrive before it was silent once */
        untilGone?: true;
        /** it was here until a door was opened: if it is silent from now on, or is already, it went out there */
        atDoor?: true;
        /** seconds since the last report; missing: none since the start */
        heard?: number;
        /** the last single measurement */
        place?: 'room' | 'outside' | 'unclear';
        /** the last room measured, and how many seconds ago */
        room?: string;
        roomAge?: number;
        state?: { id: string; value: boolean | null };
    }[];
};

/** What one measurement says about the marker; anything else is a room of an entrance, or unclear */
type Side = 'inside' | 'outside' | undefined;

/** Times of the last change to true and to false */
type Sensor = { on: boolean; onAt: number; offAt: number };

type Device = StoredHome & {
    /** why it is home or away */
    reason: string;
    /** the last measurements since the marker was set */
    window: Side[];
    /** most of the last measurements were outside until then */
    outsideAt?: number;
    /** the marker was deleted in a room of its entrance: the door that was closed before does not set it again */
    clearedAt?: number;
    /** last report; undefined: none since the start */
    heard?: number;
    /** times without a report that were longer than a section, of the last minutes only */
    breaks?: { from: number; to: number }[];
    /** the last door that was closed after the device was received regularly until it was opened (since) */
    door?: { name: string; since: number; closed: number };
    measured: number;
    last?: { place: Place; at: number };
    room?: { room: string; at: number };
    /** the next measurement, replaced if it has to come earlier */
    timer?: object;
    /** what was written to ioBroker */
    reported?: boolean;
    /** at home without signals: it keeps its room */
    silent?: boolean;
    /** just received at home, its room follows */
    roomFollows?: boolean;
    /** a change waits for the state of the user */
    waiting?: HomeEvent;
};

/**
 * @param s a state of the user
 * @returns what identifies its value: several devices may use the same position with another radius
 */
const keyOf = (s: HomeState): string => (s.gps ? `${s.state} ${s.device}` : s.state);

const idsOf = (s: HomeState): string[] => [
    s.state,
    ...[s.gps?.longitude, s.gps?.accuracy].filter(id => id !== undefined),
];

/** All devices of the user. */
export class HomePresence {
    private readonly devices = new Map<string, Device>();
    /** missing: there is no such state */
    private readonly sensors = new Map<string, Sensor>();
    /** by keyOf */
    private readonly states = new Map<string, boolean>();
    /** parts of positions */
    private readonly parts = new Map<string, unknown>();
    /** positions that are written right now */
    private readonly moving = new Set<string>();
    private readonly located = new Map<string, Located>();
    private readonly warned = new Set<string>();
    private readonly started: number;
    /** a door was opened or closed while the adapter was not running */
    private doorMeanwhile = false;
    private saved = '';
    private savedAt = -Infinity;
    private saveDue = false;

    /**
     * @param host the adapter
     * @param entrances at least one
     * @param homeStates states of the user
     * @param insideMs inside for this long: the device did not leave
     */
    constructor(
        private readonly host: HomeHost,
        private readonly entrances: Entrance[],
        private readonly homeStates: HomeState[] = [],
        private readonly insideMs: number = INSIDE_MS,
    ) {
        this.started = host.now();
    }

    /** All states of others that are needed */
    get stateIds(): string[] {
        return [...new Set([...this.entrances.flatMap(e => e.sensors), ...this.homeStates.flatMap(idsOf)])];
    }

    /** Devices that are at home for ioBroker or for the adapter itself */
    get present(): string[] {
        return [...this.devices].filter(([id, d]) => d.home || this.effective(id, d).home).map(([id]) => id);
    }

    /**
     * Go on where the adapter was stopped.
     *
     * @param data what was stored
     * @param values the states of others now with the time of their last change, undefined if there is none
     * @param stoppedAt until then the adapter was running
     */
    load(
        data: HomeData | undefined,
        values: { [id: string]: { val: unknown; lc: number } | undefined },
        stoppedAt: number,
    ): void {
        for (const [id, stored] of Object.entries(data?.devices ?? {})) {
            // it was paused by a majority inside
            const window = stored.marker?.inside === undefined ? [] : new Array<Side>(MAJORITY).fill('inside');
            const shown = stored.home ? (stored.shown ?? this.host.before(id).shown) : undefined;
            this.devices.set(id, { ...stored, shown, reason: 'as before the start', window, measured: 0 });
        }
        this.saved = data ? JSON.stringify(this.data) : '';
        const positions = this.homeStates.filter(s => s.gps);
        for (const s of positions) {
            const key = keyOf(s);
            const before = data?.positions?.[key];
            if (before) {
                this.states.set(key, before.home);
                this.located.set(key, before);
            }
            idsOf(s).forEach(id => this.parts.set(id, values[id]?.val));
            const home = this.atHome(s);
            if (home !== undefined) {
                const at = Math.max(values[s.state]?.lc ?? 0, values[s.gps?.longitude ?? '']?.lc ?? 0);
                values = { ...values, [key]: { val: home, lc: before?.home === home ? before.at : at } };
            } else if (before && this.states.has(key)) {
                // not clear: what was known before stays
                values = { ...values, [key]: { val: before.home, lc: before.at } };
            }
        }
        const single = [...this.entrances.flatMap(e => e.sensors), ...this.homeStates.map(keyOf)];
        for (const id of new Set(single)) {
            const value = values[id];
            if (!value && positions.some(s => keyOf(s) === id)) {
                // not clear yet, or there was a warning already
                continue;
            }
            if (!value || value.val === null || value.val === undefined) {
                this.missing(id);
                continue;
            }
            const on = isOn(value.val);
            if (this.entrances.some(e => e.sensors.includes(id))) {
                // it was the other way round until then: that is all that is known about the change before
                this.sensors.set(id, { on, onAt: value.lc, offAt: value.lc });
                this.doorMeanwhile ||= value.lc > stoppedAt && value.lc <= this.started;
            }
            this.states.set(id, on);
            if (positions.some(s => keyOf(s) === id)) {
                this.located.set(id, { home: on, at: value.lc });
            }
            for (const { device } of this.homeStates.filter(s => keyOf(s) === id)) {
                const d = this.devices.get(device);
                if (d?.pressed && value.lc > d.pressed.at) {
                    d.pressed = undefined;
                }
                this.follow(device, on, value.lc);
            }
        }
    }

    /**
     * A state of others changed.
     *
     * @param id its id
     * @param val new value, undefined if it was deleted
     * @returns true if it is one that is needed here
     */
    state(id: string, val: unknown): boolean {
        if (!this.stateIds.includes(id)) {
            return false;
        }
        for (const s of this.homeStates.filter(s => s.gps && idsOf(s).includes(id))) {
            this.parts.set(id, val);
            const key = keyOf(s);
            if (!this.moving.has(key)) {
                this.moving.add(key);
                this.host.later(() => {
                    this.moving.delete(key);
                    const home = this.atHome(s);
                    if (home !== undefined) {
                        this.changed(key, home);
                    }
                }, POSITION_MS);
            }
        }
        if (this.entrances.some(e => e.sensors.includes(id)) || this.homeStates.some(s => keyOf(s) === id)) {
            this.changed(id, val);
        }
        return true;
    }

    /**
     * Is a position at home?
     *
     * @param s a state of the user with a position
     * @returns undefined if it is not clear or there is no position
     */
    private atHome(s: HomeState): boolean | undefined {
        const { gps } = s;
        const home = this.host.position;
        const here = gps && positionOf(gps, this.parts.get(s.state), this.parts.get(gps.longitude ?? ''));
        if (!home || !here) {
            this.missing(keyOf(s));
            return undefined;
        }
        return homeByDistance(distanceM(home, here), gps.radius, this.parts.get(gps.accuracy ?? ''));
    }

    /**
     * What a door sensor or a state of the user says.
     *
     * @param id its id, or the key of a position
     * @param val new value
     */
    private changed(id: string, val: unknown): void {
        if (val === null || val === undefined) {
            this.missing(id);
            return;
        }
        const now = this.host.now();
        const on = isOn(val);
        const before = this.states.get(id);
        this.states.set(id, on);
        this.warned.delete(id);
        if (before === on) {
            return;
        }
        if (this.homeStates.some(s => s.gps && keyOf(s) === id)) {
            this.located.set(id, { home: on, at: now });
            this.store(true);
        }
        const doors = this.entrances.filter(e => e.sensors.includes(id));
        const wereOpen = doors.filter(e => this.isOpen(e));
        if (doors.length) {
            const { onAt, offAt } = this.sensors.get(id) ?? { onAt: 0, offAt: 0 };
            this.sensors.set(id, { on, onAt: on ? now : onAt, offAt: on ? offAt : now });
            if (doors.some(e => this.isOpen(e))) {
                this.opened(now);
            } else if (before === undefined) {
                // the first value of a closed door: it was not closed just now
                this.sensors.set(id, { on, onAt, offAt });
            }
            wereOpen.filter(e => !this.isOpen(e)).forEach(e => this.closed(e, now));
        }
        for (const { device } of this.homeStates.filter(s => keyOf(s) === id)) {
            const pressed = this.devices.get(device);
            if (pressed?.pressed && pressed.pressed.value !== on) {
                pressed.pressed = undefined;
                this.store(true);
            }
            this.follow(device, on, now);
            const d = this.devices.get(device);
            if (d?.heard !== undefined && now - d.heard <= BEFORE_DOOR_MS) {
                // a change may have waited for it
                this.measure(device, d);
            }
            if (d) {
                this.host.changed(device);
            }
        }
    }

    private missing(id: string): void {
        this.sensors.delete(id);
        this.states.delete(id);
        if (!this.warned.has(id)) {
            this.warned.add(id);
            const state = this.homeStates.find(s => keyOf(s) === id);
            this.host.log.warn(
                state?.gps
                    ? this.host.position
                        ? `The position ${[state.state, state.gps.longitude].filter(Boolean).join(', ')} does not exist or has no value, it is ignored for the presence`
                        : `The position ${state.state} is ignored for the presence: ioBroker does not know where home is, enter latitude and longitude in its system settings`
                    : state
                      ? `The state ${id} does not exist or has no value, it is ignored for the presence`
                      : `The door sensor ${id} does not exist or has no value. Without any other sensor its entrance is treated like one without sensor`,
            );
        }
    }

    // ---------------------------------------------------------------- doors

    private hasSensor(e: Entrance): boolean {
        return e.sensors.some(s => this.sensors.has(s));
    }

    private isOpen(e: Entrance): boolean {
        return e.sensors.some(s => this.sensors.has(s) && this.sensors.get(s)?.on !== (e.invert === true));
    }

    /**
     * @param e entrance
     * @returns when one of its doors was opened last, -Infinity if that is not known
     */
    private openedAt(e: Entrance): number {
        return Math.max(
            ...e.sensors.map(s => (e.invert ? this.sensors.get(s)?.offAt : this.sensors.get(s)?.onAt) ?? -Infinity),
        );
    }

    /**
     * Somebody may go out here now.
     *
     * @param e entrance
     * @param now current time
     * @returns true if the door is open or was a moment ago, and always without a sensor
     */
    private passable(e: Entrance, now: number): boolean {
        return !this.hasSensor(e) || this.isOpen(e) || now - this.closedAt(e) <= DOOR_MS;
    }

    /**
     * @param e entrance
     * @returns when the last of its doors was closed, -Infinity if that is not known
     */
    private closedAt(e: Entrance): number {
        return Math.max(
            ...e.sensors.map(s => (e.invert ? this.sensors.get(s)?.onAt : this.sensors.get(s)?.offAt) ?? -Infinity),
        );
    }

    private leadsFrom(e: Entrance, room: string): boolean {
        const key = this.host.key(room);
        return e.rooms.some(r => this.host.key(r) === key);
    }

    private keysOf(entrances: Entrance[]): string[] {
        return [...new Set(entrances.flatMap(e => e.rooms.map(r => this.host.key(r))))];
    }

    private opened(now: number): void {
        for (const [id, d] of this.devices) {
            if (d.heard === undefined || now - d.heard > BEFORE_DOOR_MS) {
                continue;
            }
            const { last } = d;
            // first what was measured before
            if (d.home && last && now - last.at <= BEFORE_DOOR_MS) {
                this.mark(id, d, last.place, now);
            }
            if (d.heard > d.measured) {
                this.measure(id, d);
            } else {
                // from now on every second
                d.timer = undefined;
            }
        }
    }

    /**
     * A door was closed: whoever was received regularly until it was opened may have gone out there. A door that was open
     * for long says nothing about a device that was silent long before it was closed.
     *
     * @param e entrance, all its doors are closed now
     * @param now current time
     */
    private closed(e: Entrance, now: number): void {
        const since = Math.max(this.openedAt(e), now - DOOR_MS);
        for (const d of this.devices.values()) {
            // others keep the door before: somebody else may go out just after them
            if (d.home && since > d.at && this.regular(d, since)) {
                d.door = { name: e.name, since, closed: now };
            }
        }
    }

    /**
     * @param d the device
     * @param until time
     * @returns true if there was a report in each of the sections before
     */
    private regular(d: Device, until: number): boolean {
        const breaks = [...(d.breaks ?? []), { from: d.heard ?? -Infinity, to: Infinity }];
        return Array.from({ length: SECTIONS }, (_, i) => until - (i + 1) * SECTION_MS).every(
            start => !breaks.some(b => b.from < start && b.to >= start + SECTION_MS),
        );
    }

    /**
     * @param d the device
     * @returns the door through which it went if it is silent from now on, or is already
     */
    private doorOf(d: Device): Device['door'] {
        const { door, heard = Infinity } = d;
        return door && door.since > d.at && heard <= door.closed + DOOR_MS ? door : undefined;
    }

    // ---------------------------------------------------------------- measurements

    /**
     * The device was received.
     *
     * @param device cleaned device id
     */
    heard(device: string): void {
        const now = this.host.now();
        let d = this.devices.get(device);
        if (!d) {
            // nothing is known about it: it is here
            const { home } = this.decided(device);
            d = { home, at: now, reason: 'received for the first time', window: [], measured: 0, roomFollows: true };
            this.devices.set(device, d);
            this.store(true);
            this.host.changed(device);
        }
        this.noteGone(d, now);
        const { heard = -Infinity } = d;
        if (now - heard > SECTION_MS) {
            const old = now - DOOR_MS - SECTIONS * SECTION_MS;
            d.breaks = [...(d.breaks ?? []).filter(b => b.to > old), { from: heard, to: now }];
        }
        d.heard = now;
        if (d.timer) {
            return;
        }
        const wait = d.measured + (this.matters(d, now) ? MEASURE_MS : IDLE_MS) - now;
        if (wait <= 0) {
            this.measure(device, d);
            return;
        }
        const timer = (d.timer = {});
        this.host.later(() => {
            if (d.timer === timer) {
                this.measure(device, d);
            }
        }, wait);
    }

    /**
     * Could a measurement change anything now? A comparison takes some time, so it is done less often otherwise.
     *
     * @param d the device
     * @param now current time
     * @returns true if it could
     */
    private matters(d: Device, now: number): boolean {
        return d.home
            ? !!d.marker || this.entrances.some(e => this.passable(e, now))
            : !d.untilGone && (this.entrances.some(e => !this.hasSensor(e)) || this.openSince(d.at).length > 0);
    }

    /**
     * @param at time
     * @returns entrances with a door that is open or was opened since then
     */
    private openSince(at: number): Entrance[] {
        return this.entrances.filter(e => this.hasSensor(e) && (this.isOpen(e) || this.openedAt(e) > at));
    }

    private measure(device: string, d: Device): void {
        const now = this.host.now();
        const place = this.host.place(device);
        d.timer = undefined;
        d.measured = now;
        d.last = { place, at: now };
        if (typeof place === 'object') {
            d.room = { room: place.room, at: now };
        }
        if (!d.home) {
            this.arrive(device, d, place, now);
            return;
        }
        this.count(device, d, place, now);
        this.mark(device, d, place, now);
    }

    private arrive(device: string, d: Device, place: Place, now: number): void {
        if (place === 'outside' || d.untilGone) {
            return;
        }
        const doors = this.openSince(d.at);
        const without = this.entrances.filter(
            e => !this.hasSensor(e) && typeof place === 'object' && this.leadsFrom(e, place.room),
        );
        if (!doors.length && !without.length) {
            return;
        }
        if (this.waits(device, d, 'arrived')) {
            return;
        }
        // through the door that was opened last
        const last = Math.max(...doors.map(e => this.openedAt(e)));
        const through = doors.length ? doors.filter(e => this.openedAt(e) === last) : without;
        const room = typeof place === 'object' ? ` in ${place.room}` : '';
        d.home = true;
        d.at = now;
        d.reason = doors.length
            ? `received${room}, the door ${through[0].name} was opened ${Math.round((now - last) / 1000)} s ago`
            : `received${room} at the entrance ${through[0].name}`;
        d.roomFollows = true;
        this.setMarker(d, this.keysOf(through), now);
        this.store(true);
        this.host.changed(device);
    }

    /**
     * A room from which nobody can leave now: no entrance leads outside there, or its door is closed for a while. The
     * rooms of the entrance of the marker never count, the device may still be in front of the door.
     *
     * @param marker the marker
     * @param place measurement
     * @param now current time
     * @returns true if the device is inside
     */
    private isInside(marker: Marker, place: Place, now: number): boolean {
        return (
            typeof place === 'object' &&
            !marker.rooms.includes(this.host.key(place.room)) &&
            !this.entrances.some(e => this.leadsFrom(e, place.room) && this.passable(e, now))
        );
    }

    /**
     * Is the device back inside? The majority counts, not every single measurement.
     *
     * @param device its id
     * @param d the device
     * @param place measurement
     * @param now current time
     */
    private count(device: string, d: Device, place: Place, now: number): void {
        const { marker } = d;
        if (!marker) {
            return;
        }
        const side: Side = this.isInside(marker, place, now) ? 'inside' : place === 'outside' ? place : undefined;
        d.window = [...d.window, side].slice(-WINDOW);
        const most = (s: Side): boolean => d.window.filter(w => w === s).length >= MAJORITY;
        const inside = most('inside');
        if (most('outside')) {
            d.outsideAt = now;
        }
        if (now >= this.staysAt(d, marker)) {
            d.marker = undefined;
            d.clearedAt = now;
            this.debug(
                device,
                `still here ${(2 * this.insideMs) / 1000} s after the door was closed, it did not leave`,
            );
        } else if (!inside && marker.inside !== undefined) {
            marker.inside = undefined;
            this.debug(device, 'not inside any more, it may leave');
        } else if (inside && marker.inside === undefined) {
            marker.inside = now;
            this.debug(device, 'inside again, silence means nothing for now');
        } else if (inside && now - (marker.inside ?? now) >= this.insideMs) {
            d.marker = undefined;
            this.debug(device, `inside for ${this.insideMs / 1000} s, it did not leave`);
        } else {
            return;
        }
        this.store();
    }

    /**
     * Whoever is still received this long after the door was closed did not go out, also in the room of the entrance. The
     * time starts again if the door was opened meanwhile, or the device was clearly outside.
     *
     * @param d the device
     * @param marker its marker
     * @returns when the marker ends in the room of the entrance, Infinity while a door is open or without sensor
     */
    private staysAt(d: Device, marker: Marker): number {
        const entrances = this.entrances.filter(e => marker.rooms.some(r => this.leadsFrom(e, r)));
        return entrances.length && entrances.every(e => this.hasSensor(e) && !this.isOpen(e))
            ? // nobody knows what was measured before the start
              Math.max(marker.at, d.outsideAt ?? 0, this.started, ...entrances.map(e => this.closedAt(e))) +
                  2 * this.insideMs
            : Infinity;
    }

    /**
     * A single measurement in a room with a door to the outside is enough. A marker that exists stays as it is, unless a
     * door was opened after it.
     *
     * @param device its id
     * @param d the device
     * @param place measurement
     * @param now current time
     */
    private mark(device: string, d: Device, place: Place, now: number): void {
        if (typeof place !== 'object') {
            return;
        }
        const { marker, clearedAt = -Infinity } = d;
        const out = this.entrances.filter(
            e =>
                this.leadsFrom(e, place.room) &&
                this.passable(e, now) &&
                (!this.hasSensor(e) || this.isOpen(e) || this.closedAt(e) > clearedAt),
        );
        if (!out.length || (marker && !out.some(e => this.openedAt(e) > marker.at))) {
            return;
        }
        this.setMarker(d, this.keysOf(out), now);
        this.debug(device, `in ${place.room}, it may leave (${out.map(e => e.name).join(', ')})`);
        this.store();
    }

    private setMarker(d: Device, rooms: string[], now: number): void {
        d.marker = { at: now, rooms };
        d.window = [];
        d.outsideAt = undefined;
    }

    private debug(device: string, text: string): void {
        this.host.log.debug(`Presence ${device}: ${text}`);
    }

    // ---------------------------------------------------------------- home or away

    /**
     * What the states of the user say.
     *
     * @param device its id
     * @returns the state and its value, undefined without one
     */
    private stateOf(device: string): (HomeState & { value: boolean }) | undefined {
        const state = this.homeStates.find(s => s.device === device);
        const value = state && this.states.get(keyOf(state));
        return state && value !== undefined ? { ...state, value } : undefined;
    }

    /**
     * @param device its id
     * @param d the device, undefined if it was received for the first time
     * @returns what counts, and the state if it decided
     */
    private decided(device: string, d?: Device): { home: boolean; by?: string } {
        const state = this.stateOf(device);
        return state && !d?.pressed && (state.value ? state.present : state.away) === 'take'
            ? { home: state.value, by: state.state }
            : { home: d?.home ?? true };
    }

    private effective(device: string, d: Device): { home: boolean; reason: string } {
        const { home, by } = this.decided(device, d);
        return { home, reason: by ? `${by} says so` : d.reason };
    }

    /**
     * Does a change need a state that does not say so yet?
     *
     * @param device its id
     * @param d the device
     * @param event the change
     * @returns true if it has to wait
     */
    private waits(device: string, d: Device, event: HomeEvent): boolean {
        const state = this.stateOf(device);
        const weight = event === 'left' ? state?.away : state?.present;
        const waits = weight === 'require' && state?.value !== (event === 'arrived');
        if (waits && d.waiting !== event) {
            this.debug(device, `${event}, but ${state?.state} does not say so yet`);
        }
        d.waiting = waits ? event : undefined;
        return waits;
    }

    /**
     * A state that decides alone changed: what the adapter found out itself starts again from there.
     *
     * @param device its id
     * @param value the state
     * @param at time of the change
     */
    private follow(device: string, value: boolean, at: number): void {
        const state = this.homeStates.find(s => s.device === device);
        const d = this.devices.get(device);
        if (
            !state ||
            (value ? state.present : state.away) !== 'take' ||
            (d && (d.pressed || at <= d.at || (value && d.home)))
        ) {
            return;
        }
        // home again only through a door that is opened later
        const next: Device = d ?? { home: value, at, reason: '', window: [], measured: 0 };
        next.home = value;
        next.at = at;
        next.reason = `${state.state} said so`;
        next.marker = value ? { at, rooms: [] } : undefined;
        next.window = [];
        next.waiting = undefined;
        next.roomFollows = undefined;
        if (value) {
            next.untilGone = undefined;
        }
        this.devices.set(device, next);
        this.store(true);
    }

    /**
     * The user knows better: this counts at once, whatever was found out and whatever a state says.
     *
     * @param device cleaned device id
     * @param home the device is at home, or not
     */
    press(device: string, home: boolean): void {
        const now = this.host.now();
        const d: Device = this.devices.get(device) ?? { home, at: now, reason: '', window: [], measured: 0 };
        const state = this.homeStates.find(s => s.device === device);
        d.home = home;
        d.at = now;
        d.reason = `button ${home ? 'setHome' : 'setAway'}`;
        // reports from before do not count any more
        d.timer = undefined;
        d.marker = undefined;
        d.window = [];
        d.waiting = undefined;
        d.roomFollows = undefined;
        d.pressed = state && { at: now, value: this.states.get(keyOf(state)) };
        // the door through which the user leaves now must not mean coming home
        d.untilGone = home ? undefined : true;
        this.devices.set(device, d);
        this.store(true);
        this.host.changed(device);
    }

    /**
     * A device that was set away by button is silent for the first time: it left now, like any other one. The door through
     * which it went was opened before.
     *
     * @param d the device
     * @param now current time
     */
    private noteGone(d: Device, now: number): void {
        const since = Math.max(d.heard ?? this.started, d.at) + this.host.staleMs();
        if (d.untilGone && now > since) {
            d.untilGone = undefined;
            d.at = since;
            this.store(true);
        }
    }

    /**
     * State of a device now, called for every new room and every few seconds.
     *
     * @param device cleaned device id
     * @param room its room by its signals, undefined if there is none
     * @returns home or not, the room to show and what changed since the last call, undefined if nothing is known yet
     */
    update(
        device: string,
        room: Shown | undefined,
    ): { home: boolean; shown?: Shown; event?: HomeEvent; reason?: string } | undefined {
        const d = this.devices.get(device);
        if (!d) {
            return undefined;
        }
        const now = this.host.now();
        const gone = !room && now - (d.heard ?? this.started) > this.host.staleMs();
        this.noteGone(d, now);
        if (d.waiting === (gone ? 'arrived' : 'left')) {
            d.waiting = undefined;
        }
        if (gone && d.home) {
            this.leave(device, d, now);
        }
        const { home, reason } = this.effective(device, d);
        const before = (d.reported ??= this.host.before(device).home);
        if (home && before !== home && !room && d.roomFollows && now - d.at <= this.host.roomDelayMs()) {
            // together with its room, that comes in a moment
            return before === undefined ? undefined : { home: before };
        }
        d.reported = home;
        if (!home) {
            d.shown = undefined;
        } else if (room) {
            d.shown = room;
            d.silent = false;
        } else if (!d.silent) {
            // the room stays, also after a restart
            d.silent = true;
            this.store();
        }
        const { shown } = d;
        return before === home || before === undefined
            ? { home, shown }
            : { home, shown, event: home ? 'arrived' : 'left', reason };
    }

    /**
     * A receiver was removed: nobody is there any more.
     *
     * @param room its id
     */
    forgetRoom(room: string): void {
        for (const d of this.devices.values()) {
            if (d.shown?.room === room || d.shown?.node === room) {
                d.shown = undefined;
            }
        }
    }

    private leave(device: string, d: Device, now: number): void {
        const { marker } = d;
        const running = marker && marker.inside === undefined;
        const before = d.at <= this.started;
        const missed = before && d.heard === undefined && this.doorMeanwhile && now - this.started >= RESTART_MS;
        const door = this.doorOf(d);
        if ((!running && !door && !missed) || this.waits(device, d, 'left')) {
            return;
        }
        const ago = (at: number): number => Math.round((now - at) / 1000);
        d.home = false;
        d.at = now;
        d.reason = running
            ? `not received any more, ${ago(marker.at)} s ago at the entrance ${marker.rooms.join(', ')}`.trim()
            : door
              ? `not received for ${ago(d.heard ?? now)} s, the door ${door.name} was closed ${ago(door.closed)} s ago`
              : 'not received since the start, a door was opened before it';
        d.marker = undefined;
        this.store(true);
    }

    // ---------------------------------------------------------------- storage and admin

    private get data(): HomeData {
        return {
            version: 1,
            ...(this.located.size ? { positions: Object.fromEntries(this.located) } : {}),
            devices: Object.fromEntries(
                [...this.devices].map(([id, { home, at, marker, shown, pressed, untilGone }]) => [
                    id,
                    { home, at, marker, shown, pressed, untilGone },
                ]),
            ),
        };
    }

    private store(atOnce = false): void {
        const wait = this.savedAt + SAVE_MS - this.host.now();
        if (atOnce || wait <= 0) {
            this.write();
        } else if (!this.saveDue) {
            this.saveDue = true;
            this.host.later(() => {
                this.saveDue = false;
                this.write();
            }, wait);
        }
    }

    private write(): void {
        const { data } = this;
        const text = JSON.stringify(data);
        if (text !== this.saved) {
            this.saved = text;
            this.savedAt = this.host.now();
            this.host.save(data);
        }
    }

    /** The adapter stops: store what is not stored yet. */
    shutdown(): void {
        this.write();
    }

    /**
     * For the admin.
     *
     * @returns doors and devices as they are now
     */
    get status(): HomeStatus {
        const now = this.host.now();
        const ago = (at: number): number => Math.max(Math.round((now - at) / 1000), 0);
        const left = (d: Device, marker: Marker): number =>
            Math.min(this.staysAt(d, marker), (marker.inside ?? Infinity) + this.insideMs) - now;
        return {
            entrances: this.entrances.map(e => ({
                name: e.name,
                sensor: this.hasSensor(e),
                open: this.isOpen(e),
                missing: e.sensors.filter(s => !this.sensors.has(s)),
            })),
            devices: [...this.devices].map(([device, d]) => {
                const state = this.homeStates.find(s => s.device === device);
                return {
                    device,
                    ...this.effective(device, d),
                    own: d.home,
                    since: d.at,
                    marker: d.marker ? (d.marker.inside === undefined ? 'running' : 'paused') : 'none',
                    ...(d.marker ? { markerAge: ago(d.marker.at) } : {}),
                    ...(d.marker && left(d, d.marker) < Infinity
                        ? { markerLeft: Math.max(Math.ceil(left(d, d.marker) / 1000), 0) }
                        : {}),
                    ...(d.waiting ? { waiting: d.waiting } : {}),
                    ...(d.pressed ? { overridden: true as const } : {}),
                    ...(d.untilGone ? { untilGone: true as const } : {}),
                    ...(d.home && this.doorOf(d) ? { atDoor: true as const } : {}),
                    ...(d.heard === undefined ? {} : { heard: ago(d.heard) }),
                    ...(d.last ? { place: typeof d.last.place === 'object' ? 'room' : d.last.place } : {}),
                    ...(d.room ? { room: d.room.room, roomAge: ago(d.room.at) } : {}),
                    ...(state ? { state: { id: state.state, value: this.states.get(keyOf(state)) ?? null } } : {}),
                };
            }),
        };
    }
}
