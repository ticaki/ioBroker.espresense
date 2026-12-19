/*
 * Created with @iobroker/create-adapter v2.5.0
 */

// The adapter-core module gives you access to the core ioBroker functions
// you need to create an adapter
import * as utils from '@iobroker/adapter-core';
import type { LibraryStateVal } from './lib/library.js';
import { Library } from './lib/library.js';
import { MQTTClientClass, MQTTServerClass } from './lib/mqtt.js';
import { genericStateObjects, statesObjects } from './lib/definition.js';
import 'source-map-support/register';
import { multilaterate, PositionFilter, type Measurement } from './lib/positioning.js';
import {
    defaultRoomAssignmentOptions,
    NOT_HOME,
    RoomAssignment,
    type RoomAssignmentOptions,
    type RoomReading,
} from './lib/room-assignment.js';
import { defaultPresenceOptions, Presence } from './lib/presence.js';
import { maskIrk } from './lib/ble-identify.js';
import { fetchPanelAccess } from './lib/panel-access.js';
import { PanelBridge } from './lib/panel-bridge.js';
import { weightedMedian } from './lib/rssi-filter.js';

/** Extra age a reading may have when its node was restarted by the adapter (restart takes ~6 s). */
const RESTART_BONUS_MS = 15_000;

// Load your modules here, e.g.:
// import * as fs from "node:fs";

export class Espresense extends utils.Adapter {
    library: Library;
    unload: boolean = false;
    mqttClient: MQTTClientClass | undefined;
    mqttServer: MQTTServerClass | undefined;
    namedDevices: { [key: string]: string } = Object.create(null);
    timeout: ioBroker.Timeout | undefined = undefined;
    startDelay: ioBroker.Timeout | undefined = undefined;
    unseenCheckTime: number = 5000;
    deviceDB: { [id: string]: { name: string; lc: number } } = Object.create(null);
    delayedMessages: { [key: string]: any } = Object.create(null);
    roomDB: { [key: string]: [number, number, number] | undefined } = Object.create(null);
    calculateDelayTimeout: { [key: string]: ioBroker.Timeout | undefined } = Object.create(null);
    private mqttHandleIntervalMs: number = 0;
    private unseenTimeMs: number = 0;
    private positionFilters: { [device: string]: PositionFilter } = Object.create(null);
    /** ESPresense settings per cleaned settings id: original MQTT key and last config JSON. */
    private settingsConfigs: { [cleanId: string]: { key: string; config: Record<string, any> } } = Object.create(null);
    /** Device alias (config.id, e.g. phone:iphone-tim) -> original settings key (e.g. irk:...). */
    private settingsKeyByAlias: { [alias: string]: string } = Object.create(null);
    /** Cleaned device id below devices. -> id as used by ESPresense. */
    private rawDeviceIds: { [cleanId: string]: string } = Object.create(null);
    /** Running calibrations, key = `${device}.${room}`. */
    private calibrations: { [key: string]: { value: number; weight: number }[] } = Object.create(null);
    /** Room assignment per cleaned device id. */
    private roomAssignments: { [device: string]: RoomAssignment } = Object.create(null);
    /** Latest distance per room (node), per cleaned device id. Kept in memory: the garbage collector resets the states. */
    private roomReadings: { [device: string]: { [room: string]: { distance: number; ts: number } } } =
        Object.create(null);
    private roomOptions: RoomAssignmentOptions = defaultRoomAssignmentOptions;
    private lastRoomDistance: { [device: string]: number | null } = Object.create(null);
    /** Room shown in devices.<id>.room (NOT_HOME while away with coming-home active). */
    private effectiveRooms: { [device: string]: string } = Object.create(null);
    private presences: { [device: string]: Presence } = Object.create(null);
    private presenceOptions = defaultPresenceOptions;
    /** Time of the last restart command sent by the adapter, per cleaned room id ('*' = all rooms). */
    private restartedAt: { [room: string]: number } = Object.create(null);
    private firmwareWarned: Set<string> = new Set();
    private roomInterval: ioBroker.Interval | undefined = undefined;
    /** NSPanels as BLE receivers, only if the panel connection is enabled */
    private panels: PanelBridge | undefined;

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({
            ...options,
            name: 'espresense',
        });
        this.library = new Library(this);
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    private async onReady(): Promise<void> {
        // Reset the connection indicator during startup
        await this.setState('info.connection', false, true);
        await this.library.init();
        this.log.info(`Starting ${this.name} adapter v${this.version}`);
        await this.library.initStates(await this.getStatesAsync('*'));
        this.library.defaults.updateStateOnChangeOnly = false;

        await this.library.writedp('devices', undefined, genericStateObjects.devices);
        await this.library.writedp('rooms', undefined, genericStateObjects.rooms);
        await this.library.writedp('settings', undefined, genericStateObjects.settings);
        await this.library.writedp('global', undefined, genericStateObjects.global);
        // node-local values that make no sense as a command to all nodes
        const notGlobal = ['max_distance_ioBroker', 'positionsArray', 'status', 'name', 'enroll', 'output'];
        for (const id of notGlobal) {
            if (this.library.readdb(`global.${id}`)) {
                await this.library.deleteTree(`global.${id}`);
            }
        }
        for (const id in statesObjects.rooms) {
            //@ts-expect-error id is keyof
            const obj = statesObjects.rooms[id];
            if (obj && obj.common && obj.common.write === true && !notGlobal.includes(id)) {
                const val = this.library.readdb(`global.${id}`);
                if (val == undefined) {
                    const val: any =
                        obj.common.type == 'string'
                            ? ''
                            : obj.common.type == 'number'
                              ? null // -1 would violate min of e.g. forget_ms
                              : obj.common.type == 'boolean'
                                ? false
                                : null;
                    await this.library.writedp(`global.${id}`, val, obj, false);
                }
            }
        }
        const temp = this.library.readdb('deviceDB');
        if (temp && temp.val && typeof temp.val == 'string') {
            this.deviceDB = Object.assign(Object.create(null), JSON.parse(temp.val));
        }
        await this.subscribeStatesAsync('devices.*');
        await this.subscribeStatesAsync('rooms.*');
        await this.subscribeStatesAsync('global.*');
        await this.subscribeStatesAsync('settings.*');
        if (this.config.doorSensorId) {
            await this.subscribeForeignStatesAsync(this.config.doorSensorId);
        }
        this.namedDevices = {};
        //check config
        let testIt: any = this.config.MQTTServerIp;
        if ((testIt == '' || typeof testIt != 'string') && !this.config.MQTTUseServer) {
            this.log.error(`Invalid configuration mqtt server ip has unexpected value: ${testIt}`);
            return;
        }
        // the admin autocomplete may store the port as a string
        testIt = Number(this.config.MQTTServerPort);
        this.config.MQTTServerPort = testIt;
        if (!Number.isInteger(testIt) || testIt <= 1023 || testIt > 65535) {
            this.log.error(`Invalid configuration mqtt server port has unexpected value: ${testIt}`);
            return;
        }
        testIt = this.config.MQTTPassword;
        if (typeof testIt != 'string') {
            this.log.error(`Invalid configuration mqtt server password has unexpected value type ${typeof testIt}`);
            return;
        }
        testIt = this.config.MQTTHandleInterval;
        if (typeof testIt != 'number') {
            this.log.error(`Invalid configuration mqtt handle interval has unexpected value type ${typeof testIt}`);
            return;
        }

        // setTimeout caps at 2^31-1 ms (~24.8 days); clamp the validated copy without touching this.config.
        const MAX_TIMEOUT_MS = 2 ** 31 - 1;
        this.mqttHandleIntervalMs = Math.min(Math.max(0, testIt) * 1000, MAX_TIMEOUT_MS);

        testIt = this.config.MQTTUsername;
        if (typeof testIt != 'string') {
            this.log.error(`Invalid configuration mqtt username has unexpected value type: ${typeof testIt}`);
            return;
        }
        testIt = this.config.unseenTime;
        const unseenTimeSec = typeof testIt === 'number' && !isNaN(testIt) && testIt >= 5 ? testIt : 20;
        testIt = this.config.selectedDevices;
        if (typeof testIt != 'object' || !Array.isArray(testIt)) {
            this.config.selectedDevices = [];
        } else {
            const oldConfig = JSON.stringify(this.config.selectedDevices);
            this.config.selectedDevices = this.config.selectedDevices.filter(a => {
                return typeof a.id == 'string' && a.id != '';
            });
            if (oldConfig != JSON.stringify(this.config.selectedDevices)) {
                const obj = await this.getForeignObjectAsync(`system.adapter.${this.name}.${this.instance}`);
                if (obj && obj.native) {
                    obj.native.selectedDevices = this.config.selectedDevices;
                    await this.setForeignObjectAsync(`system.adapter.${this.name}.${this.instance}`, obj);
                    this.log.warn('Fixed configuration for selected devices! ');
                }
            }
        }
        this.unseenTimeMs = unseenTimeSec * 1000;
        const hysteresis = Number(this.config.roomHysteresis);
        const dwell = Number(this.config.roomMinDwell);
        const minutes = (v: unknown, def: number): number =>
            Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) * 60_000 : def;
        this.presenceOptions = {
            leaveTimeoutMs: minutes(this.config.presenceLeaveTimeout, defaultPresenceOptions.leaveTimeoutMs),
            doorWindowMs: minutes(Number(this.config.presenceDoorWindow) / 60, defaultPresenceOptions.doorWindowMs),
            fallbackHomeMs: minutes(this.config.presenceFallback, defaultPresenceOptions.fallbackHomeMs),
        };
        this.roomOptions = {
            ...defaultRoomAssignmentOptions,
            relativeMargin: Number.isFinite(hysteresis) ? Math.min(Math.max(hysteresis, 0), 90) / 100 : 0.2,
            minDwellMs: Number.isFinite(dwell) ? Math.max(dwell, 0) * 1000 : 5000,
            // devices often report to a node only every 5-15 s, so never use a shorter window
            staleMs: Math.max(this.unseenTimeMs, 30_000),
        };
        // configuration ok
        // refresh states
        if ((this.config.selectedDevices || []).length > 0) {
            await this.library.cleanUpTree(
                this.config.selectedDevices.map(a => `devices.${this.library.cleandp(a.id, false, true)}`),
                [`devices.`],
                -1,
            );
        }
        await this.library.initStates(await this.getStatesAsync('*'));

