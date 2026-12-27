import { tuningOf } from './tuning';
import type { Espresense } from '../main';
import { genericStateObjects, panelStateObjects, statesObjects } from './definition';
import { DeviceDirectory } from './ble-identify';
import { BaseClass } from './library';
import { PanelConnection, SharedPanelLink, type PanelConnectionEvents, type PanelLink } from './panel-mqtt';
import {
    defaultPanelOptions,
    panelBeaconS,
    panelReportMs,
    defaultPanelSettings,
    PanelManager,
    type PanelSettings,
    type PanelStateValues,
} from './panel-manager';

/** Wait after the first connection: device settings and node names have to arrive first. */
const WARM_UP_MS = 5000;
/** Go on without the first connection after this time. */
const WARM_UP_MAX_MS = 30_000;
const SEARCH_MAX_S = 900;

/** Settings of a panel room, handled by the adapter itself: state -> setting */
const ROOM_SETTINGS: { state: 'absorption' | 'rx_offset_rssi' | 'max_distance'; key: keyof PanelSettings }[] = [
    { state: 'absorption', key: 'absorption' },
    { state: 'rx_offset_rssi', key: 'rxOffset' },
    { state: 'max_distance', key: 'maxDistance' },
];

/**
 * Room id from a name: umlauts are written out, everything not allowed becomes _.
 *
 * @param name name of the panel
 * @returns the id, maybe empty
 */
export function roomId(name: string): string {
    const map: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };
    return name
        .normalize('NFC')
        .replace(/[äöüÄÖÜß]/g, c => map[c])
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^0-9A-Za-z_-]+/g, '_')
        .replace(/^_+|_+$/g, '');
}

/**
 * Parse the additional keys of the adapter configuration: `<key>=<device id>`, separated by spaces, commas or semicolons.
 *
 * @param text the field
 * @returns valid entries and the number of unusable ones
 */
export function parseIrks(text: string | undefined): { irks: { irk: string; id: string }[]; invalid: number } {
    const irks: { irk: string; id: string }[] = [];
    let invalid = 0;
    for (const part of (text ?? '').split(/[\s,;]+/).filter(Boolean)) {
        const match = /^(?:irk:)?([0-9a-f]{32})=([^=]+)$/i.exec(part);
        if (match && !/irk:/i.test(match[2])) {
            irks.push({ irk: match[1].toLowerCase(), id: match[2] });
        } else {
            invalid++;
        }
    }
    return { irks, invalid };
}

/**
 * Parse the list of known addresses.
 *
 * @param text addresses with or without colons, separated by spaces, commas or semicolons
 * @returns 12 hex characters each
 */
export function parseMacs(text: string | undefined): Set<string> {
    return new Set(
        (text ?? '')
            .toLowerCase()
            .split(/[\s,;]+/)
            .map(m => m.replace(/[:-]/g, ''))
            .filter(m => /^[0-9a-f]{12}$/.test(m)),
    );
}

/** Folder of the states, `panels` up to 2.1 */
const FOLDER = 'scanners';
const CONNECTION_STATE = 'info.scannerConnection';

/**
 * Do both connections lead to the same broker? Then one of them is enough, and every message arrives only once.
 *
 * @param a address and port of one connection
 * @param a.host its address
 * @param a.port its port
 * @param b the other one
 * @param b.host its address
 * @param b.port its port
 * @returns true for the same address and port
 */
export function sameBroker(a: { host: string; port: number }, b: { host: string; port: number }): boolean {
    const host = (h: string): string => {
        const name = h.trim().toLowerCase();
        return name === 'localhost' || name === '::1' ? '127.0.0.1' : name;
    };
    return Number(a.port) === Number(b.port) && !!host(a.host) && host(a.host) === host(b.host);
}

/**
 * The states were called panels.* and info.panelConnection up to 2.1: take over what the adapter needs from them
 * (rooms, the scanner that was switched on, the number of the configuration) and remove the old objects.
 *
 * @param adapter the adapter
 */
