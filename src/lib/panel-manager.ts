/**
 * NSPanels as BLE receivers: protocol version 1, decisions per address, smoothing and reports.
 *
 * Everything that touches ioBroker or MQTT goes through PanelHost, so the logic can be tested with a
 * simulated clock and recorded data.
 */

import { BleAddress, maskIrk, type DeviceDirectory, type Identity } from './ble-identify';
import { RssiFilter, rssiToDistance } from './rssi-filter';

export const PANEL_PREFIX = 'nlui-ble';
/** iBeacon the panels send themselves: the same UUID for all, major and minor are the end of their MAC */
export const PANEL_BEACON_UUID = '6e6c7569-2d62-6c65-2d70-616e656c7631';
const PANEL_BEACON_ID = new RegExp(`^iBeacon:${PANEL_BEACON_UUID}-(\\d{1,5})-(\\d{1,5})$`);
const PROTOCOL_VERSION = 1;
/** Upper limit of a message to a panel in bytes */
const MAX_MESSAGE_BYTES = 1000;
/** Panel is offline after this time without any message */
const PANEL_TIMEOUT_MS = 150_000;
/** Device is forgotten at a panel after this time without a packet */
const DEVICE_TIMEOUT_MS = 150_000;
/** Readings stay valid this long after a panel or the connection dropped out */
const OUTAGE_HOLD_MS = 60_000;
/** ... and this long after the panel is back, until the first new values arrive */
const RETURN_HOLD_MS = 15_000;
/** Addresses without any activity are forgotten after this time */
const ADDRESS_TTL_MS = 60 * 60_000;
const MAX_ADDRESSES = 5000;
/** Unsolicited decisions only for addresses seen this recently at the panel */
const PUSH_RECENT_MS = 15 * 60_000;
/** Same decision / question for an address at most this often */
const REPEAT_MS = 30_000;
const UNKNOWN_TTL_S = 3600;
const MIN_REPORT_MS = 1000;
/** A receiver heard by a panel does not move: its level is written at most this often, every reading still counts */
const RECEIVER_REPORT_MS = 20_000;
const CLOSE_ON_DBM = -40;
const CLOSE_OFF_DBM = -50;
/** Of two addresses with the same id the newer one counts, unless it is silent for this long */
const ADDRESS_SILENT_MS = 15_000;
const CFG_RETRY_MS = 10_000;
const CFG_RETRY_MAX_MS = 300_000;
const EPOCH_DELAY_MS = 3000;
const EPOCH_DELAY_MAX_MS = 10_000;
const MAX_HITS = 300;
const MAX_PANELS = 100;
const MAX_WAITING = 50;
/** A hit counts as currently received for this long */
const HIT_FRESH_MS = 15_000;

export const defaultPanelSettings: PanelSettings = { absorption: 2.7, rxOffset: 0, maxDistance: 0 };

export type PanelSettings = {
    /** path loss exponent */
    absorption: number;
    /** correction of the receiver in dB */
    rxOffset: number;
    /** farther devices are not reported, 0 = off */
    maxDistance: number;
};

export type PanelOptions = {
    /** the user switched the scanner on; without this nothing is ever sent except one `on: 0` after switching off */
    scanner: boolean;
    /** final ids of the devices the panels report */
    selected: Set<string>;
    refRssi: number;
    rssiWindowMs: number;
    skipMs: number;
    skipDistance: number;
    /** how often a panel reports (ms): one message with all devices */
    reportMs: number;
    /** interval in which the panels send their own beacon (s), 0 = off */
    beaconS: number;
};

export const defaultPanelOptions: PanelOptions = {
    scanner: false,
    selected: new Set(),
    refRssi: -65,
    rssiWindowMs: 15_000,
    skipMs: 5000,
    skipDistance: 0.5,
    reportMs: 1000,
    beaconS: 30,
};

/**
 * Report interval of the panels, in the range they accept.
 *
 * @param skipMs report interval of the tuning profile
 * @returns interval in ms
 */
export function panelReportMs(skipMs: number | undefined): number {
    return skipMs === undefined ? defaultPanelOptions.reportMs : Math.min(Math.max(skipMs, 500), 10_000);
}

/**
 * Beacon interval of the panels, in the range they accept.
 *
 * @param value the setting
 * @returns interval in s, 0 = off
 */
export function panelBeaconS(value: unknown): number {
    const seconds = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    if (!Number.isFinite(seconds)) {
        return defaultPanelOptions.beaconS;
    }
    return seconds === 0 ? 0 : Math.min(Math.max(Math.round(seconds), 2), 3600);
}

/**
 * The panel a beacon belongs to.
 *
 * @param id a device id
 * @returns the last 8 hex characters of the MAC of the panel, undefined if it is no panel beacon
 */
export function panelBeaconKey(id: string): string | undefined {
    const match = PANEL_BEACON_ID.exec(id);
    if (!match) {
        return undefined;
    }
    const [major, minor] = [Number(match[1]), Number(match[2])];
    return major > 0xffff || minor > 0xffff
        ? undefined
        : major.toString(16).padStart(4, '0') + minor.toString(16).padStart(4, '0');
}

/** Values shown below scanners.<mac> */
export type PanelStateValues = {
    name: string;
    room: string;
    ip: string;
    firmware: string;
    online: boolean;
    scanning: boolean;
    configConfirmed: boolean;
    scannerRequested: boolean;
    lost: number;
};

export type PanelHost = {
    log: Pick<ioBroker.Logger, 'debug' | 'info' | 'warn'>;
    publish(topic: string, payload: string, retain: boolean): void;
    /** subscribe the info topic again, the broker then sends the retained message */
    requestInfo(mac: string): void;
    watchLwt(topic: string): void;
    /** message in the form an ESPresense node would send */
    emit(topic: string, message: unknown): void;
    /** single value of a selected device, before any smoothing */
    value(device: string, room: string, value: PanelValue): void;
    /** name the room; undefined if the panel must not be used (the host explains why) */
    prepareRoom(mac: string, suggestedName: string): Promise<{ room: string; settings: PanelSettings } | undefined>;
    setPanelState<K extends keyof PanelStateValues>(mac: string, key: K, value: PanelStateValues[K]): void;
    saveEpoch(epoch: number): void;
};

