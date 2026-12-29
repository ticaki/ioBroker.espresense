/** Is a device at home by its coordinates? Pure logic, also used by the admin. */

/** Metres around home that count as at home */
export const RADIUS_M = 150;
export const RADIUS_RANGE = [50, 10_000] as const;
/** Uncertainty of a position that does not tell its own (m) */
const ACCURACY_M = 100;

export type Coordinates = { latitude: number; longitude: number };

/** The other states of a position */
export type Gps = {
    /** missing: the state itself contains both, e.g. "49.8;7.4"; else that one is the latitude */
    longitude?: string;
    /** its uncertainty in metres */
    accuracy?: string;
    /** metres around home */
    radius: number;
};

/** States of one position: its latitude, or both in one */
export type GpsStates = { state: string } & Omit<Gps, 'radius'>;

const number = (v: unknown): number => (typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN);

/**
 * @param latitude value of a state or setting
 * @param longitude value of a state or setting
 * @returns the coordinates, undefined if they are unusable; 0, 0 is what many adapters write without a position
 */
export function coordinates(latitude: unknown, longitude: unknown): Coordinates | undefined {
    const c = { latitude: number(latitude), longitude: number(longitude) };
    return Math.abs(c.latitude) <= 90 && Math.abs(c.longitude) <= 180 && (c.latitude || c.longitude) ? c : undefined;
}

/**
 * @param gps states of the position
 * @param value what the state itself says
 * @param longitude what the state of the longitude says, if there is one
 * @returns the coordinates, undefined if they are unusable
 */
export function positionOf(gps: Pick<Gps, 'longitude'>, value: unknown, longitude: unknown): Coordinates | undefined {
    if (gps.longitude) {
        return coordinates(value, longitude);
    }
    const parts = typeof value === 'string' ? value.trim().split(value.includes(';') ? ';' : /\s*,\s*|\s+/) : [];
    // longitude first is not usual in ioBroker
    return parts.length === 2 ? coordinates(parts[0], parts[1]) : undefined;
}

/**
 * @param raw radius of the settings
 * @returns metres in the allowed range
 */
export function radiusOf(raw: unknown): number {
    const radius = number(raw);
    return Number.isFinite(radius) ? Math.min(Math.max(radius, RADIUS_RANGE[0]), RADIUS_RANGE[1]) : RADIUS_M;
}

/**
 * @param a a place
 * @param b another place
 * @returns metres between them
 */
export function distanceM(a: Coordinates, b: Coordinates): number {
    const rad = Math.PI / 180;
    const h =
        Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
        Math.cos(a.latitude * rad) *
            Math.cos(b.latitude * rad) *
            Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
    return 2 * 6_371_000 * Math.asin(Math.min(Math.sqrt(h), 1));
}

/**
 * @param distance metres from home
 * @param radius metres that count as at home
 * @param accuracy value of the state with the uncertainty (m)
 * @returns at home or away; undefined if it may be either: what was known before stays
 */
export function homeByDistance(distance: number, radius: number, accuracy?: unknown): boolean | undefined {
    if (distance <= radius) {
        return true;
    }
    const uncertain = number(accuracy);
    return distance - (uncertain >= 0 ? uncertain : ACCURACY_M) > radius ? false : undefined;
}

type StateObject = { _id: string; common?: { role?: string } };

/**
 * @param object an object of ioBroker
 * @param object.common its description
 * @param object.common.role its role
 * @returns true for a latitude, a longitude or both in one
 */
export const isCoordinate = (object: { common?: { role?: string } }): boolean =>
    /^value\.gps(\.(latitude|longitude))?$/.test(object.common?.role ?? '');

/**
 * Find the states that belong to a chosen one: those next to it.
 *
 * @param id latitude, longitude or both in one
 * @param objects states of the same folder
 * @returns the whole position, undefined if a part is missing
 */
export function gpsStates(id: string, objects: StateObject[]): GpsStates | undefined {
    const folder = id.slice(0, id.lastIndexOf('.') + 1);
    const near = objects.filter(o => o._id.startsWith(folder) && !o._id.slice(folder.length).includes('.'));
    const find = (part: string): string | undefined => {
        const all = near.filter(o => o.common?.role === `value.gps.${part}`).map(o => o._id);
        return all.includes(id) ? id : all[0];
    };
    const latitude = find('latitude');
    const longitude = find('longitude');
    const accuracy = find('accuracy');
    const uncertain = accuracy ? { accuracy } : {};
    if (near.some(o => o._id === id && o.common?.role === 'value.gps')) {
        return { state: id, ...uncertain };
    }
    return latitude && longitude ? { state: latitude, longitude, ...uncertain } : undefined;
}
