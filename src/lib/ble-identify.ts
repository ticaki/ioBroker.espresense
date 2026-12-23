/**
 * Device id from BLE advertisements (NSPanels as receivers).
 *
 * Sources: Bluetooth Core Specification (address types, function ah), Bluetooth SIG Assigned Numbers (AD types)
 * and the public beacon formats. The id formats follow the project's own specification.
 *
 * Pure logic without adapter dependencies so it can be unit tested.
 */

import { createCipheriv } from 'node:crypto';

export type AdStructure = { type: number; data: Buffer };

/** Rank of an id, smaller = stronger. The order inside rank 9 of the specification is kept, too. */
export const Rank = {
    known: 20,
    irk: 30,
    onekey: 40,
    iBeacon: 50,
    altBeacon: 60,
    eddy: 70,
    appleNearby: 80,
    dexa: 90,
    vanmoof: 91,
    tractive: 92,
    meater: 93,
    tile: 94,
    trackr: 95,
    flora: 96,
    nut: 97,
    iTrack: 98,
    itag: 99,
    smarttag: 100,
    exp: 101,
    mifit: 102,
    miTherm: 103,
    mikrotik: 104,
    garmin: 105,
    sonos: 106,
    publicMac: 110,
    msft: 120,
    name: 130,
    findmy: 140,
    samsung: 150,
    bthome: 160,
    md: 170,
    sd: 180,
    ad: 190,
    staticMac: 200,
} as const;

export type Candidate = { id: string; rank: number };

export type PacketInfo = {
    candidates: Candidate[];
    name?: string;
    /** AD type 0x0A, dBm */
    txPower?: number;
    /** RSSI in 1 m announced by an iBeacon, AltBeacon or Eddystone */
    beaconRssi1m?: number;
    /** Apple packet that is not an iBeacon */
    apple: boolean;
    onekey: boolean;
};

const AD = {
    uuid16: [0x02, 0x03],
    uuid32: [0x04, 0x05],
    uuid128: [0x06, 0x07],
    shortName: 0x08,
    completeName: 0x09,
    txPower: 0x0a,
    serviceData16: 0x16,
    serviceData32: 0x20,
    serviceData128: 0x21,
    manufacturer: 0xff,
};

const BASE_UUID_SUFFIX = '-0000-1000-8000-00805f9b34fb';
const ONEKEY_UUID = 'a3e68a83-4c4d-4778-bd0a-829fb434a7a1';

/** Advertised services with an id of their own: `<prefix>:<mac>` */
const SERVICES: Record<string, { prefix: string; rank: number }> = {
    '0xfeed': { prefix: 'tile', rank: Rank.tile },
    '0xfe07': { prefix: 'sonos', rank: Rank.sonos },
    [ONEKEY_UUID]: { prefix: 'onekey', rank: Rank.onekey },
    '0xffe0': { prefix: 'itag', rank: Rank.itag },
    '0x0f3e': { prefix: 'trackr', rank: Rank.trackr },
    '20130001-0719-4b6e-be5d-158ab92fa5a4': { prefix: 'tractive', rank: Rank.tractive },
    '6acc5540-e631-4069-944d-b8ca7598ad50': { prefix: 'vanmoof', rank: Rank.vanmoof },
    'a75cc7fc-c956-488f-ac2a-2dbc08b63a04': { prefix: 'meater', rank: Rank.meater },
    '0x1803': { prefix: 'nut', rank: Rank.nut },
    '0xfe95': { prefix: 'flora', rank: Rank.flora },
    '0xfebc': { prefix: 'dexa', rank: Rank.dexa },
};

/** Manufacturers with an id of their own: `<prefix>:<mac>` */
const MANUFACTURERS: Record<number, { prefix: string; rank: number }> = {
    0x05a7: { prefix: 'sonos', rank: Rank.sonos },
    0x0087: { prefix: 'garmin', rank: Rank.garmin },
    0x094f: { prefix: 'mikrotik', rank: Rank.mikrotik },
    0x4d4b: { prefix: 'iTrack', rank: Rank.iTrack },
    0x0157: { prefix: 'mifit', rank: Rank.mifit },
    0x0075: { prefix: 'samsung', rank: Rank.samsung },
};

/**
 * Split an advertisement into its AD structures.
 *
 * @param hex the packet as hex
 * @returns the complete structures before the first broken one; undefined if it is no hex
 */