export type PanelValue = {
    /** median without correction */
    raw: number;
    /** with the offset of the panel */
    rssi: number;
    /** number of packets */
    n: number;
    /** time of the last packet */
    t: number;
    /** RSSI in 1 m used for this device */
    rssi1m: number;
};

type PanelInfo = {
    name: string;
    ip: string;
    lwt: string;
    fw: string;
    boot?: number;
    slots?: number;
    /** the panel can send its own beacon */
    adv: boolean;
    /** kind of the device, e.g. nspanel; empty if it does not tell */
    model: string;
    /** the Tasmota driver of the NSPanels tells its version */
    driver: boolean;
};

type Series = {
    filter: RssiFilter;
    address: BleAddress;
    addressSeen: number;
    lastPacket: number;
    /** reports since the last message */
    pending: boolean;
    lastEmit: number;
    lastDistance: number;
    close: boolean;
    reportMs: number;
    n: number;
};

type PanelAddress = { last: number; sent?: 0 | 1; sentAt?: number; asked?: number };

class Panel {
    info: PanelInfo | undefined;
    room: string | undefined;
    preparing = false;
    /** messages received while the room is prepared */
    waiting: { kind: string; message: Record<string, unknown> }[] = [];
    /** sent something itself; a retained info also remains of a panel that was removed */
    live = false;
    rejected = false;
    settings: PanelSettings = defaultPanelSettings;
    online = false;
    lastMessage = 0;
    infoRequested = 0;
    up: number | undefined;
    /** the scanner is running, as far as the panel reported it */
    scanning: boolean | undefined;
    /** readings before `since` stay valid until `until` */
    hold: { since: number; until: number } | undefined;
    confirmed = false;
    cfgAt = 0;
    cfgTries = 0;
    conflictWarned = false;
    /** remaining repetitions of `on: 0` */
    offRetries = 0;
    addresses = new Map<string, PanelAddress>();
    series = new Map<string, Series>();

    constructor(readonly mac: string) {}
}

type Hit = {
    id: string;
    name?: string;
    kind: string;
    ambiguous: boolean;
    selectable: boolean;
    panels: Map<string, { rssi: number; t: number }>;
    lastSeen: number;
};

export type SearchHit = {
    id: string;
    name: string;
    /** first part of the id found in the packets (irk, iBeacon, tile, ...) or `mac` */
    kind: string;
    ambiguous: boolean;
    /** false: resolved address without alias, its id would show the key */
    selectable: boolean;
    selected: boolean;
    panel: string;
    rssi: number;
    /** seconds since the last packet */
    age: number;
};

export type SearchError = 'scannerOff' | 'notConnected' | 'noPanels';

export type SearchResult = {
    active: boolean;
    remaining: number;
    hits: SearchHit[];
    /** addresses that could not be recognised */
    unknown: number;
    /** names of the panels taking part */
    panels: string[];
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '');
const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Split decisions into messages of at most 1000 bytes.
 *
 * @param epoch current epoch
 * @param rules the decisions
 * @returns the payloads
 */
export function buildRuleMessages(epoch: number, rules: [string, number, number][]): string[] {
    const result: string[] = [];
    const head = `{"e":${epoch},"r":[`;
    let body = '';
    for (const rule of rules) {
        const entry = JSON.stringify(rule);
        // all characters are ASCII: length = bytes
        if (body && head.length + body.length + entry.length + 3 > MAX_MESSAGE_BYTES) {
            result.push(`${head}${body}]}`);
            body = '';
        }
        body += (body ? ',' : '') + entry;
    }
    if (body) {
        result.push(`${head}${body}]}`);
    }
    return result;
}

/** Handles all panels of the second MQTT connection. */
export class PanelManager {
    private panels = new Map<string, Panel>();
    private addresses = new Map<string, BleAddress>();
    private lastActivity = new Map<string, number>();
    private started = false;
    private connected = false;
    private boosted = false;
    private epoch: number;
    private epochDue: { first: number; due: number } | undefined;
    private search: { until: number; ended: boolean } | undefined;
    private hits = new Map<string, Hit>();
    private unknownHits = new Set<string>();
    private warned = new Set<string>();
    private lastPrune = 0;

    /**
     * @param host connection to ioBroker and MQTT
     * @param options settings of all panels
     * @param directory known devices
     * @param lastEpoch last epoch used before the start
     * @param requested panels on which this adapter switched the scanner on and not off yet
     * @param now clock
     */
    constructor(
        private readonly host: PanelHost,
        private readonly options: PanelOptions,
        readonly directory: DeviceDirectory,
        lastEpoch = 0,
        private readonly requested: Set<string> = new Set(),
        private readonly now: () => number = Date.now,
    ) {
        this.epoch = Number.isInteger(lastEpoch) && lastEpoch > 0 ? lastEpoch : 0;
    }

    // ---------------------------------------------------------------- connection