export async function migratePanelStates(adapter: Espresense): Promise<void> {
    const { library } = adapter;
    const old = library.getStates('^panels\\.');
    for (const [id, state] of Object.entries(old)) {
        const [, mac, key] = id.split('.');
        const value = state?.val;
        if (value === undefined || value === null) {
            continue;
        }
        if (mac === 'epoch' && key === undefined) {
            await library.writedp(
                `${FOLDER}.epoch`,
                value,
                library.cloneGenericObject(panelStateObjects.epoch) as ioBroker.StateObject,
            );
        } else if (key === 'room' || key === 'scannerRequested') {
            await library.writedp(`${FOLDER}`, undefined, genericStateObjects.panels);
            await library.writedp(
                `${FOLDER}.${mac}`,
                undefined,
                library.cloneGenericObject(panelStateObjects._channel) as ioBroker.DeviceObject,
            );
            await library.writedp(
                `${FOLDER}.${mac}.${key}`,
                value,
                library.cloneGenericObject(panelStateObjects[key]) as ioBroker.StateObject,
            );
        }
    }
    if (Object.keys(old).length || (await adapter.getObjectAsync('panels'))) {
        adapter.log.info(`The states below panels are called ${FOLDER} now, the old ones are removed`);
        await library.deleteTree('panels');
    }
    if (await adapter.getObjectAsync('info.panelConnection')) {
        await library.deleteTree('info.panelConnection');
    }
}

/**
 * Connects the scanners (NSPanels and devices with their own firmware) with the adapter: states, rooms, admin. Only
 * exists if one of their two ways is enabled.
 */
export class PanelBridge extends BaseClass {
    private readonly manager: PanelManager;
    /** own connection for the NSPanels */
    private connection: PanelConnection | undefined;
    /** the connection of the adapter, for devices with their own firmware */
    private shared: SharedPanelLink | undefined;
    /** the way the last message of a scanner came */
    private readonly route = new Map<string, PanelLink>();
    /** the way of the message that is being processed */
    private current: PanelLink | undefined;
    private timer: ioBroker.Interval | undefined;
    private readonly startedAt = Date.now();
    private firstConnection: number | undefined;
    /** names of real nodes, lower case */
    private readonly nodes = new Set<string>();
    /** last room per panel, also those of earlier runs */
    private readonly rooms = new Map<string, string>();

    constructor(adapter: Espresense) {
        super(adapter, 'panels');
        const config = adapter.config;
        const requested = new Set<string>();
        for (const [id, state] of Object.entries(this.library.getStates(`^${FOLDER}\\.`))) {
            const [, mac, key] = id.split('.');
            if (key === 'room' && typeof state?.val === 'string' && state.val) {
                this.rooms.set(mac, state.val);
            } else if (key === 'scannerRequested' && state?.val === true) {
                requested.add(mac);
            }
        }
        const { irks, invalid } = parseIrks(config.panelsIrks);
        if (invalid) {
            this.log.warn(
                `${invalid} additional key(s) ignored: the form is <32 hex characters>=<device id>, e.g. ...=phone:tim`,
            );
        }
        const positive = (value: unknown, def: number): number => (Number(value) > 0 ? Number(value) : def);
        const refRssi = Number(config.panelsRefRssi);
        const tuning = tuningOf(config);
        const lastEpoch = Number(this.library.readdb(`${FOLDER}.epoch`)?.val ?? 0);
        this.manager = new PanelManager(
            {
                log: this.log,
                publish: (topic, payload, retain) =>
                    this.linksOf(topic.split('/')[1]).forEach(link => link.publish(topic, payload, retain)),
                requestInfo: mac => this.linksOf(mac).forEach(link => link.requestInfo(mac)),
                watchLwt: topic => (this.current ? [this.current] : this.links).forEach(link => link.watchLwt(topic)),
                emit: (topic, message) => {
                    adapter
                        .handleMessage(topic, message, true, true)
                        .catch(e => this.log.error(`handleMessage ${topic}: ${e}`));
                },
                value: (device, room, value) => adapter.onPanelValue(device, room, value),
                prepareRoom: (mac, name) => this.prepareRoom(mac, name),
                setPanelState: (mac, key, value) => this.writePanelState(mac, key, value),
                saveEpoch: epoch => {
                    this.write(`${FOLDER}.epoch`, epoch, panelStateObjects.epoch);
                },
            },
            {
                scanner: config.panelsScanner === true,
                selected: new Set((config.selectedDevices ?? []).map(d => d.id)),
                refRssi: Number.isFinite(refRssi) && refRssi < 0 ? refRssi : defaultPanelOptions.refRssi,
                // the profile counts for nodes and panels, without one the panels have their own settings
                rssiWindowMs: positive(tuning?.windowMs ?? config.panelsRssiWindowMs, defaultPanelOptions.rssiWindowMs),
                skipMs: tuning
                    ? Math.max(tuning.skipMs, 1000)
                    : positive(config.panelsSkipMs, defaultPanelOptions.skipMs),
                skipDistance: positive(tuning?.distance ?? config.panelsSkipDistance, defaultPanelOptions.skipDistance),
                reportMs: panelReportMs(tuning?.skipMs),
                beaconS: panelBeaconS(config.panelsBeacon),
            },
            new DeviceDirectory(parseMacs(config.panelsKnownMacs), irks),
            Number.isFinite(lastEpoch) ? lastEpoch : 0,
            requested,
        );
        // rooms of earlier runs that belong to no panel are real nodes
        const panelRooms = new Set([...this.rooms.values()].map(r => r.toLowerCase()));
        for (const id of Object.keys(this.library.getStates('^rooms\\.'))) {
            const room = id.split('.')[1]?.toLowerCase();
            if (room && !panelRooms.has(room) && !adapter.learning.isStandalone(id.split('.')[1])) {
                this.nodes.add(room);
            }
        }
    }