        const rooms = this.library.getStates('rooms.*.positionsArray');
        for (const id in rooms) {
            const data = rooms[id];
            if (data && data.val && typeof data.val == 'string') {
                try {
                    this.roomDB[id.split('.')[1]] = JSON.parse(data.val);
                } catch (e: any) {
                    this.log.error(e);
                    this.log.error(`Not a array in Room: ${id} data: ${data.val}`);
                }
            }
        }
        this.log.debug(`Rooms: ${JSON.stringify(rooms)}`);

        if (this.config.MQTTUseServer) {
            const port = this.config.MQTTServerPort;
            const holders = await this.otherInstancesUsingPort(port);
            if (holders.length) {
                this.log.warn(
                    `Port ${port} is registered as used by ${holders.join(', ')}. Free port: ${await this.findFreePort(port)}`,
                );
            }
            this.mqttServer = new MQTTServerClass(
                this,
                port,
                this.config.MQTTUsername,
                this.config.MQTTPassword,
                utils.getAbsoluteInstanceDataDir(this),
            );
            try {
                await this.mqttServer.start();
            } catch (e: any) {
                this.log.error(
                    `Cannot start the MQTT server on port ${port}: ${e?.code || e}. Choose another port in the instance settings, e.g. ${await this.findFreePort(port + 1)}`,
                );
                this.mqttServer.destroy();
                this.mqttServer = undefined;
                return;
            }
            await this.registerPort(port);
        }
        if (this.config.panelsEnabled === true) {
            // before the first connection: device settings arrive right after it
            this.panels = new PanelBridge(this);
        } else if (
            Object.values(this.library.getStates('^panels\\..*\\.scannerRequested$')).some(s => s?.val === true)
        ) {
            this.log.warn(
                'The connection to the NSPanels is disabled, but their BLE scanner was not switched off before. Enable the connection, switch the scanner off and save',
            );
        }
        await this.delay(200);
        this.mqttClient = new MQTTClientClass(
            this,
            this.config.MQTTUseServer ? '127.0.0.1' : this.config.MQTTServerIp,
            this.config.MQTTServerPort,
            this.config.MQTTUsername,
            this.config.MQTTPassword,
        );

