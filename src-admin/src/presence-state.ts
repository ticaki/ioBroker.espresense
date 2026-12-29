/** Who is at home: settings and answers of the adapter, see src/lib/home-presence.ts */

import type { Entrance, HomeState, HomeStatus } from '../../src/lib/home-presence';
import { radiusOf, type Gps } from '../../src/lib/home-gps';
import { cleanId } from './geometry';
import type { LearnStatus } from './learn';
import { setupRooms } from './setup-state';

/** Seconds inside after which a device did not leave */
export const INSIDE_S = 30;
export const INSIDE_RANGE = [10, 600] as const;

export type EntranceDraft = Entrance;
export type HomeStateDraft = HomeState;
type DeviceStatus = HomeStatus['devices'][number] & {
    name: string;
    roomName?: string;
    /** just after a door with a sensor was closed: falling silent counts as leaving, whatever the room; missing: not so */
    atDoor?: boolean;
};

/** Answer to presenceGet */
export type HomeInfo = { active: boolean; entrances: HomeStatus['entrances']; devices: DeviceStatus[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && !!v;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const gpsOf = (v: unknown): Gps | undefined =>
    isObject(v)
        ? {
              ...(text(v.longitude) ? { longitude: text(v.longitude) } : {}),
              ...(text(v.accuracy) ? { accuracy: text(v.accuracy) } : {}),
              radius: radiusOf(v.radius),
          }
        : undefined;
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);

/** Entrances of the settings, also those that are not complete yet */
export const entrancesOf = (settings: Record<string, unknown> | undefined): EntranceDraft[] =>
    list(settings?.entrances).map(e => ({
        name: text(e.name),
        rooms: texts(e.rooms),
        sensors: texts(e.sensors),
        ...(e.invert === true ? { invert: true } : {}),
    }));

/** The adapter only uses entrances with a room. */
export const hasEntrance = (settings: Record<string, unknown> | undefined): boolean =>
    entrancesOf(settings).some(e => e.rooms.length > 0);

/** Somebody is setting up an entrance, it may not be complete yet. */
export const entranceBegun = (settings: Record<string, unknown> | undefined): boolean =>
    entrancesOf(settings).some(e => e.rooms.length + e.sensors.length > 0);

export const homeStatesOf = (settings: Record<string, unknown> | undefined): HomeStateDraft[] =>
    list(settings?.homeStates).map(s => ({
        device: text(s.device),
        state: text(s.state),
        away: s.away === 'require' || s.away === 'off' ? s.away : 'take',
        present: s.present === 'take' || s.present === 'require' ? s.present : 'off',
        ...(isObject(s.gps) ? { gps: gpsOf(s.gps) } : {}),
    }));

/** A room an entrance can lead from */
export interface ExitRoom {
    id: string;
    name: string;
    enumId?: string;
    /** no: nothing was recorded, only the nearest receiver tells that a device is there; never: not even that */
    known: 'yes' | 'nearest' | 'never';
}

/**
 * All rooms the adapter knows.
 *
 * @param learn state of learning
 * @param receiverName name of a receiver
 * @param computed learned rooms that are recognised by means of the floor plan
 */
export function exitRooms(
    learn: LearnStatus | undefined,
    receiverName: (id: string) => string,
    computed: ReadonlySet<string>,
): ExitRoom[] {
    if (!learn) {
        return [];
    }
    const heardIn = (id: string, enumId?: string): boolean =>
        learn.receivers.some(r => r.id === id || (!!enumId && r.enumId === enumId));
    return setupRooms(learn, undefined, receiverName).map(r => {
        const enumId = r.room?.enumId ?? learn.receivers.find(o => o.id === r.key)?.enumId;
        return {
            id: r.key,
            name: r.name,
            enumId,
            known: !r.missing || computed.has(r.key) ? 'yes' : heardIn(r.key, enumId) ? 'nearest' : 'never',
        };
    });
}

/**
 * @param entry how a room is written in the settings: id, name or room of ioBroker
 * @param rooms known rooms
 * @returns the room, undefined if there is none like that
 */
export const findRoom = (entry: string, rooms: ExitRoom[]): ExitRoom | undefined =>
    rooms.find(r => r.id === entry || r.enumId === entry) ??
    rooms.find(r => r.name === entry) ??
    rooms.find(r => r.id === cleanId(entry));

/** What was set before there were entrances */
export interface OldPresence {
    rooms: string[];
    sensor?: string;
}

/**
 * @param settings the settings
 * @returns the old entrance room, also the ones of single devices, and door sensor; undefined if there are none or they
 *   do not count any more
 */
export function oldPresence(settings: Record<string, unknown> | undefined): OldPresence | undefined {
    const rooms = [settings?.entryRoom, ...list(settings?.selectedDevices).map(d => d.entryRoom)]
        .map(r => text(r).trim())
        .filter(Boolean);
    const sensor = text(settings?.doorSensorId).trim();
    return (rooms.length || sensor) && !hasEntrance(settings)
        ? { rooms: [...new Set(rooms)], ...(sensor ? { sensor } : {}) }
        : undefined;
}

/**
 * The old settings as an entrance. The same room may have been written in different ways.
 *
 * @param old old settings
 * @param rooms known rooms
 */
export const takeOver = (old: OldPresence, rooms: ExitRoom[]): EntranceDraft => ({
    name: '',
    rooms: [...new Set(old.rooms.map(r => findRoom(r, rooms)?.id ?? r))],
    sensors: old.sensor ? [old.sensor] : [],
});

/**
 * How long ago, in words.
 *
 * @param seconds the time
 * @param lang language of the page
 */
export function ago(seconds: number, lang: string): string {
    const format = new Intl.RelativeTimeFormat(lang, { numeric: 'always', style: 'short' });
    const [value, unit]: [number, Intl.RelativeTimeFormatUnit] =
        seconds < 60
            ? [seconds, 'second']
            : seconds < 3600
              ? [seconds / 60, 'minute']
              : seconds < 86_400
                ? [seconds / 3600, 'hour']
                : [seconds / 86_400, 'day'];
    return format.format(-Math.floor(value), unit);
}

/** Time of today, else with its date */
export function clock(time: number, lang: string): string {
    const date = new Date(time);
    return date.toDateString() === new Date().toDateString()
        ? date.toLocaleTimeString(lang, { timeStyle: 'short' })
        : date.toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' });
}