    /** Create the states and connect. */
    async start(): Promise<void> {
        const config = this.adapter.config;
        await this.library.writedp(CONNECTION_STATE, false, panelStateObjects.connection);
        await this.library.writedp(FOLDER, undefined, genericStateObjects.panels);
        const host = (config.panelsIp || '').trim();
        const port = Number(config.panelsPort);
        const own = config.panelsEnabled === true;
        const ownValid = !!host && Number.isInteger(port) && port >= 1 && port <= 65535;
        if (own && !ownValid) {
            this.log.error('The connection to the NSPanels is enabled, but address or port are missing or invalid');
        }
        const first = {
            host: config.MQTTUseServer ? '127.0.0.1' : config.MQTTServerIp || '',
            port: Number(config.MQTTServerPort),
        };
        // both ways to one broker: the own connection takes it all, every message arrives once
        const useShared = config.panelsOwnFirmware === true && !(own && ownValid && sameBroker({ host, port }, first));
        if (!useShared && !(own && ownValid)) {
            return;
        }
        if (!(config.selectedDevices ?? []).length) {
            this.log.info('No device is selected: the panels report nothing. Use the device search in the settings');
        }
        if (config.panelsScanner !== true) {
            this.log.info('The BLE scanner of the panels is switched off: the adapter only listens');
        }
        this.timer = this.adapter.setInterval(() => this.tick(), 1000);
        const client = this.adapter.mqttClient;
        if (useShared && client) {
            this.log.info('Scanners with their own firmware are expected on the MQTT connection of the adapter');
            const shared: SharedPanelLink = new SharedPanelLink(
                client.client,
                this.eventsOf((): PanelLink => shared),
            );
            this.shared = shared;
            client.other = (topic, payload, retained) => shared.receive(topic, payload, retained);
        }
        if (!own || !ownValid) {
            return;
        }
        const connection: PanelConnection = new PanelConnection(
            {
                host,
                port,
                username: config.panelsUsername || '',
                password: config.panelsPassword || '',
                tls: config.panelsTls !== false,
                rejectUnauthorized: config.panelsVerifyTls !== false,
                // differs from the first connection: a broker allows every id only once
                clientId: `${this.adapter.namespace}_panels`,
            },
            this.eventsOf((): PanelLink => connection),
        );
        this.connection = connection;
    }