export function parseAdvertisement(hex: string): AdStructure[] | undefined {
    if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
        return undefined;
    }
    const raw = Buffer.from(hex, 'hex');
    const result: AdStructure[] = [];
    let pos = 0;
    while (pos < raw.length) {
        const length = raw[pos];
        // length 0: end of the significant part; longer than the packet: truncated
        if (length === 0 || pos + 1 + length > raw.length) {
            break;
        }
        result.push({ type: raw[pos + 1], data: raw.subarray(pos + 2, pos + 1 + length) });
        pos += 1 + length;
    }
    return result;
}

/**
 * Usual spelling of a 128 bit UUID.
 *
 * @param bytes 16 bytes, most significant first
 * @returns lower case with dashes
 */
function formatUuid(bytes: Buffer): string {
    const h = bytes.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * UUID as used in ids: 0xfe9f, 0x12345678 or with dashes.
 *
 * @param bytes UUID as in the packet (little endian)
 * @returns the text
 */
function uuidText(bytes: Buffer): string {
    const be = Buffer.from(bytes).reverse();
    return be.length === 16 ? formatUuid(be) : `0x${be.toString('hex')}`;
}

/**
 * Short form of a UUID for comparisons (a 16 bit UUID may be sent in the long form, too).
 *
 * @param uuid result of uuidText
 * @returns the 16 bit form if there is one
 */
function shortUuid(uuid: string): string {
    if (uuid.length === 36 && uuid.startsWith('0000') && uuid.endsWith(BASE_UUID_SUFFIX)) {
        return `0x${uuid.slice(4, 8)}`;
    }
    return uuid.length === 10 && uuid.startsWith('0x0000') ? `0x${uuid.slice(6)}` : uuid;
}

/**
 * Device name -> id part: a-z, 0-9 and _ stay, everything else becomes one dash.
 *
 * @param name name from the packet
 * @returns the normalised name, maybe empty
 */
export function normalizeName(name: string): string {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/**
 * Find all ids in one advertisement.
 *
 * @param mac address, 12 hex characters in lower case
 * @param hex the packet
 * @returns the ids and everything needed for the distance; undefined if the packet is unusable
 */
export function analysePacket(mac: string, hex: string): PacketInfo | undefined {
    const ads = parseAdvertisement(hex);
    if (!ads) {
        return undefined;
    }
    const info: PacketInfo = { candidates: [], apple: false, onekey: false };
    const add = (id: string, rank: number): void => {
        info.candidates.push({ id, rank });
    };

    const tx = ads.find(a => a.type === AD.txPower && a.data.length >= 1);
    if (tx) {
        info.txPower = tx.data.readInt8(0);
    }
    const txText = info.txPower === undefined ? '' : String(0 - info.txPower);

    // names: the complete one first
    for (const type of [AD.completeName, AD.shortName]) {
        const name = ads
            .find(a => a.type === type)
            ?.data.toString('utf8')
            .replace(/\0+$/, '')
            .trim();
        if (name) {
            info.name = name;
            const id = normalizeName(name);
            if (id) {
                add(`name:${id}`, Rank.name);
            }
            break;
        }
    }

    // advertised services
    const uuids: string[] = [];
    for (const ad of ads) {
        const size = AD.uuid16.includes(ad.type)
            ? 2
            : AD.uuid32.includes(ad.type)
              ? 4
              : AD.uuid128.includes(ad.type)
                ? 16
                : 0;
        for (let i = 0; size && i + size <= ad.data.length; i += size) {
            uuids.push(uuidText(ad.data.subarray(i, i + size)));
        }
    }
    let knownService = false;
    for (const uuid of uuids) {
        const service = SERVICES[shortUuid(uuid)];
        if (service) {
            knownService = true;
            info.onekey ||= service.prefix === 'onekey';
            add(`${service.prefix}:${mac}`, service.rank);
        }
    }
    if (uuids.length && !knownService) {
        add(`ad:${uuids.join('')}${txText}`, Rank.ad);
    }

    // service data
    const otherServices: string[] = [];
    for (const ad of ads) {
        const size =
            ad.type === AD.serviceData16
                ? 2
                : ad.type === AD.serviceData32
                  ? 4
                  : ad.type === AD.serviceData128
                    ? 16
                    : 0;
        if (!size || ad.data.length < size) {
            continue;
        }
        const uuid = uuidText(ad.data.subarray(0, size));
        const data = ad.data.subarray(size);
        switch (shortUuid(uuid)) {
            case '0xfeaa': {
                const frame = data[0];
                if ((frame === 0x00 || frame === 0x10) && data.length >= 2) {
                    // power at 0 m -> RSSI in 1 m
                    info.beaconRssi1m = data.readInt8(1) - 41;
                }
                if (frame === 0x00 && data.length >= 18) {
                    const namespace = data.subarray(2, 12).toString('hex');
                    const instance = data.subarray(12, 18).toString('hex');
                    // the fifth byte of the namespace appears twice, needed for the same ids as the nodes
                    add(
                        `eddy:${namespace.slice(0, 10)}${namespace.slice(8, 10)}${namespace.slice(10)}-${instance}`,
                        Rank.eddy,
                    );
                } else if (frame !== 0x10 && frame !== 0x20) {
                    otherServices.push(uuid);
                }
                break;
            }
            case '0xfd6f':
                add(`exp:${data.length}`, Rank.exp);
                break;
            case '0xfd5a':
                add(`smarttag:${data.length}`, Rank.smarttag);
                break;
            case '0x181a':
                if (data.length === 13 || data.length === 15) {
                    add(`miTherm:${mac}`, Rank.miTherm);
                } else {
                    otherServices.push(uuid);
                }
                break;
            case '0xfcd2':
                // BTHome: bit 0 of the device information = encrypted
                if (data.length >= 1 && (data[0] & 1) === 0) {
                    add(`bthome:${mac}`, Rank.bthome);
                } else {
                    otherServices.push(uuid);
                }
                break;
            default:
                otherServices.push(uuid);
        }
    }
    if (otherServices.length) {
        add(`sd:${otherServices.join('')}${txText}`, Rank.sd);
    }

    // manufacturer data; the length counts the manufacturer id, too
    for (const { data } of ads.filter(a => a.type === AD.manufacturer && a.data.length >= 2)) {
        const company = data.readUInt16LE(0);
        const length = data.length;
        const hex2 = (i: number): string => data.subarray(i, i + 1).toString('hex');
        const beacon = (): string =>
            `${formatUuid(data.subarray(4, 20))}-${data.readUInt16BE(20)}-${data.readUInt16BE(22)}`;
        if (company === 0x004c) {
            if (length === 25 && data[2] === 0x02 && data[3] === 0x15) {
                const rssi1m = data.readInt8(24);
                // 3 marks something that is no real beacon
                if (rssi1m !== 3) {
                    add(`iBeacon:${beacon()}`, Rank.iBeacon);
                    info.beaconRssi1m = rssi1m;
                }
                continue;
            }
            info.apple = true;
            if (data[2] === 0x10 && length >= 4) {
                add(`apple:10${hex2(3)}:${length}${txText}`, Rank.appleNearby);
            } else if (data[2] === 0x12 && length === 29) {
                add('apple:findmy', Rank.findmy);
            }
        } else if (company === 0xbeac && length === 26) {
            add(`altBeacon:${beacon()}`, Rank.altBeacon);
            info.beaconRssi1m = data.readInt8(24);
        } else if (company === 0x0006 && length === 29) {
            add(`msft:cdp:${hex2(3)}${hex2(5)}`, Rank.msft);
        } else if (MANUFACTURERS[company]) {
            add(`${MANUFACTURERS[company].prefix}:${mac}`, MANUFACTURERS[company].rank);
        } else if (company !== 0x0000) {
            add(`md:${company.toString(16).padStart(4, '0')}:${length}${txText}`, Rank.md);
        }
    }
    return info;
}

export type AddressKind = 'public' | 'static' | 'resolvable' | 'nonResolvable';

/**
 * Kind of an address.
 *
 * @param a address key: 12 hex characters (most significant byte first) and the type 0-3
 * @returns the kind; reserved random addresses count as not resolvable
 */
export function addressKind(a: string): AddressKind {
    if (a[12] === '0' || a[12] === '2') {
        return 'public';
    }
    const top = parseInt(a.slice(0, 2), 16) >> 6;
    return top === 3 ? 'static' : top === 1 ? 'resolvable' : 'nonResolvable';
}

/**
 * Was this resolvable private address made with this key? (Core Specification, function ah)
 *
 * @param mac 12 hex characters, most significant byte first
 * @param irk 16 bytes
 * @returns true if it matches
 */
export function matchesIrk(mac: string, irk: Buffer): boolean {
    const block = Buffer.alloc(16);
    block.write(mac.slice(0, 6), 13, 'hex');
    const cipher = createCipheriv('aes-128-ecb', irk, null);
    cipher.setAutoPadding(false);
    return cipher.update(block).subarray(13, 16).toString('hex') === mac.slice(6, 12);
}

/**
 * Hide identity resolving keys in a text for the log.
 *
 * @param text any text
 * @returns the text without keys
 */
export function maskIrk(text: string): string {
    return text.includes('known_irks')
        ? text.replace(/[0-9a-f]{32}/gi, '***')
        : text.replace(/irk(:|_)[0-9a-f]{32}/gi, 'irk$1***');
}

/** One entry of the ESPresense device settings */
export type DeviceSetting = { id?: string; name?: string; rssi1m?: number };

/** Everything known about devices; shared by all addresses */
export class DeviceDirectory {
    private settings = new Map<string, DeviceSetting>();
    private extra = new Map<string, DeviceSetting>();
    private irks: { key: Buffer; id: string }[] = [];
    /** increases with every change, cached results with another version are outdated */
    version = 1;

    /**
     * @param knownMacs addresses that get known:<mac>
     * @param irks additional keys from the adapter configuration
     */
    constructor(
        private knownMacs: Set<string> = new Set(),
        irks: { irk: string; id: string }[] = [],
    ) {
        for (const { irk, id } of irks) {
            this.extra.set(`irk:${irk.toLowerCase()}`, { id });
        }
        this.collectIrks();
    }

    /**
     * Take over an entry of espresense/settings/<key>/config.
     *
     * @param key the key
     * @param config the JSON, anything else removes the entry
     * @returns true if something changed
     */
    set(key: string, config: unknown): boolean {
        key = key.toLowerCase();
        let entry: DeviceSetting | undefined;
        if (config && typeof config === 'object' && !Array.isArray(config)) {
            const c = config as Record<string, unknown>;
            entry = {};
            if (typeof c.id === 'string' && c.id.trim()) {
                entry.id = c.id.trim();
            }
            if (typeof c.name === 'string' && c.name.trim()) {
                entry.name = c.name.trim();
            }
            const rssi = Number(c['rssi@1m']);
            if (c['rssi@1m'] !== null && Number.isFinite(rssi) && rssi !== 0) {
                entry.rssi1m = rssi;
            }
        }
        if (JSON.stringify(this.settings.get(key)) === JSON.stringify(entry)) {
            return false;
        }
        if (entry) {
            this.settings.set(key, entry);
        } else {
            this.settings.delete(key);
        }
        this.collectIrks();
        this.version++;
        return true;
    }

    /**
     * Settings of an id; the adapter configuration supplies what ESPresense does not know.
     *
     * @param id id or settings key
     * @returns the settings
     */
    get(id: string): DeviceSetting | undefined {
        const key = id.toLowerCase();
        const main = this.settings.get(key);
        const extra = this.extra.get(key);
        if (!main || !extra) {
            return main ?? extra;
        }
        const alias = main.id && main.id.toLowerCase() !== key ? main.id : extra.id;
        return { ...main, id: alias };
    }

    isKnownMac(mac: string): boolean {
        return this.knownMacs.has(mac);
    }

    /**
     * Find the key an address was made with.
     *
     * @param mac resolvable address
     * @returns irk:<key> or undefined
     */
    resolve(mac: string): string | undefined {
        return this.irks.find(i => matchesIrk(mac, i.key))?.id;
    }

    private collectIrks(): void {
        const ids = new Set([...this.settings.keys(), ...this.extra.keys()]);
        this.irks = [...ids]
            .filter(id => /^irk:[0-9a-f]{32}$/.test(id))
            .map(id => ({ id, key: Buffer.from(id.slice(4), 'hex') }));
    }
}

export type Identity = {
    /** final id (alias if there is one) */
    id: string;
    name?: string;
    /** id found in the packets; starts with irk: for a resolved address */
    source: string;
    /** the id changes or is shared by many devices */
    ambiguous: boolean;
    /** the final id would contain an identity resolving key: never show or use it */
    secret: boolean;
    rssi1m: number;
    /** where rssi1m comes from, for the log */
    rssi1mSource: string;
};

const SHARED_PREFIX = /^(apple|md|ad|sd|msft|exp|smarttag):/;
/** More ids than this are never collected for one address */
const MAX_CANDIDATES = 24;

/** Collects the packets of one address and derives the device id. */
export class BleAddress {
    readonly mac: string;
    readonly kind: AddressKind;
    /** strongest first */
    private candidates: Candidate[] = [];
    private name: string | undefined;
    private txPower: number | undefined;
    private beaconRssi1m: number | undefined;
    private apple = false;
    private onekey = false;
    private cached: { version: number; identity: Identity | undefined } | undefined;

    /**
     * @param key address key (12 hex characters and type)
     * @param firstSeen time of the first packet in ms
     */
    constructor(
        readonly key: string,
        readonly firstSeen: number,
    ) {
        this.mac = key.slice(0, 12);
        this.kind = addressKind(key);
    }

    /**
     * Add a packet. It can only improve the id.
     *
     * @param hex the packet
     * @returns false if the packet is unusable
     */
    addPacket(hex: string): boolean {
        const info = analysePacket(this.mac, hex);
        if (!info) {
            return false;
        }
        for (const c of info.candidates) {
            if (!this.candidates.some(k => k.id === c.id)) {
                this.candidates.push(c);
            }
        }
        // stable: of two ids with the same rank the first one stays
        this.candidates.sort((a, b) => a.rank - b.rank);
        this.candidates.length = Math.min(this.candidates.length, MAX_CANDIDATES);
        this.name = info.name ?? this.name;
        this.txPower = info.txPower ?? this.txPower;
        this.beaconRssi1m = info.beaconRssi1m ?? this.beaconRssi1m;
        this.apple ||= info.apple;
        this.onekey ||= info.onekey;
        this.cached = undefined;
        return true;
    }

    /**
     * One of the ids found in the packets of this address.
     *
     * @param match the wanted id
     * @returns the id, undefined if none matches
     */
    candidateId(match: (id: string) => boolean): string | undefined {
        return this.candidates.find(c => match(c.id))?.id;
    }

    /**
     * The device behind this address.
     *
     * @param directory known devices
     * @param refRssi RSSI in 1 m of a device with 0 dBm
     * @returns undefined if it cannot be recognised
     */
    identify(directory: DeviceDirectory, refRssi: number): Identity | undefined {
        if (this.cached?.version !== directory.version) {
            this.cached = { version: directory.version, identity: this.calculate(directory, refRssi) };
        }
        return this.cached.identity;
    }

    private calculate(directory: DeviceDirectory, refRssi: number): Identity | undefined {
        const all = this.candidates.filter(c => !(this.onekey && c.rank === Rank.iBeacon));
        if (directory.isKnownMac(this.mac)) {
            all.push({ id: `known:${this.mac}`, rank: Rank.known });
        }
        const irk = this.kind === 'resolvable' ? directory.resolve(this.mac) : undefined;
        if (irk) {
            all.push({ id: irk, rank: Rank.irk });
        }
        if (this.kind === 'public') {
            all.push({ id: this.mac, rank: Rank.publicMac });
        } else if (this.kind === 'static') {
            all.push({ id: this.mac, rank: Rank.staticMac });
        }
        all.sort((a, b) => a.rank - b.rank);
        if (!all.length) {
            return undefined;
        }
        // an alias for any id of this address wins over the strongest id
        const alias = all.find(c => directory.get(c.id)?.id);
        const source = (alias ?? all[0]).id;
        const setting = directory.get(source);
        const id = setting?.id ?? source;
        const aliased = id !== source;
        const ownRssi = setting?.rssi1m ?? directory.get(id)?.rssi1m;
        const [rssi1m, rssi1mSource] = ownRssi !== undefined ? [ownRssi, 'device settings'] : this.rssi1m(all, refRssi);
        const rotating = this.kind === 'resolvable' || this.kind === 'nonResolvable';
        return {
            id,
            name: setting?.name ?? this.name,
            source,
            ambiguous: !aliased && (SHARED_PREFIX.test(source) || (rotating && source.endsWith(`:${this.mac}`))),
            secret: /irk:[0-9a-f]{32}/i.test(id),
            rssi1m,
            rssi1mSource,
        };
    }

    private rssi1m(all: Candidate[], ref: number): [number, string] {
        const has = (rank: number): boolean => all.some(c => c.rank === rank);
        const fallback: [number, string] = [ref - 6, 'ref_rssi - 6'];
        if (this.onekey) {
            return fallback;
        }
        if (this.beaconRssi1m !== undefined) {
            return [this.beaconRssi1m, 'beacon'];
        }
        if (this.apple) {
            return [ref, 'ref_rssi (Apple)'];
        }
        if (has(Rank.tile)) {
            return [ref - 4, 'ref_rssi - 4 (tile)'];
        }
        if (has(Rank.exp)) {
            return [ref - 12, 'ref_rssi - 12 (exp)'];
        }
        if (this.txPower !== undefined) {
            return [ref + this.txPower, `ref_rssi + tx power ${this.txPower}`];
        }
        if (has(Rank.itag) || has(Rank.flora)) {
            return [ref - 10, 'ref_rssi - 10 (itag/flora)'];
        }
        if (has(Rank.nut)) {
            return [ref - 12, 'ref_rssi - 12 (nut)'];
        }
        return fallback;
    }
}
