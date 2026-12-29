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
import { multilaterate, PositionFilter, type Measurement, type Vec3 } from './lib/positioning.js';
import {
    defaultRoomAssignmentOptions,
    NOT_HOME,
    GroupedRoomAssignment,
    type RoomAssignmentOptions,
    type RoomReading,
} from './lib/room-assignment.js';
import { defaultPresenceOptions, Presence } from './lib/presence.js';
import {
    homeButton,
    HomePresence,
    insideMs,
    parseEntrances,
    parseHomeData,
    parseHomeStates,
    type HomeData,
    type Place,
} from './lib/home-presence.js';
import { coordinates } from './lib/home-gps.js';
import { rssiToDistance } from './lib/rssi-filter.js';
import { maskIrk } from './lib/ble-identify.js';
import { fetchPanelAccess } from './lib/panel-access.js';
import { migratePanelStates, PanelBridge, roomId } from './lib/panel-bridge.js';
import { panelBeaconKey, panelBeaconS, type PanelValue } from './lib/panel-manager.js';
import { LinkStats, type LinkHour } from './lib/link-stats.js';
import { nodeRangeAction } from './lib/node-range.js';
import { Reachability } from './lib/reachability';
import { nodeNames, receiverTopics } from './lib/receiver-remove';
import { Calibrations, type CalibrationError } from './lib/calibration.js';
import { Learning, parseLearnData, RAW_MS, type LearnData, type LearnRoom, type ReceiverInfo } from './lib/learning.js';
import type { LearnedRoomState } from './lib/learned-room.js';
import { walkHead } from './lib/walk-places.js';
import { parseWalk } from './lib/walks.js';
import { nodeFloor, SignalTracker } from './lib/signal-tracker.js';
import { parseTestRecord } from './lib/test-record.js';
import { nodeSettings, tuningOf } from './lib/tuning.js';
import { ENUM_ROOMS, RoomEnums, type Assignment } from './lib/room-enums.js';
import { JsonFile, WalkFiles } from './lib/json-file.js';
import { writeRule } from './lib/write-throttle.js';
import { DeviceList } from './lib/device-list.js';
import { clampIntoRoom, elevationOf } from './lib/house-plan.js';
import { DEVICE_ICONS, DeviceLooks, LOOK_COLORS, lookChange, parseLooks, type LookFor } from './lib/device-looks.js';
import { HouseSource, parseHouseData } from './lib/house-source.js';
import { parseSketch, WidgetMap, type WidgetDevice, type WidgetSketch } from './lib/widget-map.js';
import type { PlanFollow } from './lib/plan-follow.js';