    private get links(): PanelLink[] {
        return [this.connection, this.shared].filter(l => l !== undefined);
    }

    /**
     * The way to a scanner, both ways if it was not heard yet.
     *
     * @param mac the scanner
     * @returns one or two links
     */
    private linksOf(mac: string): PanelLink[] {
        const link = this.route.get(mac);
        return link ? [link] : this.links;
    }

    /**
     * What a connection reports, for the manager that knows only one.
     *
     * @param self the link these events belong to, it does not exist yet when this is called
     * @returns the callbacks
     */
    private eventsOf(self: () => PanelLink): PanelConnectionEvents {
        const mine = (mac: string): boolean => this.route.get(mac) === self();
        const other = (): boolean => this.links.some(l => l !== self() && l.isConnected);
        return {
            log: this.log,
            onConnected: () => {
                this.write(CONNECTION_STATE, true, panelStateObjects.connection);
                this.manager.onConnected(other() ? mine : undefined);
            },
            onDisconnected: () => {
                if (other()) {
                    this.manager.onDisconnected(mine);
                } else {
                    this.write(CONNECTION_STATE, false, panelStateObjects.connection);
                    this.manager.onDisconnected();
                }
            },
            onMessage: (topic, payload, retained) => {
                const [prefix, mac] = topic.split('/');
                if (prefix === 'nlui-ble' && mac && this.route.get(mac) !== self() && this.route.size < 1000) {
                    this.route.set(mac, self());
                }
                this.current = self();
                try {
                    this.manager.onMessage(topic, payload, retained);
                } catch (e) {
                    this.log.error(`Message on ${topic}: ${String(e)}`);
                } finally {
                    this.current = undefined;
                }
            },
        };
    }

    private tick(): void {
        const now = Date.now();
        if (this.adapter.mqttClient?.client.connected) {
            this.firstConnection ??= now;
        }
        if (
            (this.firstConnection !== undefined && now - this.firstConnection >= WARM_UP_MS) ||
            now - this.startedAt >= WARM_UP_MAX_MS
        ) {
            this.manager.start();
        }
        this.manager.tick();
    }

    private write(id: string, value: ioBroker.StateValue, definition: ioBroker.StateObject): void {
        this.library
            .writedp(id, value, this.library.cloneGenericObject(definition) as ioBroker.StateObject)
            .catch(e => this.log.warn(`Writing ${id} failed: ${e}`));
    }

    private writePanelState<K extends keyof PanelStateValues>(mac: string, key: K, value: PanelStateValues[K]): void {
        if (!this.library.readdb(`${FOLDER}.${mac}`)) {
            this.library
                .writedp(
                    `${FOLDER}.${mac}`,
                    undefined,
                    this.library.cloneGenericObject(panelStateObjects._channel) as ioBroker.DeviceObject,
                )
                .catch(e => this.log.warn(`Writing ${FOLDER}.${mac} failed: ${e}`));
        }
        this.write(`${FOLDER}.${mac}.${key}`, value, panelStateObjects[key]);
    }

    // ---------------------------------------------------------------- rooms