    /** Device settings and node names are known now: take over the panels and start sending. */
    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        if (this.options.scanner) {
            this.nextEpoch();
        }
        for (const panel of this.panels.values()) {
            this.prepare(panel);
            this.sendCfg(panel);
        }
        this.sendOff();
    }

    /**
     * A connection is there.
     *
     * @param only with a second connection: the panels of the one that came
     */
    onConnected(only?: (mac: string) => boolean): void {
        this.connected = true;
        const now = this.now();
        for (const panel of this.panels.values()) {
            if (only && !only(panel.mac)) {
                continue;
            }
            panel.lastMessage = now;
            panel.confirmed = false;
            panel.cfgTries = 0;
            this.sendCfg(panel);
        }
        this.sendOff();
    }

    /**
     * A connection is gone.
     *
     * @param only another connection is still there: the panels of the one that is gone
     */
    onDisconnected(only?: (mac: string) => boolean): void {
        if (!this.connected) {
            return;
        }
        if (!only) {
            this.connected = false;
        }
        for (const panel of this.panels.values()) {
            if (!only || only(panel.mac)) {
                this.setOnline(panel, false);
            }
        }
    }

    /**
     * Message below nlui-ble/ or of a last will topic.
     *
     * @param topic the topic
     * @param payload the raw payload
     * @param retained delivered from the memory of the broker, no sign of life
     */
    onMessage(topic: string, payload: string, retained = false): void {
        const parts = topic.split('/');
        if (parts[0] !== PANEL_PREFIX) {
            this.onLwt(topic, payload, retained);
            return;
        }
        const [, mac, kind] = parts;
        // cfg and rule are our own messages
        if (parts.length !== 3 || !/^[0-9a-f]{12}$/.test(mac) || !['info', 'new', 'rssi', 'stat'].includes(kind)) {
            return;
        }
        let message: unknown;
        try {
            message = payload.length <= 4096 ? JSON.parse(payload) : undefined;
        } catch {
            message = undefined;
        }
        if (!isRecord(message)) {
            if (payload !== '') {
                this.host.log.debug(`Panel ${mac}: unusable ${kind} message ignored (${payload.length} characters)`);
            }
            return;
        }
        let panel = this.panels.get(mac);
        if (!panel) {
            if (this.panels.size >= MAX_PANELS) {
                return;
            }
            panel = new Panel(mac);
            this.panels.set(mac, panel);
        }
        if (kind === 'info') {
            this.onInfo(panel, message, retained);
            return;
        }
        if (!panel.info) {
            // info was lost or comes later, the panel repeats its questions
            this.requestInfo(panel);
            return;
        }
        if (retained) {
            return;
        }
        this.alive(panel);
        if (panel.room === undefined) {
            if (panel.preparing && panel.waiting.length < MAX_WAITING) {
                panel.waiting.push({ kind, message });
            }
            return;
        }
        this.process(panel, kind, message);
    }

    private process(panel: Panel, kind: string, message: Record<string, unknown>): void {
        if (kind === 'stat') {
            this.onStat(panel, message);
        } else if (kind === 'new') {
            this.onNew(panel, message);
        } else {
            this.onRssi(panel, message);
        }
    }

    // ---------------------------------------------------------------- panels

    private onInfo(panel: Panel, message: Record<string, unknown>, retained: boolean): void {
        if (message.v !== PROTOCOL_VERSION) {
            this.warnOnce(
                `version ${panel.mac}`,
                `Panel ${panel.mac} uses protocol version ${JSON.stringify(message.v) ?? '?'}, supported is ${PROTOCOL_VERSION}. The panel is ignored, please update the adapter.`,
            );
            panel.info = undefined;
            this.drop(panel);
            return;
        }
        const info: PanelInfo = {
            name: text(message.name).trim(),
            ip: text(message.ip),
            lwt: text(message.lwt),
            fw: text(message.fw),
            boot: num(message.boot),
            slots: num(message.slots),
            adv: message.adv === 1,
            model: text(message.model).trim().slice(0, 32),
            driver: message.drv !== undefined,
        };
        const before = panel.info;
        panel.info = info;
        if (before?.boot !== undefined && info.boot !== undefined && before.boot !== info.boot) {
            this.rebooted(panel);
        }
        if (info.lwt && !/[+#]/.test(info.lwt) && !info.lwt.startsWith('$') && info.lwt !== before?.lwt) {
            this.host.watchLwt(info.lwt);
        }
        this.host.log.debug(`Panel ${panel.mac}: ${JSON.stringify(info)}`);
        this.writeInfo(panel);
        if (!retained) {
            this.alive(panel);
        }
        // a new firmware may be able to send: tell it the interval
        if (!before || before.adv !== info.adv) {
            this.sendCfg(panel);
        }
    }

    private writeInfo(panel: Panel): void {
        if (panel.info && panel.room !== undefined) {
            this.host.setPanelState(panel.mac, 'name', panel.info.name);
            this.host.setPanelState(panel.mac, 'ip', panel.info.ip);
            this.host.setPanelState(panel.mac, 'firmware', panel.info.fw);
        }
    }

    private prepare(panel: Panel): void {
        if (
            !this.started ||
            !panel.live ||
            !panel.info ||
            panel.preparing ||
            panel.rejected ||
            panel.room !== undefined
        ) {
            return;
        }
        panel.preparing = true;
        this.host
            .prepareRoom(panel.mac, panel.info.name)
            .then(result => {
                panel.preparing = false;
                if (!result) {
                    panel.waiting = [];
                    this.reject(panel);
                    return;
                }
                if (!panel.info || panel.rejected) {
                    return;
                }
                panel.room = result.room;
                panel.settings = result.settings;
                panel.lastMessage = this.now();
                this.host.log.info(`Panel ${panel.mac} is used as room ${panel.room}`);
                this.host.setPanelState(panel.mac, 'room', panel.room);
                this.writeInfo(panel);
                if (this.connected) {
                    this.setOnline(panel, true);
                }
                for (const { kind, message } of panel.waiting.splice(0)) {
                    this.process(panel, kind, message);
                }
            })
            .catch(e => {
                panel.preparing = false;
                this.host.log.warn(`Panel ${panel.mac} cannot be used: ${e}`);
            });
    }

    /**
     * Stop using a panel whose room name belongs to a real node.
     *
     * @param room cleaned room id
     * @returns true if there was one
     */
    releaseRoom(room: string): boolean {
        const panel = [...this.panels.values()].find(p => p.room?.toLowerCase() === room.toLowerCase());
        if (!panel) {
            return false;
        }
        this.reject(panel);
        this.drop(panel);
        return true;
    }

    /**
     * The room name cannot be used: the panel does not need to scan.
     *
     * @param panel the panel
     */
    private reject(panel: Panel): void {
        panel.rejected = true;
        if (this.options.scanner && this.connected && this.requested.delete(panel.mac)) {
            this.host.setPanelState(panel.mac, 'scannerRequested', false);
            this.publishOff(panel.mac, true);
        }
    }

    private drop(panel: Panel): void {
        panel.room = undefined;
        panel.online = false;
        panel.series.clear();
        this.host.setPanelState(panel.mac, 'online', false);
    }

    private onLwt(topic: string, payload: string, retained: boolean): void {
        for (const panel of this.panels.values()) {
            if (panel.info?.lwt !== topic) {
                continue;
            }
            if (payload === 'Online') {
                // a stored message says nothing about now: wait for the first message of the panel itself
                if (!retained) {
                    this.alive(panel);
                }
            } else if (payload === 'Offline') {
                this.setOnline(panel, false);
            }
        }
    }

    private alive(panel: Panel): void {
        panel.lastMessage = this.now();
        panel.live = true;
        this.prepare(panel);
        this.setOnline(panel, true);
    }

    private setOnline(panel: Panel, online: boolean): void {
        if (panel.online === online || panel.room === undefined) {
            return;
        }
        const now = this.now();
        panel.online = online;
        if (online) {
            if (panel.hold && panel.hold.until > now) {
                panel.hold.until = Math.max(panel.hold.until, now + RETURN_HOLD_MS);
            }
        } else {
            this.startHold(panel);
        }
        this.host.log.info(`Panel ${panel.room} is ${online ? 'online' : 'offline'}`);
        this.host.emit(`espresense/rooms/${panel.room}/status`, online ? 'online' : 'offline');
        this.host.setPanelState(panel.mac, 'online', online);
    }

    private startHold(panel: Panel): void {
        const now = this.now();
        if (!panel.hold || panel.hold.until <= now) {
            panel.hold = { since: now, until: now + OUTAGE_HOLD_MS };
        }
    }

    /**
     * Extra time a reading of a panel room may be old because the panel or the connection dropped out.
     *
     * @param room cleaned room id
     * @param ts time of the reading
     * @param validMs normal validity
     * @returns bonus in ms
     */
    holdBonus(room: string, ts: number, validMs: number): number {
        const hold = [...this.panels.values()].find(p => p.room === room)?.hold;
        // only readings that were still valid when the panel dropped out
        if (!hold || ts > hold.until || hold.since - ts > validMs) {
            return 0;
        }
        return Math.max(0, hold.until - ts - validMs);
    }

    private rebooted(panel: Panel): void {
        this.host.log.info(`Panel ${panel.room ?? panel.mac} was restarted`);
        panel.up = undefined;
        panel.confirmed = false;
        panel.cfgTries = 0;
        panel.cfgAt = this.now();
        panel.addresses.clear();
        if (panel.room !== undefined) {
            this.startHold(panel);
        }
    }

    private requestInfo(panel: Panel): void {
        const now = this.now();
        if (now - panel.infoRequested >= REPEAT_MS) {
            panel.infoRequested = now;
            this.host.requestInfo(panel.mac);
        }
    }

    private onStat(panel: Panel, message: Record<string, unknown>): void {
        const up = num(message.up);
        if (up !== undefined) {
            if (panel.up !== undefined && up < panel.up) {
                this.rebooted(panel);
                // the new boot time is no second restart
                if (panel.info) {
                    panel.info.boot = undefined;
                }
                // a live info message may have been lost
                panel.infoRequested = 0;
                this.requestInfo(panel);
            }
            panel.up = up;
        }
        const on = message.on === 1;
        panel.scanning = on;
        this.host.setPanelState(panel.mac, 'scanning', on);
        this.host.setPanelState(panel.mac, 'lost', num(message.lost) ?? 0);
        this.host.emit(`espresense/rooms/${panel.room}/telemetry`, {
            ip: panel.info?.ip ?? '',
            uptime: up ?? 0,
            firm: panel.info?.model || (panel.info?.driver ? 'nspanel' : 'scanner'),
            adverts: num(message.adv) ?? 0,
            seen: num(message.used) ?? 0,
            reported: num(message.rep) ?? 0,
            freeHeap: num(message.heap) ?? 0,
        });
        // optional: tells that cfg arrived also where no device is in range
        const epoch = num(message.e);
        if (epoch !== undefined && on) {
            this.checkEpoch(panel, epoch);
        }
        if (this.options.scanner) {
            if (!on && !panel.confirmed) {
                this.retryCfg(panel);
            }
        } else if (on && panel.offRetries > 0 && this.now() - panel.cfgAt > 1000) {
            panel.offRetries--;
            this.publishOff(panel.mac, false);
        }
    }

    // ---------------------------------------------------------------- cfg and epoch

    private nextEpoch(): void {
        this.epoch = Math.max(Math.floor(this.now() / 1000), this.epoch + 1);
        this.epochDue = undefined;
        this.host.saveEpoch(this.epoch);
        for (const panel of this.panels.values()) {
            panel.confirmed = false;
            panel.cfgTries = 0;
            for (const entry of panel.addresses.values()) {
                entry.sent = undefined;
            }
        }
    }

    /** Device settings changed: ask again for all decisions, several changes at once. */
    devicesChanged(): void {
        const now = this.now();
        const first = this.epochDue?.first ?? now;
        this.epochDue = { first, due: Math.min(now + EPOCH_DELAY_MS, first + EPOCH_DELAY_MAX_MS) };
    }

    /**
     * All panels report as often as they accept, e.g. while a walk is recorded. The stored cfg of the broker keeps the
     * configured values, so a panel or adapter that restarts is back to normal.
     *
     * @param on false: as configured
     * @returns a panel was told
     */
    setBoost(on: boolean): boolean {
        if (on === this.boosted) {
            return false;
        }
        this.boosted = on;
        let told = false;
        for (const panel of this.panels.values()) {
            panel.cfgTries = 0;
            // the same epoch: the panel takes over the values and keeps its decisions
            told = this.sendCfg(panel) || told;
        }
        return told;
    }

    /** How often the panels shall report now (ms). */
    private get reportMs(): number {
        return this.boosted ? panelReportMs(0) : this.options.reportMs;
    }

    private sendCfg(panel: Panel, retain = true): boolean {
        if (!this.options.scanner || !this.started || !this.connected || !panel.info || panel.rejected) {
            return false;
        }
        if (!this.requested.has(panel.mac)) {
            this.requested.add(panel.mac);
            this.host.setPanelState(panel.mac, 'scannerRequested', true);
        }
        panel.cfgAt = this.now();
        if (!panel.confirmed) {
            this.host.setPanelState(panel.mac, 'configConfirmed', false);
        }
        this.host.publish(
            `${PANEL_PREFIX}/${panel.mac}/cfg`,
            JSON.stringify({
                v: PROTOCOL_VERSION,
                e: this.epoch,
                on: 1,
                win: 75,
                iv: this.reportMs,
                // quiet: a lying device would else be reported only every 3 s
                quiet: this.boosted ? this.reportMs : Math.max(3000, this.reportMs),
                minrssi: -95,
                hits: 2,
                forget: 150,
                ...(panel.info.adv ? { adv: this.options.beaconS } : {}),
            }),
            retain && !this.boosted,
        );
        return true;
    }

    /**
     * cfg did not arrive: a retained message can get lost in the broker of the NSPanel adapter.
     *
     * @param panel the panel
     */
    private retryCfg(panel: Panel): void {
        const wait = Math.min(CFG_RETRY_MS * 2 ** panel.cfgTries, CFG_RETRY_MAX_MS);
        if (this.now() - panel.cfgAt < wait) {
            return;
        }
        panel.cfgTries++;
        this.host.log.debug(
            `Panel ${panel.room ?? panel.mac}: cfg not confirmed, sending it again (${panel.cfgTries})`,
        );
        this.sendCfg(panel, false);
        if (panel.cfgTries >= 5 && !panel.conflictWarned) {
            panel.conflictWarned = true;
            this.host.log.warn(
                `Panel ${panel.room} does not accept the configuration of this adapter. Does another program control the BLE scanner of this panel?`,
            );
        }
    }

    /** Scanner switched off: tell every panel once on which this adapter had switched it on. */
    private sendOff(): void {
        if (this.options.scanner || !this.started || !this.connected || !this.requested.size) {
            return;
        }
        this.epoch = Math.max(Math.floor(this.now() / 1000), this.epoch + 1);
        this.host.saveEpoch(this.epoch);
        for (const mac of this.requested) {
            let panel = this.panels.get(mac);
            if (!panel) {
                panel = new Panel(mac);
                this.panels.set(mac, panel);
            }
            panel.offRetries = 3;
            this.publishOff(mac, true);
            this.host.setPanelState(mac, 'scannerRequested', false);
        }
        this.requested.clear();
    }

    private publishOff(mac: string, retain: boolean): void {
        const panel = this.panels.get(mac);
        if (panel) {
            panel.cfgAt = this.now();
        }
        this.host.log.info(`Panel ${panel?.room ?? mac}: scanner switched off`);
        this.host.publish(
            `${PANEL_PREFIX}/${mac}/cfg`,
            JSON.stringify({ v: PROTOCOL_VERSION, e: this.epoch, on: 0 }),
            retain,
        );
    }

    /**
     * Compare the epoch of a message with the current one.
     *
     * @param panel the panel
     * @param epoch value of the message
     * @returns true if decisions for this message may be sent
     */
    private checkEpoch(panel: Panel, epoch: number): boolean {
        if (!this.options.scanner) {
            return false;
        }
        if (epoch === this.epoch) {
            if (!panel.confirmed) {
                panel.confirmed = true;
                panel.cfgTries = 0;
                panel.conflictWarned = false;
                this.host.setPanelState(panel.mac, 'configConfirmed', true);
            }
            return true;
        }
        panel.confirmed = false;
        this.retryCfg(panel);
        return false;
    }

    // ---------------------------------------------------------------- addresses and decisions

    private searching(): boolean {
        return !!this.search && this.now() < this.search.until;
    }

    private identity(address: BleAddress): Identity | undefined {
        const identity = address.identify(this.directory, this.options.refRssi);
        // a panel beacon keeps its own id, whatever alias or known address there is
        const beacon = identity && address.candidateId(id => panelBeaconKey(id) !== undefined);
        return beacon
            ? { ...identity, id: beacon, source: beacon, name: undefined, ambiguous: false, secret: false }
            : identity;
    }

    /**
     * Room of the panel that sends a beacon.
     *
     * @param id device id of the beacon
     * @returns undefined if it is no beacon of a panel in use
     */
    beaconRoom(id: string): string | undefined {
        const key = panelBeaconKey(id);
        return key === undefined
            ? undefined
            : [...this.panels.values()].find(p => !p.rejected && p.room !== undefined && p.mac.endsWith(key))?.room;
    }

    /**
     * Receivers hear each other: a node (it names its own beacon `node:<name>` in its settings) or the beacon of a panel.
     *
     * @param id device id
     * @returns undefined for an ordinary device, else whether the sender is a receiver in use
     */
    private receiver(id: string): boolean | undefined {
        if (id.startsWith('node:')) {
            return true;
        }
        return panelBeaconKey(id) === undefined ? undefined : this.beaconRoom(id) !== undefined;
    }

    private wanted(address: BleAddress): 0 | 1 {
        const identity = this.identity(address);
        if (!identity) {
            return 0;
        }
        const receiver = this.receiver(identity.id);
        if (receiver !== undefined) {
            return receiver ? 1 : 0;
        }
        return (this.options.selected.has(identity.id) && !identity.secret) || this.searching() ? 1 : 0;
    }

    private rule(panel: Panel, address: BleAddress, entry: PanelAddress): [string, number, number] {
        const wanted = this.wanted(address);
        entry.sent = wanted;
        entry.sentAt = this.now();
        const identity = this.identity(address);
        let ttl = 0;
        if (!identity) {
            ttl = UNKNOWN_TTL_S;
        } else if (
            wanted &&
            !this.options.selected.has(identity.id) &&
            this.receiver(identity.id) === undefined &&
            this.search
        ) {
            ttl = Math.max(1, Math.ceil((this.search.until - this.now()) / 1000));
        }
        this.host.log.debug(
            `Panel ${panel.room}: ${address.key} (${identity ? maskIrk(identity.id) : 'not recognised'}) -> ${wanted ? 'report' : 'ignore'}${ttl ? ` for ${ttl} s` : ''}`,
        );
        return [address.key, wanted, ttl];
    }

    private sendRules(panel: Panel, rules: [string, number, number][]): void {
        if (!this.options.scanner || !this.connected) {
            return;
        }
        for (const payload of buildRuleMessages(this.epoch, rules)) {
            this.host.publish(`${PANEL_PREFIX}/${panel.mac}/rule`, payload, false);
        }
    }

    private touch(panel: Panel, key: string): PanelAddress {
        const now = this.now();
        this.lastActivity.set(key, now);
        let entry = panel.addresses.get(key);
        if (!entry) {
            entry = { last: now };
            panel.addresses.set(key, entry);
        }
        entry.last = now;
        return entry;
    }

    private onNew(panel: Panel, message: Record<string, unknown>): void {
        const epoch = num(message.e);
        if (epoch === undefined || !Array.isArray(message.d)) {
            return;
        }
        const mayAnswer = this.checkEpoch(panel, epoch);
        const rules: [string, number, number][] = [];
        for (const item of message.d as unknown[]) {
            if (!Array.isArray(item)) {
                continue;
            }
            const [key, rssi, payload] = item as unknown[];
            if (typeof key !== 'string' || !/^[0-9a-f]{12}[0-3]$/.test(key) || typeof payload !== 'string') {
                continue;
            }
            let address = this.addresses.get(key);
            const before = address && this.identity(address)?.id;
            if (!address) {
                address = new BleAddress(key, this.now());
            }
            if (!address.addPacket(payload)) {
                this.host.log.debug(`Panel ${panel.room}: ${key} sent an unusable packet`);
                continue;
            }
            this.addresses.set(key, address);
            const entry = this.touch(panel, key);
            const identity = this.identity(address);
            if (identity && identity.id !== before) {
                this.host.log.debug(
                    `Address ${key} (${address.kind}): id ${maskIrk(identity.id)} from ${maskIrk(identity.source)}, rssi@1m ${identity.rssi1m} (${identity.rssi1mSource})${before ? `, was ${maskIrk(before)}` : ''}`,
                );
            }
            const value = num(rssi);
            if (value !== undefined && value < 20 && value >= -127) {
                this.noteHit(panel, address, value, this.now());
            }
            if (mayAnswer) {
                rules.push(this.rule(panel, address, entry));
            }
        }
        this.sendRules(panel, rules);
        this.sync();
    }

    private onRssi(panel: Panel, message: Record<string, unknown>): void {
        const epoch = num(message.e);
        if (epoch === undefined || !Array.isArray(message.d)) {
            return;
        }
        const mayAnswer = this.checkEpoch(panel, epoch);
        const now = this.now();
        const reportMs = num(message.iv) ?? 1000;
        // the epoch does not tell if a change of the rate arrived, or a restarted panel got the stored cfg again
        if (mayAnswer && message.iv !== undefined && reportMs !== this.reportMs && now - panel.cfgAt >= CFG_RETRY_MS) {
            this.sendCfg(panel);
        }
        const rules: [string, number, number][] = [];
        for (const item of message.d as unknown[]) {
            if (!Array.isArray(item)) {
                continue;
            }
            const [key, rawN, rawMedian, rawAge] = item as unknown[];
            const n = num(rawN);
            const median = num(rawMedian);
            const age = num(rawAge);
            if (
                typeof key !== 'string' ||
                !/^[0-9a-f]{12}[0-3]$/.test(key) ||
                n === undefined ||
                n < 1 ||
                median === undefined ||
                median < -127 ||
                median >= 20 ||
                age === undefined ||
                age < 0 ||
                age > DEVICE_TIMEOUT_MS
            ) {
                continue;
            }
            const entry = this.touch(panel, key);
            const address = this.addresses.get(key);
            if (!address) {
                // reported because of an old decision: ask for all packets again
                if (mayAnswer && now - (entry.asked ?? -Infinity) >= REPEAT_MS) {
                    entry.asked = now;
                    rules.push([key, 2, 0]);
                }
                continue;
            }
            const identity = this.identity(address);
            this.noteHit(panel, address, median, now - age);
            const report =
                identity &&
                (this.receiver(identity.id) ?? (!identity.secret && this.options.selected.has(identity.id)));
            if (identity && report) {
                this.feed(panel, address, identity, { t: now - age, rssi: median, n: Math.min(n, 1000) }, reportMs);
            } else if (mayAnswer && !this.wanted(address) && now - (entry.sentAt ?? -Infinity) >= REPEAT_MS) {
                // decision got lost or the search is over
                rules.push(this.rule(panel, address, entry));
            }
        }
        this.sendRules(panel, rules);
    }

    /** Send changed decisions without being asked. */
    private sync(): void {
        if (!this.options.scanner || !this.connected) {
            return;
        }
        const now = this.now();
        for (const panel of this.panels.values()) {
            if (!panel.online || !panel.confirmed || panel.room === undefined) {
                continue;
            }
            const rules: [string, number, number][] = [];
            for (const [key, entry] of panel.addresses) {
                const address = this.addresses.get(key);
                if (!address) {
                    continue;
                }
                const wanted = this.wanted(address);
                // an ignored receiver is never heard of again: push it however long ago it was asked
                const recent =
                    now - entry.last < PUSH_RECENT_MS || this.receiver(this.identity(address)?.id ?? '') !== undefined;
                if (wanted ? entry.sent !== 1 && recent : entry.sent === 1) {
                    rules.push(this.rule(panel, address, entry));
                }
            }
            this.sendRules(panel, rules);
        }
    }

    // ---------------------------------------------------------------- distance

    private feed(
        panel: Panel,
        address: BleAddress,
        identity: Identity,
        sample: { t: number; rssi: number; n: number },
        reportMs: number,
    ): void {
        const now = this.now();
        let series = panel.series.get(identity.id);
        if (!series) {
            series = {
                filter: new RssiFilter(this.options.rssiWindowMs),
                address,
                addressSeen: now,
                lastPacket: sample.t,
                pending: false,
                lastEmit: -Infinity,
                lastDistance: NaN,
                close: false,
                reportMs,
                n: 0,
            };
            panel.series.set(identity.id, series);
        }
        if (series.address !== address) {
            if (address.firstSeen < series.address.firstSeen && now - series.addressSeen < ADDRESS_SILENT_MS) {
                return;
            }
            this.host.log.debug(
                `Panel ${panel.room}: ${identity.id} now uses address ${address.key} instead of ${series.address.key}`,
            );
            series.address = address;
        }
        series.addressSeen = now;
        series.lastPacket = Math.max(series.lastPacket, sample.t);
        series.reportMs = reportMs;
        series.n += sample.n;
        series.pending = true;
        series.filter.add(sample);
        this.host.value(identity.id, panel.room ?? '', {
            raw: sample.rssi,
            rssi: sample.rssi + panel.settings.rxOffset,
            n: sample.n,
            t: sample.t,
            rssi1m: identity.rssi1m,
        });
        this.report(panel, identity.id, series);
    }

    private report(panel: Panel, id: string, series: Series): void {
        const now = this.now();
        const identity = this.identity(series.address);
        if (!series.pending || !identity || identity.id !== id || now - series.lastEmit < MIN_REPORT_MS) {
            return;
        }
        const { absorption, rxOffset, maxDistance } = panel.settings;
        const toDistance = (rssi: number): number => rssiToDistance(identity.rssi1m, rssi + rxOffset, absorption);
        const raw = series.filter.value;
        const distance = toDistance(raw);
        const fixed = this.receiver(id) !== undefined;
        // the comparison is written so that the first report (NaN) is always sent
        if (
            fixed
                ? now - series.lastEmit < RECEIVER_REPORT_MS
                : now - series.lastEmit < this.options.skipMs &&
                  Math.abs(distance - series.lastDistance) < this.options.skipDistance
        ) {
            return;
        }
        const rssi = raw + rxOffset;
        series.close = series.close ? rssi >= CLOSE_OFF_DBM : rssi > CLOSE_ON_DBM;
        // between receivers the signal level is measured, however far apart they are
        const outOfRange = !fixed && maxDistance > 0 && distance > maxDistance;
        this.host.log.debug(
            `Panel ${panel.room}: ${id} ${distance.toFixed(2)} m${outOfRange ? ` > max_distance ${maxDistance}, not reported` : ''} (address ${series.address.key}, ${series.n} packets, median ${series.filter.median} smoothed ${raw.toFixed(1)} offset ${rxOffset} dB, rssi@1m ${identity.rssi1m} from ${identity.rssi1mSource}, absorption ${absorption})`,
        );
        series.pending = false;
        series.n = 0;
        series.lastEmit = now;
        series.lastDistance = distance;
        if (outOfRange) {
            return;
        }
        const message: Record<string, unknown> = {
            mac: series.address.mac,
            id,
            ...(identity.name ? { name: identity.name } : {}),
            'rssi@1m': identity.rssi1m,
            rssi: round2(rssi),
            rawRssi: round2(raw),
            rssiVar: round2(series.filter.variance),
            distance: round2(distance),
            var: round2(series.filter.distanceVariance(toDistance)),
            int: Math.round(series.filter.interval(series.reportMs)),
        };
        if (series.close) {
            message.close = true;
        }
        this.host.emit(`espresense/devices/${id}/${panel.room}`, message);
    }

    /**
     * Change the settings of a panel room.
     *
     * @param room cleaned room id
     * @param change changed values
     * @returns false if the room is no panel
     */
    updateSettings(room: string, change: Partial<PanelSettings>): boolean {
        const panel = [...this.panels.values()].find(p => p.room === room);
        if (panel) {
            panel.settings = { ...panel.settings, ...change };
        }
        return !!panel;
    }

    /**
     * Offset of a panel.
     *
     * @param room cleaned room id
     * @returns the offset, undefined if the room is no panel
     */
    rxOffset(room: string): number | undefined {
        return [...this.panels.values()].find(p => p.room === room)?.settings.rxOffset;
    }

    /**
     * Would this panel hear a device?
     *
     * @param room cleaned room id
     * @returns false if its scanner is switched off
     */
    isScanning(room: string): boolean {
        return [...this.panels.values()].find(p => p.room === room)?.scanning !== false;
    }

    /** Rooms of all panels in use. */
    get rooms(): string[] {
        return [...this.panels.values()].map(p => p.room).filter(r => r !== undefined);
    }

    isPanelRoom(room: string): boolean {
        return [...this.panels.values()].some(p => p.room === room);
    }

    /** Panels that announced themselves, used or not. */
    get found(): { mac: string; name: string; room: string }[] {
        return [...this.panels.values()]
            .filter(p => p.info && p.live)
            .map(p => ({ mac: p.mac, name: p.info?.name ?? '', room: p.room ?? '' }));
    }

    // ---------------------------------------------------------------- search

    /**
     * Report all recognised devices for a limited time. The hits are kept in memory only.
     *
     * @param seconds duration
     * @returns the reason if it is not possible
     */
    startSearch(seconds: number): SearchError | undefined {
        if (!this.options.scanner) {
            return 'scannerOff';
        }
        if (!this.connected || !this.started) {
            return 'notConnected';
        }
        const panels = [...this.panels.values()].filter(p => p.online && p.room !== undefined);
        if (!panels.length) {
            return 'noPanels';
        }
        if (!this.searching()) {
            this.hits.clear();
            this.unknownHits.clear();
        }
        this.search = { until: this.now() + seconds * 1000, ended: false };
        this.host.log.info(`Device search started for ${seconds} s on ${panels.length} panel(s)`);
        // a new epoch makes the panels ask again for addresses that were ignored long ago
        this.nextEpoch();
        for (const panel of this.panels.values()) {
            this.sendCfg(panel);
        }
        return undefined;
    }

    /** End the search now. The hits stay until the next search. */
    stopSearch(): void {
        if (this.search && !this.search.ended) {
            this.search = { until: Math.min(this.search.until, this.now()), ended: true };
            this.host.log.info(
                `Device search finished: ${this.hits.size} devices, ${this.unknownHits.size} addresses not recognised`,
            );
            this.sync();
        }
    }

    private noteHit(panel: Panel, address: BleAddress, rssi: number, t: number): void {
        if (!this.searching()) {
            return;
        }
        const identity = this.identity(address);
        if (identity && this.receiver(identity.id) !== undefined) {
            return;
        }
        if (!identity) {
            if (this.unknownHits.size < MAX_ADDRESSES) {
                this.unknownHits.add(address.key);
            }
            return;
        }
        this.unknownHits.delete(address.key);
        const source = identity.source;
        const kind = source.includes(':') ? source.slice(0, source.indexOf(':')) : 'mac';
        // never show a key: all resolved devices without alias share one entry
        const id = identity.secret ? '' : identity.id;
        let hit = this.hits.get(id);
        if (!hit) {
            if (this.hits.size >= MAX_HITS) {
                const oldest = [...this.hits.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
                this.hits.delete(oldest[0]);
            }
            hit = {
                id,
                kind,
                ambiguous: false,
                selectable: !identity.secret && !id.includes('/'),
                panels: new Map(),
                lastSeen: t,
            };
            this.hits.set(id, hit);
        }
        hit.name = identity.name ?? hit.name;
        hit.kind = kind;
        hit.ambiguous = identity.ambiguous;
        hit.lastSeen = Math.max(hit.lastSeen, t);
        const before = hit.panels.get(panel.mac);
        // a little smoothing, otherwise the order of the list jumps
        hit.panels.set(panel.mac, {
            rssi: before && t - before.t < HIT_FRESH_MS ? (before.rssi + rssi) / 2 : rssi,
            t,
        });
    }

    /** Current result of the search, strongest first, ambiguous ids at the end. */
    get searchResult(): SearchResult {
        const now = this.now();
        const hits = [...this.hits.values()].map((hit): SearchHit & { fresh: boolean } => {
            const readings = [...hit.panels.entries()].map(([mac, r]) => ({ mac, ...r }));
            const newest = Math.max(...readings.map(r => r.t));
            // compare what was received at about the same time
            const current = readings.filter(r => newest - r.t < HIT_FRESH_MS).sort((a, b) => b.rssi - a.rssi)[0];
            return {
                id: hit.id,
                name: hit.name ?? '',
                kind: hit.kind,
                ambiguous: hit.ambiguous,
                selectable: hit.selectable,
                selected: this.options.selected.has(hit.id),
                panel: this.panels.get(current.mac)?.info?.name || this.panels.get(current.mac)?.room || current.mac,
                rssi: Math.round(current.rssi),
                age: Math.max(0, Math.round((now - hit.lastSeen) / 1000)),
                fresh: now - hit.lastSeen < HIT_FRESH_MS,
            };
        });
        hits.sort(
            (a, b) => Number(a.ambiguous) - Number(b.ambiguous) || Number(b.fresh) - Number(a.fresh) || b.rssi - a.rssi,
        );
        return {
            active: this.searching(),
            remaining: this.searching() && this.search ? Math.ceil((this.search.until - now) / 1000) : 0,
            hits: hits.map(({ fresh: _fresh, ...hit }) => hit),
            unknown: this.unknownHits.size,
            panels: [...this.panels.values()]
                .filter(p => p.online && p.room !== undefined)
                .map(p => p.info?.name || p.room || p.mac),
        };
    }

    // ---------------------------------------------------------------- clock

    /** Call once per second. */
    tick(): void {
        const now = this.now();
        if (this.search && !this.search.ended && now >= this.search.until) {
            this.stopSearch();
        }
        if (this.started && this.epochDue && now >= this.epochDue.due) {
            this.epochDue = undefined;
            if (this.options.scanner) {
                this.host.log.debug('Devices changed: new epoch');
                this.nextEpoch();
                for (const panel of this.panels.values()) {
                    this.sendCfg(panel);
                }
            }
        }
        for (const panel of this.panels.values()) {
            if (this.connected && panel.online && now - panel.lastMessage > PANEL_TIMEOUT_MS) {
                this.setOnline(panel, false);
            }
            for (const [id, series] of panel.series) {
                if (now - series.lastPacket > DEVICE_TIMEOUT_MS) {
                    panel.series.delete(id);
                } else if (panel.room !== undefined) {
                    this.report(panel, id, series);
                }
            }
        }
        this.sync();
        if (now - this.lastPrune >= 60_000) {
            this.lastPrune = now;
            this.prune(now);
        }
    }

    private prune(now: number): void {
        for (const [key, last] of this.lastActivity) {
            if (now - last > ADDRESS_TTL_MS) {
                this.lastActivity.delete(key);
            }
        }
        if (this.lastActivity.size > MAX_ADDRESSES) {
            const oldest = [...this.lastActivity.entries()].sort((a, b) => a[1] - b[1]);
            for (const [key] of oldest.slice(0, this.lastActivity.size - MAX_ADDRESSES)) {
                this.lastActivity.delete(key);
            }
        }
        for (const key of this.addresses.keys()) {
            if (!this.lastActivity.has(key)) {
                this.addresses.delete(key);
            }
        }
        for (const panel of this.panels.values()) {
            for (const key of panel.addresses.keys()) {
                if (!this.lastActivity.has(key)) {
                    panel.addresses.delete(key);
                }
            }
        }
    }

    /** Sizes of the tables, for the log and tests. */
    get sizes(): { addresses: number; perPanel: number; series: number; hits: number } {
        const panels = [...this.panels.values()];
        return {
            addresses: this.addresses.size,
            perPanel: Math.max(0, ...panels.map(p => p.addresses.size)),
            series: panels.reduce((sum, p) => sum + p.series.size, 0),
            hits: this.hits.size,
        };
    }

    private warnOnce(key: string, message: string): void {
        if (!this.warned.has(key)) {
            this.warned.add(key);
            this.host.log.warn(message);
        }
    }
}