/** Extra age a reading may have when its node was restarted by the adapter (restart takes ~6 s). */
const RESTART_BONUS_MS = 15_000;
/** Learned points and floor plan, in the files of the instance (part of the ioBroker backup) */
const LEARN_FILE = 'learning/points';
/** One file per recorded walk */
const WALK_DIR = 'learning/walks';
/** One file per final test, the last one per device and room */
const TEST_DIR = 'learning/tests';
/** Icon and colour per device */
const LOOKS_FILE = 'learning/devices';
/** Report interval of the nodes during a walk */
const WALK_SKIP_MS = 500;
const HOUSE_FILE = 'floorplan/house';
/** written by the admin, see src-admin/src/sketch.ts */
const SKETCH_FILE = 'floorplan/sketch.json';
/** the picture behind the plan changes rarely: the widgets ask every few seconds */
const SKETCH_READ_MS = 30_000;
/** Who is at home and who may be leaving, only with entrances */
const HOME_FILE = 'presence/home';
/** Read the plan of home3d again at the latest after this time, in case a change was not reported. */
const HOME3D_FILE = 'data.json';
/** After this time after the start all devices present have a room again. */
const OCCUPANCY_RESET_MS = 60_000;
/** Without collecting interval the room of a device is determined at most this often. */
const ROOM_UPDATE_MS = 500;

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
    private readonly deviceList = new DeviceList();
    /** the stored list was read, it may be written */
    private deviceListLoaded = false;
    /** devices with new readings in this collecting interval */
    private readonly roomPending = new Set<string>();
    private readonly roomUpdatedAt: { [device: string]: number } = Object.create(null);
    private readonly roomTimers: { [device: string]: ioBroker.Timeout | undefined } = Object.create(null);
    delayedMessages: { [key: string]: any } = Object.create(null);
    roomDB: { [key: string]: [number, number, number] | undefined } = Object.create(null);
    calculateDelayTimeout: { [key: string]: ioBroker.Timeout | undefined } = Object.create(null);
    private mqttHandleIntervalMs: number = 0;
    private unseenTimeMs: number = 0;
    /** Smoothing per device; room = learned room it belongs to, '' = position from distances only. */
    private positionFilters: { [device: string]: { filter: PositionFilter; room: string; floor?: string } } =
        Object.create(null);
    /** ESPresense settings per cleaned settings id: original MQTT key and last config JSON. */
    private settingsConfigs: { [cleanId: string]: { key: string; config: Record<string, any> } } = Object.create(null);
    /** Device alias (config.id, e.g. phone:iphone-tim) -> original settings key (e.g. irk:...). */
    private settingsKeyByAlias: { [alias: string]: string } = Object.create(null);
    /** Cleaned device id below devices. -> id as used by ESPresense. */
    private rawDeviceIds: { [cleanId: string]: string } = Object.create(null);
    private calibrations: Calibrations;
    /** Learned rooms and positions; replaced as soon as the configuration is known. */
    learning: Learning;
    private signalTracker: SignalTracker;
    private readonly reachability = new Reachability();
    /** receivers whose object shows in ioBroker whether they can be reached */
    private readonly reachabilityShown = new Set<string>();
    /** Last decision of the learned points per cleaned device id, only while they are used. */
    private learnedStates: { [device: string]: LearnedRoomState } = Object.create(null);
    /** Rooms of ioBroker and the receivers hanging in them */
    roomEnums: RoomEnums;
    /** all devices present had time to get a room after the start */
    private occupancyKnown = false;
    private enumTimer: ioBroker.Timeout | undefined;
    /** ioBroker room per device: enum id, '' without one, NOT_HOME while away */
    private effectiveAreas: { [device: string]: string } = Object.create(null);
    private learnFile: JsonFile;
    private walkFiles: WalkFiles;
    /** raw values of the final tests, one file per device and room */
    private testFiles: WalkFiles;
    private looksFile: JsonFile;
    /** icon and colour per device */
    private looks = new DeviceLooks(looks => this.looksFile.save(looks));
    /** false: the file could not be read, nothing may be stored */
    private looksLoaded = false;
    /** devices whose object has its icon since the start */
    private lookShown = new Set<string>();
    private houseFile: JsonFile;
    /** Floor plan of home3d, if one was chosen */
    house: HouseSource;
    private houseLoaded = false;
    private widgetMap = new WidgetMap(Date.now().toString(36));
    private widgetSketch: { at: number; sketch?: WidgetSketch } | undefined;
    private houseWatched: { instance: string; file: string } | undefined;
    /** Room assignment per cleaned device id. */
    private roomAssignments: { [device: string]: GroupedRoomAssignment } = Object.create(null);
    /** Latest distance per room (node), per cleaned device id. Kept in memory: the garbage collector resets the states. */
    private roomReadings: { [device: string]: { [room: string]: { distance: number; ts: number } } } =
        Object.create(null);
    private roomOptions: RoomAssignmentOptions = defaultRoomAssignmentOptions;
    private lastRoomDistance: { [device: string]: number | null } = Object.create(null);
    /** Room shown in devices.<id>.room (NOT_HOME while away with coming-home active). */
    private effectiveRooms: { [device: string]: string } = Object.create(null);
    private presences: { [device: string]: Presence } = Object.create(null);
    private presenceOptions = defaultPresenceOptions;
    /** who is at home, only if entrances are configured; presences are not used then */
    private homePresence: HomePresence | undefined;
    private homeFile: JsonFile;
    /** devices that have their buttons since the start */
    private readonly homeButtons = new Set<string>();
    /** the adapter was running until then */
    private lastRun = 0;
    /** Time of the last restart command sent by the adapter, per cleaned room id ('*' = all rooms). */
    private restartedAt: { [room: string]: number } = Object.create(null);
    private firmwareWarned: Set<string> = new Set();
    private roomInterval: ioBroker.Interval | undefined = undefined;
    /** NSPanels as BLE receivers, only if the panel connection is enabled */
    private panels: PanelBridge | undefined;
    /** hourly signal level between the receivers */
    private readonly linkStats = new LinkStats();
    /** reported `max_distance` of the nodes in this run */
    private readonly nodeRanges = new Map<string, number>();
    /** signal strength in 1 m the nodes use for a device (dBm), from their reports */
    private readonly deviceRssi1m: { [device: string]: number } = Object.create(null);
    /** nodes whose `max_distance` was switched off once for learned rooms, kept in `nodeRangeDone` */
    private readonly nodeRangeDone = new Set<string>();
    /** received topics of every node per cleaned room id, to delete the stored messages of a removed one */
    private readonly nodeTopics = new Map<string, Set<string>>();
    /** topics whose stored message was deleted: the broker sends the empty message to the adapter too */
    private readonly removedTopics = new Set<string>();
    /** values of a link between receivers stay this much longer than those of a device */
    private linkHoldMs = 300_000;

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({
            ...options,
            name: 'espresense',
        });
        this.library = new Library(this);
        // the configuration is not known yet here, it is read with every value
        this.library.writeRule = id => {
            const details = this.config?.stateDetails;
            return writeRule(
                id,
                this.config?.stateFullRate === true,
                this.config?.statePositionLive !== false,
                device => {
                    const quality = this.library.readdb(`devices.${device}.positionQuality`)?.val;
                    return typeof quality === 'number' ? quality : undefined;
                },
                details === 'off' || details === 'live' ? details : 'slow',
            );
        };
        this.calibrations = this.createCalibrations();
        this.roomEnums = this.createRoomEnums();
        this.learnFile = new JsonFile(this, LEARN_FILE);
        this.walkFiles = new WalkFiles(this, WALK_DIR);
        this.testFiles = new WalkFiles(this, TEST_DIR);
        this.looksFile = new JsonFile(this, LOOKS_FILE);
        this.houseFile = new JsonFile(this, HOUSE_FILE);
        this.homeFile = new JsonFile(this, HOME_FILE);
        this.house = this.createHouse();
        [this.learning, this.signalTracker] = this.createLearning();
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('objectChange', this.onObjectChange.bind(this));
        this.on('fileChange', this.onFileChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    private async onReady(): Promise<void> {
        // Reset the connection indicator during startup
        await this.setState('info.connection', false, true);
        await this.library.init(utils.I18n);
        this.log.info(`Starting ${this.name} adapter v${this.version}`);
        const statesBefore = await this.getStatesAsync('*');
        for (const [id, state] of Object.entries(statesBefore)) {
            // written a moment ago
            if (id !== `${this.namespace}.info.connection`) {
                this.lastRun = Math.max(this.lastRun, state?.ts ?? 0);
            }
        }
        await this.library.initStates(statesBefore);
        this.library.defaults.updateStateOnChangeOnly = false;

        await this.library.writedp('devices', undefined, genericStateObjects.devices);
        await this.library.writedp('rooms', undefined, genericStateObjects.rooms);
        await this.library.writedp('settings', undefined, genericStateObjects.settings);
        await this.library.writedp('global', undefined, genericStateObjects.global);
        // node-local values that make no sense as a command to all nodes
        const notGlobal = ['roomEnum', 'max_distance_ioBroker', 'positionsArray', 'status', 'name', 'enroll', 'output'];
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
            this.deviceList.load(temp.val);
        }
        this.deviceListLoaded = true;
        const done = this.library.readdb('nodeRangeDone')?.val;
        if (done && typeof done === 'string') {
            (JSON.parse(done) as string[]).forEach(node => this.nodeRangeDone.add(node));
        }
        // only the states that take commands: everything written here would come back otherwise
        await this.subscribeStatesAsync('devices.*.convert');
        await this.subscribeStatesAsync('devices.*.calibrate2m');
        await this.subscribeStatesAsync('rooms.*');
        await this.subscribeStatesAsync('global.*');
        await this.subscribeStatesAsync('settings.*');
        if (this.config.doorSensorId) {
            await this.subscribeForeignStatesAsync(this.config.doorSensorId);
        }
        this.namedDevices = {};
        //check config
        let testIt: any = this.config.MQTTServerIp;
        if ((typeof testIt != 'string' || !testIt.trim()) && !this.config.MQTTUseServer) {
            // a new instance, that is no error
            this.log.info('No MQTT broker is configured yet. Choose one in the settings of this instance.');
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
        const handleS = tuningOf(this.config)?.handleS ?? testIt;
        this.mqttHandleIntervalMs = Math.min(Math.max(0, handleS) * 1000, MAX_TIMEOUT_MS);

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
        this.linkHoldMs = Math.max(300_000, 4000 * panelBeaconS(this.config.panelsBeacon));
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
        [this.learning, this.signalTracker] = this.createLearning();
        // configuration ok
        // refresh states
        if ((this.config.selectedDevices || []).length > 0) {
            await this.library.cleanUpTree(
                [
                    ...this.config.selectedDevices.map(a => `devices.${this.library.cleandp(a.id, false, true)}`),
                    'devices.node_',
                ],
                [`devices.`],
                -1,
            );
        }
        await this.library.initStates(await this.getStatesAsync('*'));
        if (this.config.stateDetails === 'off') {
            const removed = await this.library.removeUnwritten();
            if (removed) {
                this.log.info(`${removed} states with single values per receiver removed, they are switched off`);
            }
        }

        for (const id of Object.keys(this.library.getStates('^rooms\\.[^.]+\\.status$'))) {
            this.reachability.expect(id.split('.')[1]);
        }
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

        await this.loadHouse();
        await this.loadLearning();
        await this.loadLooks();
        await this.loadRoomEnums();
        await this.loadHome();
        if (this.houseLoaded) {
            // only now it is known on which floors the devices are
            await this.updateHome3d();
        }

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
        await migratePanelStates(this);
        if (this.config.panelsEnabled === true || this.config.panelsOwnFirmware === true) {
            // before the first connection: device settings arrive right after it
            this.panels = new PanelBridge(this);
        } else if (
            Object.values(this.library.getStates('^scanners\\..*\\.scannerRequested$')).some(s => s?.val === true)
        ) {
            this.log.warn(
                'The connection to the NSPanels and scanners is disabled, but their BLE scanner was not switched off before. Enable the connection, switch the scanner off and save',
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
            this.checkReceivers();
            if (this.deviceList.maintain()) {
                this.writeDeviceList().catch(e => this.log.warn(`Persisting deviceDB failed: ${e}`));
            }
            for (const hour of this.linkStats.take(Date.now())) {
                this.writeLinkHour(hour).catch(e => this.log.warn(`Link ${hour.sender} ${hour.receiver}: ${e}`));
            }
            for (const device of Object.keys(this.roomAssignments)) {
                this.updateRoom(device).catch(e => this.log.warn(`Room update ${device} failed: ${e}`));
            }
        }, 5000);
        // the number of devices in a learned room may be left over from before the restart
        this.setTimeout(() => {
            for (const room of this.learning.learnRooms.filter(r => !r.receiver)) {
                this.writeRoomOccupancy(room.id).catch(e => this.log.warn(`Room ${room.id}: ${e}`));
            }
            this.occupancyKnown = true;
            this.syncAreas().catch(e => this.log.warn(`Room update failed: ${e}`));
        }, OCCUPANCY_RESET_MS);
    }

    private createCalibrations(): Calibrations {
        return new Calibrations({
            log: { info: t => this.log.info(maskIrk(t)), warn: t => this.log.warn(maskIrk(t)) },
            later: (callback, ms) => {
                this.setTimeout(callback, ms);
            },
            absorption: room => {
                const value = this.library.readdb(`rooms.${room}.absorption`)?.val;
                return typeof value === 'number' && value > 0 ? value : 2.7;
            },
            panelOffset: room => this.panels?.rxOffset(room),
            deviceRssi1m: device => {
                const value = this.deviceSettings(device).entry?.config['rssi@1m'];
                return typeof value === 'number' ? value : undefined;
            },
            connected: () => !!this.mqttClient?.client.connected,
            applyDevice: async (device, rssi1m) => {
                const { key, rawId, entry } = this.deviceSettings(device);
                await this.publishDeviceConfig(key, entry?.config ?? { id: rawId }, rssi1m);
            },
            applyOffset: async (room, offset) => {
                await this.panels?.onRoomState(`rooms.${room}.rx_offset_rssi`, offset);
            },
        });
    }

    /**
     * ESPresense settings of a device.
     *
     * @param device cleaned device id below devices.
     * @returns its original id, the key of its settings and the settings, if there are any
     */
    private deviceSettings(device: string): {
        rawId: string;
        key: string;
        entry?: { key: string; config: Record<string, any> };
    } {
        const rawId = this.rawDeviceIds[device] ?? device;
        const key = this.settingsKeyByAlias[rawId] ?? rawId;
        return { rawId, key, entry: Object.values(this.settingsConfigs).find(e => e.key === key) };
    }

    // ---------------------------------------------------------------- rooms of ioBroker

    private createRoomEnums(): RoomEnums {
        return new RoomEnums({
            log: { info: t => this.log.info(t), warn: t => this.log.warn(t) },
            read: async () => {
                const objects = await this.getForeignObjectsAsync(`${ENUM_ROOMS}.*`, 'enum');
                const config = await this.getForeignObjectAsync('system.config');
                return {
                    language: config?.common?.language ?? 'en',
                    enums: Object.entries(objects ?? {}).map(([id, obj]) => ({
                        id,
                        name: obj?.common?.name,
                        members: Array.isArray(obj?.common?.members) ? obj.common.members : [],
                    })),
                };
            },
            write: (receiver, assignment, states) => {
                this.roomEnumQueue = this.roomEnumQueue
                    .then(() => this.writeRoomEnum(receiver, assignment, states))
                    .catch(e => this.log.warn(`Room of ${receiver}: ${e}`));
            },
            planEnum: receiver => this.learning.planEnumOf(receiver),
            objectIds: receiver => [`${this.namespace}.rooms.${receiver}`],
            changed: () => {
                this.onRoomEnums().catch(e => this.log.warn(`Room update failed: ${e}`));
            },
        });
    }

    /** one write after the other, otherwise an old selection could win */
    private roomEnumQueue: Promise<void> = Promise.resolve();

    private async loadRoomEnums(): Promise<void> {
        await this.subscribeForeignObjectsAsync(`${ENUM_ROOMS}.*`);
        await this.subscribeForeignObjectsAsync('system.config');
        const stored: { [receiver: string]: Assignment } = {};
        for (const [id, state] of Object.entries(await this.getStatesAsync('rooms.*.roomEnum'))) {
            const native = (await this.getForeignObjectAsync(id))?.native;
            stored[id.split('.')[3]] = {
                value: typeof state?.val === 'string' ? state.val : '',
                chosen: native?.chosen === true,
            };
        }
        await this.roomEnums.load(stored);
        for (const room of this.learning.learnRooms) {
            this.roomEnums.register(room.id);
        }
        this.learning.logUse();
    }

    private async writeRoomEnum(
        receiver: string,
        { value, chosen }: Assignment,
        states: { [id: string]: string },
    ): Promise<void> {
        const id = `rooms.${receiver}.roomEnum`;
        const before = await this.getObjectAsync(id);
        const obj: ioBroker.SettableStateObject = {
            type: 'state',
            common: {
                name: this.library.getTranslationObj('room.roomEnum'),
                type: 'string',
                role: 'text',
                def: '',
                read: true,
                write: true,
                states,
            },
            native: { noReset: true, chosen },
        };
        // replaced, not extended: rooms that no longer exist have to disappear from the selection
        if (
            JSON.stringify([before?.common?.states, before?.native?.chosen]) !== JSON.stringify([states, chosen]) ||
            JSON.stringify(before?.common?.name) !== JSON.stringify(obj.common.name)
        ) {
            await this.setObjectAsync(id, {
                ...obj,
                ...(before?.acl ? { acl: before.acl as ioBroker.StateACL } : {}),
            });
        }
        const state = await this.getStateAsync(id);
        if (state?.val !== value || !state.ack) {
            await this.setStateAsync(id, { val: value, ack: true });
        }
        this.library.setdb(id, 'state', value, 'string', true);
    }

    /** Assignments, names or the list of rooms changed. */
    private async onRoomEnums(): Promise<void> {
        this.learning.houseChanged();
        await this.syncAreas();
        await this.updateAllRooms();
    }

    /** areas.<room>.* for every ioBroker room in use */
    private async syncAreas(): Promise<void> {
        const used = new Map(this.roomEnums.used.map(id => [this.areaId(id), id]));
        const existing = new Set(
            Object.keys(this.library.getStates('^areas\\.')).flatMap(id => id.split('.').slice(1, 2)),
        );
        for (const area of existing) {
            if (!used.has(area)) {
                await this.library.deleteTree(`areas.${area}`);
            }
        }
        if (used.size) {
            await this.library.writedp('areas', undefined, genericStateObjects.areas);
        }
        for (const [area, id] of used) {
            const name = this.roomEnums.nameOf(id);
            const obj: ioBroker.ChannelObject = { _id: '', type: 'channel', common: { name }, native: { enum: id } };
            await this.library.writedp(`areas.${area}`, undefined, obj);
            // writedp does not change an object that exists
            await this.extendObjectAsync(`areas.${area}`, { common: { name }, native: { enum: id } });
            // after a restart nobody has a room yet: do not report empty rooms for a moment
            if (this.occupancyKnown || !this.library.readdb(`areas.${area}.occupancy`)) {
                await this.writeAreaOccupancy(id);
            }
        }
    }

    /**
     * Id below areas. for an ioBroker room, nested rooms keep their whole path.
     *
     * @param id enum id
     * @returns the id
     */
    private areaId(id: string): string {
        return this.library.cleandp(id.slice(ENUM_ROOMS.length + 1).replace(/\./g, '-'), false, true);
    }

    private async writeAreaOccupancy(id: string): Promise<void> {
        const present = Object.keys(this.effectiveAreas)
            .filter(d => this.effectiveAreas[d] === id)
            .sort();
        const area = `areas.${this.areaId(id)}`;
        await this.library.writedp(`${area}.devices`, JSON.stringify(present), genericStateObjects.roomDevices);
        await this.library.writedp(`${area}.occupancy`, present.length, genericStateObjects.roomOccupancy);
    }

    /**
     * ioBroker room of a device, always written together with devices.<id>.room.
     *
     * @param device cleaned device id below devices.
     * @param room receiver or learned room, NOT_HOME
     */
    private async writeArea(device: string, room: string): Promise<void> {
        const id = room === NOT_HOME ? undefined : this.roomEnums.enumOf(room);
        const area = room === NOT_HOME ? NOT_HOME : (id ?? '');
        const before = this.effectiveAreas[device];
        this.effectiveAreas[device] = area;
        const name = room === NOT_HOME ? '' : this.nameOfRoom(room);
        await this.library.writedp(`devices.${device}.roomName`, name, genericStateObjects.roomName);
        await this.library.writedp(`devices.${device}.roomId`, area, genericStateObjects.roomId);
        if (before !== area) {
            for (const a of [before, area]) {
                if (a && a !== NOT_HOME && this.roomEnums.used.includes(a)) {
                    await this.writeAreaOccupancy(a);
                }
            }
        }
    }

    /**
     * @param room receiver or learned room
     * @returns its name for the user
     */
    private nameOfRoom(room: string): string {
        const id = this.roomEnums.enumOf(room);
        return id
            ? this.roomEnums.nameOf(id)
            : (this.learning.learnRooms.find(r => r.id === room)?.name ?? this.namedDevices[room] ?? room);
    }

    // ---------------------------------------------------------------- who is at home

    /** Entrances are configured: they replace the entry room. */
    private async loadHome(): Promise<void> {
        const entrances = parseEntrances(this.config.entrances);
        if (!entrances.length) {
            for (const id of Object.keys(this.library.getStates('^devices\\.[^.]+\\.set(Home|Away)$'))) {
                await this.library.deleteTree(id);
            }
            return;
        }
        await this.subscribeStatesAsync('devices.*.setHome');
        await this.subscribeStatesAsync('devices.*.setAway');
        const clean = (id: string): string => this.library.cleandp(id, false, true);
        const homeStates = parseHomeStates(this.config.homeStates, clean);
        const system = homeStates.some(s => s.gps) ? await this.getForeignObjectAsync('system.config') : undefined;
        const presence = new HomePresence(
            {
                log: {
                    debug: t => this.log.debug(maskIrk(t)),
                    info: t => this.log.info(maskIrk(t)),
                    warn: t => this.log.warn(maskIrk(t)),
                },
                now: Date.now,
                later: (run, ms) => {
                    this.setTimeout(run, ms);
                },
                place: device =>
                    this.placeOf(
                        device,
                        entrances.map(e => e.rooms),
                    ),
                key: room => this.roomKey(room),
                before: device => {
                    const home = this.library.readdb(`devices.${device}.home`)?.val;
                    const node = this.library.readdb(`devices.${device}.room`)?.val;
                    return {
                        home: typeof home === 'boolean' ? home : undefined,
                        shown: typeof node === 'string' && node && node !== NOT_HOME ? { room: node, node } : undefined,
                    };
                },
                changed: device => {
                    // a device that was never received has no states
                    if (this.library.readdb(`devices.${device}.room`)) {
                        this.updateRoom(device).catch(e => this.log.warn(`Room update ${device} failed: ${e}`));
                    }
                },
                save: data => this.homeFile.save(data),
                roomDelayMs: () => Math.min(this.mqttHandleIntervalMs + 2 * ROOM_UPDATE_MS, 10_000),
                staleMs: () => this.roomOptions.staleMs,
                position: coordinates(system?.common.latitude, system?.common.longitude),
            },
            entrances,
            homeStates,
            insideMs(this.config.insideSeconds),
        );
        let data: HomeData | undefined;
        try {
            data = await this.homeFile.load(parseHomeData);
        } catch (e: any) {
            this.log.warn(`Loading who is at home failed, starting again: ${e?.message || e}`);
        }
        const selected = (this.config.selectedDevices ?? []).map(d => clean(d.id));
        for (const device of Object.keys(data?.devices ?? {})) {
            if (selected.length && !selected.includes(device)) {
                delete data?.devices[device];
            }
        }
        const values: Parameters<HomePresence['load']>[1] = {};
        for (const id of presence.stateIds) {
            try {
                await this.subscribeForeignStatesAsync(id);
                const state = await this.getForeignStateAsync(id);
                values[id] = state ? { val: state.val, lc: state.lc ?? state.ts } : undefined;
            } catch (e: any) {
                this.log.debug(`Reading ${id} failed: ${e?.message || e}`);
            }
        }
        presence.load(data, values, this.lastRun);
        this.homePresence = presence;
        for (const device of new Set([...selected, ...Object.keys(data?.devices ?? {})])) {
            await this.createHomeButtons(device);
        }
        for (const device of presence.present) {
            // before the first report: its room and the number of devices in it stay
            if (this.library.readdb(`devices.${device}.room`)) {
                await this.updateRoom(device);
            }
        }
    }

    /**
     * Buttons for "is at home" and "is not at home". They never have a value.
     *
     * @param device cleaned device id
     */
    private async createHomeButtons(device: string): Promise<void> {
        // a device that was never received has no objects
        if (!this.homeButtons.has(device) && this.library.readdb(`devices.${device}.room`)) {
            this.homeButtons.add(device);
            await this.library.writedp(`devices.${device}.setHome`, undefined, genericStateObjects.setHome);
            await this.library.writedp(`devices.${device}.setAway`, undefined, genericStateObjects.setAway);
        }
    }

    /**
     * Room of a device by its last reports alone.
     *
     * @param device cleaned device id
     * @param entrances rooms of every entrance
     * @returns the learned room; as long as not every entrance can be recognised by what was learned, the nearest receiver
     */
    private placeOf(device: string, entrances: string[][]): Place {
        const learned = this.learning.measure(device, rooms => {
            const known = new Set([...rooms].map(r => this.roomKey(r)));
            return entrances.every(e => e.some(r => known.has(this.roomKey(r))));
        });
        if (learned) {
            return learned;
        }
        let nearest: { room: string; distance: number } | undefined;
        for (const [room, signal] of Object.entries(this.signalTracker.signals(device, RAW_MS))) {
            if (!signal.heard) {
                continue;
            }
            const setting = (key: string): number | undefined => {
                const value = this.library.readdb(`rooms.${room}.${key}`)?.val;
                return typeof value === 'number' ? value : undefined;
            };
            const absorption = setting('absorption') ?? 0;
            const distance = rssiToDistance(
                this.deviceRssi1m[device] ?? -65,
                signal.rssi + (setting('rx_offset_rssi') ?? 0),
                absorption > 0 ? absorption : 2.7,
            );
            const max = setting('max_distance_ioBroker') ?? -1;
            if ((max < 0 || distance <= max) && distance < (nearest?.distance ?? Infinity)) {
                nearest = { room, distance };
            }
        }
        return nearest ? { room: nearest.room } : 'unclear';
    }

    /** For the admin: who is at home, and why. */
    private get homeStatus(): object {
        if (!this.homePresence) {
            return { active: false, entrances: [], devices: [] };
        }
        const { entrances, devices } = this.homePresence.status;
        return {
            active: true,
            entrances,
            devices: devices
                .filter(d => this.ownsDevice(d.device))
                .map(d => ({
                    ...d,
                    name: this.nameOf(d.device) ?? d.device,
                    ...(d.room ? { roomName: this.nameOfRoom(d.room) } : {}),
                })),
        };
    }

    // ---------------------------------------------------------------- learned rooms and positions

    private createLearning(): [Learning, SignalTracker] {
        const windowMs = tuningOf(this.config ?? {})?.windowMs ?? Number(this.config?.panelsRssiWindowMs);
        const tracker = new SignalTracker(
            this.roomOptions.staleMs,
            windowMs > 0 ? windowMs : 15_000,
            room => this.panels?.isScanning(room) ?? true,
            Date.now,
            (device, receiver) => this.reportFloor(device, receiver),
        );
        const learning = new Learning(
            {
                log: {
                    debug: t => this.log.debug(maskIrk(t)),
                    info: t => this.log.info(maskIrk(t)),
                    warn: t => this.log.warn(maskIrk(t)),
                },
                now: Date.now,
                later: (callback, ms) => {
                    this.setTimeout(callback, ms);
                },
                save: data => this.learnFile.save(data),
                saveWalk: walk => this.walkFiles.save(walk),
                changeWalk: (id, change, done) => this.walkFiles.change(id, parseWalk, change, done),
                deleteWalk: id => this.walkFiles.remove(id),
                saveTest: record => this.testFiles.save(record),
                deleteTest: id => this.testFiles.remove(id),
                boost: on => this.boostReceivers(on),
                house: () => this.house.house,
                houseOptions: () => this.house.options,
                placeOf: id => {
                    const p = this.roomDB[id];
                    const [x, y, z] = Array.isArray(p) ? p.map(Number) : [];
                    return Number.isFinite(x) && Number.isFinite(y)
                        ? { x, y, ...(Number.isFinite(z) ? { z } : {}), floor: this.house.floorOf(id) }
                        : undefined;
                },
                receivers: () => this.receiverInfos(),
                floorOf: id => this.house.floorOf(id),
                enumOf: id => this.roomEnums.enumOf(id),
                assign: (id, enumId) => this.roomEnums.choose(id, enumId),
                release: id => this.roomEnums.release(id),
                roomId,
                roomIds: () => [
                    ...new Set(Object.keys(this.library.getStates('^rooms\\.')).map(id => id.split('.')[1])),
                ],
                writeRoom: room => {
                    this.writeLearnedRoom(room).catch(e => this.log.warn(`Room ${room.id}: ${e}`));
                },
                removeRoom: room => {
                    if (!room.receiver) {
                        this.removeLearnedRoom(room.id).catch(e => this.log.warn(`Room ${room.id}: ${e}`));
                    }
                },
                measures: device => !!this.homePresence && this.ownsDevice(device),
                roomByDistance: device => this.roomAssignments[device]?.room ?? NOT_HOME,
                changed: () => {
                    this.applyNodeRanges();
                    this.updateAllRooms().catch(e => this.log.warn(`Room update failed: ${e}`));
                },
            },
            tracker,
            { relativeMargin: this.roomOptions.relativeMargin, minDwellMs: this.roomOptions.minDwellMs },
        );
        return [learning, tracker];
    }

    private async loadLearning(): Promise<void> {
        let data: LearnData | undefined;
        try {
            data = await this.learnFile.load(parseLearnData);
        } catch (e: any) {
            // do not go on with empty data: it would overwrite the learned points
            this.log.error(`Loading the learned points failed, learning is not available: ${e?.message || e}`);
            return;
        }
        // one after the other, only what is needed for comparing stays in memory
        const walks = await this.walkFiles.load(raw => {
            const walk = parseWalk(raw);
            return walk && walkHead(walk);
        });
        this.learning.loadWalks(walks);
        this.learning.loadTests(await this.testFiles.load(parseTestRecord));
        this.learning.load(data);
        for (const room of this.learning.learnRooms) {
            if (!room.receiver) {
                await this.writeLearnedRoom(room);
            }
        }
    }

    private async loadLooks(): Promise<void> {
        try {
            this.looks.load((await this.looksFile.load(parseLooks)) ?? []);
        } catch (e: any) {
            // do not go on without: other colours would be stored
            this.log.warn(`Loading the icons and colours of the devices failed: ${e?.message || e}`);
            return;
        }
        this.looksLoaded = true;
        for (const device of this.learning.recordedDevices) {
            this.looks.ensure({ device, name: this.nameOf(device) });
        }
    }

    /**
     * Write icon and colour to the object of a device, once per start.
     *
     * @param device cleaned device id
     * @param chosen the user has just chosen them, else those set in ioBroker stay
     */
    private async showLook(device: string, chosen = false): Promise<void> {
        const look = this.looks.get(device);
        if (!look || (this.lookShown.has(device) && !chosen)) {
            return;
        }
        this.lookShown.add(device);
        const id = `devices.${device}`;
        const obj = await this.getObjectAsync(id);
        const change = obj && lookChange(obj.common, obj.native?.look, look, chosen);
        if (change) {
            await this.extendObjectAsync(id, change);
        }
    }

    /**
     * A device of the user gets its icon and colour.
     *
     * @param device cleaned device id
     */
    private addLook(device: string): void {
        if (this.looksLoaded && device) {
            this.looks.ensure({ device, id: this.rawDeviceIds[device], name: this.nameOf(device) });
            this.showLook(device).catch(e => this.log.warn(`Icon of ${device}: ${e}`));
        }
    }

    private nameOf(device: string): string | undefined {
        const selected = (this.config.selectedDevices || []).find(
            d => this.library.cleandp(d.id, false, true) === device,
        );
        return selected?.name || this.namedDevices[this.rawDeviceIds[device] ?? device];
    }

    /** Picture behind the plan as the admin stored it; read again only now and then. */
    private async readSketch(): Promise<WidgetSketch | undefined> {
        const now = Date.now();
        if (this.widgetSketch && now - this.widgetSketch.at < SKETCH_READ_MS) {
            return this.widgetSketch.sketch;
        }
        // before reading: several widgets ask at the same time
        const read: { at: number; sketch?: WidgetSketch } = (this.widgetSketch = {
            at: now,
            sketch: this.widgetSketch?.sketch,
        });
        try {
            read.sketch = (await this.fileExistsAsync(this.namespace, SKETCH_FILE))
                ? parseSketch(
                      JSON.parse((await this.readFileAsync(this.namespace, SKETCH_FILE))?.file?.toString() ?? ''),
                  )
                : undefined;
        } catch (e) {
            read.sketch = undefined;
            this.log.debug(`${SKETCH_FILE}: ${String(e)}`);
        }
        return read.sketch;
    }

    /** Where the devices with an icon are, for the widget: the same as the admin shows. */
    private widgetDevices(): WidgetDevice[] {
        return this.looks.list.map(({ device }) => {
            const value = (state: string): ioBroker.StateValue | undefined =>
                this.library.readdb(`devices.${device}.${state}`)?.val;
            let place: unknown;
            try {
                place = JSON.parse(String(value('position')));
            } catch {
                // no position yet
            }
            const [x, y] = Array.isArray(place) ? (place as unknown[]) : [];
            const quality = value('positionQuality');
            // below 0 there is no position, the state keeps the last one
            const placed =
                typeof x === 'number' && typeof y === 'number' && !(typeof quality === 'number' && quality < 0);
            const room = value('roomName');
            const floor = this.lastFloor(device);
            return {
                id: device,
                ...(placed ? { x, y } : {}),
                ...(floor ? { floor } : {}),
                ...(typeof room === 'string' && room ? { room } : {}),
            };
        });
    }

    /**
     * A widget of vis asks for the map. It asks every few seconds: plan and icons are only sent if they changed.
     *
     * @param obj message of the widget
     */
    private async onWidgetMessage(obj: ioBroker.Message): Promise<void> {
        if (!obj.callback) {
            return;
        }
        const { rev } = (obj.message ?? {}) as { rev?: unknown };
        const answer = this.widgetMap.answer(
            rev,
            this.houseLoaded ? this.house.house : undefined,
            await this.readSketch(),
            this.looksLoaded ? this.looks.list : [],
            device => this.nameOf(device) || device,
            this.looksLoaded ? this.widgetDevices() : [],
        );
        this.sendTo(obj.from, obj.command, answer as ioBroker.MessagePayload, obj.callback);
    }

    /**
     * Requests of the admin for icon and colour of the devices.
     *
     * @param obj message from admin
     */
    private async onLookMessage(obj: ioBroker.Message): Promise<void> {
        const msg = (obj.message ?? {}) as { [key: string]: unknown };
        const lookFor = (raw: unknown): LookFor[] => {
            const { device: id, name } = (raw ?? {}) as { device?: unknown; name?: unknown };
            if (typeof id !== 'string' || !id) {
                return [];
            }
            // as the nodes send it or as below devices.
            const device = this.library.cleandp(id, false, true);
            return [{ device, id, name: typeof name === 'string' ? name : this.nameOf(device) }];
        };
        let error: string | undefined;
        if (!this.looksLoaded) {
            error = 'learnError_notReady';
        } else if (obj.command === 'lookSave') {
            const [device] = lookFor(msg);
            const problem = device ? this.looks.choose(device, msg.icon, msg.color) : 'noDevice';
            if (problem) {
                error = problem === 'noDevice' ? 'learnError_noDevice' : `lookError_${problem}`;
            } else {
                await this.showLook(device.device, true);
            }
        } else if (obj.command !== 'lookGet') {
            error = 'learnError_invalid';
        }
        const asked = (Array.isArray(msg.devices) ? msg.devices : []).flatMap(lookFor);
        const answer = {
            error,
            looks: this.looks.list,
            proposals: this.looks
                .propose(asked)
                .map((look, i) => ({ ...look, asked: asked[i].id, stored: !!this.looks.get(look.device) })),
            icons: DEVICE_ICONS,
            colors: LOOK_COLORS,
        };
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, answer, obj.callback);
        }
    }

    private createHouse(): HouseSource {
        return new HouseSource({
            // the logger does not exist yet when the adapter object is created
            log: {
                debug: t => this.log.debug(t),
                info: t => this.log.info(t),
                warn: t => this.log.warn(t),
            },
            projects: async () => {
                const prefix = 'system.adapter.home3d.';
                const instances = await this.getObjectViewAsync('system', 'instance', {
                    startkey: prefix,
                    endkey: `${prefix}\u9999`,
                });
                const result: { instance: string; project: string }[] = [];
                for (const { id } of instances.rows) {
                    const instance = id.slice('system.adapter.'.length);
                    const entries = await this.readDirAsync(instance, '').catch(() => []);
                    for (const entry of entries.filter(e => e.isDir)) {
                        if (await this.fileExistsAsync(instance, `${entry.file}/${HOME3D_FILE}`)) {
                            result.push({ instance, project: entry.file });
                        }
                    }
                }
                return result;
            },
            read: async (instance, project) => {
                const file = `${project}/${HOME3D_FILE}`;
                if (!(await this.fileExistsAsync(instance, file))) {
                    return undefined;
                }
                return (await this.readFileAsync(instance, file))?.file?.toString() ?? '';
            },
            watch: source => {
                this.watchHouse(source && { instance: source.instance, file: `${source.project}/${HOME3D_FILE}` });
            },
            save: data => this.houseFile.save(data),
            moved: receiver => this.learning.receiverMoved(receiver),
            follow: plan => this.followPlan(plan),
            changed: () => {
                this.roomEnums.update();
                this.learning.houseChanged();
                this.updateHome3d().catch(e => this.log.warn(`Positions for home3d failed: ${e}`));
                this.updateAllRooms().catch(e => this.log.warn(`Room update failed: ${e}`));
            },
        });
    }

    /**
     * The plan was corrected: the receivers still hang where they hung, so they follow the walls next to them.
     *
     * @param plan comparison of the plan before and after
     */
    private followPlan(plan: PlanFollow): void {
        for (const [receiver, position] of Object.entries(this.roomDB)) {
            if (!Array.isArray(position) || !position.slice(0, 2).every(v => Number.isFinite(v))) {
                continue;
            }
            const [x, y, z = 0] = position;
            const { point } = plan.follow([x, y], this.house.floorOf(receiver));
            if (Math.hypot(point[0] - x, point[1] - y) < 0.005) {
                continue;
            }
            const round = (v: number): number => Math.round(v * 100) / 100;
            const next: [number, number, number] = [round(point[0]), round(point[1]), z];
            this.roomDB[receiver] = next;
            this.log.info(
                `Floor plan corrected: ${receiver} follows its walls from [${x},${y}] to [${next[0]},${next[1]}]`,
            );
            this.library
                .writedp(`rooms.${receiver}.positionsArray`, JSON.stringify(next), undefined, true)
                .catch(e => this.log.warn(`Position of ${receiver} cannot be written: ${e}`));
        }
        this.learning.followPlan(plan);
    }

    private watchHouse(next: { instance: string; file: string } | undefined): void {
        const before = this.houseWatched;
        this.houseWatched = next;
        const apply = async (): Promise<void> => {
            if (before) {
                await this.unsubscribeForeignFiles(before.instance, before.file);
            }
            if (next) {
                await this.subscribeForeignFiles(next.instance, next.file);
            }
        };
        apply().catch(e => this.log.debug(`Watching the files of home3d failed: ${e}`));
    }

    private refreshHouse(): void {
        this.house.refresh().catch(e => this.log.warn(`Reading the floor plan failed: ${e}`));
    }

    /**
     * A file of another instance changed. Only the plan of home3d is subscribed.
     *
     * @param id instance
     * @param fileName path
     */
    private onFileChange(id: string, fileName: string): void {
        if (id === this.houseWatched?.instance && fileName === this.houseWatched.file) {
            this.refreshHouse();
        }
    }

    private async loadHouse(): Promise<void> {
        try {
            await this.house.load((await this.houseFile.load(parseHouseData)) ?? { version: 1 });
        } catch (e: any) {
            this.log.error(`Loading the floor plan failed: ${e?.message || e}`);
            return;
        }
        this.houseLoaded = true;
    }

    /** The plan or its place changed: convert the last positions again, without a plan the states are removed. */
    private async updateHome3d(): Promise<void> {
        const placed = !!this.house.toHome3d([0, 0]);
        const key = placed ? 'position' : 'positionHome3d';
        for (const [id, state] of Object.entries(this.library.getStates(`^devices\\.[^.]+\\.${key}$`))) {
            if (!placed) {
                await this.library.deleteTree(id);
                continue;
            }
            let position: unknown;
            try {
                position = JSON.parse(String(state?.val));
            } catch {
                continue;
            }
            if (Array.isArray(position)) {
                const device = id.split('.')[1];
                await this.writeHome3d(device, position, this.lastFloor(device));
            }
        }
    }

    /**
     * Floor of the last position of a device.
     *
     * @param device cleaned device id
     * @returns id of the floor
     */
    private lastFloor(device: string): string | undefined {
        // the learned room, devices.<id>.room is only the nearest node
        const room = this.effectiveRooms[device] ?? this.library.readdb(`devices.${device}.room`)?.val;
        if (typeof room === 'string' && room && room !== NOT_HOME) {
            return this.learning.floorOf(room);
        }
        // away: the position stays where it was, only the height still tells the floor
        try {
            const before = JSON.parse(String(this.library.readdb(`devices.${device}.positionHome3d`)?.val));
            return Number.isFinite(before?.y) ? this.house.floorAt(before.y) : undefined;
        } catch {
            return undefined;
        }
    }

    private async writeHome3d(device: string, [x, y, z]: number[], floor: string | undefined): Promise<void> {
        const converted = [x, y].every(v => Number.isFinite(v))
            ? this.house.toHome3d([x, y], Number.isFinite(z) ? z : 0, floor)
            : undefined;
        if (converted) {
            await this.library.writedp(
                `devices.${device}.positionHome3d`,
                JSON.stringify(converted),
                genericStateObjects.positionHome3d,
            );
        }
    }

    /** Names and positions of the receivers, to find their rooms in the floor plan */
    private receiverInfos(): ReceiverInfo[] {
        return this.signalTracker.receiverIds.map(id => {
            const p = this.roomDB[id];
            const position = Array.isArray(p) && p.length >= 2 ? ([Number(p[0]), Number(p[1])] as const) : undefined;
            return {
                id,
                name: this.namedDevices[id] || id,
                ...(position?.every(v => Number.isFinite(v)) ? { position: [...position] } : {}),
                floor: this.house.floorOf(id),
            };
        });
    }

    /**
     * Objects of a room without receiver. native.learnedRoom tells the admin that it is no node.
     *
     * @param room the room
     */
    private async writeLearnedRoom(room: LearnRoom): Promise<void> {
        const id = `rooms.${room.id}`;
        await this.library.writedp(id, undefined, {
            ...(this.library.cloneGenericObject(statesObjects.rooms._channel) as ioBroker.DeviceObject),
            common: { name: room.name },
            native: { learnedRoom: true },
        });
        // writedp does not change an object that exists
        await this.extendObjectAsync(id, { common: { name: room.name }, native: { learnedRoom: true } });
        if (!this.library.readdb(`${id}.occupancy`)) {
            await this.writeRoomOccupancy(room.id);
        }
        this.roomEnums.register(room.id);
    }

    private async removeLearnedRoom(id: string): Promise<void> {
        await this.updateAllRooms();
        // it may have been created again in the meantime
        if (!this.learning.learnRooms.some(r => r.id === id)) {
            this.roomEnums.forget(id);
            await this.roomEnumQueue;
            await this.library.deleteTree(`rooms.${id}`);
            this.roomEnums.update();
            await this.syncAreas();
        }
    }

    /**
     * Forget an ESPresense node that does not exist any more: the messages the broker stores for it, its states and
     * what is known about it. Learned points and walks stay. A node that reports again is created as usual.
     *
     * @param id cleaned room id
     * @returns why it is not possible
     */
    private async removeReceiver(id: unknown): Promise<'online' | 'panel' | 'unknown' | 'mqtt' | undefined> {
        if (typeof id !== 'string' || !/^[0-9A-Za-z_-]+$/.test(id) || this.learning.isStandalone(id)) {
            return 'unknown';
        }
        if (this.panels?.isPanelRoom(id)) {
            return 'panel';
        }
        const stateIds = Object.keys(this.library.getStates(`^rooms\\.${id}\\.`));
        if (!stateIds.length) {
            return 'unknown';
        }
        if (this.signalTracker.isOnline(id) || this.library.readdb(`rooms.${id}.status`)?.val === 'online') {
            return 'online';
        }
        const mqtt = this.mqttClient;
        if (!mqtt?.client.connected) {
            return 'mqtt';
        }

        const seen = this.nodeTopics.get(id) ?? [];
        const names = nodeNames(id, seen);
        const topics = receiverTopics(id, stateIds, seen);
        // the settings of the beacon of the node; the empty message removes them like one from ESPresense
        const beacons = names.map(name => `node:${name}`);
        const settings = Object.values(this.settingsConfigs)
            .filter(e => beacons.includes(e.config.id))
            .map(e => `espresense/settings/${e.key}/config`);
        for (const topic of [...topics, ...settings]) {
            if (topic.startsWith('espresense/rooms/')) {
                this.removedTopics.add(topic);
            }
            await mqtt.publish(topic, '', { retain: true, qos: 1 });
        }
        this.nodeTopics.delete(id);

        // nothing that still waits to be processed may create it again
        for (const topic of Object.keys(this.delayedMessages)) {
            const [, kind, key, sub] = topic.split('/');
            if (
                (kind === 'rooms' && names.includes(key)) ||
                (kind === 'devices' && (names.includes(sub) || beacons.includes(key)))
            ) {
                delete this.delayedMessages[topic];
            }
        }
        this.signalTracker.removeReceiver(id);
        this.reachability.forget(id);
        this.reachabilityShown.delete(id);
        this.linkStats.remove(id);
        this.calibrations.forget(id);
        this.house.removeReceiver(id);
        this.panels?.forgetNode(id);
        delete this.roomDB[id];
        delete this.restartedAt[id];
        this.firmwareWarned.delete(id);
        this.nodeRanges.delete(id);
        if (this.nodeRangeDone.delete(id)) {
            await this.library.writedp(
                'nodeRangeDone',
                JSON.stringify([...this.nodeRangeDone]),
                genericStateObjects.nodeRangeDone,
            );
        }
        const sender = this.library.cleandp(`node:${id}`, false, true);
        delete this.rawDeviceIds[sender];
        for (const beacon of beacons) {
            delete this.namedDevices[beacon];
            delete this.deviceList.devices[beacon];
        }
        await this.writeDeviceList();

        const affected = Object.keys(this.roomAssignments).filter(device => {
            const readings = this.roomReadings[device];
            const used = !!readings?.[id] || this.effectiveRooms[device] === id;
            delete readings?.[id];
            if (this.effectiveRooms[device] === id) {
                // its list must not be written again
                delete this.effectiveRooms[device];
                delete this.learnedStates[device];
                this.learning.forget(device);
            }
            return used;
        });

        this.homePresence?.forgetRoom(id);
        const assigned = this.roomEnums.all[id];
        this.roomEnums.forget(id);
        await this.roomEnumQueue;
        await this.library.deleteTree(`rooms.${id}`);
        const channel = new RegExp(`^(devices\\.[^.]+\\.${id})\\.`);
        const channels = Object.keys(this.library.getStates('^devices\\.')).map(s => channel.exec(s)?.[1]);
        for (const tree of new Set(channels)) {
            if (tree) {
                await this.library.deleteTree(tree);
            }
        }
        await this.library.deleteTree(`devices.${sender}`);

        const learned = this.learning.receiverRemoved(id);
        if (learned) {
            await this.writeLearnedRoom(learned);
            if (assigned?.chosen) {
                this.roomEnums.choose(id, assigned.valid ? assigned.value : '');
            }
        }
        this.roomEnums.update();
        await this.syncAreas();
        for (const device of affected) {
            await this.updateRoom(device);
        }
        this.log.info(
            `Receiver ${names.join(', ')} removed, ${topics.length + settings.length} stored messages deleted on the broker`,
        );
        return undefined;
    }

    private async updateAllRooms(): Promise<void> {
        for (const device of Object.keys(this.roomAssignments)) {
            await this.updateRoom(device);
        }
    }

    /**
     * A node or panel uses this room id. If the room was learned without receiver, it is an ordinary room from now on.
     *
     * @param room cleaned room id
     */
    async receiverAppeared(room: string): Promise<void> {
        if (this.learning.receiverAppeared(room)) {
            await this.extendObjectAsync(`rooms.${room}`, { native: { learnedRoom: false } });
        }
    }

    /**
     * Take over everything the learned points need from a message, before messages are merged.
     *
     * @param topic espresense/...
     * @param message parsed payload
     * @param fromPanel created by the adapter from the data of a panel; its raw values arrive separately
     */
    private noteSignals(topic: string, message: any, fromPanel: boolean): void {
        const [, kind, key, sub, last] = topic.split('/');
        if (!key || !sub || last !== undefined || message === '') {
            return;
        }
        const appeared = (room: string): void => {
            this.receiverAppeared(room).catch(e => this.log.warn(`Room ${room}: ${e}`));
        };
        if (kind === 'rooms' && key !== '*') {
            const room = this.library.cleandp(key, false, true);
            if (sub === 'status') {
                this.signalTracker.setOnline(room, message === 'online');
                this.reachability.status(room, message === 'online');
            } else {
                this.signalTracker.seen(room);
                this.reachability.seen(room);
            }
            appeared(room);
            if (sub === 'max_distance') {
                this.applyNodeRange(room, Number(message));
            }
            return;
        }
        if (kind !== 'devices' || message === null || typeof message !== 'object') {
            return;
        }
        const room = this.library.cleandp(sub, false, true);
        this.signalTracker.setOnline(room, true);
        this.reachability.status(room, true);
        appeared(room);
        const { rssi, rawRssi } = message;
        if (fromPanel || typeof rssi !== 'number') {
            return;
        }
        const device = this.library.cleandp(key, false, true);
        this.calibrations.add(device, room, rssi, 1, message['rssi@1m']);
        const offset = this.library.readdb(`rooms.${room}.rx_offset_rssi`)?.val;
        const raw = typeof rawRssi === 'number' ? rawRssi : rssi - (typeof offset === 'number' ? offset : 0);
        if (key.startsWith('node:')) {
            this.linkStats.add(device, room, raw, Date.now());
            return;
        }
        const selected = this.config.selectedDevices ?? [];
        if (selected.length && !selected.some(d => d.id === key)) {
            return;
        }
        if (typeof message['rssi@1m'] === 'number') {
            this.deviceRssi1m[device] = message['rssi@1m'];
        }
        if (raw < 20 && raw >= -127) {
            this.learning.add(device, room, { rssi: raw, n: 1, t: Date.now() }, true);
            if (this.homePresence && this.isOwnDevice(key)) {
                this.homePresence.heard(device);
            }
        }
    }

    /**
     * Level below which a node does not report a device, because it calculates it to be farther away than its
     * `max_distance`. Learned points and walks remember it, so the setting may be changed at any time.
     *
     * @param device cleaned device id
     * @param receiver cleaned room id
     * @returns raw signal strength in dBm, undefined if the receiver reports everything it hears
     */
    private reportFloor(device: string, receiver: string): number | undefined {
        if (this.panels?.isPanelRoom(receiver)) {
            // a panel hands on every reading, its max_distance only limits the reports of the distance
            return undefined;
        }
        const setting = (key: string): number | undefined => {
            const value = this.library.readdb(`rooms.${receiver}.${key}`)?.val;
            return typeof value === 'number' ? value : undefined;
        };
        return nodeFloor(
            this.deviceRssi1m[device],
            setting('absorption'),
            setting('max_distance'),
            setting('rx_offset_rssi') ?? 0,
        );
    }

    /**
     * Learned rooms need weak readings too: switch off `max_distance` of a node, once.
     *
     * @param node cleaned room id
     * @param value its `max_distance`
     */
    private applyNodeRange(node: string, value: number): void {
        this.nodeRanges.set(node, value);
        if (this.nodeRangeDone.has(node) || !this.mqttClient?.client.connected) {
            return;
        }
        const wanted = this.learning.needsWeak;
        const action = nodeRangeAction(node, value, wanted, !!this.panels?.isPanelRoom(node), false);
        if (action === 'none') {
            return;
        }
        this.nodeRangeDone.add(node);
        this.library
            .writedp('nodeRangeDone', JSON.stringify([...this.nodeRangeDone]), genericStateObjects.nodeRangeDone)
            .catch(e => this.log.warn(`Persisting nodeRangeDone failed: ${e}`));
        if (action === 'set') {
            this.log.info(
                `Node ${node}: max_distance set from ${value} to 0 (off) once, so that the node reports weak devices for learned rooms. It can be limited again in the settings of the node`,
            );
            // not retained: a stored 0 would overwrite what the user sets at the node later, with every restart of it
            this.mqttClient
                .publish(`espresense/rooms/${node}/max_distance/set`, '0', { retain: false })
                .catch(e => this.log.warn(`Node ${node}: max_distance cannot be set: ${e}`));
        }
    }

    /** Weak readings may be needed from now on. */
    private applyNodeRanges(): void {
        for (const [node, value] of this.nodeRanges) {
            this.applyNodeRange(node, value);
        }
    }

    /** `rooms.<receiver>.unreach` of all receivers, also those that did not report since the start. */
    private async writeReachability(): Promise<void> {
        for (const room of this.reachability.receiverIds) {
            const value = this.reachability.unreachable(room);
            if (value === undefined || !this.library.readdb(`rooms.${room}.status`)) {
                continue;
            }
            await this.library.writedp(
                `rooms.${room}.unreach`,
                value,
                this.library.cloneGenericObject(statesObjects.rooms.unreach) as ioBroker.StateObject,
            );
            if (!this.reachabilityShown.has(room)) {
                this.reachabilityShown.add(room);
                await this.extendObjectAsync(`rooms.${room}`, { common: { statusStates: { offlineId: 'unreach' } } });
            }
        }
    }

    /** Without a connection nothing is known about the nodes. They are online again with their next message. */
    private checkReceivers(): void {
        if (this.mqttClient && !this.mqttClient.client.connected) {
            for (const room of this.signalTracker.receiverIds) {
                if (!this.panels?.isPanelRoom(room)) {
                    this.signalTracker.setOnline(room, false);
                }
            }
        }
        this.signalTracker.prune();
    }

    /**
     * Requests of the admin for learning and calibration.
     *
     * @param obj message from admin
     */
    private onLearnMessage(obj: ioBroker.Message): void {
        const msg = obj.message as { device?: unknown; room?: unknown; target?: unknown };
        let answer: object;
        if (obj.command === 'learnCheck') {
            this.learning
                .check()
                .then(result => {
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, result as ioBroker.MessagePayload, obj.callback);
                    }
                })
                .catch(e => this.log.warn(`${obj.command}: ${e}`));
            return;
        }
        if (!obj.command.startsWith('calibrate')) {
            answer = {
                ...this.learning.command(obj.command, msg),
                panels: this.panels?.panelRooms ?? [],
                connected: this.mqttClient?.client.connected === true,
            };
            if (obj.command === 'walkStart') {
                this.applyNodeRanges();
            }
            const started = /^(learn|walk|test)Start$/.test(obj.command) && !('error' in answer);
            if (started && typeof msg.device === 'string') {
                this.addLook(msg.device);
            }
        } else {
            let error: CalibrationError | undefined;
            if (obj.command === 'calibrateStart') {
                error =
                    typeof msg.device === 'string' && typeof msg.room === 'string'
                        ? this.calibrations.start(msg.device, msg.room, msg.target === 'offset' ? 'offset' : 'device')
                        : 'failed';
            }
            answer = { error, calibrations: this.calibrations.list, panels: this.panels?.panelRooms ?? [] };
        }
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, answer as ioBroker.MessagePayload, obj.callback);
        }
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
            for (const device of this.roomPending) {
                this.roomPending.delete(device);
                await this.refreshRoom(device).catch(e => this.log.warn(`Room update ${device} failed: ${e}`));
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
                    // receivers hear each other only now and then: the beacon of a panel comes every 30 s, if at all
                    this.rawDeviceIds[device]?.startsWith('node:') ? this.linkHoldMs : 0,
                    ...rooms.map(r => this.panels?.holdBonus(r, ts, this.unseenTimeMs) ?? 0),
                );
            });
            await this.writeReachability().catch(e => this.log.warn(`Writing unreach failed: ${e}`));
            await this.library.writeDue().catch(e => this.log.warn(`Writing states failed: ${e}`));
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
        // the beacon of a panel is that panel as a sender, like a node heard by another node
        const parts = topic.split('/');
        if (parts.length === 4 && parts[1] === 'devices' && panelBeaconKey(parts[2]) !== undefined) {
            const room = this.panels?.beaconRoom(parts[2]);
            if (!room || typeof message !== 'object' || message === null) {
                this.log.debug(`Ignoring beacon of an unknown panel on ${topic}`);
                return;
            }
            const id = `node:${room}`;
            message = { ...message, id, name: this.namedDevices[id] || room };
            parts[2] = id;
            topic = parts.join('/');
        }
        if (delayed && !fromPanel && parts[1] === 'rooms' && parts[2] && parts[2] !== '*') {
            const node = this.library.cleandp(parts[2], false, true);
            if (message !== '') {
                this.removedTopics.delete(topic);
                let topics = this.nodeTopics.get(node);
                if (!topics) {
                    this.nodeTopics.set(node, (topics = new Set()));
                }
                topics.add(topic);
            } else if (this.removedTopics.delete(topic)) {
                // writing it would create the states of the removed node again
                return;
            }
        }
        if (delayed && !fromPanel) {
            this.panels?.onNodeMessage(topic, message);
        }
        if (delayed) {
            // every single reading counts for learned points and calibrations, before messages are merged
            this.noteSignals(topic, message, fromPanel);
        }
        if (delayed && this.mqttHandleIntervalMs > 0) {
            this.delayedMessages[topic] = message;
            return;
        }
        if (this.debugEnabled) {
            const text = typeof message == 'object' ? JSON.stringify(message) : message;
            this.log.debug(maskIrk(`${topic}: ${typeof message} - ${text}`));
        }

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
            if (this.deviceList.see(device, this.namedDevices[device] || device)) {
                this.writeDeviceList().catch(e => this.log.warn(`Persisting deviceDB failed: ${e}`));
            }
            if (this.config.selectedDevices.length > 0) {
                // the nodes themselves are always needed: the floorplan compares their distances to each other
                if (index == -1 && !device.startsWith('node:')) {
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
                        if (!parts.includes('set')) {
                            this.roomEnums.register(device);
                        }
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
                let subDevice = parts.shift();
                subDevice = subDevice ? subDevice : 'no_name';
                subDevice = this.library.cleandp(subDevice, false, true);
                this.rawDeviceIds[device] = rawDevice;
                if (this.looks.get(device) || this.isOwnDevice(rawDevice)) {
                    this.addLook(device);
                }
                const temp = this.library.cloneGenericObject(statesObjects[typ]._channel) as ioBroker.DeviceObject;
                temp.common.name = this.namedDevices[`node:${subDevice}`] || subDevice;
                message.friendlyRoomName = this.namedDevices[`node:${subDevice}`] || subDevice;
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
                    await this.requestRoomUpdate(device);
                }
            }
        }
    }

    /**
     * New readings of a device. Its room is determined once per collecting interval, without one at most every
     * ROOM_UPDATE_MS, the last readings always count.
     *
     * @param device cleaned device id below devices.
     */
    private async requestRoomUpdate(device: string): Promise<void> {
        if (this.mqttHandleIntervalMs > 0) {
            this.roomPending.add(device);
            return;
        }
        if (this.roomTimers[device] !== undefined) {
            return;
        }
        const wait = (this.roomUpdatedAt[device] ?? 0) + ROOM_UPDATE_MS - Date.now();
        if (wait <= 0 || wait > ROOM_UPDATE_MS) {
            await this.refreshRoom(device);
            return;
        }
        this.roomTimers[device] = this.setTimeout(() => {
            this.roomTimers[device] = undefined;
            this.refreshRoom(device).catch(e => this.log.warn(`Room update ${device} failed: ${e}`));
        }, wait);
    }

    /**
     * Room of a device, then its position.
     *
     * @param device cleaned device id below devices.
     */
    private async refreshRoom(device: string): Promise<void> {
        if (this.unload) {
            return;
        }
        this.roomUpdatedAt[device] = Date.now();
        await this.updateRoom(device);
        if (this.calculateDelayTimeout[device] !== undefined) {
            this.clearTimeout(this.calculateDelayTimeout[device]);
        }
        this.calculateDelayTimeout[device] = this.setTimeout(
            async (_device: string) => this.calculatePosition(_device),
            150,
            device,
        );
    }

    /** to skip building texts nobody reads */
    private get debugEnabled(): boolean {
        // this.log.level keeps the level of the start, the configuration follows the state logLevel
        const config = (this as unknown as { _config?: { log?: { level?: string } } })._config;
        const level = config?.log?.level ?? this.log.level;
        return level === 'debug' || level === 'silly';
    }

    private async writeDeviceList(): Promise<void> {
        await this.library.writedp('deviceDB', JSON.stringify(this.deviceList.devices), genericStateObjects.deviceDB);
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
     * Single value of a panel for a selected device.
     *
     * @param device device id
     * @param room cleaned room id
     * @param value the value
     */
    onPanelValue(device: string, room: string, value: PanelValue): void {
        // a receiver heard by a panel (a node, or the beacon of a panel) counts like a node heard by a node:
        // nothing to learn from it
        const beacon = panelBeaconKey(device) !== undefined;
        const sender = beacon ? this.panels?.beaconRoom(device) : undefined;
        if (beacon && !sender) {
            return;
        }
        const id = this.library.cleandp(sender ? `node:${sender}` : device, false, true);
        this.calibrations.add(id, room, value.rssi, value.n, value.rssi1m);
        if (beacon || device.startsWith('node:')) {
            this.linkStats.add(id, room, value.raw, value.t);
        } else {
            this.learning.add(id, room, { rssi: value.raw, n: value.n, t: value.t }, false);
            if (this.homePresence && this.isOwnDevice(device)) {
                this.homePresence.heard(id);
            }
        }
    }

    /**
     * Signal level of a link in a past hour. Written every hour, also if the value did not change.
     *
     * @param hour the values
     */
    private async writeLinkHour(hour: LinkHour): Promise<void> {
        const channel = `devices.${hour.sender}.${hour.receiver}`;
        if (!this.library.readdb(channel)) {
            return;
        }
        for (const [state, val] of [
            ['rssiHour', hour.rssi],
            ['rssiHourCount', hour.n],
        ] as const) {
            const id = `${channel}.${state}`;
            const unchanged = this.library.readdb(id)?.val === val;
            await this.library.writedp(
                id,
                val,
                this.library.cloneGenericObject(statesObjects.devices[state]) as ioBroker.StateObject,
            );
            if (unchanged) {
                await this.setState(id, { val, ack: true });
            }
        }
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
        const assignment = (this.roomAssignments[device] ??= new GroupedRoomAssignment(this.roomOptions));
        const result = assignment.update(readings, r => this.roomEnums.key(r));

        // learned points decide in which room the device is, but not whether it is there at all; devices.<id>.room
        // stays the nearest node by distance as it always was, the learned room is in roomId, roomName and the lists
        let room = result.room;
        let node = result.room;
        let roomDistance = result.distance;
        const learned = this.learning.decide(device, result.room);
        if (learned) {
            this.learnedStates[device] = learned;
            if (learned.learned) {
                room = learned.room;
            }
        } else {
            delete this.learnedStates[device];
        }

        // with entrances: a silent device at home keeps its room
        const home =
            this.homePresence && this.ownsDevice(device)
                ? this.homePresence.update(device, room === NOT_HOME ? undefined : { room, node })
                : undefined;
        if (home) {
            await this.library.writedp(`devices.${device}.home`, home.home, genericStateObjects.home);
            if (home.event) {
                this.log.info(maskIrk(`Presence ${device}: ${home.event} (${home.reason})`));
                await this.library.writedp(
                    `devices.${device}.presenceEvent`,
                    home.event,
                    genericStateObjects.presenceEvent,
                );
            }
            if (!home.home || room === NOT_HOME) {
                room = home.shown?.room ?? NOT_HOME;
                node = home.shown?.node ?? NOT_HOME;
                roomDistance = null;
            }
        }

        // Coming home (#74): with an entry room, presence gates the room
        const entryRoom = this.homePresence ? '' : this.getEntryRoom(device);
        if (entryRoom) {
            const restored = this.library.readdb(`devices.${device}.home`);
            let presence = this.presences[device];
            if (presence?.entryRoom !== entryRoom) {
                // first time, or the entry room was assigned to another room meanwhile
                presence = this.presences[device] = new Presence(
                    { ...this.presenceOptions, entryRoom },
                    presence ? presence.home : !!(restored && restored.val === true),
                );
            }
            const res = presence.update(room === NOT_HOME ? room : this.roomEnums.key(room));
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
                node = NOT_HOME;
                roomDistance = null;
            }
        }

        // Only write a new distance on room change or a change >= 0.2 m (keeps the state load low).
        // Calling writedp with an unchanged value does not touch the DB but keeps the state fresh for
        // the garbage collector, so room/roomDistance are not reset while the device is still tracked.
        const before = this.effectiveRooms[device] ?? NOT_HOME;
        const changed = room !== before || node !== this.library.readdb(`devices.${device}.room`)?.val;
        this.effectiveRooms[device] = room;
        const last = this.lastRoomDistance[device];
        const distance = roomDistance === null ? null : Math.round(roomDistance * 100) / 100;
        const writeDistance =
            changed || distance === null || last === undefined || last === null || Math.abs(distance - last) >= 0.2
                ? distance
                : last;
        this.lastRoomDistance[device] = writeDistance;
        const roomStates = (): string =>
            JSON.stringify(
                ['room', 'roomId', 'roomName'].map(key => this.library.readdb(`devices.${device}.${key}`)?.val),
            );
        const statesBefore = roomStates();
        // the new states first: a script triggered by any of them finds the others up to date
        await this.writeArea(device, room);
        await this.library.writedp(`devices.${device}.room`, node, genericStateObjects.room);
        await this.library.writedp(`devices.${device}.roomDistance`, writeDistance, genericStateObjects.roomDistance);
        if (home) {
            await this.createHomeButtons(device);
        }
        if (statesBefore !== roomStates()) {
            // the position in the new room is written at once
            for (const key of ['position', 'positionHome3d', 'positionQuality']) {
                this.library.throttle.expire(`devices.${device}.${key}`);
            }
        }

        if (changed && this.debugEnabled) {
            const details = this.panels
                ? ` (${readings.map(r => `${r.room} ${r.distance.toFixed(2)} m, ${Math.max(0, Math.round((Date.now() - r.ts) / 1000))} s old`).join('; ')})`
                : '';
            this.log.debug(maskIrk(`Room ${device}: ${before} -> ${room}${details}`));
        }
        if (changed) {
            for (const r of [before, room]) {
                if (r !== NOT_HOME) {
                    await this.writeRoomOccupancy(r);
                }
            }
        }
        // Forget devices that have not been seen for a long time (random/rotating MACs would pile up).
        // Keep devices that are still home: the presence logic needs updates to detect leaving.
        if (result.room === NOT_HOME && !this.presences[device]?.home && !home?.home) {
            const lastSeen = Math.max(0, ...Object.values(this.roomReadings[device] ?? {}).map(r => r.ts));
            if (Date.now() - lastSeen > 2 * this.roomOptions.staleMs) {
                delete this.roomAssignments[device];
                delete this.roomReadings[device];
                delete this.positionFilters[device];
                delete this.lastRoomDistance[device];
                delete this.effectiveRooms[device];
                delete this.effectiveAreas[device];
                delete this.presences[device];
                delete this.learnedStates[device];
                delete this.roomUpdatedAt[device];
                this.learning.forget(device);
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
        const values = nodeSettings(this.config);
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
     * While a walk is recorded every receiver reports as fast as it can. Not retained: a node or panel that restarts
     * gets the configured values, and so does everything when the adapter starts again.
     *
     * @param on false: back to the configured rate
     */
    private boostReceivers(on: boolean): void {
        const panels = this.panels?.boost(on) === true;
        const tuning = tuningOf(this.config);
        // without a profile the adapter leaves the nodes alone
        const nodes = !!(nodeSettings(this.config) && tuning && this.mqttClient);
        const switched = `NSPanels: ${panels ? 'yes' : 'no'}, ESPresense nodes: ${nodes ? 'yes' : 'no'}`;
        this.log.info(
            on
                ? `Walk: faster reports asked for (${switched})`
                : `Walk finished: back to the configured report rate (${switched})`,
        );
        if (!nodes || !tuning || !this.mqttClient) {
            return;
        }
        // rssi_window_ms stays: distances of all devices are calculated with it. The profile "default" sends nothing
        // later, so its values are set here.
        const values = on
            ? { skip_ms: WALK_SKIP_MS, skip_distance: 0 }
            : { skip_ms: tuning.skipMs, skip_distance: tuning.distance };
        for (const [key, value] of Object.entries(values)) {
            this.mqttClient
                .publish(`espresense/rooms/*/${key}/set`, String(value), { retain: false })
                .catch(e => this.log.warn(`Node setting ${key}: ${e}`));
        }
        if (!on && !this.unload) {
            this.applyNodeTuning().catch(e => this.log.warn(`Node tuning: ${e}`));
        }
    }

    /**
     * Selected in the device table or with an ESPresense alias. Random BLE devices of the neighbourhood would otherwise
     * get a presence of their own.
     *
     * @param rawId device id as the nodes send it
     * @returns true if the device belongs to the user
     */
    private isOwnDevice(rawId: string): boolean {
        return (this.config.selectedDevices || []).some(d => d.id === rawId) || !!this.settingsKeyByAlias[rawId];
    }

    /**
     * The same for a cleaned id, also if the device was not received since the start.
     *
     * @param device cleaned device id below devices.
     * @returns true if the device belongs to the user
     */
    private ownsDevice(device: string): boolean {
        const rawId = this.rawDeviceIds[device];
        if (rawId !== undefined) {
            return this.isOwnDevice(rawId);
        }
        const selected = this.config.selectedDevices ?? [];
        return !selected.length || selected.some(d => this.library.cleandp(d.id, false, true) === device);
    }

    /**
     * Entry room for the coming-home logic: per device (selectedDevices) or the global default.
     * Only devices selected in the config or with an ESPresense alias take part.
     *
     * @param device cleaned device id below devices.
     * @returns ioBroker room or node id, '' if the feature is not used for this device
     */
    private getEntryRoom(device: string): string {
        const rawId = this.rawDeviceIds[device] ?? device;
        if (!this.isOwnDevice(rawId)) {
            return '';
        }
        const selected = (this.config.selectedDevices || []).find(d => d.id === rawId);
        const entry = (selected?.entryRoom || this.config.entryRoom || '').trim();
        return entry && this.roomKey(entry);
    }

    /**
     * What identifies a room of the configuration.
     *
     * @param entry room of ioBroker, receiver, id or name of a learned room
     * @returns ioBroker room, without one the id
     */
    private roomKey(entry: string): string {
        if (entry.startsWith(`${ENUM_ROOMS}.`)) {
            return entry;
        }
        // a learned room can be given by its name, its id is different if it contains umlauts or spaces
        const learned = this.learning.learnRooms.find(r => r.name === entry && !r.receiver);
        return this.roomEnums.key(learned ? learned.id : this.library.cleandp(entry, false, true));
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
     * Estimate the position of a device from all nodes with a known position and a fresh distance.
     *
     * Uses weighted least squares (3+ nodes, 2D if the nodes are coplanar) and a Kalman filter per
     * device. positionQuality is the fit residual in metres: 0 = perfect, larger = less reliable.
     * If learned points are used, the position comes from them and positionQuality is its expected error in metres.
     * The worse they fit, the more the calculation from the distances counts.
     *
     * @param device cleaned device id below devices.
     */
    private async calculatePosition(device: string): Promise<void> {
        const now = Date.now();
        const learned = this.learnedStates[device];
        const learnedRoom = learned?.learned ? learned.room : '';
        const room = learnedRoom || this.roomAssignments[device]?.room;
        const floor = room && room !== NOT_HOME ? this.learning.floorOf(room) : this.lastFloor(device);
        const { house } = this.house;
        const ground = elevationOf(house, floor);
        const measurements: (Measurement & { own: boolean })[] = [];
        for (const receiver of Object.keys(this.roomDB)) {
            const pos = this.roomDB[receiver];
            if (!pos || !Array.isArray(pos) || pos.length < 2) {
                continue;
            }
            const state = this.library.readdb(`devices.${device}.${receiver}.distanceConverted`);
            if (!state || typeof state.val !== 'number' || now - state.ts > this.unseenTimeMs) {
                continue;
            }
            // heights above the ground of the floor on which the device is
            const on = this.house.floorOf(receiver);
            measurements.push({
                pos: [Number(pos[0]), Number(pos[1]), Number(pos[2] ?? 0) + elevationOf(house, on) - ground],
                distance: state.val,
                own: on === floor,
            });
        }
        // ceilings make every distance too long: other floors only if there are not enough receivers on this one
        const own = measurements.filter(m => m.own);
        const used = own.length >= 3 ? own : measurements;
        if (learned?.learned) {
            if (this.debugEnabled) {
                this.log.debug(maskIrk(`Learned points ${device}: ${this.learning.explain(device, learned)}`));
            }
            if (!this.learning.hasPlace(learned)) {
                // the room is only held: keep the last position in it for a while. Or nothing tells the place: soon
                // positionQuality says that there is no position, as for a device that is not received any more
                return;
            }
        }
        let filter = (this.positionFilters[device] ??= { filter: new PositionFilter(), room: '', floor });
        if (learnedRoom !== filter.room || floor !== filter.floor) {
            // the way into another room must not lead through the walls, nor through the ceiling
            filter = this.positionFilters[device] = {
                filter: learnedRoom || floor !== filter.floor ? new PositionFilter() : filter.filter,
                room: learnedRoom,
                floor,
            };
        }
        const trust = learned?.estimate ? learned.trust : 0;
        const byDistance = trust < 1 ? multilaterate(used, filter.filter.position ?? undefined) : null;
        let raw: { position: Vec3; quality: number } | undefined = byDistance
            ? { position: byDistance.position, quality: byDistance.rmse }
            : undefined;
        const storey = house?.floors?.find(f => f.id === floor);
        if (raw && storey && used !== own) {
            raw.position[2] = Math.min(Math.max(raw.position[2], 0), storey.height);
        }
        if (learned?.estimate) {
            const { x, y, uncertainty } = learned.estimate;
            const { z } = learned.estimate;
            // the height of the learned points, without them the one of the receivers
            const height = z ?? this.receiverHeight(learned.room, floor);
            // the worse the learned points fit, the more the calculation from the distances counts
            const mix = (a: number, b: number | undefined): number =>
                b === undefined ? a : a * trust + b * (1 - trust);
            raw = {
                position: [
                    mix(x, raw?.position[0]),
                    mix(y, raw?.position[1]),
                    // a learned height is better than what the distances to nodes at the walls say
                    z ?? mix(height ?? raw?.position[2] ?? 0, raw?.position[2]),
                ],
                quality: mix(uncertainty, raw?.quality),
            };
        }
        if (!raw) {
            return;
        }
        const smoothed = filter.filter.update(raw.position, raw.quality, now);
        const planRoom = learnedRoom && this.learning.planRoomOf(learnedRoom);
        if (planRoom) {
            [smoothed[0], smoothed[1]] = clampIntoRoom([smoothed[0], smoothed[1]], planRoom);
        }
        const position = smoothed.map(v => Math.round(v * 100) / 100);
        if (this.debugEnabled) {
            this.log.debug(
                `Position ${device}: raw ${JSON.stringify(raw.position.map(v => Math.round(v * 100) / 100))} filtered ${JSON.stringify(position)} ${
                    learned?.estimate ? `learned points ${Math.round(trust * 100)} %, ±${raw.quality.toFixed(2)} m` : ''
                }${byDistance ? `rmse ${byDistance.rmse.toFixed(2)} (${byDistance.used} nodes${byDistance.planar ? ', 2D' : ''})` : ''}`,
            );
        }
        await this.library.writedp(
            `devices.${device}.position`,
            JSON.stringify(position),
            genericStateObjects.position,
        );
        await this.writeHome3d(device, position, floor);
        await this.library.writedp(
            `devices.${device}.positionQuality`,
            Math.round(raw.quality * 100) / 100,
            genericStateObjects.positionQuality,
        );
    }

    /**
     * Height for a learned position: that of the receiver in the room, otherwise the mean of the receivers on its floor.
     *
     * @param room cleaned room id
     * @param floor its floor
     * @returns height in m, undefined if no receiver has a position
     */
    private receiverHeight(room: string, floor: string | undefined): number | undefined {
        const own = this.house.floorOf(room) === floor ? this.roomDB[room] : undefined;
        const all = Object.entries(this.roomDB).filter(([, p]) => Array.isArray(p));
        const near = all.filter(([id]) => this.house.floorOf(id) === floor);
        const positions = own ? [own] : (near.length ? near : all).map(([, p]) => p);
        const heights = positions.map(p => Number(p?.[2] ?? 0)).filter(z => Number.isFinite(z));
        return heights.length ? heights.reduce((sum, z) => sum + z, 0) / heights.length : undefined;
    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     *
     * @param callback Invoked once teardown is complete; ioBroker waits for it before killing the process.
     */
    private onUnload(callback: () => void): void {
        try {
            this.unload = true;
            // the times in the stored list are up to 10 minutes old
            const stored = this.deviceListLoaded ? this.writeDeviceList() : Promise.resolve();
            // before the connections are closed
            this.learning.shutdown();
            this.homePresence?.shutdown();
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
            stored.catch(e => this.log.warn(`Persisting deviceDB failed: ${e}`)).finally(callback);
        } catch {
            callback();
        }
    }

    /**
     * The rooms of ioBroker or the system settings changed.
     *
     * @param id object id
     */
    private onObjectChange(id: string): void {
        if (id !== 'system.config' && !id.startsWith(ENUM_ROOMS)) {
            return;
        }
        // moving or renaming changes many objects at once
        this.clearTimeout(this.enumTimer);
        this.enumTimer = this.setTimeout(() => {
            this.roomEnums.refresh().catch(e => this.log.warn(`Reading the rooms of ioBroker failed: ${e}`));
        }, 500);
    }

    /**
     * Is called if a subscribed state changes
     *
     * @param id Fully qualified state id including the adapter namespace.
     * @param state The new state object, or null/undefined when the state has been deleted.
     */
    private async onStateChange(id: string, state: ioBroker.State | null | undefined): Promise<void> {
        if (this.homePresence?.state(id, state?.val)) {
            return;
        }
        const button = this.homePresence && state && homeButton(id.replace(`${this.namespace}.`, ''), state);
        if (button) {
            if (button.home !== undefined && this.ownsDevice(button.device)) {
                this.homePresence?.press(button.device, button.home);
                // nothing that looks like a value stays
                await this.setState(id, { val: false, ack: true });
            }
            return;
        }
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
            const assigned = /^rooms\.([^.]+)\.roomEnum$/.exec(id);
            if (assigned) {
                this.roomEnums.choose(assigned[1], state.val);
                return;
            }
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
                        await this.library.writedp(id, 0, statesObjects.devices.convert, true, { force: true });
                        await this.library.writedp(
                            `${id.substring(0, id.lastIndexOf('.'))}.convertFactor`,
                            val * 100,
                            statesObjects.devices.convertFactor,
                            true,
                            { force: true },
                        );
                        await this.library.writedp(
                            `${id.substring(0, id.lastIndexOf('.'))}.distanceConverted`,
                            val * (dist.val as number),
                            statesObjects.devices.distanceConverted,
                            true,
                            { force: true },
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
                    this.calibrations.start(device, room);
                } else if (id.endsWith('.positionsArray') && id.startsWith('rooms.')) {
                    const data = state.val;
                    if (typeof data == 'string') {
                        try {
                            this.roomDB[id.split('.')[1]] = JSON.parse(data);
                            this.learning.houseChanged();
                            await this.library.writedp(id, state.val, undefined, true);
                            // it may hang in another room of the floor plan now
                            if (this.roomEnums.update()) {
                                await this.onRoomEnums();
                            }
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
            if (obj.command === 'roomEnums') {
                if (obj.callback) {
                    const answer = { rooms: this.roomEnums.list, receivers: this.roomEnums.all };
                    this.sendTo(obj.from, obj.command, answer, obj.callback);
                }
                return;
            }
            if (obj.command === 'presenceGet') {
                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, this.homeStatus as ioBroker.MessagePayload, obj.callback);
                }
                return;
            }
            if (obj.command === 'widgetMap') {
                this.onWidgetMessage(obj).catch(e => this.log.warn(`${obj.command}: ${e}`));
                return;
            }
            if (/^house[A-Z]/.test(obj.command)) {
                this.house
                    .command(obj.command, obj.message)
                    .then(answer => {
                        if (obj.callback) {
                            this.sendTo(obj.from, obj.command, answer as ioBroker.MessagePayload, obj.callback);
                        }
                    })
                    .catch(e => this.log.warn(`${obj.command}: ${e}`));
                return;
            }
            if (/^look[A-Z]/.test(obj.command)) {
                this.onLookMessage(obj).catch(e => this.log.warn(`${obj.command}: ${e}`));
                return;
            }
            if (/^((learn|walk|route|test|calibrate)[A-Z]|receiverOffMap$)/.test(obj.command)) {
                try {
                    // not logged: the admin asks every second
                    this.onLearnMessage(obj);
                } catch (e) {
                    this.log.warn(`${obj.command}: ${String(e)}`);
                }
                return;
            }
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
            if (obj.command === 'receiverRemove') {
                this.removeReceiver((obj.message as { id?: unknown }).id)
                    .then(error => {
                        if (obj.callback) {
                            const answer = error ? { error: `receiverError_${error}` } : {};
                            this.sendTo(obj.from, obj.command, answer, obj.callback);
                        }
                    })
                    .catch(e => this.log.warn(`${obj.command}: ${e}`));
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
                        this.deviceList.prune();
                        for (const [id, data] of Object.entries(this.deviceList.devices)) {
                            if (id == '') {
                                continue;
                            }
                            if (data.name == '') {
                                data.name = id;
                            }
                            result.push({ label: data.name, value: id });
                        }
                        result = result.filter(
                            (a, b) =>
                                result.findIndex(c => {
                                    return c.value == a.value;
                                }) == b,
                        );
                        this.writeDeviceList().catch(() => {});
                        if (obj.callback) {
                            this.log.debug(result ? JSON.stringify(result) : 'invalid result');
                            const received = (id: string): boolean =>
                                this.deviceList.isReceived(id, this.roomOptions.staleMs);
                            const list = (result ?? []).map(d => ({ ...d, received: received(d.value) }));
                            this.sendTo(obj.from, obj.command, list, obj.callback);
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
                                name: this.deviceList.devices[obj.message.id]?.name || obj.message.id,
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