    private async prepareRoom(
        mac: string,
        suggestedName: string,
    ): Promise<{ room: string; settings: PanelSettings } | undefined> {
        const configured = (this.adapter.config.panels ?? []).find(p => parseMacs(p.mac).has(mac))?.name?.trim();
        const before = this.rooms.get(mac);
        // a room once used stays, also if the name on the panel changes; the admin table has priority
        const room = configured ? roomId(configured) : before || roomId(suggestedName) || mac;
        const name = configured || suggestedName || room;
        if (!room) {
            this.log.warn(`Panel ${mac}: "${configured}" is no usable room name, the panel is not used`);
            return undefined;
        }
        if (this.nodes.has(room.toLowerCase())) {
            this.log.warn(
                `Panel ${mac} is not used: the room "${room}" belongs to an ESPresense node. Enter another room name in the settings, or delete the objects below rooms.${room} and restart the adapter if this node no longer exists`,
            );
            return undefined;
        }
        // panels that no longer exist do not block their old name
        const found = new Set(this.manager.found.map(p => p.mac));
        const owner = [...this.rooms.entries()].find(
            ([other, r]) =>
                other !== mac &&
                found.has(other) &&
                r.toLowerCase() === room.toLowerCase() &&
                this.isCurrentRoom(other, r),
        );
        if (owner) {
            this.log.warn(
                `Panel ${mac} is not used: panel ${owner[0]} already has the room "${room}". Enter a room name for each panel in the settings`,
            );
            return undefined;
        }
        this.rooms.set(mac, room);
        // before the objects are written: a room learned without receiver becomes the room of this panel
        await this.adapter.receiverAppeared(room);
        this.adapter.setRoomName(room, name);
        await this.library.writedp(`rooms.${room}`, undefined, {
            ...(this.library.cloneGenericObject(statesObjects.rooms._channel) as ioBroker.DeviceObject),
            common: { name },
        });
        if (before && before !== room) {
            await this.moveRoom(before, room);
            this.adapter.roomEnums.rename(before, room);
        }
        this.adapter.roomEnums.register(room);
        const settings = { ...defaultPanelSettings };
        for (const { state, key } of ROOM_SETTINGS) {
            // read the state itself: the library does not keep the value 0 over a restart
            const value = (await this.adapter.getStateAsync(`rooms.${room}.${state}`))?.val;
            if (typeof value === 'number' && (key !== 'absorption' || value > 0)) {
                settings[key] = value;
            }
            await this.library.writedp(
                `rooms.${room}.${state}`,
                settings[key],
                this.library.cloneGenericObject(statesObjects.rooms[state]) as ioBroker.StateObject,
            );
        }
        return { room, settings };
    }

    /**
     * Does a panel (still) use this room? A name from an earlier run may have been changed in the settings.
     *
     * @param mac the panel
     * @param room its last room
     * @returns true if the room is taken
     */
    private isCurrentRoom(mac: string, room: string): boolean {
        const configured = (this.adapter.config.panels ?? []).find(p => parseMacs(p.mac).has(mac))?.name?.trim();
        return !configured || roomId(configured) === room;
    }

    private async moveRoom(from: string, to: string): Promise<void> {
        this.log.info(`Panel room ${from} is now called ${to}`);
        for (const key of ['positionsArray', 'max_distance_ioBroker', ...ROOM_SETTINGS.map(s => s.state)] as const) {
            const value = (await this.adapter.getStateAsync(`rooms.${from}.${key}`))?.val;
            if (value !== undefined && value !== null) {
                await this.library.writedp(
                    `rooms.${to}.${key}`,
                    value,
                    this.library.cloneGenericObject(statesObjects.rooms[key]) as ioBroker.StateObject,
                );
            }
        }
        this.adapter.roomDB[to] = this.adapter.roomDB[from];
        delete this.adapter.roomDB[from];
        this.adapter.house.renameReceiver(from, to);
        this.adapter.learning.renameReceiver(from, to);
        // another panel may have taken over the old name in the meantime
        if (![...this.rooms.values()].includes(from)) {
            await this.library.deleteTree(`rooms.${from}`);
        }
    }

    /**
     * All panels report as often as they can, e.g. while a walk is recorded.
     *
     * @param on false: as configured
     * @returns a panel was told
     */
    boost(on: boolean): boolean {
        return this.manager.setBoost(on);
    }

    isPanelRoom(room: string): boolean {
        return this.manager.isPanelRoom(room);
    }

    /**
     * Room of the panel that sends a beacon.
     *
     * @param id device id of the beacon
     * @returns undefined if it is no beacon of a panel in use
     */
    beaconRoom(id: string): string | undefined {
        return this.manager.beaconRoom(id);
    }

    isScanning(room: string): boolean {
        return this.manager.isScanning(room);
    }

    /** Rooms of all panels in use. */
    get panelRooms(): string[] {
        return this.manager.rooms;
    }

    rxOffset(room: string): number | undefined {
        return this.manager.rxOffset(room);
    }