        await this.panels?.start();
        await this.applyNodeTuning();
        // NOTE: never "clean up" retained espresense/rooms/*/<key>/set topics with an empty payload:
        // the broker delivers the empty message to the nodes, which then reset that setting to its
        // default - and restart/set restarts every node (bug in <= 0.6.3).
        this.doDelayedMessage();
        // re-evaluate rooms regularly so devices that stopped reporting become not_home
        this.roomInterval = this.setInterval(() => {
            for (const device of Object.keys(this.roomAssignments)) {
                this.updateRoom(device).catch(e => this.log.warn(`Room update ${device} failed: ${e}`));
            }
        }, 5000);
    }

    private doDelayedMessage(): void {
        this.timeout = this.setTimeout(async () => {
            if (this.unload) {
                return;
            }

            for (const dp in this.delayedMessages) {
                const cmd = this.delayedMessages[dp];
                if (cmd !== undefined) {
                    this.delayedMessages[dp] = undefined;
                    await this.handleMessage(dp, cmd, false);
                }
            }
            this.delayedMessages = Object.fromEntries(
                Object.entries(this.delayedMessages).filter(([_, v]) => v != undefined),
            );
            await this.delay(100);
            await this.library.garbageColleting('devices.', this.unseenTimeMs, false, (id, ts) => {
                const [, device, room] = id.split('.');
                // devices.<id>.presense stays as long as the readings of any dropped out panel are held
                const rooms = room === 'presense' && this.panels ? Object.keys(this.roomReadings[device] ?? {}) : [];
                return Math.max(
                    this.readingBonus(room, ts, this.unseenTimeMs),
                    ...rooms.map(r => this.panels?.holdBonus(r, ts, this.unseenTimeMs) ?? 0),
                );
            });
            this.doDelayedMessage();
        }, this.mqttHandleIntervalMs);
    }
    /**
     * Process a message of an ESPresense node, or of a panel in the same form.
     *
     * @param topic espresense/...
     * @param message parsed payload
     * @param delayed collect messages for the configured interval; false when called from there
     * @param fromPanel created by the adapter from the data of a panel
     */
    async handleMessage(topic: string, message: any, delayed: boolean = true, fromPanel = false): Promise<void> {
        if (!topic || message == undefined || this.unload) {
            return;
        }
        if (delayed && !fromPanel) {
            this.panels?.onNodeMessage(topic, message);
        }
        if (delayed && !fromPanel && typeof message?.rssi === 'number' && Object.keys(this.calibrations).length > 0) {
            // collect every single reading for a running calibration, before messages are merged
            const [, kind, dev, room] = topic.split('/');
            const calibration =
                kind === 'devices' && dev && room
                    ? this.calibrations[
                          `${this.library.cleandp(dev, false, true)}.${this.library.cleandp(room, false, true)}`
                      ]
                    : undefined;
            calibration?.push({ value: message.rssi, weight: 1 });
        }
        if (delayed && this.mqttHandleIntervalMs > 0) {
            this.delayedMessages[topic] = message;
            return;
        }
        this.log.debug(
            maskIrk(`${topic}: ${typeof message} - ${typeof message == 'object' ? JSON.stringify(message) : message}`),
        );

        const parts = topic.split('/');
        parts.shift();
        if (parts[0] !== 'rooms' && parts[0] !== 'settings' && parts[0] !== 'devices') {
            return;
        }
        const typ: 'settings' | 'devices' | 'rooms' = parts[0];
        parts.shift();
        const temp = this.library.cloneGenericObject(statesObjects[typ]._channel) as ioBroker.DeviceObject;

        let device = parts.shift();
        // ignore malformed topics / payloads instead of creating broken objects or crashing
        if (typ === 'devices') {
            const isObject = message !== null && typeof message === 'object' && !Array.isArray(message);
            if (!device || parts.length !== 1 || !parts[0] || !isObject) {
                this.log.debug(`Ignoring malformed device message on ${topic}`);
                return;
            }
        } else if (typ === 'settings') {
            if (!device || parts.length !== 1 || String(parts[0]) !== 'config') {
                this.log.debug(`Ignoring malformed settings message on ${topic}`);
                return;
            }
        }
        device = device ? device : 'no_name';
        if (message && message.name && message.id) {
            this.namedDevices[message.id] = message.name;
        }

        temp.common.name = this.namedDevices[device] || device;

        if (typ === 'settings' && message.name) {
            temp.common.name = message.name;
        }
        if (typ === 'devices') {
            const index = (this.config.selectedDevices || []).findIndex(i => i.id === device);

            this.namedDevices[message.id] =
                index != -1 ? this.config.selectedDevices[index].name : this.namedDevices[message.id];
            temp.common.name = this.namedDevices[message.id];
            this.deviceDB[device] = { name: this.namedDevices[device] || device, lc: Date.now() };
            this.library
                .writedp('deviceDB', JSON.stringify(this.deviceDB), genericStateObjects.deviceDB)
                .catch(e => this.log.warn(`Persisting deviceDB failed: ${e}`));
            if (this.config.selectedDevices.length > 0) {
                if (index == -1) {
                    return;
                }
            }
        }
        const rawDevice = device;
        device = this.library.cleandp(device, false, true);
        if (typ === 'settings' && (message === null || typeof message !== 'object' || Array.isArray(message))) {
            // Empty retained payload: the alias / device config was removed in ESPresense (issue #166).
            // Writing it would create a broken settings.<id>.config state, so remove the tree instead.
            if (device && device !== '*') {
                delete this.settingsConfigs[device];
                for (const alias of Object.keys(this.settingsKeyByAlias)) {
                    if (this.settingsKeyByAlias[alias] === rawDevice) {
                        delete this.settingsKeyByAlias[alias];
                    }
                }
                if (this.library.readdb(`settings.${device}`)) {
                    this.log.info(
                        maskIrk(`ESPresense settings for ${rawDevice} were removed, deleting settings.${device}`),
                    );
                    await this.library.deleteTree(`settings.${device}`);
                }
            }
            return;
        }
        if (typ !== 'rooms' && device != '*') {
            await this.library.writedp(`${typ}.${device}`, undefined, {
                ...temp,
                type: 'device',
                common: {
                    ...temp.common,
                    statusStates: {
                        onlineId: 'presense',
                    },
                },
            });
        }

        switch (typ) {
            case 'rooms':
                {
                    if (String(parts[0]) === 'telemetry' && message && typeof message.ver === 'string') {
                        this.checkFirmware(device, message.ver);
                    }
                    // ignore set commands
                    let path = `${typ}.${device}`;
                    if (device == '*') {
                        path = 'global';
                        if (parts[parts.length - 1] == 'set') {
                            parts.pop();
                        }
                    } else if (parts[parts.length - 1] == 'set') {
                        return;
                    } else {
                        await this.library.writedp(
                            `${typ}.${device}.max_distance_ioBroker`,
                            undefined,
                            statesObjects.rooms.max_distance_ioBroker,
                        );
                        await this.library.writedp(
                            `${typ}.${device}.positionsArray`,
                            undefined,
                            statesObjects.rooms.positionsArray,
                        );
                        await this.library.writedp(`${typ}.${device}`, undefined, temp);
                    }

                    const data: any = {};
                    const t = parts.join('.');
                    // numbered v5 topics (input_<n>, output_<n>, led_<n>, ds18b20_temperature_<n>) share one definition
                    const numbered = /^(input|output|led|ds18b20_temperature)_(\d+)$/.exec(parts[0] ?? '');
                    if (numbered && parts.length === 1 && device !== '*') {
                        const defKey = numbered[1] === 'led' ? 'led_1' : numbered[1];
                        try {
                            await this.library.writeFromJson(
                                `${path}.${parts[0]}`,
                                `rooms.${defKey}`,
                                statesObjects,
                                message,
                            );
                        } catch (e: any) {
                            this.log.error(`Topic:${topic}: ${e}`);
                        }
                        break;
                    }
                    data[t] = message;
                    try {
                        if (!this.panels?.isPanelRoom(device)) {
                            data.restart = false;
                        }
                        await this.library.writeFromJson(path, typ, statesObjects, data);
                    } catch (e: any) {
                        this.log.error(e);
                        this.log.error(`Topic:${topic} data: ${JSON.stringify(data)}`);
                    }
                }
                break;

            case 'settings':
                {
                    const data: any = {};
                    this.namedDevices[message.id] = message.name;
                    if (message && typeof message === 'object' && parts.join('.') === 'config') {
                        this.settingsConfigs[device] = { key: rawDevice, config: { ...message } };
                        if (message.id) {
                            this.settingsKeyByAlias[message.id] = rawDevice;
                        }
                        // ioBroker state ids should not contain '@'
                        message.rssi_at_1m = message['rssi@1m'] ?? null;
                        delete message['rssi@1m'];
                    }

                    data[parts.join('.')] = message;
                    await this.library.writeFromJson(`${typ}.${device}`, typ, statesObjects, data);
                }
                break;

            case 'devices': {
                if (this.calculateDelayTimeout[device] !== undefined) {
                    this.clearTimeout(this.calculateDelayTimeout[device]);
                }

                let subDevice = parts.shift();
                subDevice = subDevice ? subDevice : 'no_name';
                subDevice = this.library.cleandp(subDevice, false, true);
                this.rawDeviceIds[device] = rawDevice;
                const temp = this.library.cloneGenericObject(statesObjects[typ]._channel) as ioBroker.DeviceObject;
                temp.common.name = this.namedDevices[`node:${subDevice}`] || subDevice;
                message.friendlyRoomName = this.namedDevices[`node:${subDevice}`] || 'Error: Report to developer';
                const tempObj: LibraryStateVal = this.library.readdb(`${typ}.${device}.${subDevice}.convertFactor`);
                const max_distance_ioBroker: LibraryStateVal = this.library.readdb(
                    `rooms.${subDevice}.max_distance_ioBroker`,
                );
                message.convertFactor = 100;
                message.convert = 0;
                if (tempObj !== undefined && tempObj !== null) {
                    message.convertFactor = tempObj.val;
                }
                message.distanceConverted = (message.distance * message.convertFactor) / 100;

                // if max_distance_ioBroker is set, use it to determine presence otherwise use default.
                if (
                    max_distance_ioBroker !== undefined &&
                    max_distance_ioBroker !== null &&
                    max_distance_ioBroker.val !== undefined &&
                    max_distance_ioBroker.val !== null &&
                    max_distance_ioBroker.val !== -1
                ) {
                    await this.library.writedp(
                        `${typ}.${device}.${subDevice}.presense`,
                        max_distance_ioBroker.val >= message.distanceConverted,
                        genericStateObjects.presense,
                    );
                    if (max_distance_ioBroker.val >= message.distanceConverted) {
                        await this.library.writedp(`${typ}.${device}.presense`, true, genericStateObjects.presense);
                    }
                } else {
                    await this.library.writedp(
                        `${typ}.${device}.${subDevice}.presense`,
                        true,
                        genericStateObjects.presense,
                    );
                    await this.library.writedp(`${typ}.${device}.presense`, true, genericStateObjects.presense);
                }
                await this.library.writedp(`${typ}.${device}.${subDevice}`, undefined, {
                    ...temp,
                    common: {
                        ...temp.common,
                        statusStates: {
                            onlineId: 'presense',
                        },
                    },
                });
                await this.library.writeFromJson(`${typ}.${device}.${subDevice}`, typ, statesObjects, message);
                await this.library.writedp(
                    `${typ}.${device}.${subDevice}.calibrate2m`,
                    undefined,
                    statesObjects.devices.calibrate2m,
                );
                if (!rawDevice.startsWith('node:')) {
                    if (typeof message.distanceConverted === 'number' && message.distanceConverted >= 0) {
                        (this.roomReadings[device] ??= {})[subDevice] = {
                            distance: message.distanceConverted,
                            ts: Date.now(),
                        };
                    }
                    await this.updateRoom(device);
                    this.calculateDelayTimeout[device] = this.setTimeout(
                        async (_device: string) => this.calculatePosition(_device),
                        150,
                        device,
                    );
                }
            }
        }
    }

    /**
     * Remember a restart sent by the adapter. A restarting node stops reporting for some seconds
     * (measured ~6 s); without a bonus the room of a device could switch or become not_home and back.
     *
     * @param room cleaned room id, '*' for all rooms
     */
    private noteRestart(room: string): void {
        this.restartedAt[room] = Date.now();
    }

    /**
     * Extra time a reading of a room may be old: readings from before a restart sent by the adapter
     * get RESTART_BONUS_MS, until the room reports again.
     *
     * @param room cleaned room id
     * @param ts time of the reading
     * @returns bonus in ms
     */
    private restartBonus(room: string | undefined, ts: number): number {
        if (!room) {
            return 0;
        }
        const restarted = Math.max(this.restartedAt[room] ?? 0, this.restartedAt['*'] ?? 0);
        return restarted > 0 && ts <= restarted ? RESTART_BONUS_MS : 0;
    }

    /**
     * Extra time a reading of a room may be old: restart sent by the adapter or a panel that dropped out.
     *
     * @param room cleaned room id
     * @param ts time of the reading
     * @param validMs normal validity
     * @returns bonus in ms
     */
    private readingBonus(room: string | undefined, ts: number, validMs: number): number {
        return Math.max(this.restartBonus(room, ts), room ? (this.panels?.holdBonus(room, ts, validMs) ?? 0) : 0);
    }

    /**
     * Name a room that is no ESPresense node (a panel).
     *
     * @param room cleaned room id
     * @param name name for the user
     */
    setRoomName(room: string, name: string): void {
        this.namedDevices[room] = name;
        this.namedDevices[`node:${room}`] = name;
    }

    /**
     * Value of a panel for a running calibration.
     *
     * @param device device id
     * @param room cleaned room id
     * @param rssi corrected median
     * @param n number of packets behind it
     */
    addCalibrationValue(device: string, room: string, rssi: number, n: number): void {
        this.calibrations[`${this.library.cleandp(device, false, true)}.${room}`]?.push({ value: rssi, weight: n });
    }

    /**
     * Re-evaluate the room of a device (with hysteresis) and write device/room states on change.
     *
     * @param device cleaned device id below devices.
     */
    private async updateRoom(device: string): Promise<void> {
        const readings: RoomReading[] = [];
        for (const [room, reading] of Object.entries(this.roomReadings[device] ?? {})) {
            const max = this.library.readdb(`rooms.${room}.max_distance_ioBroker`);
            readings.push({
                room,
                distance: reading.distance,
                ts: reading.ts + this.readingBonus(room, reading.ts, this.roomOptions.staleMs),
                maxDistance: max && typeof max.val === 'number' ? max.val : undefined,
            });
        }
        const assignment = (this.roomAssignments[device] ??= new RoomAssignment(this.roomOptions));
        const result = assignment.update(readings);

        // Coming home (#74): with an entry room, presence gates the room
        let room = result.room;
        let roomDistance = result.distance;
        const entryRoom = this.getEntryRoom(device);
        if (entryRoom) {
            const restored = this.library.readdb(`devices.${device}.home`);
            const presence = (this.presences[device] ??= new Presence(
                { ...this.presenceOptions, entryRoom },
                !!(restored && restored.val === true),
            ));
            const res = presence.update(result.room);
            await this.library.writedp(`devices.${device}.home`, res.home, genericStateObjects.home);
            if (res.event) {
                this.log.info(`Presence ${device}: ${res.event} (${res.reason})`);
                await this.library.writedp(
                    `devices.${device}.presenceEvent`,
                    res.event,
                    genericStateObjects.presenceEvent,
                );
            }
            if (!res.home) {
                room = NOT_HOME;
                roomDistance = null;
            }
        }

        // Only write a new distance on room change or a change >= 0.2 m (keeps the state load low).
        // Calling writedp with an unchanged value does not touch the DB but keeps the state fresh for
        // the garbage collector, so room/roomDistance are not reset while the device is still tracked.
        const before = this.effectiveRooms[device] ?? NOT_HOME;
        const changed = room !== before;
        this.effectiveRooms[device] = room;
        const last = this.lastRoomDistance[device];
        const distance = roomDistance === null ? null : Math.round(roomDistance * 100) / 100;
        const writeDistance =
            changed || distance === null || last === undefined || last === null || Math.abs(distance - last) >= 0.2
                ? distance
                : last;
        this.lastRoomDistance[device] = writeDistance;
        await this.library.writedp(`devices.${device}.room`, room, genericStateObjects.room);
        await this.library.writedp(`devices.${device}.roomDistance`, writeDistance, genericStateObjects.roomDistance);

        if (changed) {
            const details = this.panels
                ? ` (${readings.map(r => `${r.room} ${r.distance.toFixed(2)} m, ${Math.max(0, Math.round((Date.now() - r.ts) / 1000))} s old`).join('; ')})`
                : '';
            this.log.debug(maskIrk(`Room ${device}: ${before} -> ${room}${details}`));
            for (const r of [before, room]) {
                if (r !== NOT_HOME) {
                    await this.writeRoomOccupancy(r);
                }
            }
        }
        // Forget devices that have not been seen for a long time (random/rotating MACs would pile up).
        // Keep devices that are still home: the presence logic needs updates to detect leaving.
        if (result.room === NOT_HOME && !this.presences[device]?.home) {
            const lastSeen = Math.max(0, ...Object.values(this.roomReadings[device] ?? {}).map(r => r.ts));
            if (Date.now() - lastSeen > 2 * this.roomOptions.staleMs) {
                delete this.roomAssignments[device];
                delete this.roomReadings[device];
                delete this.positionFilters[device];
                delete this.lastRoomDistance[device];
                delete this.effectiveRooms[device];
                delete this.presences[device];
            }
        }
    }

    /** js-controller 8 keeps a per-host registry of used ports (system.host.<host>.usedResources). */
    private supportsUsedResources(): boolean {
        try {
            return !!this.supportsFeature?.('CONTROLLER_USED_RESOURCES');
        } catch {
            return false;
        }
    }

    /**
     * Other instances on this host that registered the TCP port (js-controller 8 registry).
     *
     * @param port TCP port
     * @returns instance ids, empty if none or the registry is not available
     */
    private async otherInstancesUsingPort(port: number): Promise<string[]> {
        if (!this.supportsUsedResources()) {
            return [];
        }
        try {
            const entries = await this.checkUsedResource('tcpPort', { port });
            return entries.map(e => e.instance).filter(i => i && i !== this.namespace);
        } catch (e: any) {
            this.log.debug(`checkUsedResource failed: ${e?.message || e}`);
            return [];
        }
    }

    /**
     * Next port >= start that is free on the OS (getPort) and not registered by another instance.
     *
     * @param start first port to try
     * @returns a free port
     */
    private async findFreePort(start: number): Promise<number> {
        let candidate = start;
        let registered: number[] = [];
        if (this.supportsUsedResources()) {
            try {
                registered = (await this.getHostUsedResources('tcpPort'))
                    .filter(r => r.instance !== this.namespace)
                    .map(r => r.data.port);
            } catch {
                registered = [];
            }
        }
        for (let i = 0; i < 100; i++) {
            const free = await this.getPortAsync(candidate);
            if (!registered.includes(free)) {
                return free;
            }
            candidate = free + 1;
        }
        return candidate;
    }

    /**
     * Report the port of the built-in MQTT server to the js-controller 8 registry (common.declareUsedResources).
     *
     * @param port the port the server listens on
     */
    private async registerPort(port: number): Promise<void> {
        if (!this.supportsUsedResources()) {
            return;
        }
        try {
            await this.registerUsedResource('tcpPort', { port });
            this.log.debug(`Registered TCP port ${port} as used`);
        } catch (e: any) {
            this.log.debug(`registerUsedResource failed: ${e?.message || e}`);
        }
    }

    /**
     * Answer the admin autocomplete of the port field: with the built-in server the next free port,
     * otherwise the standard MQTT port of an external broker.
     *
     * @param obj message from admin; message.useServer, message.port
     */
    private async suggestPort(obj: ioBroker.Message): Promise<void> {
        const msg = (obj.message || {}) as { useServer?: boolean | string; port?: number | string };
        const useServer = msg.useServer === true || msg.useServer === 'true';
        const current = Number(msg.port);
        const options: { value: number; label: string }[] = [];
        if (useServer) {
            // our own running server holds its port: that port is fine for this instance
            if (this.mqttServer && current === this.config.MQTTServerPort) {
                options.push({ value: current, label: `${current} (in use by this instance)` });
            }
            const free = await this.findFreePort(1883);
            if (!options.some(o => o.value === free)) {
                options.push({ value: free, label: `${free} (free)` });
            }
        } else {
            options.push({ value: 1883, label: '1883 (MQTT standard)' }, { value: 8883, label: '8883 (MQTT TLS)' });
        }
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, options, obj.callback);
        }
    }

    /**
     * ESPresense firmware v5 is required (settings, calibration model, inputs/outputs). Warn once per node.
     *
     * @param node room (node) id
     * @param version firmware version from the telemetry, e.g. "v5.0.1"
     */
    private checkFirmware(node: string, version: string): void {
        const major = parseInt(version.replace(/^v/i, ''), 10);
        if (!Number.isFinite(major) || major >= 5 || this.firmwareWarned.has(node)) {
            return;
        }
        this.firmwareWarned.add(node);
        this.log.warn(
            `ESPresense node ${node} runs firmware ${version}. This adapter requires ESPresense v5 or newer: calibration, settings and inputs/outputs may not work. Please update the node.`,
        );
    }

    /**
     * Send the configured report rate / smoothing profile to all nodes (retained on the `*` room,
     * as recommended by ESPresense, so rebooting and new nodes pick it up). These are settings only;
     * an empty payload (profile "default") makes the nodes fall back to their firmware defaults.
     */
    private async applyNodeTuning(): Promise<void> {
        const profile = this.config.nodeTuning;
        if (!profile || !this.mqttClient) {
            return;
        }
        const profiles: Record<string, { skip_ms: string; rssi_window_ms: string; skip_distance: string }> = {
            default: { skip_ms: '', rssi_window_ms: '', skip_distance: '' },
            balanced: { skip_ms: '3000', rssi_window_ms: '8000', skip_distance: '0.5' },
            fast: { skip_ms: '2000', rssi_window_ms: '5000', skip_distance: '0.3' },
            custom: {
                skip_ms: String(Math.min(Math.max(Math.round(Number(this.config.nodeSkipMs) || 0), 0), 3000000)),
                rssi_window_ms: String(
                    Math.min(Math.max(Math.round(Number(this.config.nodeRssiWindowMs) || 15000), 100), 60000),
                ),
                skip_distance: String(Math.min(Math.max(Number(this.config.nodeSkipDistance) || 0, 0), 10)),
            },
        };
        const values = profiles[profile];
        if (!values) {
            this.log.warn(`Unknown node tuning profile ${profile}`);
            return;
        }
        for (const [key, value] of Object.entries(values)) {
            await this.mqttClient.publish(`espresense/rooms/*/${key}/set`, value, { retain: true });
            if (value !== '') {
                await this.library.writedp(`global.${key}`, Number(value), undefined, true);
            }
        }
        this.log.info(`Node tuning "${profile}" sent to all nodes: ${JSON.stringify(values)}`);
    }

    /**
     * Entry room for the coming-home logic: per device (selectedDevices) or the global default.
     * Only devices selected in the config or with an ESPresense alias take part.
     *
     * @param device cleaned device id below devices.
     * @returns node id or '' if the feature is not used for this device
     */
    private getEntryRoom(device: string): string {
        const rawId = this.rawDeviceIds[device] ?? device;
        const selected = (this.config.selectedDevices || []).find(d => d.id === rawId);
        // Only for own devices: selected in the device table or with an ESPresense alias.
        // Random BLE devices of the neighbourhood would otherwise get a presence of their own.
        if (!selected && !this.settingsKeyByAlias[rawId]) {
            return '';
        }
        const entry = (selected?.entryRoom || this.config.entryRoom || '').trim();
        return entry ? this.library.cleandp(entry, false, true) : '';
    }

    /**
     * Write rooms.<room>.devices / occupancy from the current (effective) rooms.
     *
     * @param room room (node) id
     */
    private async writeRoomOccupancy(room: string): Promise<void> {
        const present = Object.keys(this.effectiveRooms)
            .filter(d => this.effectiveRooms[d] === room)
            .sort();
        await this.library.writedp(`rooms.${room}.devices`, JSON.stringify(present), genericStateObjects.roomDevices);
        await this.library.writedp(`rooms.${room}.occupancy`, present.length, genericStateObjects.roomOccupancy);
    }

    /**
     * Write the per-device config to ESPresense (espresense/settings/<key>/config, retained).
     *
     * @param key the original settings key (e.g. irk:..., a mac or the device id)
     * @param config the current config JSON (id, name, ...)
     * @param rssi1m new rssi@1m; null/0 removes the override so the node default is used
     */
    private async publishDeviceConfig(
        key: string,
        config: Record<string, any>,
        rssi1m: number | null | undefined,
    ): Promise<void> {
        const payload: Record<string, any> = { ...config };
        if (rssi1m === null || rssi1m === undefined || rssi1m === 0 || isNaN(rssi1m)) {
            delete payload['rssi@1m'];
        } else {
            payload['rssi@1m'] = Math.round(rssi1m);
        }
        if (!payload.id) {
            payload.id = key;
        }
        this.log.info(maskIrk(`Set ESPresense config for ${key}: ${JSON.stringify(payload)}`));
        await this.mqttClient?.publish(`espresense/settings/${key}/config`, JSON.stringify(payload), {
            retain: true,
        });
    }

    /**
     * Calibrate rssi@1m of a device. The device has to lie 2 m away from the given node
     * (ESPresense recommends >= 2 m, closer readings are distorted by near-field effects).
     * Collects the node's RSSI for 45 s and derives rssi@1m with the node's absorption.
     *
     * @param device cleaned device id below devices.
     * @param room cleaned room (node) id
     */
    private startCalibration(device: string, room: string): void {
        const key = `${device}.${room}`;
        if (this.calibrations[key]) {
            this.log.warn(`Calibration for ${key} is already running`);
            return;
        }
        this.calibrations[key] = [];
        this.log.info(`Calibration ${key} started: device must be 2 m away from node ${room}, collecting 45 s`);
        this.setTimeout(async () => {
            const samples = this.calibrations[key] ?? [];
            delete this.calibrations[key];
            if (samples.length < 5) {
                this.log.warn(`Calibration ${key} aborted: only ${samples.length} readings received`);
                return;
            }
            const absorptionState = this.library.readdb(`rooms.${room}.absorption`);
            const absorption =
                absorptionState && typeof absorptionState.val === 'number' && absorptionState.val > 0
                    ? absorptionState.val
                    : 2.7;
            const middle = weightedMedian(samples);
            const rssi1m = Math.round(middle + 10 * absorption * Math.log10(2));
            const rawId = this.rawDeviceIds[device] ?? device;
            const settingsKey = this.settingsKeyByAlias[rawId] ?? rawId;
            const entry = Object.values(this.settingsConfigs).find(e => e.key === settingsKey);
            this.log.info(
                `Calibration ${key}: ${samples.length} readings, median rssi ${middle.toFixed(1)} dBm, absorption ${absorption} -> rssi@1m ${rssi1m}`,
            );
            await this.publishDeviceConfig(settingsKey, entry?.config ?? { id: rawId }, rssi1m);
        }, 45_000);
    }

    /**
     * Estimate the position of a device from all nodes with a known position and a fresh distance.
     *
     * Uses weighted least squares (3+ nodes, 2D if the nodes are coplanar) and a Kalman filter per
     * device. positionQuality is the fit residual in metres: 0 = perfect, larger = less reliable.
     *
     * @param device cleaned device id below devices.
     */
    private async calculatePosition(device: string): Promise<void> {
        const now = Date.now();
        const measurements: Measurement[] = [];
        for (const room of Object.keys(this.roomDB)) {
            const pos = this.roomDB[room];
            if (!pos || !Array.isArray(pos) || pos.length < 2) {
                continue;
            }
            const state = this.library.readdb(`devices.${device}.${room}.distanceConverted`);
            if (!state || typeof state.val !== 'number' || now - state.ts > this.unseenTimeMs) {
                continue;
            }
            measurements.push({
                pos: [Number(pos[0]), Number(pos[1]), Number(pos[2] ?? 0)],
                distance: state.val,
            });
        }
        const filter = (this.positionFilters[device] ??= new PositionFilter());
        const result = multilaterate(measurements, filter.position ?? undefined);
        if (!result) {
            return;
        }
        const position = filter.update(result.position, result.rmse, now).map(v => Math.round(v * 100) / 100);
        this.log.debug(
            `Position ${device}: raw ${JSON.stringify(result.position.map(v => Math.round(v * 100) / 100))} filtered ${JSON.stringify(position)} rmse ${result.rmse.toFixed(2)} (${result.used} nodes${result.planar ? ', 2D' : ''})`,
        );
        await this.library.writedp(
            `devices.${device}.position`,
            JSON.stringify(position),
            genericStateObjects.position,
        );
        await this.library.writedp(
            `devices.${device}.positionQuality`,
            Math.round(result.rmse * 100) / 100,
            genericStateObjects.positionQuality,
        );
    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     *
     * @param callback Invoked once teardown is complete; ioBroker waits for it before killing the process.
     */
    private onUnload(callback: () => void): void {
        try {
            this.unload = true;
            this.panels?.destroy();
            if (this.mqttClient) {
                this.mqttClient.destroy();
            }
            if (this.mqttServer) {
                this.mqttServer.destroy();
            }
            if (this.timeout) {
                this.clearTimeout(this.timeout);
            }
            if (this.startDelay) {
                this.clearTimeout(this.startDelay);
            }
            if (this.roomInterval) {
                this.clearInterval(this.roomInterval);
            }
            this.library.delete();
            callback();
        } catch {
            callback();
        }
    }

    // If you need to react to object changes, uncomment the following block and the corresponding line in the constructor.
    // You also need to subscribe to the objects with `this.subscribeObjects`, similar to `this.subscribeStates`.
    // /**
    //  * Is called if a subscribed object changes
    //  */
    // private onObjectChange(id: string, obj: ioBroker.Object | null | undefined): void {
    //     if (obj) {
    //         // The object was changed
    //         this.log.info(`object ${id} changed: ${JSON.stringify(obj)}`);
    //     } else {
    //         // The object was deleted
    //         this.log.info(`object ${id} deleted`);
    //     }
    // }

    /**
     * Is called if a subscribed state changes
     *
     * @param id Fully qualified state id including the adapter namespace.
     * @param state The new state object, or null/undefined when the state has been deleted.
     */
    private async onStateChange(id: string, state: ioBroker.State | null | undefined): Promise<void> {
        if (state && this.config.doorSensorId && id === this.config.doorSensorId) {
            if (state.lc !== undefined && state.lc !== state.ts) {
                return; // same value reported again, the door did not move
            }
            // door contact: true/1/'open' = open, everything else = closed
            const v = state.val;
            const open =
                v === true ||
                v === 1 ||
                (typeof v === 'string' && ['open', 'true', '1', 'on'].includes(v.toLowerCase()));
            if (!open) {
                this.log.debug('Door closed, checking presence of devices');
                for (const presence of Object.values(this.presences)) {
                    presence.doorClosed();
                }
            }
            return;
        }
        if (state && !state.ack) {
            id = id.replace(`${this.namespace}.`, '');
            if (await this.panels?.onRoomState(id, state.val)) {
                return;
            }
            const dbEntry = this.library.readdb(id);
            if (dbEntry && dbEntry.obj && dbEntry.obj.common && dbEntry.obj.common.write) {
                const native = dbEntry.obj.native;
                let val = state.val;
                if (native && native.convert) {
                    const fn = new Function('val', `return ${native.convert}`);
                    val = fn(val);
                }
                if (id.endsWith('.convert') && id.startsWith('devices.')) {
                    const dist = this.library.readdb(`${id.substring(0, id.lastIndexOf('.'))}.distance`);
                    if (
                        dist &&
                        val !== undefined &&
                        val !== null &&
                        dist.val !== undefined &&
                        dist.val !== null &&
                        !isNaN(val as number) &&
                        !isNaN(dist.val as number)
                    ) {
                        val = (val as number) / (dist.val as number); // (convO.val as number);
                        await this.library.writedp(id, 0, statesObjects.devices.convert, true);
                        await this.library.writedp(
                            `${id.substring(0, id.lastIndexOf('.'))}.convertFactor`,
                            val * 100,
                            statesObjects.devices.convertFactor,
                            true,
                        );
                        await this.library.writedp(
                            `${id.substring(0, id.lastIndexOf('.'))}.distanceConverted`,
                            val * (dist.val as number),
                            statesObjects.devices.distanceConverted,
                            true,
                        );
                    }
                } else if (id.endsWith('.max_distance_ioBroker') && id.startsWith('rooms.')) {
                    await this.library.writedp(id, state.val, statesObjects.rooms.max_distance_ioBroker, true);
                } else if (id.startsWith('settings.') && id.endsWith('.config.rssi_at_1m')) {
                    const cleanId = id.slice('settings.'.length, -'.config.rssi_at_1m'.length);
                    const entry = this.settingsConfigs[cleanId];
                    if (!entry) {
                        this.log.warn(`No ESPresense settings known for ${cleanId}, cannot set rssi@1m`);
                    } else {
                        await this.publishDeviceConfig(entry.key, entry.config, state.val as number | null);
                        await this.library.writedp(id, state.val, undefined, true);
                    }
                } else if (id.startsWith('devices.') && id.endsWith('.calibrate2m')) {
                    const [, device, room] = id.split('.');
                    this.startCalibration(device, room);
                } else if (id.endsWith('.positionsArray') && id.startsWith('rooms.')) {
                    const data = state.val;
                    if (typeof data == 'string') {
                        try {
                            this.roomDB[id.split('.')[1]] = JSON.parse(data);
                            await this.library.writedp(id, state.val, undefined, true);
                        } catch (e: any) {
                            this.log.error(e);
                            this.log.error(`Not a array in Room: ${id} data: ${data}`);
                        }
                    }
                } else {
                    this.library.setdb(id, 'state', state.val, undefined, state.ack, state.ts);
                    const global = id.split('.')[0] === 'global';
                    const led = /^rooms\.([^.]+)\.(led_\d+)\.(.+)$/.exec(id);
                    let topic = global
                        ? `espresense/rooms/*/${id.split('.')[1]}/set`
                        : `espresense/${id.split('.').join('/')}/set`;
                    let payload = String(val);
                    if (led) {
                        // LEDs take one JSON command: {"state":"ON","brightness":64,"color":{"r":..}}
                        topic = `espresense/rooms/${led[1]}/${led[2]}/set`;
                        const cmd: Record<string, any> = {};
                        if (led[3] === 'state') {
                            cmd.state = val ? 'ON' : 'OFF';
                        } else if (led[3] === 'brightness') {
                            cmd.brightness = Number(val);
                        } else if (led[3].startsWith('color.')) {
                            const base = `rooms.${led[1]}.${led[2]}.color`;
                            const c = (k: string): number => Number(this.library.readdb(`${base}.${k}`)?.val ?? 0);
                            cmd.color = { r: c('r'), g: c('g'), b: c('b'), [led[3].slice(6)]: Number(val) };
                        }
                        payload = JSON.stringify(cmd);
                    }
                    // commands and switch states must never be retained: a retained update/set or
                    // restart/set would be executed again on every boot of every node
                    const key = led ? led[2] : (id.split('.').pop() ?? '');
                    const neverRetain =
                        ['restart', 'update', 'enroll', 'cancelEnroll'].includes(key) || /^(output|led)_\d+$/.test(key);
                    if (key === 'update' && !payload.trim()) {
                        this.log.warn(`${id}: empty value ignored (the node would restart without updating)`);
                        return;
                    }
                    if (this.mqttClient) {
                        if (key === 'restart') {
                            this.noteRestart(global ? '*' : id.split('.')[1]);
                        }
                        await this.mqttClient.publish(topic, payload, {
                            retain: neverRetain ? false : !!this.config.retainGlobal,
                        });
                        await this.library.writedp(id, state.val, undefined, true);
                    }
                }
            } else {
                this.library.setdb(id, 'state', state.val, undefined, state.ack, state.ts);
            }
        }
    }

    /**
     * Requests of the panel tab in the admin.
     *
     * @param obj message from admin
     */
    private async onPanelMessage(obj: ioBroker.Message): Promise<void> {
        let answer: unknown;
        if (obj.command === 'panelAccess') {
            // the answer contains the password: never log it
            answer = await fetchPanelAccess(this, (obj.message as { instance?: unknown }).instance);
        } else if (!this.panels) {
            answer = { error: 'panelError_disabled' };
        } else if (obj.command === 'panelRooms') {
            answer = { native: { panels: this.panels.roomTable } };
        } else {
            answer = this.panels.onAdminCommand(obj.command, obj.message);
        }
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, answer as ioBroker.MessagePayload, obj.callback);
        }
    }

    //If you need to accept messages in your adapter, uncomment the following block and the corresponding line in the constructor.
    /**
     * Some message was sent to this instance over message box. Used by email, pushover, text2speech, ...
     * Using this method requires "common.messagebox" property to be set to true in io-package.json
     *
     * @param obj The ioBroker message envelope; .command selects the handler, .message holds the payload.
     */
    private onMessage(obj: ioBroker.Message): void {
        if (typeof obj === 'object' && obj.message) {
            this.log.debug(`Message: ${JSON.stringify(obj)}`);
            if (obj.command === 'suggestPort') {
                this.suggestPort(obj).catch(e => this.log.warn(`suggestPort: ${e}`));
                return;
            }
            if (
                ['panelAccess', 'panelRooms', 'panelSearchStart', 'panelSearchStop', 'panelSearchGet'].includes(
                    obj.command,
                )
            ) {
                this.onPanelMessage(obj).catch(e => this.log.warn(`${obj.command}: ${e}`));
                return;
            }
            switch (obj.command) {
                case 'getDevices':
                    {
                        let result: { label: string; value: string }[] = [];
                        for (const device of this.config.selectedDevices) {
                            result.push({
                                label: device.name,
                                value: device.id,
                            });
                        }
                        for (const id in this.deviceDB) {
                            const data = this.deviceDB[id];
                            if (data.lc < Date.now() - 300000) {
                                delete this.deviceDB[id];
                                continue;
                            } else {
                                if (id == '') {
                                    continue;
                                }
                                if (data.name == '') {
                                    data.name = id;
                                }
                                result.push({ label: data.name, value: id });
                            }
                        }
                        result = result.filter(
                            (a, b) =>
                                result.findIndex(c => {
                                    return c.value == a.value;
                                }) == b,
                        );
                        this.library
                            .writedp('deviceDB', JSON.stringify(this.deviceDB), genericStateObjects.deviceDB)
                            .catch(() => {});
                        if (obj.callback) {
                            this.log.debug(result ? JSON.stringify(result) : 'invalid result');
                            this.sendTo(obj.from, obj.command, result ?? [], obj.callback);
                        }
                    }
                    break;
                case 'addDevice':
                    {
                        if (
                            this.config.selectedDevices.findIndex(i => {
                                return i.id == obj.message.id;
                            }) == -1
                        ) {
                            this.config.selectedDevices.push({
                                id: obj.message.id,
                                name:
                                    (this.deviceDB[obj.message.id] && this.deviceDB[obj.message.id].name) ||
                                    obj.message.id,
                            });
                        }
                        if (obj.callback) {
                            this.sendTo(
                                obj.from,
                                obj.command,
                                { native: { selectedDevices: this.config.selectedDevices } },
                                obj.callback,
                            );
                        }
                    }
                    break;
                case 'removeDevice':
                    {
                        if (this.config.selectedDevices.findIndex(i => i.id == obj.message.id) != -1) {
                            this.config.selectedDevices.splice(
                                this.config.selectedDevices.findIndex(i => i.id == obj.message.id),
                                1,
                            );
                        }
                        if (obj.callback) {
                            this.sendTo(
                                obj.from,
                                obj.command,
                                { native: { selectedDevices: this.config.selectedDevices } },
                                obj.callback,
                            );
                        }
                    }
                    break;
            }
            if (obj.command === 'send') {
                // e.g. send email or pushover or whatever
                this.log.info('send command');

                // Send response in callback if required
                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, 'Message received', obj.callback);
                }
            }
        }
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new Espresense(options);
} else {
    // otherwise start the instance directly
    (() => new Espresense())();
}