    /**
     * Extra time for readings of a panel that dropped out.
     *
     * @param room cleaned room id
     * @param ts time of the reading
     * @param validMs normal validity
     * @returns bonus in ms
     */
    holdBonus(room: string, ts: number, validMs: number): number {
        return this.manager.holdBonus(room, ts, validMs);
    }

    /**
     * The node was removed, a panel may take its room name.
     *
     * @param room cleaned room id
     */
    forgetNode(room: string): void {
        this.nodes.delete(room.toLowerCase());
    }

    /**
     * Message of the first connection: device settings and the names of real nodes.
     *
     * @param topic the topic
     * @param message the parsed payload
     */
    onNodeMessage(topic: string, message: unknown): void {
        const [, kind, key, sub, last] = topic.split('/');
        if (kind === 'settings' && key && sub === 'config' && last === undefined) {
            if (this.manager.directory.set(key, message)) {
                this.manager.devicesChanged();
            }
            return;
        }
        const node = kind === 'rooms' && last !== 'set' ? key : kind === 'devices' ? sub : undefined;
        if (!node || node === '*' || message === '') {
            return;
        }
        const room = this.library.cleandp(node, false, true);
        if (this.nodes.has(room.toLowerCase())) {
            return;
        }
        this.nodes.add(room.toLowerCase());
        if (this.manager.releaseRoom(room)) {
            this.log.warn(
                `The ESPresense node "${room}" has the same name as a panel. The panel is no longer used, enter another room name in the settings`,
            );
        }
    }

    /**
     * The user changed a state of a panel room.
     *
     * @param id state id without namespace
     * @param value new value
     * @returns true if the state was handled here
     */
    async onRoomState(id: string, value: ioBroker.StateValue): Promise<boolean> {
        const [, room, ...rest] = id.split('.');
        if (!id.startsWith('rooms.') || !this.isPanelRoom(room)) {
            return false;
        }
        const state = rest.join('.');
        if (state === 'roomEnum' || state === 'positionsArray' || state === 'max_distance_ioBroker') {
            return false;
        }
        const setting = ROOM_SETTINGS.find(s => s.state === state);
        const number = Number(value);
        if (!setting) {
            this.log.warn(`${id} has no effect: ${room} is a panel, not an ESPresense node`);
        } else if (value === null || !Number.isFinite(number) || (setting.key === 'absorption' && number <= 0)) {
            this.log.warn(`${id}: ${JSON.stringify(value)} is no valid value`);
        } else {
            this.manager.updateSettings(room, { [setting.key]: number });
            await this.library.writedp(id, number, undefined, true);
        }
        return true;
    }

    // ---------------------------------------------------------------- admin

    /**
     * Commands of the admin component.
     *
     * @param command the command
     * @param message its data
     * @returns the answer
     */
    onAdminCommand(command: string, message: unknown): unknown {
        if (command === 'panelSearchStart') {
            const seconds = Number((message as { seconds?: unknown } | undefined)?.seconds);
            const error = this.manager.startSearch(
                Number.isFinite(seconds) ? Math.min(Math.max(Math.round(seconds), 10), SEARCH_MAX_S) : 300,
            );
            if (error) {
                return { error: `panelError_${error}` };
            }
        } else if (command === 'panelSearchStop') {
            this.manager.stopSearch();
        }
        return this.manager.searchResult;
    }

    /** Room table for the admin: the configured rows plus all panels found. */
    get roomTable(): { mac: string; name: string }[] {
        const rows = (this.adapter.config.panels ?? []).map(p => ({ mac: p.mac, name: p.name }));
        for (const panel of this.manager.found) {
            if (!rows.some(r => parseMacs(r.mac).has(panel.mac))) {
                rows.push({ mac: panel.mac, name: panel.name || panel.room });
            }
        }
        return rows;
    }

    destroy(): void {
        this.unload = true;
        if (this.timer) {
            this.adapter.clearInterval(this.timer);
        }
        // the panels must not go on reporting everything
        this.manager.stopSearch();
        if (this.adapter.mqttClient && this.shared) {
            this.adapter.mqttClient.other = undefined;
        }
        this.links.forEach(link => link.destroy());
    }
}
