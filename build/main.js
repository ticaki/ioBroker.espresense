"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var main_exports = {};
__export(main_exports, {
  Espresense: () => Espresense
});
module.exports = __toCommonJS(main_exports);
var utils = __toESM(require("@iobroker/adapter-core"));
var import_library = require("./lib/library.js");
var import_mqtt = require("./lib/mqtt.js");
var import_definition = require("./lib/definition.js");
var import_register = require("source-map-support/register");
var import_positioning = require("./lib/positioning.js");
var import_room_assignment = require("./lib/room-assignment.js");
var import_presence = require("./lib/presence.js");
var import_home_presence = require("./lib/home-presence.js");
var import_home_gps = require("./lib/home-gps.js");
var import_rssi_filter = require("./lib/rssi-filter.js");
var import_ble_identify = require("./lib/ble-identify.js");
var import_panel_access = require("./lib/panel-access.js");
var import_panel_bridge = require("./lib/panel-bridge.js");
var import_panel_manager = require("./lib/panel-manager.js");
var import_link_stats = require("./lib/link-stats.js");
var import_node_range = require("./lib/node-range.js");
var import_reachability = require("./lib/reachability");
var import_receiver_remove = require("./lib/receiver-remove");
var import_calibration = require("./lib/calibration.js");
var import_learning = require("./lib/learning.js");
var import_walk_places = require("./lib/walk-places.js");
var import_walks = require("./lib/walks.js");
var import_signal_tracker = require("./lib/signal-tracker.js");
var import_test_record = require("./lib/test-record.js");
var import_tuning = require("./lib/tuning.js");
var import_room_enums = require("./lib/room-enums.js");
var import_json_file = require("./lib/json-file.js");
var import_write_throttle = require("./lib/write-throttle.js");
var import_device_list = require("./lib/device-list.js");
var import_house_plan = require("./lib/house-plan.js");
var import_device_looks = require("./lib/device-looks.js");
var import_house_source = require("./lib/house-source.js");
var import_widget_map = require("./lib/widget-map.js");
const RESTART_BONUS_MS = 15e3;
const LEARN_FILE = "learning/points";
const WALK_DIR = "learning/walks";
const TEST_DIR = "learning/tests";
const LOOKS_FILE = "learning/devices";
const WALK_SKIP_MS = 500;
const HOUSE_FILE = "floorplan/house";
const SKETCH_FILE = "floorplan/sketch.json";
const SKETCH_READ_MS = 3e4;
const HOME_FILE = "presence/home";
const HOME3D_FILE = "data.json";
const OCCUPANCY_RESET_MS = 6e4;
const ROOM_UPDATE_MS = 500;
class Espresense extends utils.Adapter {
  library;
  unload = false;
  mqttClient;
  mqttServer;
  namedDevices = /* @__PURE__ */ Object.create(null);
  timeout = void 0;
  startDelay = void 0;
  unseenCheckTime = 5e3;
  deviceList = new import_device_list.DeviceList();
  /** the stored list was read, it may be written */
  deviceListLoaded = false;
  /** devices with new readings in this collecting interval */
  roomPending = /* @__PURE__ */ new Set();
  roomUpdatedAt = /* @__PURE__ */ Object.create(null);
  roomTimers = /* @__PURE__ */ Object.create(null);
  delayedMessages = /* @__PURE__ */ Object.create(null);
  roomDB = /* @__PURE__ */ Object.create(null);
  calculateDelayTimeout = /* @__PURE__ */ Object.create(null);
  mqttHandleIntervalMs = 0;
  unseenTimeMs = 0;
  /** Smoothing per device; room = learned room it belongs to, '' = position from distances only. */
  positionFilters = /* @__PURE__ */ Object.create(null);
  /** ESPresense settings per cleaned settings id: original MQTT key and last config JSON. */
  settingsConfigs = /* @__PURE__ */ Object.create(null);
  /** Device alias (config.id, e.g. phone:iphone-tim) -> original settings key (e.g. irk:...). */
  settingsKeyByAlias = /* @__PURE__ */ Object.create(null);
  /** Cleaned device id below devices. -> id as used by ESPresense. */
  rawDeviceIds = /* @__PURE__ */ Object.create(null);
  calibrations;
  /** Learned rooms and positions; replaced as soon as the configuration is known. */
  learning;
  signalTracker;
  reachability = new import_reachability.Reachability();
  /** receivers whose object shows in ioBroker whether they can be reached */
  reachabilityShown = /* @__PURE__ */ new Set();
  /** Last decision of the learned points per cleaned device id, only while they are used. */
  learnedStates = /* @__PURE__ */ Object.create(null);
  /** Rooms of ioBroker and the receivers hanging in them */
  roomEnums;
  /** all devices present had time to get a room after the start */
  occupancyKnown = false;
  enumTimer;
  /** ioBroker room per device: enum id, '' without one, NOT_HOME while away */
  effectiveAreas = /* @__PURE__ */ Object.create(null);
  learnFile;
  walkFiles;
  /** raw values of the final tests, one file per device and room */
  testFiles;
  looksFile;
  /** icon and colour per device */
  looks = new import_device_looks.DeviceLooks((looks) => this.looksFile.save(looks));
  /** false: the file could not be read, nothing may be stored */
  looksLoaded = false;
  /** devices whose object has its icon since the start */
  lookShown = /* @__PURE__ */ new Set();
  houseFile;
  /** Floor plan of home3d, if one was chosen */
  house;
  houseLoaded = false;
  widgetMap = new import_widget_map.WidgetMap(Date.now().toString(36));
  widgetSketch;
  houseWatched;
  /** Room assignment per cleaned device id. */
  roomAssignments = /* @__PURE__ */ Object.create(null);
  /** Latest distance per room (node), per cleaned device id. Kept in memory: the garbage collector resets the states. */
  roomReadings = /* @__PURE__ */ Object.create(null);
  roomOptions = import_room_assignment.defaultRoomAssignmentOptions;
  lastRoomDistance = /* @__PURE__ */ Object.create(null);
  /** Room shown in devices.<id>.room (NOT_HOME while away with coming-home active). */
  effectiveRooms = /* @__PURE__ */ Object.create(null);
  presences = /* @__PURE__ */ Object.create(null);
  presenceOptions = import_presence.defaultPresenceOptions;
  /** who is at home, only if entrances are configured; presences are not used then */
  homePresence;
  homeFile;
  /** devices that have their buttons since the start */
  homeButtons = /* @__PURE__ */ new Set();
  /** the adapter was running until then */
  lastRun = 0;
  /** Time of the last restart command sent by the adapter, per cleaned room id ('*' = all rooms). */
  restartedAt = /* @__PURE__ */ Object.create(null);
  firmwareWarned = /* @__PURE__ */ new Set();
  roomInterval = void 0;
  /** NSPanels as BLE receivers, only if the panel connection is enabled */
  panels;
  /** hourly signal level between the receivers */
  linkStats = new import_link_stats.LinkStats();
  /** reported `max_distance` of the nodes in this run */
  nodeRanges = /* @__PURE__ */ new Map();
  /** signal strength in 1 m the nodes use for a device (dBm), from their reports */
  deviceRssi1m = /* @__PURE__ */ Object.create(null);
  /** nodes whose `max_distance` was switched off once for learned rooms, kept in `nodeRangeDone` */
  nodeRangeDone = /* @__PURE__ */ new Set();
  /** received topics of every node per cleaned room id, to delete the stored messages of a removed one */
  nodeTopics = /* @__PURE__ */ new Map();
  /** topics whose stored message was deleted: the broker sends the empty message to the adapter too */
  removedTopics = /* @__PURE__ */ new Set();
  /** values of a link between receivers stay this much longer than those of a device */
  linkHoldMs = 3e5;
  constructor(options = {}) {
    super({
      ...options,
      name: "espresense"
    });
    this.library = new import_library.Library(this);
    this.library.writeRule = (id) => {
      var _a, _b, _c;
      const details = (_a = this.config) == null ? void 0 : _a.stateDetails;
      return (0, import_write_throttle.writeRule)(
        id,
        ((_b = this.config) == null ? void 0 : _b.stateFullRate) === true,
        ((_c = this.config) == null ? void 0 : _c.statePositionLive) !== false,
        (device) => {
          var _a2;
          const quality = (_a2 = this.library.readdb(`devices.${device}.positionQuality`)) == null ? void 0 : _a2.val;
          return typeof quality === "number" ? quality : void 0;
        },
        details === "off" || details === "live" ? details : "slow"
      );
    };
    this.calibrations = this.createCalibrations();
    this.roomEnums = this.createRoomEnums();
    this.learnFile = new import_json_file.JsonFile(this, LEARN_FILE);
    this.walkFiles = new import_json_file.WalkFiles(this, WALK_DIR);
    this.testFiles = new import_json_file.WalkFiles(this, TEST_DIR);
    this.looksFile = new import_json_file.JsonFile(this, LOOKS_FILE);
    this.houseFile = new import_json_file.JsonFile(this, HOUSE_FILE);
    this.homeFile = new import_json_file.JsonFile(this, HOME_FILE);
    this.house = this.createHouse();
    [this.learning, this.signalTracker] = this.createLearning();
    this.on("ready", this.onReady.bind(this));
    this.on("stateChange", this.onStateChange.bind(this));
    this.on("message", this.onMessage.bind(this));
    this.on("objectChange", this.onObjectChange.bind(this));
    this.on("fileChange", this.onFileChange.bind(this));
    this.on("unload", this.onUnload.bind(this));
  }
  /**
   * Is called when databases are connected and adapter received configuration.
   */
  async onReady() {
    var _a, _b, _c, _d, _e;
    await this.setState("info.connection", false, true);
    await this.library.init(utils.I18n);
    this.log.info(`Starting ${this.name} adapter v${this.version}`);
    const statesBefore = await this.getStatesAsync("*");
    for (const [id, state] of Object.entries(statesBefore)) {
      if (id !== `${this.namespace}.info.connection`) {
        this.lastRun = Math.max(this.lastRun, (_a = state == null ? void 0 : state.ts) != null ? _a : 0);
      }
    }
    await this.library.initStates(statesBefore);
    this.library.defaults.updateStateOnChangeOnly = false;
    await this.library.writedp("devices", void 0, import_definition.genericStateObjects.devices);
    await this.library.writedp("rooms", void 0, import_definition.genericStateObjects.rooms);
    await this.library.writedp("settings", void 0, import_definition.genericStateObjects.settings);
    await this.library.writedp("global", void 0, import_definition.genericStateObjects.global);
    const notGlobal = ["roomEnum", "max_distance_ioBroker", "positionsArray", "status", "name", "enroll", "output"];
    for (const id of notGlobal) {
      if (this.library.readdb(`global.${id}`)) {
        await this.library.deleteTree(`global.${id}`);
      }
    }
    for (const id in import_definition.statesObjects.rooms) {
      const obj = import_definition.statesObjects.rooms[id];
      if (obj && obj.common && obj.common.write === true && !notGlobal.includes(id)) {
        const val = this.library.readdb(`global.${id}`);
        if (val == void 0) {
          const val2 = obj.common.type == "string" ? "" : obj.common.type == "number" ? null : obj.common.type == "boolean" ? false : null;
          await this.library.writedp(`global.${id}`, val2, obj, false);
        }
      }
    }
    const temp = this.library.readdb("deviceDB");
    if (temp && temp.val && typeof temp.val == "string") {
      this.deviceList.load(temp.val);
    }
    this.deviceListLoaded = true;
    const done = (_b = this.library.readdb("nodeRangeDone")) == null ? void 0 : _b.val;
    if (done && typeof done === "string") {
      JSON.parse(done).forEach((node) => this.nodeRangeDone.add(node));
    }
    await this.subscribeStatesAsync("devices.*.convert");
    await this.subscribeStatesAsync("devices.*.calibrate2m");
    await this.subscribeStatesAsync("rooms.*");
    await this.subscribeStatesAsync("global.*");
    await this.subscribeStatesAsync("settings.*");
    if (this.config.doorSensorId) {
      await this.subscribeForeignStatesAsync(this.config.doorSensorId);
    }
    this.namedDevices = {};
    let testIt = this.config.MQTTServerIp;
    if ((typeof testIt != "string" || !testIt.trim()) && !this.config.MQTTUseServer) {
      this.log.info("No MQTT broker is configured yet. Choose one in the settings of this instance.");
      return;
    }
    testIt = Number(this.config.MQTTServerPort);
    this.config.MQTTServerPort = testIt;
    if (!Number.isInteger(testIt) || testIt <= 1023 || testIt > 65535) {
      this.log.error(`Invalid configuration mqtt server port has unexpected value: ${testIt}`);
      return;
    }
    testIt = this.config.MQTTPassword;
    if (typeof testIt != "string") {
      this.log.error(`Invalid configuration mqtt server password has unexpected value type ${typeof testIt}`);
      return;
    }
    testIt = this.config.MQTTHandleInterval;
    if (typeof testIt != "number") {
      this.log.error(`Invalid configuration mqtt handle interval has unexpected value type ${typeof testIt}`);
      return;
    }
    const MAX_TIMEOUT_MS = 2 ** 31 - 1;
    const handleS = (_d = (_c = (0, import_tuning.tuningOf)(this.config)) == null ? void 0 : _c.handleS) != null ? _d : testIt;
    this.mqttHandleIntervalMs = Math.min(Math.max(0, handleS) * 1e3, MAX_TIMEOUT_MS);
    testIt = this.config.MQTTUsername;
    if (typeof testIt != "string") {
      this.log.error(`Invalid configuration mqtt username has unexpected value type: ${typeof testIt}`);
      return;
    }
    testIt = this.config.unseenTime;
    const unseenTimeSec = typeof testIt === "number" && !isNaN(testIt) && testIt >= 5 ? testIt : 20;
    testIt = this.config.selectedDevices;
    if (typeof testIt != "object" || !Array.isArray(testIt)) {
      this.config.selectedDevices = [];
    } else {
      const oldConfig = JSON.stringify(this.config.selectedDevices);
      this.config.selectedDevices = this.config.selectedDevices.filter((a) => {
        return typeof a.id == "string" && a.id != "";
      });
      if (oldConfig != JSON.stringify(this.config.selectedDevices)) {
        const obj = await this.getForeignObjectAsync(`system.adapter.${this.name}.${this.instance}`);
        if (obj && obj.native) {
          obj.native.selectedDevices = this.config.selectedDevices;
          await this.setForeignObjectAsync(`system.adapter.${this.name}.${this.instance}`, obj);
          this.log.warn("Fixed configuration for selected devices! ");
        }
      }
    }
    this.unseenTimeMs = unseenTimeSec * 1e3;
    this.linkHoldMs = Math.max(3e5, 4e3 * (0, import_panel_manager.panelBeaconS)(this.config.panelsBeacon));
    const hysteresis = Number(this.config.roomHysteresis);
    const dwell = Number(this.config.roomMinDwell);
    const minutes = (v, def) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) * 6e4 : def;
    this.presenceOptions = {
      leaveTimeoutMs: minutes(this.config.presenceLeaveTimeout, import_presence.defaultPresenceOptions.leaveTimeoutMs),
      doorWindowMs: minutes(Number(this.config.presenceDoorWindow) / 60, import_presence.defaultPresenceOptions.doorWindowMs),
      fallbackHomeMs: minutes(this.config.presenceFallback, import_presence.defaultPresenceOptions.fallbackHomeMs)
    };
    this.roomOptions = {
      ...import_room_assignment.defaultRoomAssignmentOptions,
      relativeMargin: Number.isFinite(hysteresis) ? Math.min(Math.max(hysteresis, 0), 90) / 100 : 0.2,
      minDwellMs: Number.isFinite(dwell) ? Math.max(dwell, 0) * 1e3 : 5e3,
      // devices often report to a node only every 5-15 s, so never use a shorter window
      staleMs: Math.max(this.unseenTimeMs, 3e4)
    };
    [this.learning, this.signalTracker] = this.createLearning();
    if ((this.config.selectedDevices || []).length > 0) {
      await this.library.cleanUpTree(
        [
          ...this.config.selectedDevices.map((a) => `devices.${this.library.cleandp(a.id, false, true)}`),
          "devices.node_"
        ],
        [`devices.`],
        -1
      );
    }
    await this.library.initStates(await this.getStatesAsync("*"));
    if (this.config.stateDetails === "off") {
      const removed = await this.library.removeUnwritten();
      if (removed) {
        this.log.info(`${removed} states with single values per receiver removed, they are switched off`);
      }
    }
    for (const id of Object.keys(this.library.getStates("^rooms\\.[^.]+\\.status$"))) {
      this.reachability.expect(id.split(".")[1]);
    }
    const rooms = this.library.getStates("rooms.*.positionsArray");
    for (const id in rooms) {
      const data = rooms[id];
      if (data && data.val && typeof data.val == "string") {
        try {
          this.roomDB[id.split(".")[1]] = JSON.parse(data.val);
        } catch (e) {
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
      await this.updateHome3d();
    }
    if (this.config.MQTTUseServer) {
      const port = this.config.MQTTServerPort;
      const holders = await this.otherInstancesUsingPort(port);
      if (holders.length) {
        this.log.warn(
          `Port ${port} is registered as used by ${holders.join(", ")}. Free port: ${await this.findFreePort(port)}`
        );
      }
      this.mqttServer = new import_mqtt.MQTTServerClass(
        this,
        port,
        this.config.MQTTUsername,
        this.config.MQTTPassword,
        utils.getAbsoluteInstanceDataDir(this)
      );
      try {
        await this.mqttServer.start();
      } catch (e) {
        this.log.error(
          `Cannot start the MQTT server on port ${port}: ${(e == null ? void 0 : e.code) || e}. Choose another port in the instance settings, e.g. ${await this.findFreePort(port + 1)}`
        );
        this.mqttServer.destroy();
        this.mqttServer = void 0;
        return;
      }
      await this.registerPort(port);
    }
    await (0, import_panel_bridge.migratePanelStates)(this);
    if (this.config.panelsEnabled === true || this.config.panelsOwnFirmware === true) {
      this.panels = new import_panel_bridge.PanelBridge(this);
    } else if (Object.values(this.library.getStates("^scanners\\..*\\.scannerRequested$")).some((s) => (s == null ? void 0 : s.val) === true)) {
      this.log.warn(
        "The connection to the NSPanels and scanners is disabled, but their BLE scanner was not switched off before. Enable the connection, switch the scanner off and save"
      );
    }
    await this.delay(200);
    this.mqttClient = new import_mqtt.MQTTClientClass(
      this,
      this.config.MQTTUseServer ? "127.0.0.1" : this.config.MQTTServerIp,
      this.config.MQTTServerPort,
      this.config.MQTTUsername,
      this.config.MQTTPassword
    );
    await ((_e = this.panels) == null ? void 0 : _e.start());
    await this.applyNodeTuning();
    this.doDelayedMessage();
    this.roomInterval = this.setInterval(() => {
      this.checkReceivers();
      if (this.deviceList.maintain()) {
        this.writeDeviceList().catch((e) => this.log.warn(`Persisting deviceDB failed: ${e}`));
      }
      for (const hour of this.linkStats.take(Date.now())) {
        this.writeLinkHour(hour).catch((e) => this.log.warn(`Link ${hour.sender} ${hour.receiver}: ${e}`));
      }
      for (const device of Object.keys(this.roomAssignments)) {
        this.updateRoom(device).catch((e) => this.log.warn(`Room update ${device} failed: ${e}`));
      }
    }, 5e3);
    this.setTimeout(() => {
      for (const room of this.learning.learnRooms.filter((r) => !r.receiver)) {
        this.writeRoomOccupancy(room.id).catch((e) => this.log.warn(`Room ${room.id}: ${e}`));
      }
      this.occupancyKnown = true;
      this.syncAreas().catch((e) => this.log.warn(`Room update failed: ${e}`));
    }, OCCUPANCY_RESET_MS);
  }
  createCalibrations() {
    return new import_calibration.Calibrations({
      log: { info: (t) => this.log.info((0, import_ble_identify.maskIrk)(t)), warn: (t) => this.log.warn((0, import_ble_identify.maskIrk)(t)) },
      later: (callback, ms) => {
        this.setTimeout(callback, ms);
      },
      absorption: (room) => {
        var _a;
        const value = (_a = this.library.readdb(`rooms.${room}.absorption`)) == null ? void 0 : _a.val;
        return typeof value === "number" && value > 0 ? value : 2.7;
      },
      panelOffset: (room) => {
        var _a;
        return (_a = this.panels) == null ? void 0 : _a.rxOffset(room);
      },
      deviceRssi1m: (device) => {
        var _a;
        const value = (_a = this.deviceSettings(device).entry) == null ? void 0 : _a.config["rssi@1m"];
        return typeof value === "number" ? value : void 0;
      },
      connected: () => {
        var _a;
        return !!((_a = this.mqttClient) == null ? void 0 : _a.client.connected);
      },
      applyDevice: async (device, rssi1m) => {
        var _a;
        const { key, rawId, entry } = this.deviceSettings(device);
        await this.publishDeviceConfig(key, (_a = entry == null ? void 0 : entry.config) != null ? _a : { id: rawId }, rssi1m);
      },
      applyOffset: async (room, offset) => {
        var _a;
        await ((_a = this.panels) == null ? void 0 : _a.onRoomState(`rooms.${room}.rx_offset_rssi`, offset));
      }
    });
  }
  /**
   * ESPresense settings of a device.
   *
   * @param device cleaned device id below devices.
   * @returns its original id, the key of its settings and the settings, if there are any
   */
  deviceSettings(device) {
    var _a, _b;
    const rawId = (_a = this.rawDeviceIds[device]) != null ? _a : device;
    const key = (_b = this.settingsKeyByAlias[rawId]) != null ? _b : rawId;
    return { rawId, key, entry: Object.values(this.settingsConfigs).find((e) => e.key === key) };
  }
  // ---------------------------------------------------------------- rooms of ioBroker
  createRoomEnums() {
    return new import_room_enums.RoomEnums({
      log: { info: (t) => this.log.info(t), warn: (t) => this.log.warn(t) },
      read: async () => {
        var _a, _b;
        const objects = await this.getForeignObjectsAsync(`${import_room_enums.ENUM_ROOMS}.*`, "enum");
        const config = await this.getForeignObjectAsync("system.config");
        return {
          language: (_b = (_a = config == null ? void 0 : config.common) == null ? void 0 : _a.language) != null ? _b : "en",
          enums: Object.entries(objects != null ? objects : {}).map(([id, obj]) => {
            var _a2, _b2;
            return {
              id,
              name: (_a2 = obj == null ? void 0 : obj.common) == null ? void 0 : _a2.name,
              members: Array.isArray((_b2 = obj == null ? void 0 : obj.common) == null ? void 0 : _b2.members) ? obj.common.members : []
            };
          })
        };
      },
      write: (receiver, assignment, states) => {
        this.roomEnumQueue = this.roomEnumQueue.then(() => this.writeRoomEnum(receiver, assignment, states)).catch((e) => this.log.warn(`Room of ${receiver}: ${e}`));
      },
      planEnum: (receiver) => this.learning.planEnumOf(receiver),
      objectIds: (receiver) => [`${this.namespace}.rooms.${receiver}`],
      changed: () => {
        this.onRoomEnums().catch((e) => this.log.warn(`Room update failed: ${e}`));
      }
    });
  }
  /** one write after the other, otherwise an old selection could win */
  roomEnumQueue = Promise.resolve();
  async loadRoomEnums() {
    var _a;
    await this.subscribeForeignObjectsAsync(`${import_room_enums.ENUM_ROOMS}.*`);
    await this.subscribeForeignObjectsAsync("system.config");
    const stored = {};
    for (const [id, state] of Object.entries(await this.getStatesAsync("rooms.*.roomEnum"))) {
      const native = (_a = await this.getForeignObjectAsync(id)) == null ? void 0 : _a.native;
      stored[id.split(".")[3]] = {
        value: typeof (state == null ? void 0 : state.val) === "string" ? state.val : "",
        chosen: (native == null ? void 0 : native.chosen) === true
      };
    }
    await this.roomEnums.load(stored);
    for (const room of this.learning.learnRooms) {
      this.roomEnums.register(room.id);
    }
    this.learning.logUse();
  }
  async writeRoomEnum(receiver, { value, chosen }, states) {
    var _a, _b, _c;
    const id = `rooms.${receiver}.roomEnum`;
    const before = await this.getObjectAsync(id);
    const obj = {
      type: "state",
      common: {
        name: this.library.getTranslationObj("room.roomEnum"),
        type: "string",
        role: "text",
        def: "",
        read: true,
        write: true,
        states
      },
      native: { noReset: true, chosen }
    };
    if (JSON.stringify([(_a = before == null ? void 0 : before.common) == null ? void 0 : _a.states, (_b = before == null ? void 0 : before.native) == null ? void 0 : _b.chosen]) !== JSON.stringify([states, chosen]) || JSON.stringify((_c = before == null ? void 0 : before.common) == null ? void 0 : _c.name) !== JSON.stringify(obj.common.name)) {
      await this.setObjectAsync(id, {
        ...obj,
        ...(before == null ? void 0 : before.acl) ? { acl: before.acl } : {}
      });
    }
    const state = await this.getStateAsync(id);
    if ((state == null ? void 0 : state.val) !== value || !state.ack) {
      await this.setStateAsync(id, { val: value, ack: true });
    }
    this.library.setdb(id, "state", value, "string", true);
  }
  /** Assignments, names or the list of rooms changed. */
  async onRoomEnums() {
    this.learning.houseChanged();
    await this.syncAreas();
    await this.updateAllRooms();
  }
  /** areas.<room>.* for every ioBroker room in use */
  async syncAreas() {
    const used = new Map(this.roomEnums.used.map((id) => [this.areaId(id), id]));
    const existing = new Set(
      Object.keys(this.library.getStates("^areas\\.")).flatMap((id) => id.split(".").slice(1, 2))
    );
    for (const area of existing) {
      if (!used.has(area)) {
        await this.library.deleteTree(`areas.${area}`);
      }
    }
    if (used.size) {
      await this.library.writedp("areas", void 0, import_definition.genericStateObjects.areas);
    }
    for (const [area, id] of used) {
      const name = this.roomEnums.nameOf(id);
      const obj = { _id: "", type: "channel", common: { name }, native: { enum: id } };
      await this.library.writedp(`areas.${area}`, void 0, obj);
      await this.extendObjectAsync(`areas.${area}`, { common: { name }, native: { enum: id } });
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
  areaId(id) {
    return this.library.cleandp(id.slice(import_room_enums.ENUM_ROOMS.length + 1).replace(/\./g, "-"), false, true);
  }
  async writeAreaOccupancy(id) {
    const present = Object.keys(this.effectiveAreas).filter((d) => this.effectiveAreas[d] === id).sort();
    const area = `areas.${this.areaId(id)}`;
    await this.library.writedp(`${area}.devices`, JSON.stringify(present), import_definition.genericStateObjects.roomDevices);
    await this.library.writedp(`${area}.occupancy`, present.length, import_definition.genericStateObjects.roomOccupancy);
  }
  /**
   * ioBroker room of a device, always written together with devices.<id>.room.
   *
   * @param device cleaned device id below devices.
   * @param room receiver or learned room, NOT_HOME
   */
  async writeArea(device, room) {
    const id = room === import_room_assignment.NOT_HOME ? void 0 : this.roomEnums.enumOf(room);
    const area = room === import_room_assignment.NOT_HOME ? import_room_assignment.NOT_HOME : id != null ? id : "";
    const before = this.effectiveAreas[device];
    this.effectiveAreas[device] = area;
    const name = room === import_room_assignment.NOT_HOME ? "" : this.nameOfRoom(room);
    await this.library.writedp(`devices.${device}.roomName`, name, import_definition.genericStateObjects.roomName);
    await this.library.writedp(`devices.${device}.roomId`, area, import_definition.genericStateObjects.roomId);
    if (before !== area) {
      for (const a of [before, area]) {
        if (a && a !== import_room_assignment.NOT_HOME && this.roomEnums.used.includes(a)) {
          await this.writeAreaOccupancy(a);
        }
      }
    }
  }
  /**
   * @param room receiver or learned room
   * @returns its name for the user
   */
  nameOfRoom(room) {
    var _a, _b, _c;
    const id = this.roomEnums.enumOf(room);
    return id ? this.roomEnums.nameOf(id) : (_c = (_b = (_a = this.learning.learnRooms.find((r) => r.id === room)) == null ? void 0 : _a.name) != null ? _b : this.namedDevices[room]) != null ? _c : room;
  }
  // ---------------------------------------------------------------- who is at home
  /** Entrances are configured: they replace the entry room. */
  async loadHome() {
    var _a, _b, _c, _d;
    const entrances = (0, import_home_presence.parseEntrances)(this.config.entrances);
    if (!entrances.length) {
      for (const id of Object.keys(this.library.getStates("^devices\\.[^.]+\\.set(Home|Away)$"))) {
        await this.library.deleteTree(id);
      }
      return;
    }
    await this.subscribeStatesAsync("devices.*.setHome");
    await this.subscribeStatesAsync("devices.*.setAway");
    const clean = (id) => this.library.cleandp(id, false, true);
    const homeStates = (0, import_home_presence.parseHomeStates)(this.config.homeStates, clean);
    const system = homeStates.some((s) => s.gps) ? await this.getForeignObjectAsync("system.config") : void 0;
    const presence = new import_home_presence.HomePresence(
      {
        log: {
          debug: (t) => this.log.debug((0, import_ble_identify.maskIrk)(t)),
          info: (t) => this.log.info((0, import_ble_identify.maskIrk)(t)),
          warn: (t) => this.log.warn((0, import_ble_identify.maskIrk)(t))
        },
        now: Date.now,
        later: (run, ms) => {
          this.setTimeout(run, ms);
        },
        place: (device) => this.placeOf(
          device,
          entrances.map((e) => e.rooms)
        ),
        key: (room) => this.roomKey(room),
        before: (device) => {
          var _a2, _b2;
          const home = (_a2 = this.library.readdb(`devices.${device}.home`)) == null ? void 0 : _a2.val;
          const node = (_b2 = this.library.readdb(`devices.${device}.room`)) == null ? void 0 : _b2.val;
          return {
            home: typeof home === "boolean" ? home : void 0,
            shown: typeof node === "string" && node && node !== import_room_assignment.NOT_HOME ? { room: node, node } : void 0
          };
        },
        changed: (device) => {
          if (this.library.readdb(`devices.${device}.room`)) {
            this.updateRoom(device).catch((e) => this.log.warn(`Room update ${device} failed: ${e}`));
          }
        },
        save: (data2) => this.homeFile.save(data2),
        roomDelayMs: () => Math.min(this.mqttHandleIntervalMs + 2 * ROOM_UPDATE_MS, 1e4),
        staleMs: () => this.roomOptions.staleMs,
        position: (0, import_home_gps.coordinates)(system == null ? void 0 : system.common.latitude, system == null ? void 0 : system.common.longitude)
      },
      entrances,
      homeStates,
      (0, import_home_presence.insideMs)(this.config.insideSeconds)
    );
    let data;
    try {
      data = await this.homeFile.load(import_home_presence.parseHomeData);
    } catch (e) {
      this.log.warn(`Loading who is at home failed, starting again: ${(e == null ? void 0 : e.message) || e}`);
    }
    const selected = ((_a = this.config.selectedDevices) != null ? _a : []).map((d) => clean(d.id));
    for (const device of Object.keys((_b = data == null ? void 0 : data.devices) != null ? _b : {})) {
      if (selected.length && !selected.includes(device)) {
        data == null ? true : delete data.devices[device];
      }
    }
    const values = {};
    for (const id of presence.stateIds) {
      try {
        await this.subscribeForeignStatesAsync(id);
        const state = await this.getForeignStateAsync(id);
        values[id] = state ? { val: state.val, lc: (_c = state.lc) != null ? _c : state.ts } : void 0;
      } catch (e) {
        this.log.debug(`Reading ${id} failed: ${(e == null ? void 0 : e.message) || e}`);
      }
    }
    presence.load(data, values, this.lastRun);
    this.homePresence = presence;
    for (const device of /* @__PURE__ */ new Set([...selected, ...Object.keys((_d = data == null ? void 0 : data.devices) != null ? _d : {})])) {
      await this.createHomeButtons(device);
    }
    for (const device of presence.present) {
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
  async createHomeButtons(device) {
    if (!this.homeButtons.has(device) && this.library.readdb(`devices.${device}.room`)) {
      this.homeButtons.add(device);
      await this.library.writedp(`devices.${device}.setHome`, void 0, import_definition.genericStateObjects.setHome);
      await this.library.writedp(`devices.${device}.setAway`, void 0, import_definition.genericStateObjects.setAway);
    }
  }
  /**
   * Room of a device by its last reports alone.
   *
   * @param device cleaned device id
   * @param entrances rooms of every entrance
   * @returns the learned room; as long as not every entrance can be recognised by what was learned, the nearest receiver
   */
  placeOf(device, entrances) {
    var _a, _b, _c, _d, _e;
    const learned = this.learning.measure(device, (rooms) => {
      const known = new Set([...rooms].map((r) => this.roomKey(r)));
      return entrances.every((e) => e.some((r) => known.has(this.roomKey(r))));
    });
    if (learned) {
      return learned;
    }
    let nearest;
    for (const [room, signal] of Object.entries(this.signalTracker.signals(device, import_learning.RAW_MS))) {
      if (!signal.heard) {
        continue;
      }
      const setting = (key) => {
        var _a2;
        const value = (_a2 = this.library.readdb(`rooms.${room}.${key}`)) == null ? void 0 : _a2.val;
        return typeof value === "number" ? value : void 0;
      };
      const absorption = (_a = setting("absorption")) != null ? _a : 0;
      const distance = (0, import_rssi_filter.rssiToDistance)(
        (_b = this.deviceRssi1m[device]) != null ? _b : -65,
        signal.rssi + ((_c = setting("rx_offset_rssi")) != null ? _c : 0),
        absorption > 0 ? absorption : 2.7
      );
      const max = (_d = setting("max_distance_ioBroker")) != null ? _d : -1;
      if ((max < 0 || distance <= max) && distance < ((_e = nearest == null ? void 0 : nearest.distance) != null ? _e : Infinity)) {
        nearest = { room, distance };
      }
    }
    return nearest ? { room: nearest.room } : "unclear";
  }
  /** For the admin: who is at home, and why. */
  get homeStatus() {
    if (!this.homePresence) {
      return { active: false, entrances: [], devices: [] };
    }
    const { entrances, devices } = this.homePresence.status;
    return {
      active: true,
      entrances,
      devices: devices.filter((d) => this.ownsDevice(d.device)).map((d) => {
        var _a;
        return {
          ...d,
          name: (_a = this.nameOf(d.device)) != null ? _a : d.device,
          ...d.room ? { roomName: this.nameOfRoom(d.room) } : {}
        };
      })
    };
  }
  // ---------------------------------------------------------------- learned rooms and positions
  createLearning() {
    var _a, _b, _c, _d;
    const windowMs = (_d = (_b = (0, import_tuning.tuningOf)((_a = this.config) != null ? _a : {})) == null ? void 0 : _b.windowMs) != null ? _d : Number((_c = this.config) == null ? void 0 : _c.panelsRssiWindowMs);
    const tracker = new import_signal_tracker.SignalTracker(
      this.roomOptions.staleMs,
      windowMs > 0 ? windowMs : 15e3,
      (room) => {
        var _a2, _b2;
        return (_b2 = (_a2 = this.panels) == null ? void 0 : _a2.isScanning(room)) != null ? _b2 : true;
      },
      Date.now,
      (device, receiver) => this.reportFloor(device, receiver)
    );
    const learning = new import_learning.Learning(
      {
        log: {
          debug: (t) => this.log.debug((0, import_ble_identify.maskIrk)(t)),
          info: (t) => this.log.info((0, import_ble_identify.maskIrk)(t)),
          warn: (t) => this.log.warn((0, import_ble_identify.maskIrk)(t))
        },
        now: Date.now,
        later: (callback, ms) => {
          this.setTimeout(callback, ms);
        },
        save: (data) => this.learnFile.save(data),
        saveWalk: (walk) => this.walkFiles.save(walk),
        changeWalk: (id, change, done) => this.walkFiles.change(id, import_walks.parseWalk, change, done),
        deleteWalk: (id) => this.walkFiles.remove(id),
        saveTest: (record) => this.testFiles.save(record),
        deleteTest: (id) => this.testFiles.remove(id),
        boost: (on) => this.boostReceivers(on),
        house: () => this.house.house,
        houseOptions: () => this.house.options,
        placeOf: (id) => {
          const p = this.roomDB[id];
          const [x, y, z] = Array.isArray(p) ? p.map(Number) : [];
          return Number.isFinite(x) && Number.isFinite(y) ? { x, y, ...Number.isFinite(z) ? { z } : {}, floor: this.house.floorOf(id) } : void 0;
        },
        receivers: () => this.receiverInfos(),
        floorOf: (id) => this.house.floorOf(id),
        enumOf: (id) => this.roomEnums.enumOf(id),
        assign: (id, enumId) => this.roomEnums.choose(id, enumId),
        release: (id) => this.roomEnums.release(id),
        roomId: import_panel_bridge.roomId,
        roomIds: () => [
          ...new Set(Object.keys(this.library.getStates("^rooms\\.")).map((id) => id.split(".")[1]))
        ],
        writeRoom: (room) => {
          this.writeLearnedRoom(room).catch((e) => this.log.warn(`Room ${room.id}: ${e}`));
        },
        removeRoom: (room) => {
          if (!room.receiver) {
            this.removeLearnedRoom(room.id).catch((e) => this.log.warn(`Room ${room.id}: ${e}`));
          }
        },
        measures: (device) => !!this.homePresence && this.ownsDevice(device),
        roomByDistance: (device) => {
          var _a2, _b2;
          return (_b2 = (_a2 = this.roomAssignments[device]) == null ? void 0 : _a2.room) != null ? _b2 : import_room_assignment.NOT_HOME;
        },
        changed: () => {
          this.applyNodeRanges();
          this.updateAllRooms().catch((e) => this.log.warn(`Room update failed: ${e}`));
        }
      },
      tracker,
      { relativeMargin: this.roomOptions.relativeMargin, minDwellMs: this.roomOptions.minDwellMs }
    );
    return [learning, tracker];
  }
  async loadLearning() {
    let data;
    try {
      data = await this.learnFile.load(import_learning.parseLearnData);
    } catch (e) {
      this.log.error(`Loading the learned points failed, learning is not available: ${(e == null ? void 0 : e.message) || e}`);
      return;
    }
    const walks = await this.walkFiles.load((raw) => {
      const walk = (0, import_walks.parseWalk)(raw);
      return walk && (0, import_walk_places.walkHead)(walk);
    });
    this.learning.loadWalks(walks);
    this.learning.loadTests(await this.testFiles.load(import_test_record.parseTestRecord));
    this.learning.load(data);
    for (const room of this.learning.learnRooms) {
      if (!room.receiver) {
        await this.writeLearnedRoom(room);
      }
    }
  }
  async loadLooks() {
    var _a;
    try {
      this.looks.load((_a = await this.looksFile.load(import_device_looks.parseLooks)) != null ? _a : []);
    } catch (e) {
      this.log.warn(`Loading the icons and colours of the devices failed: ${(e == null ? void 0 : e.message) || e}`);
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
  async showLook(device, chosen = false) {
    var _a;
    const look = this.looks.get(device);
    if (!look || this.lookShown.has(device) && !chosen) {
      return;
    }
    this.lookShown.add(device);
    const id = `devices.${device}`;
    const obj = await this.getObjectAsync(id);
    const change = obj && (0, import_device_looks.lookChange)(obj.common, (_a = obj.native) == null ? void 0 : _a.look, look, chosen);
    if (change) {
      await this.extendObjectAsync(id, change);
    }
  }
  /**
   * A device of the user gets its icon and colour.
   *
   * @param device cleaned device id
   */
  addLook(device) {
    if (this.looksLoaded && device) {
      this.looks.ensure({ device, id: this.rawDeviceIds[device], name: this.nameOf(device) });
      this.showLook(device).catch((e) => this.log.warn(`Icon of ${device}: ${e}`));
    }
  }
  nameOf(device) {
    var _a;
    const selected = (this.config.selectedDevices || []).find(
      (d) => this.library.cleandp(d.id, false, true) === device
    );
    return (selected == null ? void 0 : selected.name) || this.namedDevices[(_a = this.rawDeviceIds[device]) != null ? _a : device];
  }
  /** Picture behind the plan as the admin stored it; read again only now and then. */
  async readSketch() {
    var _a, _b, _c, _d;
    const now = Date.now();
    if (this.widgetSketch && now - this.widgetSketch.at < SKETCH_READ_MS) {
      return this.widgetSketch.sketch;
    }
    const read = this.widgetSketch = {
      at: now,
      sketch: (_a = this.widgetSketch) == null ? void 0 : _a.sketch
    };
    try {
      read.sketch = await this.fileExistsAsync(this.namespace, SKETCH_FILE) ? (0, import_widget_map.parseSketch)(
        JSON.parse((_d = (_c = (_b = await this.readFileAsync(this.namespace, SKETCH_FILE)) == null ? void 0 : _b.file) == null ? void 0 : _c.toString()) != null ? _d : "")
      ) : void 0;
    } catch (e) {
      read.sketch = void 0;
      this.log.debug(`${SKETCH_FILE}: ${String(e)}`);
    }
    return read.sketch;
  }
  /** Where the devices with an icon are, for the widget: the same as the admin shows. */
  widgetDevices() {
    return this.looks.list.map(({ device }) => {
      const value = (state) => {
        var _a;
        return (_a = this.library.readdb(`devices.${device}.${state}`)) == null ? void 0 : _a.val;
      };
      let place;
      try {
        place = JSON.parse(String(value("position")));
      } catch {
      }
      const [x, y] = Array.isArray(place) ? place : [];
      const quality = value("positionQuality");
      const placed = typeof x === "number" && typeof y === "number" && !(typeof quality === "number" && quality < 0);
      const room = value("roomName");
      const floor = this.lastFloor(device);
      return {
        id: device,
        ...placed ? { x, y } : {},
        ...floor ? { floor } : {},
        ...typeof room === "string" && room ? { room } : {}
      };
    });
  }
  /**
   * A widget of vis asks for the map. It asks every few seconds: plan and icons are only sent if they changed.
   *
   * @param obj message of the widget
   */
  async onWidgetMessage(obj) {
    var _a;
    if (!obj.callback) {
      return;
    }
    const { rev } = (_a = obj.message) != null ? _a : {};
    const answer = this.widgetMap.answer(
      rev,
      this.houseLoaded ? this.house.house : void 0,
      await this.readSketch(),
      this.looksLoaded ? this.looks.list : [],
      (device) => this.nameOf(device) || device,
      this.looksLoaded ? this.widgetDevices() : []
    );
    this.sendTo(obj.from, obj.command, answer, obj.callback);
  }
  /**
   * Requests of the admin for icon and colour of the devices.
   *
   * @param obj message from admin
   */
  async onLookMessage(obj) {
    var _a;
    const msg = (_a = obj.message) != null ? _a : {};
    const lookFor = (raw) => {
      const { device: id, name } = raw != null ? raw : {};
      if (typeof id !== "string" || !id) {
        return [];
      }
      const device = this.library.cleandp(id, false, true);
      return [{ device, id, name: typeof name === "string" ? name : this.nameOf(device) }];
    };
    let error;
    if (!this.looksLoaded) {
      error = "learnError_notReady";
    } else if (obj.command === "lookSave") {
      const [device] = lookFor(msg);
      const problem = device ? this.looks.choose(device, msg.icon, msg.color) : "noDevice";
      if (problem) {
        error = problem === "noDevice" ? "learnError_noDevice" : `lookError_${problem}`;
      } else {
        await this.showLook(device.device, true);
      }
    } else if (obj.command !== "lookGet") {
      error = "learnError_invalid";
    }
    const asked = (Array.isArray(msg.devices) ? msg.devices : []).flatMap(lookFor);
    const answer = {
      error,
      looks: this.looks.list,
      proposals: this.looks.propose(asked).map((look, i) => ({ ...look, asked: asked[i].id, stored: !!this.looks.get(look.device) })),
      icons: import_device_looks.DEVICE_ICONS,
      colors: import_device_looks.LOOK_COLORS
    };
    if (obj.callback) {
      this.sendTo(obj.from, obj.command, answer, obj.callback);
    }
  }
  createHouse() {
    return new import_house_source.HouseSource({
      // the logger does not exist yet when the adapter object is created
      log: {
        debug: (t) => this.log.debug(t),
        info: (t) => this.log.info(t),
        warn: (t) => this.log.warn(t)
      },
      projects: async () => {
        const prefix = "system.adapter.home3d.";
        const instances = await this.getObjectViewAsync("system", "instance", {
          startkey: prefix,
          endkey: `${prefix}\u9999`
        });
        const result = [];
        for (const { id } of instances.rows) {
          const instance = id.slice("system.adapter.".length);
          const entries = await this.readDirAsync(instance, "").catch(() => []);
          for (const entry of entries.filter((e) => e.isDir)) {
            if (await this.fileExistsAsync(instance, `${entry.file}/${HOME3D_FILE}`)) {
              result.push({ instance, project: entry.file });
            }
          }
        }
        return result;
      },
      read: async (instance, project) => {
        var _a, _b, _c;
        const file = `${project}/${HOME3D_FILE}`;
        if (!await this.fileExistsAsync(instance, file)) {
          return void 0;
        }
        return (_c = (_b = (_a = await this.readFileAsync(instance, file)) == null ? void 0 : _a.file) == null ? void 0 : _b.toString()) != null ? _c : "";
      },
      watch: (source) => {
        this.watchHouse(source && { instance: source.instance, file: `${source.project}/${HOME3D_FILE}` });
      },
      save: (data) => this.houseFile.save(data),
      moved: (receiver) => this.learning.receiverMoved(receiver),
      follow: (plan) => this.followPlan(plan),
      changed: () => {
        this.roomEnums.update();
        this.learning.houseChanged();
        this.updateHome3d().catch((e) => this.log.warn(`Positions for home3d failed: ${e}`));
        this.updateAllRooms().catch((e) => this.log.warn(`Room update failed: ${e}`));
      }
    });
  }
  /**
   * The plan was corrected: the receivers still hang where they hung, so they follow the walls next to them.
   *
   * @param plan comparison of the plan before and after
   */
  followPlan(plan) {
    for (const [receiver, position] of Object.entries(this.roomDB)) {
      if (!Array.isArray(position) || !position.slice(0, 2).every((v) => Number.isFinite(v))) {
        continue;
      }
      const [x, y, z = 0] = position;
      const { point } = plan.follow([x, y], this.house.floorOf(receiver));
      if (Math.hypot(point[0] - x, point[1] - y) < 5e-3) {
        continue;
      }
      const round = (v) => Math.round(v * 100) / 100;
      const next = [round(point[0]), round(point[1]), z];
      this.roomDB[receiver] = next;
      this.log.info(
        `Floor plan corrected: ${receiver} follows its walls from [${x},${y}] to [${next[0]},${next[1]}]`
      );
      this.library.writedp(`rooms.${receiver}.positionsArray`, JSON.stringify(next), void 0, true).catch((e) => this.log.warn(`Position of ${receiver} cannot be written: ${e}`));
    }
    this.learning.followPlan(plan);
  }
  watchHouse(next) {
    const before = this.houseWatched;
    this.houseWatched = next;
    const apply = async () => {
      if (before) {
        await this.unsubscribeForeignFiles(before.instance, before.file);
      }
      if (next) {
        await this.subscribeForeignFiles(next.instance, next.file);
      }
    };
    apply().catch((e) => this.log.debug(`Watching the files of home3d failed: ${e}`));
  }
  refreshHouse() {
    this.house.refresh().catch((e) => this.log.warn(`Reading the floor plan failed: ${e}`));
  }
  /**
   * A file of another instance changed. Only the plan of home3d is subscribed.
   *
   * @param id instance
   * @param fileName path
   */
  onFileChange(id, fileName) {
    var _a;
    if (id === ((_a = this.houseWatched) == null ? void 0 : _a.instance) && fileName === this.houseWatched.file) {
      this.refreshHouse();
    }
  }
  async loadHouse() {
    var _a;
    try {
      await this.house.load((_a = await this.houseFile.load(import_house_source.parseHouseData)) != null ? _a : { version: 1 });
    } catch (e) {
      this.log.error(`Loading the floor plan failed: ${(e == null ? void 0 : e.message) || e}`);
      return;
    }
    this.houseLoaded = true;
  }
  /** The plan or its place changed: convert the last positions again, without a plan the states are removed. */
  async updateHome3d() {
    const placed = !!this.house.toHome3d([0, 0]);
    const key = placed ? "position" : "positionHome3d";
    for (const [id, state] of Object.entries(this.library.getStates(`^devices\\.[^.]+\\.${key}$`))) {
      if (!placed) {
        await this.library.deleteTree(id);
        continue;
      }
      let position;
      try {
        position = JSON.parse(String(state == null ? void 0 : state.val));
      } catch {
        continue;
      }
      if (Array.isArray(position)) {
        const device = id.split(".")[1];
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
  lastFloor(device) {
    var _a, _b, _c;
    const room = (_b = this.effectiveRooms[device]) != null ? _b : (_a = this.library.readdb(`devices.${device}.room`)) == null ? void 0 : _a.val;
    if (typeof room === "string" && room && room !== import_room_assignment.NOT_HOME) {
      return this.learning.floorOf(room);
    }
    try {
      const before = JSON.parse(String((_c = this.library.readdb(`devices.${device}.positionHome3d`)) == null ? void 0 : _c.val));
      return Number.isFinite(before == null ? void 0 : before.y) ? this.house.floorAt(before.y) : void 0;
    } catch {
      return void 0;
    }
  }
  async writeHome3d(device, [x, y, z], floor) {
    const converted = [x, y].every((v) => Number.isFinite(v)) ? this.house.toHome3d([x, y], Number.isFinite(z) ? z : 0, floor) : void 0;
    if (converted) {
      await this.library.writedp(
        `devices.${device}.positionHome3d`,
        JSON.stringify(converted),
        import_definition.genericStateObjects.positionHome3d
      );
    }
  }
  /** Names and positions of the receivers, to find their rooms in the floor plan */
  receiverInfos() {
    return this.signalTracker.receiverIds.map((id) => {
      const p = this.roomDB[id];
      const position = Array.isArray(p) && p.length >= 2 ? [Number(p[0]), Number(p[1])] : void 0;
      return {
        id,
        name: this.namedDevices[id] || id,
        ...(position == null ? void 0 : position.every((v) => Number.isFinite(v))) ? { position: [...position] } : {},
        floor: this.house.floorOf(id)
      };
    });
  }
  /**
   * Objects of a room without receiver. native.learnedRoom tells the admin that it is no node.
   *
   * @param room the room
   */
  async writeLearnedRoom(room) {
    const id = `rooms.${room.id}`;
    await this.library.writedp(id, void 0, {
      ...this.library.cloneGenericObject(import_definition.statesObjects.rooms._channel),
      common: { name: room.name },
      native: { learnedRoom: true }
    });
    await this.extendObjectAsync(id, { common: { name: room.name }, native: { learnedRoom: true } });
    if (!this.library.readdb(`${id}.occupancy`)) {
      await this.writeRoomOccupancy(room.id);
    }
    this.roomEnums.register(room.id);
  }
  async removeLearnedRoom(id) {
    await this.updateAllRooms();
    if (!this.learning.learnRooms.some((r) => r.id === id)) {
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
  async removeReceiver(id) {
    var _a, _b, _c, _d, _e;
    if (typeof id !== "string" || !/^[0-9A-Za-z_-]+$/.test(id) || this.learning.isStandalone(id)) {
      return "unknown";
    }
    if ((_a = this.panels) == null ? void 0 : _a.isPanelRoom(id)) {
      return "panel";
    }
    const stateIds = Object.keys(this.library.getStates(`^rooms\\.${id}\\.`));
    if (!stateIds.length) {
      return "unknown";
    }
    if (this.signalTracker.isOnline(id) || ((_b = this.library.readdb(`rooms.${id}.status`)) == null ? void 0 : _b.val) === "online") {
      return "online";
    }
    const mqtt = this.mqttClient;
    if (!(mqtt == null ? void 0 : mqtt.client.connected)) {
      return "mqtt";
    }
    const seen = (_c = this.nodeTopics.get(id)) != null ? _c : [];
    const names = (0, import_receiver_remove.nodeNames)(id, seen);
    const topics = (0, import_receiver_remove.receiverTopics)(id, stateIds, seen);
    const beacons = names.map((name) => `node:${name}`);
    const settings = Object.values(this.settingsConfigs).filter((e) => beacons.includes(e.config.id)).map((e) => `espresense/settings/${e.key}/config`);
    for (const topic of [...topics, ...settings]) {
      if (topic.startsWith("espresense/rooms/")) {
        this.removedTopics.add(topic);
      }
      await mqtt.publish(topic, "", { retain: true, qos: 1 });
    }
    this.nodeTopics.delete(id);
    for (const topic of Object.keys(this.delayedMessages)) {
      const [, kind, key, sub] = topic.split("/");
      if (kind === "rooms" && names.includes(key) || kind === "devices" && (names.includes(sub) || beacons.includes(key))) {
        delete this.delayedMessages[topic];
      }
    }
    this.signalTracker.removeReceiver(id);
    this.reachability.forget(id);
    this.reachabilityShown.delete(id);
    this.linkStats.remove(id);
    this.calibrations.forget(id);
    this.house.removeReceiver(id);
    (_d = this.panels) == null ? void 0 : _d.forgetNode(id);
    delete this.roomDB[id];
    delete this.restartedAt[id];
    this.firmwareWarned.delete(id);
    this.nodeRanges.delete(id);
    if (this.nodeRangeDone.delete(id)) {
      await this.library.writedp(
        "nodeRangeDone",
        JSON.stringify([...this.nodeRangeDone]),
        import_definition.genericStateObjects.nodeRangeDone
      );
    }
    const sender = this.library.cleandp(`node:${id}`, false, true);
    delete this.rawDeviceIds[sender];
    for (const beacon of beacons) {
      delete this.namedDevices[beacon];
      delete this.deviceList.devices[beacon];
    }
    await this.writeDeviceList();
    const affected = Object.keys(this.roomAssignments).filter((device) => {
      const readings = this.roomReadings[device];
      const used = !!(readings == null ? void 0 : readings[id]) || this.effectiveRooms[device] === id;
      readings == null ? true : delete readings[id];
      if (this.effectiveRooms[device] === id) {
        delete this.effectiveRooms[device];
        delete this.learnedStates[device];
        this.learning.forget(device);
      }
      return used;
    });
    (_e = this.homePresence) == null ? void 0 : _e.forgetRoom(id);
    const assigned = this.roomEnums.all[id];
    this.roomEnums.forget(id);
    await this.roomEnumQueue;
    await this.library.deleteTree(`rooms.${id}`);
    const channel = new RegExp(`^(devices\\.[^.]+\\.${id})\\.`);
    const channels = Object.keys(this.library.getStates("^devices\\.")).map((s) => {
      var _a2;
      return (_a2 = channel.exec(s)) == null ? void 0 : _a2[1];
    });
    for (const tree of new Set(channels)) {
      if (tree) {
        await this.library.deleteTree(tree);
      }
    }
    await this.library.deleteTree(`devices.${sender}`);
    const learned = this.learning.receiverRemoved(id);
    if (learned) {
      await this.writeLearnedRoom(learned);
      if (assigned == null ? void 0 : assigned.chosen) {
        this.roomEnums.choose(id, assigned.valid ? assigned.value : "");
      }
    }
    this.roomEnums.update();
    await this.syncAreas();
    for (const device of affected) {
      await this.updateRoom(device);
    }
    this.log.info(
      `Receiver ${names.join(", ")} removed, ${topics.length + settings.length} stored messages deleted on the broker`
    );
    return void 0;
  }
  async updateAllRooms() {
    for (const device of Object.keys(this.roomAssignments)) {
      await this.updateRoom(device);
    }
  }
  /**
   * A node or panel uses this room id. If the room was learned without receiver, it is an ordinary room from now on.
   *
   * @param room cleaned room id
   */
  async receiverAppeared(room) {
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
  noteSignals(topic, message, fromPanel) {
    var _a, _b;
    const [, kind, key, sub, last] = topic.split("/");
    if (!key || !sub || last !== void 0 || message === "") {
      return;
    }
    const appeared = (room2) => {
      this.receiverAppeared(room2).catch((e) => this.log.warn(`Room ${room2}: ${e}`));
    };
    if (kind === "rooms" && key !== "*") {
      const room2 = this.library.cleandp(key, false, true);
      if (sub === "status") {
        this.signalTracker.setOnline(room2, message === "online");
        this.reachability.status(room2, message === "online");
      } else {
        this.signalTracker.seen(room2);
        this.reachability.seen(room2);
      }
      appeared(room2);
      if (sub === "max_distance") {
        this.applyNodeRange(room2, Number(message));
      }
      return;
    }
    if (kind !== "devices" || message === null || typeof message !== "object") {
      return;
    }
    const room = this.library.cleandp(sub, false, true);
    this.signalTracker.setOnline(room, true);
    this.reachability.status(room, true);
    appeared(room);
    const { rssi, rawRssi } = message;
    if (fromPanel || typeof rssi !== "number") {
      return;
    }
    const device = this.library.cleandp(key, false, true);
    this.calibrations.add(device, room, rssi, 1, message["rssi@1m"]);
    const offset = (_a = this.library.readdb(`rooms.${room}.rx_offset_rssi`)) == null ? void 0 : _a.val;
    const raw = typeof rawRssi === "number" ? rawRssi : rssi - (typeof offset === "number" ? offset : 0);
    if (key.startsWith("node:")) {
      this.linkStats.add(device, room, raw, Date.now());
      return;
    }
    const selected = (_b = this.config.selectedDevices) != null ? _b : [];
    if (selected.length && !selected.some((d) => d.id === key)) {
      return;
    }
    if (typeof message["rssi@1m"] === "number") {
      this.deviceRssi1m[device] = message["rssi@1m"];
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
  reportFloor(device, receiver) {
    var _a, _b;
    if ((_a = this.panels) == null ? void 0 : _a.isPanelRoom(receiver)) {
      return void 0;
    }
    const setting = (key) => {
      var _a2;
      const value = (_a2 = this.library.readdb(`rooms.${receiver}.${key}`)) == null ? void 0 : _a2.val;
      return typeof value === "number" ? value : void 0;
    };
    return (0, import_signal_tracker.nodeFloor)(
      this.deviceRssi1m[device],
      setting("absorption"),
      setting("max_distance"),
      (_b = setting("rx_offset_rssi")) != null ? _b : 0
    );
  }
  /**
   * Learned rooms need weak readings too: switch off `max_distance` of a node, once.
   *
   * @param node cleaned room id
   * @param value its `max_distance`
   */
  applyNodeRange(node, value) {
    var _a, _b;
    this.nodeRanges.set(node, value);
    if (this.nodeRangeDone.has(node) || !((_a = this.mqttClient) == null ? void 0 : _a.client.connected)) {
      return;
    }
    const wanted = this.learning.needsWeak;
    const action = (0, import_node_range.nodeRangeAction)(node, value, wanted, !!((_b = this.panels) == null ? void 0 : _b.isPanelRoom(node)), false);
    if (action === "none") {
      return;
    }
    this.nodeRangeDone.add(node);
    this.library.writedp("nodeRangeDone", JSON.stringify([...this.nodeRangeDone]), import_definition.genericStateObjects.nodeRangeDone).catch((e) => this.log.warn(`Persisting nodeRangeDone failed: ${e}`));
    if (action === "set") {
      this.log.info(
        `Node ${node}: max_distance set from ${value} to 0 (off) once, so that the node reports weak devices for learned rooms. It can be limited again in the settings of the node`
      );
      this.mqttClient.publish(`espresense/rooms/${node}/max_distance/set`, "0", { retain: false }).catch((e) => this.log.warn(`Node ${node}: max_distance cannot be set: ${e}`));
    }
  }
  /** Weak readings may be needed from now on. */
  applyNodeRanges() {
    for (const [node, value] of this.nodeRanges) {
      this.applyNodeRange(node, value);
    }
  }
  /** `rooms.<receiver>.unreach` of all receivers, also those that did not report since the start. */
  async writeReachability() {
    for (const room of this.reachability.receiverIds) {
      const value = this.reachability.unreachable(room);
      if (value === void 0 || !this.library.readdb(`rooms.${room}.status`)) {
        continue;
      }
      await this.library.writedp(
        `rooms.${room}.unreach`,
        value,
        this.library.cloneGenericObject(import_definition.statesObjects.rooms.unreach)
      );
      if (!this.reachabilityShown.has(room)) {
        this.reachabilityShown.add(room);
        await this.extendObjectAsync(`rooms.${room}`, { common: { statusStates: { offlineId: "unreach" } } });
      }
    }
  }
  /** Without a connection nothing is known about the nodes. They are online again with their next message. */
  checkReceivers() {
    var _a;
    if (this.mqttClient && !this.mqttClient.client.connected) {
      for (const room of this.signalTracker.receiverIds) {
        if (!((_a = this.panels) == null ? void 0 : _a.isPanelRoom(room))) {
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
  onLearnMessage(obj) {
    var _a, _b, _c, _d, _e;
    const msg = obj.message;
    let answer;
    if (obj.command === "learnCheck") {
      this.learning.check().then((result) => {
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, result, obj.callback);
        }
      }).catch((e) => this.log.warn(`${obj.command}: ${e}`));
      return;
    }
    if (!obj.command.startsWith("calibrate")) {
      answer = {
        ...this.learning.command(obj.command, msg),
        panels: (_b = (_a = this.panels) == null ? void 0 : _a.panelRooms) != null ? _b : [],
        connected: ((_c = this.mqttClient) == null ? void 0 : _c.client.connected) === true
      };
      if (obj.command === "walkStart") {
        this.applyNodeRanges();
      }
      const started = /^(learn|walk|test)Start$/.test(obj.command) && !("error" in answer);
      if (started && typeof msg.device === "string") {
        this.addLook(msg.device);
      }
    } else {
      let error;
      if (obj.command === "calibrateStart") {
        error = typeof msg.device === "string" && typeof msg.room === "string" ? this.calibrations.start(msg.device, msg.room, msg.target === "offset" ? "offset" : "device") : "failed";
      }
      answer = { error, calibrations: this.calibrations.list, panels: (_e = (_d = this.panels) == null ? void 0 : _d.panelRooms) != null ? _e : [] };
    }
    if (obj.callback) {
      this.sendTo(obj.from, obj.command, answer, obj.callback);
    }
  }
  doDelayedMessage() {
    this.timeout = this.setTimeout(async () => {
      if (this.unload) {
        return;
      }
      for (const dp in this.delayedMessages) {
        const cmd = this.delayedMessages[dp];
        if (cmd !== void 0) {
          this.delayedMessages[dp] = void 0;
          await this.handleMessage(dp, cmd, false);
        }
      }
      for (const device of this.roomPending) {
        this.roomPending.delete(device);
        await this.refreshRoom(device).catch((e) => this.log.warn(`Room update ${device} failed: ${e}`));
      }
      this.delayedMessages = Object.fromEntries(
        Object.entries(this.delayedMessages).filter(([_, v]) => v != void 0)
      );
      await this.delay(100);
      await this.library.garbageColleting("devices.", this.unseenTimeMs, false, (id, ts) => {
        var _a, _b;
        const [, device, room] = id.split(".");
        const rooms = room === "presense" && this.panels ? Object.keys((_a = this.roomReadings[device]) != null ? _a : {}) : [];
        return Math.max(
          this.readingBonus(room, ts, this.unseenTimeMs),
          // receivers hear each other only now and then: the beacon of a panel comes every 30 s, if at all
          ((_b = this.rawDeviceIds[device]) == null ? void 0 : _b.startsWith("node:")) ? this.linkHoldMs : 0,
          ...rooms.map((r) => {
            var _a2, _b2;
            return (_b2 = (_a2 = this.panels) == null ? void 0 : _a2.holdBonus(r, ts, this.unseenTimeMs)) != null ? _b2 : 0;
          })
        );
      });
      await this.writeReachability().catch((e) => this.log.warn(`Writing unreach failed: ${e}`));
      await this.library.writeDue().catch((e) => this.log.warn(`Writing states failed: ${e}`));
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
  async handleMessage(topic, message, delayed = true, fromPanel = false) {
    var _a, _b, _c, _d, _e, _f, _g;
    if (!topic || message == void 0 || this.unload) {
      return;
    }
    const parts = topic.split("/");
    if (parts.length === 4 && parts[1] === "devices" && (0, import_panel_manager.panelBeaconKey)(parts[2]) !== void 0) {
      const room = (_a = this.panels) == null ? void 0 : _a.beaconRoom(parts[2]);
      if (!room || typeof message !== "object" || message === null) {
        this.log.debug(`Ignoring beacon of an unknown panel on ${topic}`);
        return;
      }
      const id = `node:${room}`;
      message = { ...message, id, name: this.namedDevices[id] || room };
      parts[2] = id;
      topic = parts.join("/");
    }
    if (delayed && !fromPanel && parts[1] === "rooms" && parts[2] && parts[2] !== "*") {
      const node = this.library.cleandp(parts[2], false, true);
      if (message !== "") {
        this.removedTopics.delete(topic);
        let topics = this.nodeTopics.get(node);
        if (!topics) {
          this.nodeTopics.set(node, topics = /* @__PURE__ */ new Set());
        }
        topics.add(topic);
      } else if (this.removedTopics.delete(topic)) {
        return;
      }
    }
    if (delayed && !fromPanel) {
      (_b = this.panels) == null ? void 0 : _b.onNodeMessage(topic, message);
    }
    if (delayed) {
      this.noteSignals(topic, message, fromPanel);
    }
    if (delayed && this.mqttHandleIntervalMs > 0) {
      this.delayedMessages[topic] = message;
      return;
    }
    if (this.debugEnabled) {
      const text = typeof message == "object" ? JSON.stringify(message) : message;
      this.log.debug((0, import_ble_identify.maskIrk)(`${topic}: ${typeof message} - ${text}`));
    }
    parts.shift();
    if (parts[0] !== "rooms" && parts[0] !== "settings" && parts[0] !== "devices") {
      return;
    }
    const typ = parts[0];
    parts.shift();
    const temp = this.library.cloneGenericObject(import_definition.statesObjects[typ]._channel);
    let device = parts.shift();
    if (typ === "devices") {
      const isObject = message !== null && typeof message === "object" && !Array.isArray(message);
      if (!device || parts.length !== 1 || !parts[0] || !isObject) {
        this.log.debug(`Ignoring malformed device message on ${topic}`);
        return;
      }
    } else if (typ === "settings") {
      if (!device || parts.length !== 1 || String(parts[0]) !== "config") {
        this.log.debug(`Ignoring malformed settings message on ${topic}`);
        return;
      }
    }
    device = device ? device : "no_name";
    if (message && message.name && message.id) {
      this.namedDevices[message.id] = message.name;
    }
    temp.common.name = this.namedDevices[device] || device;
    if (typ === "settings" && message.name) {
      temp.common.name = message.name;
    }
    if (typ === "devices") {
      const index = (this.config.selectedDevices || []).findIndex((i) => i.id === device);
      this.namedDevices[message.id] = index != -1 ? this.config.selectedDevices[index].name : this.namedDevices[message.id];
      temp.common.name = this.namedDevices[message.id];
      if (this.deviceList.see(device, this.namedDevices[device] || device)) {
        this.writeDeviceList().catch((e) => this.log.warn(`Persisting deviceDB failed: ${e}`));
      }
      if (this.config.selectedDevices.length > 0) {
        if (index == -1 && !device.startsWith("node:")) {
          return;
        }
      }
    }
    const rawDevice = device;
    device = this.library.cleandp(device, false, true);
    if (typ === "settings" && (message === null || typeof message !== "object" || Array.isArray(message))) {
      if (device && device !== "*") {
        delete this.settingsConfigs[device];
        for (const alias of Object.keys(this.settingsKeyByAlias)) {
          if (this.settingsKeyByAlias[alias] === rawDevice) {
            delete this.settingsKeyByAlias[alias];
          }
        }
        if (this.library.readdb(`settings.${device}`)) {
          this.log.info(
            (0, import_ble_identify.maskIrk)(`ESPresense settings for ${rawDevice} were removed, deleting settings.${device}`)
          );
          await this.library.deleteTree(`settings.${device}`);
        }
      }
      return;
    }
    if (typ !== "rooms" && device != "*") {
      await this.library.writedp(`${typ}.${device}`, void 0, {
        ...temp,
        type: "device",
        common: {
          ...temp.common,
          statusStates: {
            onlineId: "presense"
          }
        }
      });
    }
    switch (typ) {
      case "rooms":
        {
          if (String(parts[0]) === "telemetry" && message && typeof message.ver === "string") {
            this.checkFirmware(device, message.ver);
          }
          let path = `${typ}.${device}`;
          if (device == "*") {
            path = "global";
            if (parts[parts.length - 1] == "set") {
              parts.pop();
            }
          } else if (parts[parts.length - 1] == "set") {
            return;
          } else {
            await this.library.writedp(
              `${typ}.${device}.max_distance_ioBroker`,
              void 0,
              import_definition.statesObjects.rooms.max_distance_ioBroker
            );
            await this.library.writedp(
              `${typ}.${device}.positionsArray`,
              void 0,
              import_definition.statesObjects.rooms.positionsArray
            );
            await this.library.writedp(`${typ}.${device}`, void 0, temp);
            if (!parts.includes("set")) {
              this.roomEnums.register(device);
            }
          }
          const data = {};
          const t = parts.join(".");
          const numbered = /^(input|output|led|ds18b20_temperature)_(\d+)$/.exec((_c = parts[0]) != null ? _c : "");
          if (numbered && parts.length === 1 && device !== "*") {
            const defKey = numbered[1] === "led" ? "led_1" : numbered[1];
            try {
              await this.library.writeFromJson(
                `${path}.${parts[0]}`,
                `rooms.${defKey}`,
                import_definition.statesObjects,
                message
              );
            } catch (e) {
              this.log.error(`Topic:${topic}: ${e}`);
            }
            break;
          }
          data[t] = message;
          try {
            if (!((_d = this.panels) == null ? void 0 : _d.isPanelRoom(device))) {
              data.restart = false;
            }
            await this.library.writeFromJson(path, typ, import_definition.statesObjects, data);
          } catch (e) {
            this.log.error(e);
            this.log.error(`Topic:${topic} data: ${JSON.stringify(data)}`);
          }
        }
        break;
      case "settings":
        {
          const data = {};
          this.namedDevices[message.id] = message.name;
          if (message && typeof message === "object" && parts.join(".") === "config") {
            this.settingsConfigs[device] = { key: rawDevice, config: { ...message } };
            if (message.id) {
              this.settingsKeyByAlias[message.id] = rawDevice;
            }
            message.rssi_at_1m = (_e = message["rssi@1m"]) != null ? _e : null;
            delete message["rssi@1m"];
          }
          data[parts.join(".")] = message;
          await this.library.writeFromJson(`${typ}.${device}`, typ, import_definition.statesObjects, data);
        }
        break;
      case "devices": {
        let subDevice = parts.shift();
        subDevice = subDevice ? subDevice : "no_name";
        subDevice = this.library.cleandp(subDevice, false, true);
        this.rawDeviceIds[device] = rawDevice;
        if (this.looks.get(device) || this.isOwnDevice(rawDevice)) {
          this.addLook(device);
        }
        const temp2 = this.library.cloneGenericObject(import_definition.statesObjects[typ]._channel);
        temp2.common.name = this.namedDevices[`node:${subDevice}`] || subDevice;
        message.friendlyRoomName = this.namedDevices[`node:${subDevice}`] || subDevice;
        const tempObj = this.library.readdb(`${typ}.${device}.${subDevice}.convertFactor`);
        const max_distance_ioBroker = this.library.readdb(
          `rooms.${subDevice}.max_distance_ioBroker`
        );
        message.convertFactor = 100;
        message.convert = 0;
        if (tempObj !== void 0 && tempObj !== null) {
          message.convertFactor = tempObj.val;
        }
        message.distanceConverted = message.distance * message.convertFactor / 100;
        if (max_distance_ioBroker !== void 0 && max_distance_ioBroker !== null && max_distance_ioBroker.val !== void 0 && max_distance_ioBroker.val !== null && max_distance_ioBroker.val !== -1) {
          await this.library.writedp(
            `${typ}.${device}.${subDevice}.presense`,
            max_distance_ioBroker.val >= message.distanceConverted,
            import_definition.genericStateObjects.presense
          );
          if (max_distance_ioBroker.val >= message.distanceConverted) {
            await this.library.writedp(`${typ}.${device}.presense`, true, import_definition.genericStateObjects.presense);
          }
        } else {
          await this.library.writedp(
            `${typ}.${device}.${subDevice}.presense`,
            true,
            import_definition.genericStateObjects.presense
          );
          await this.library.writedp(`${typ}.${device}.presense`, true, import_definition.genericStateObjects.presense);
        }
        await this.library.writedp(`${typ}.${device}.${subDevice}`, void 0, {
          ...temp2,
          common: {
            ...temp2.common,
            statusStates: {
              onlineId: "presense"
            }
          }
        });
        await this.library.writeFromJson(`${typ}.${device}.${subDevice}`, typ, import_definition.statesObjects, message);
        await this.library.writedp(
          `${typ}.${device}.${subDevice}.calibrate2m`,
          void 0,
          import_definition.statesObjects.devices.calibrate2m
        );
        if (!rawDevice.startsWith("node:")) {
          if (typeof message.distanceConverted === "number" && message.distanceConverted >= 0) {
            ((_g = (_f = this.roomReadings)[device]) != null ? _g : _f[device] = {})[subDevice] = {
              distance: message.distanceConverted,
              ts: Date.now()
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
  async requestRoomUpdate(device) {
    var _a;
    if (this.mqttHandleIntervalMs > 0) {
      this.roomPending.add(device);
      return;
    }
    if (this.roomTimers[device] !== void 0) {
      return;
    }
    const wait = ((_a = this.roomUpdatedAt[device]) != null ? _a : 0) + ROOM_UPDATE_MS - Date.now();
    if (wait <= 0 || wait > ROOM_UPDATE_MS) {
      await this.refreshRoom(device);
      return;
    }
    this.roomTimers[device] = this.setTimeout(() => {
      this.roomTimers[device] = void 0;
      this.refreshRoom(device).catch((e) => this.log.warn(`Room update ${device} failed: ${e}`));
    }, wait);
  }
  /**
   * Room of a device, then its position.
   *
   * @param device cleaned device id below devices.
   */
  async refreshRoom(device) {
    if (this.unload) {
      return;
    }
    this.roomUpdatedAt[device] = Date.now();
    await this.updateRoom(device);
    if (this.calculateDelayTimeout[device] !== void 0) {
      this.clearTimeout(this.calculateDelayTimeout[device]);
    }
    this.calculateDelayTimeout[device] = this.setTimeout(
      async (_device) => this.calculatePosition(_device),
      150,
      device
    );
  }
  /** to skip building texts nobody reads */
  get debugEnabled() {
    var _a, _b;
    const config = this._config;
    const level = (_b = (_a = config == null ? void 0 : config.log) == null ? void 0 : _a.level) != null ? _b : this.log.level;
    return level === "debug" || level === "silly";
  }
  async writeDeviceList() {
    await this.library.writedp("deviceDB", JSON.stringify(this.deviceList.devices), import_definition.genericStateObjects.deviceDB);
  }
  /**
   * Remember a restart sent by the adapter. A restarting node stops reporting for some seconds
   * (measured ~6 s); without a bonus the room of a device could switch or become not_home and back.
   *
   * @param room cleaned room id, '*' for all rooms
   */
  noteRestart(room) {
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
  restartBonus(room, ts) {
    var _a, _b;
    if (!room) {
      return 0;
    }
    const restarted = Math.max((_a = this.restartedAt[room]) != null ? _a : 0, (_b = this.restartedAt["*"]) != null ? _b : 0);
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
  readingBonus(room, ts, validMs) {
    var _a, _b;
    return Math.max(this.restartBonus(room, ts), room ? (_b = (_a = this.panels) == null ? void 0 : _a.holdBonus(room, ts, validMs)) != null ? _b : 0 : 0);
  }
  /**
   * Name a room that is no ESPresense node (a panel).
   *
   * @param room cleaned room id
   * @param name name for the user
   */
  setRoomName(room, name) {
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
  onPanelValue(device, room, value) {
    var _a;
    const beacon = (0, import_panel_manager.panelBeaconKey)(device) !== void 0;
    const sender = beacon ? (_a = this.panels) == null ? void 0 : _a.beaconRoom(device) : void 0;
    if (beacon && !sender) {
      return;
    }
    const id = this.library.cleandp(sender ? `node:${sender}` : device, false, true);
    this.calibrations.add(id, room, value.rssi, value.n, value.rssi1m);
    if (beacon || device.startsWith("node:")) {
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
  async writeLinkHour(hour) {
    var _a;
    const channel = `devices.${hour.sender}.${hour.receiver}`;
    if (!this.library.readdb(channel)) {
      return;
    }
    for (const [state, val] of [
      ["rssiHour", hour.rssi],
      ["rssiHourCount", hour.n]
    ]) {
      const id = `${channel}.${state}`;
      const unchanged = ((_a = this.library.readdb(id)) == null ? void 0 : _a.val) === val;
      await this.library.writedp(
        id,
        val,
        this.library.cloneGenericObject(import_definition.statesObjects.devices[state])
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
  async updateRoom(device) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k;
    const readings = [];
    for (const [room2, reading] of Object.entries((_a = this.roomReadings[device]) != null ? _a : {})) {
      const max = this.library.readdb(`rooms.${room2}.max_distance_ioBroker`);
      readings.push({
        room: room2,
        distance: reading.distance,
        ts: reading.ts + this.readingBonus(room2, reading.ts, this.roomOptions.staleMs),
        maxDistance: max && typeof max.val === "number" ? max.val : void 0
      });
    }
    const assignment = (_c = (_b = this.roomAssignments)[device]) != null ? _c : _b[device] = new import_room_assignment.GroupedRoomAssignment(this.roomOptions);
    const result = assignment.update(readings, (r) => this.roomEnums.key(r));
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
    const home = this.homePresence && this.ownsDevice(device) ? this.homePresence.update(device, room === import_room_assignment.NOT_HOME ? void 0 : { room, node }) : void 0;
    if (home) {
      await this.library.writedp(`devices.${device}.home`, home.home, import_definition.genericStateObjects.home);
      if (home.event) {
        this.log.info((0, import_ble_identify.maskIrk)(`Presence ${device}: ${home.event} (${home.reason})`));
        await this.library.writedp(
          `devices.${device}.presenceEvent`,
          home.event,
          import_definition.genericStateObjects.presenceEvent
        );
      }
      if (!home.home || room === import_room_assignment.NOT_HOME) {
        room = (_e = (_d = home.shown) == null ? void 0 : _d.room) != null ? _e : import_room_assignment.NOT_HOME;
        node = (_g = (_f = home.shown) == null ? void 0 : _f.node) != null ? _g : import_room_assignment.NOT_HOME;
        roomDistance = null;
      }
    }
    const entryRoom = this.homePresence ? "" : this.getEntryRoom(device);
    if (entryRoom) {
      const restored = this.library.readdb(`devices.${device}.home`);
      let presence = this.presences[device];
      if ((presence == null ? void 0 : presence.entryRoom) !== entryRoom) {
        presence = this.presences[device] = new import_presence.Presence(
          { ...this.presenceOptions, entryRoom },
          presence ? presence.home : !!(restored && restored.val === true)
        );
      }
      const res = presence.update(room === import_room_assignment.NOT_HOME ? room : this.roomEnums.key(room));
      await this.library.writedp(`devices.${device}.home`, res.home, import_definition.genericStateObjects.home);
      if (res.event) {
        this.log.info(`Presence ${device}: ${res.event} (${res.reason})`);
        await this.library.writedp(
          `devices.${device}.presenceEvent`,
          res.event,
          import_definition.genericStateObjects.presenceEvent
        );
      }
      if (!res.home) {
        room = import_room_assignment.NOT_HOME;
        node = import_room_assignment.NOT_HOME;
        roomDistance = null;
      }
    }
    const before = (_h = this.effectiveRooms[device]) != null ? _h : import_room_assignment.NOT_HOME;
    const changed = room !== before || node !== ((_i = this.library.readdb(`devices.${device}.room`)) == null ? void 0 : _i.val);
    this.effectiveRooms[device] = room;
    const last = this.lastRoomDistance[device];
    const distance = roomDistance === null ? null : Math.round(roomDistance * 100) / 100;
    const writeDistance = changed || distance === null || last === void 0 || last === null || Math.abs(distance - last) >= 0.2 ? distance : last;
    this.lastRoomDistance[device] = writeDistance;
    const roomStates = () => JSON.stringify(
      ["room", "roomId", "roomName"].map((key) => {
        var _a2;
        return (_a2 = this.library.readdb(`devices.${device}.${key}`)) == null ? void 0 : _a2.val;
      })
    );
    const statesBefore = roomStates();
    await this.writeArea(device, room);
    await this.library.writedp(`devices.${device}.room`, node, import_definition.genericStateObjects.room);
    await this.library.writedp(`devices.${device}.roomDistance`, writeDistance, import_definition.genericStateObjects.roomDistance);
    if (home) {
      await this.createHomeButtons(device);
    }
    if (statesBefore !== roomStates()) {
      for (const key of ["position", "positionHome3d", "positionQuality"]) {
        this.library.throttle.expire(`devices.${device}.${key}`);
      }
    }
    if (changed && this.debugEnabled) {
      const details = this.panels ? ` (${readings.map((r) => `${r.room} ${r.distance.toFixed(2)} m, ${Math.max(0, Math.round((Date.now() - r.ts) / 1e3))} s old`).join("; ")})` : "";
      this.log.debug((0, import_ble_identify.maskIrk)(`Room ${device}: ${before} -> ${room}${details}`));
    }
    if (changed) {
      for (const r of [before, room]) {
        if (r !== import_room_assignment.NOT_HOME) {
          await this.writeRoomOccupancy(r);
        }
      }
    }
    if (result.room === import_room_assignment.NOT_HOME && !((_j = this.presences[device]) == null ? void 0 : _j.home) && !(home == null ? void 0 : home.home)) {
      const lastSeen = Math.max(0, ...Object.values((_k = this.roomReadings[device]) != null ? _k : {}).map((r) => r.ts));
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
  supportsUsedResources() {
    var _a;
    try {
      return !!((_a = this.supportsFeature) == null ? void 0 : _a.call(this, "CONTROLLER_USED_RESOURCES"));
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
  async otherInstancesUsingPort(port) {
    if (!this.supportsUsedResources()) {
      return [];
    }
    try {
      const entries = await this.checkUsedResource("tcpPort", { port });
      return entries.map((e) => e.instance).filter((i) => i && i !== this.namespace);
    } catch (e) {
      this.log.debug(`checkUsedResource failed: ${(e == null ? void 0 : e.message) || e}`);
      return [];
    }
  }
  /**
   * Next port >= start that is free on the OS (getPort) and not registered by another instance.
   *
   * @param start first port to try
   * @returns a free port
   */
  async findFreePort(start) {
    let candidate = start;
    let registered = [];
    if (this.supportsUsedResources()) {
      try {
        registered = (await this.getHostUsedResources("tcpPort")).filter((r) => r.instance !== this.namespace).map((r) => r.data.port);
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
  async registerPort(port) {
    if (!this.supportsUsedResources()) {
      return;
    }
    try {
      await this.registerUsedResource("tcpPort", { port });
      this.log.debug(`Registered TCP port ${port} as used`);
    } catch (e) {
      this.log.debug(`registerUsedResource failed: ${(e == null ? void 0 : e.message) || e}`);
    }
  }
  /**
   * Answer the admin autocomplete of the port field: with the built-in server the next free port,
   * otherwise the standard MQTT port of an external broker.
   *
   * @param obj message from admin; message.useServer, message.port
   */
  async suggestPort(obj) {
    const msg = obj.message || {};
    const useServer = msg.useServer === true || msg.useServer === "true";
    const current = Number(msg.port);
    const options = [];
    if (useServer) {
      if (this.mqttServer && current === this.config.MQTTServerPort) {
        options.push({ value: current, label: `${current} (in use by this instance)` });
      }
      const free = await this.findFreePort(1883);
      if (!options.some((o) => o.value === free)) {
        options.push({ value: free, label: `${free} (free)` });
      }
    } else {
      options.push({ value: 1883, label: "1883 (MQTT standard)" }, { value: 8883, label: "8883 (MQTT TLS)" });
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
  checkFirmware(node, version) {
    const major = parseInt(version.replace(/^v/i, ""), 10);
    if (!Number.isFinite(major) || major >= 5 || this.firmwareWarned.has(node)) {
      return;
    }
    this.firmwareWarned.add(node);
    this.log.warn(
      `ESPresense node ${node} runs firmware ${version}. This adapter requires ESPresense v5 or newer: calibration, settings and inputs/outputs may not work. Please update the node.`
    );
  }
  /**
   * Send the configured report rate / smoothing profile to all nodes (retained on the `*` room,
   * as recommended by ESPresense, so rebooting and new nodes pick it up). These are settings only;
   * an empty payload (profile "default") makes the nodes fall back to their firmware defaults.
   */
  async applyNodeTuning() {
    const profile = this.config.nodeTuning;
    if (!profile || !this.mqttClient) {
      return;
    }
    const values = (0, import_tuning.nodeSettings)(this.config);
    if (!values) {
      this.log.warn(`Unknown node tuning profile ${profile}`);
      return;
    }
    for (const [key, value] of Object.entries(values)) {
      await this.mqttClient.publish(`espresense/rooms/*/${key}/set`, value, { retain: true });
      if (value !== "") {
        await this.library.writedp(`global.${key}`, Number(value), void 0, true);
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
  boostReceivers(on) {
    var _a;
    const panels = ((_a = this.panels) == null ? void 0 : _a.boost(on)) === true;
    const tuning = (0, import_tuning.tuningOf)(this.config);
    const nodes = !!((0, import_tuning.nodeSettings)(this.config) && tuning && this.mqttClient);
    const switched = `NSPanels: ${panels ? "yes" : "no"}, ESPresense nodes: ${nodes ? "yes" : "no"}`;
    this.log.info(
      on ? `Walk: faster reports asked for (${switched})` : `Walk finished: back to the configured report rate (${switched})`
    );
    if (!nodes || !tuning || !this.mqttClient) {
      return;
    }
    const values = on ? { skip_ms: WALK_SKIP_MS, skip_distance: 0 } : { skip_ms: tuning.skipMs, skip_distance: tuning.distance };
    for (const [key, value] of Object.entries(values)) {
      this.mqttClient.publish(`espresense/rooms/*/${key}/set`, String(value), { retain: false }).catch((e) => this.log.warn(`Node setting ${key}: ${e}`));
    }
    if (!on && !this.unload) {
      this.applyNodeTuning().catch((e) => this.log.warn(`Node tuning: ${e}`));
    }
  }
  /**
   * Selected in the device table or with an ESPresense alias. Random BLE devices of the neighbourhood would otherwise
   * get a presence of their own.
   *
   * @param rawId device id as the nodes send it
   * @returns true if the device belongs to the user
   */
  isOwnDevice(rawId) {
    return (this.config.selectedDevices || []).some((d) => d.id === rawId) || !!this.settingsKeyByAlias[rawId];
  }
  /**
   * The same for a cleaned id, also if the device was not received since the start.
   *
   * @param device cleaned device id below devices.
   * @returns true if the device belongs to the user
   */
  ownsDevice(device) {
    var _a;
    const rawId = this.rawDeviceIds[device];
    if (rawId !== void 0) {
      return this.isOwnDevice(rawId);
    }
    const selected = (_a = this.config.selectedDevices) != null ? _a : [];
    return !selected.length || selected.some((d) => this.library.cleandp(d.id, false, true) === device);
  }
  /**
   * Entry room for the coming-home logic: per device (selectedDevices) or the global default.
   * Only devices selected in the config or with an ESPresense alias take part.
   *
   * @param device cleaned device id below devices.
   * @returns ioBroker room or node id, '' if the feature is not used for this device
   */
  getEntryRoom(device) {
    var _a;
    const rawId = (_a = this.rawDeviceIds[device]) != null ? _a : device;
    if (!this.isOwnDevice(rawId)) {
      return "";
    }
    const selected = (this.config.selectedDevices || []).find((d) => d.id === rawId);
    const entry = ((selected == null ? void 0 : selected.entryRoom) || this.config.entryRoom || "").trim();
    return entry && this.roomKey(entry);
  }
  /**
   * What identifies a room of the configuration.
   *
   * @param entry room of ioBroker, receiver, id or name of a learned room
   * @returns ioBroker room, without one the id
   */
  roomKey(entry) {
    if (entry.startsWith(`${import_room_enums.ENUM_ROOMS}.`)) {
      return entry;
    }
    const learned = this.learning.learnRooms.find((r) => r.name === entry && !r.receiver);
    return this.roomEnums.key(learned ? learned.id : this.library.cleandp(entry, false, true));
  }
  /**
   * Write rooms.<room>.devices / occupancy from the current (effective) rooms.
   *
   * @param room room (node) id
   */
  async writeRoomOccupancy(room) {
    const present = Object.keys(this.effectiveRooms).filter((d) => this.effectiveRooms[d] === room).sort();
    await this.library.writedp(`rooms.${room}.devices`, JSON.stringify(present), import_definition.genericStateObjects.roomDevices);
    await this.library.writedp(`rooms.${room}.occupancy`, present.length, import_definition.genericStateObjects.roomOccupancy);
  }
  /**
   * Write the per-device config to ESPresense (espresense/settings/<key>/config, retained).
   *
   * @param key the original settings key (e.g. irk:..., a mac or the device id)
   * @param config the current config JSON (id, name, ...)
   * @param rssi1m new rssi@1m; null/0 removes the override so the node default is used
   */
  async publishDeviceConfig(key, config, rssi1m) {
    var _a;
    const payload = { ...config };
    if (rssi1m === null || rssi1m === void 0 || rssi1m === 0 || isNaN(rssi1m)) {
      delete payload["rssi@1m"];
    } else {
      payload["rssi@1m"] = Math.round(rssi1m);
    }
    if (!payload.id) {
      payload.id = key;
    }
    this.log.info((0, import_ble_identify.maskIrk)(`Set ESPresense config for ${key}: ${JSON.stringify(payload)}`));
    await ((_a = this.mqttClient) == null ? void 0 : _a.publish(`espresense/settings/${key}/config`, JSON.stringify(payload), {
      retain: true
    }));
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
  async calculatePosition(device) {
    var _a, _b, _c, _d, _e, _f, _g;
    const now = Date.now();
    const learned = this.learnedStates[device];
    const learnedRoom = (learned == null ? void 0 : learned.learned) ? learned.room : "";
    const room = learnedRoom || ((_a = this.roomAssignments[device]) == null ? void 0 : _a.room);
    const floor = room && room !== import_room_assignment.NOT_HOME ? this.learning.floorOf(room) : this.lastFloor(device);
    const { house } = this.house;
    const ground = (0, import_house_plan.elevationOf)(house, floor);
    const measurements = [];
    for (const receiver of Object.keys(this.roomDB)) {
      const pos = this.roomDB[receiver];
      if (!pos || !Array.isArray(pos) || pos.length < 2) {
        continue;
      }
      const state = this.library.readdb(`devices.${device}.${receiver}.distanceConverted`);
      if (!state || typeof state.val !== "number" || now - state.ts > this.unseenTimeMs) {
        continue;
      }
      const on = this.house.floorOf(receiver);
      measurements.push({
        pos: [Number(pos[0]), Number(pos[1]), Number((_b = pos[2]) != null ? _b : 0) + (0, import_house_plan.elevationOf)(house, on) - ground],
        distance: state.val,
        own: on === floor
      });
    }
    const own = measurements.filter((m) => m.own);
    const used = own.length >= 3 ? own : measurements;
    if (learned == null ? void 0 : learned.learned) {
      if (this.debugEnabled) {
        this.log.debug((0, import_ble_identify.maskIrk)(`Learned points ${device}: ${this.learning.explain(device, learned)}`));
      }
      if (!this.learning.hasPlace(learned)) {
        return;
      }
    }
    let filter = (_d = (_c = this.positionFilters)[device]) != null ? _d : _c[device] = { filter: new import_positioning.PositionFilter(), room: "", floor };
    if (learnedRoom !== filter.room || floor !== filter.floor) {
      filter = this.positionFilters[device] = {
        filter: learnedRoom || floor !== filter.floor ? new import_positioning.PositionFilter() : filter.filter,
        room: learnedRoom,
        floor
      };
    }
    const trust = (learned == null ? void 0 : learned.estimate) ? learned.trust : 0;
    const byDistance = trust < 1 ? (0, import_positioning.multilaterate)(used, (_e = filter.filter.position) != null ? _e : void 0) : null;
    let raw = byDistance ? { position: byDistance.position, quality: byDistance.rmse } : void 0;
    const storey = (_f = house == null ? void 0 : house.floors) == null ? void 0 : _f.find((f) => f.id === floor);
    if (raw && storey && used !== own) {
      raw.position[2] = Math.min(Math.max(raw.position[2], 0), storey.height);
    }
    if (learned == null ? void 0 : learned.estimate) {
      const { x, y, uncertainty } = learned.estimate;
      const { z } = learned.estimate;
      const height = z != null ? z : this.receiverHeight(learned.room, floor);
      const mix = (a, b) => b === void 0 ? a : a * trust + b * (1 - trust);
      raw = {
        position: [
          mix(x, raw == null ? void 0 : raw.position[0]),
          mix(y, raw == null ? void 0 : raw.position[1]),
          // a learned height is better than what the distances to nodes at the walls say
          z != null ? z : mix((_g = height != null ? height : raw == null ? void 0 : raw.position[2]) != null ? _g : 0, raw == null ? void 0 : raw.position[2])
        ],
        quality: mix(uncertainty, raw == null ? void 0 : raw.quality)
      };
    }
    if (!raw) {
      return;
    }
    const smoothed = filter.filter.update(raw.position, raw.quality, now);
    const planRoom = learnedRoom && this.learning.planRoomOf(learnedRoom);
    if (planRoom) {
      [smoothed[0], smoothed[1]] = (0, import_house_plan.clampIntoRoom)([smoothed[0], smoothed[1]], planRoom);
    }
    const position = smoothed.map((v) => Math.round(v * 100) / 100);
    if (this.debugEnabled) {
      this.log.debug(
        `Position ${device}: raw ${JSON.stringify(raw.position.map((v) => Math.round(v * 100) / 100))} filtered ${JSON.stringify(position)} ${(learned == null ? void 0 : learned.estimate) ? `learned points ${Math.round(trust * 100)} %, \xB1${raw.quality.toFixed(2)} m` : ""}${byDistance ? `rmse ${byDistance.rmse.toFixed(2)} (${byDistance.used} nodes${byDistance.planar ? ", 2D" : ""})` : ""}`
      );
    }
    await this.library.writedp(
      `devices.${device}.position`,
      JSON.stringify(position),
      import_definition.genericStateObjects.position
    );
    await this.writeHome3d(device, position, floor);
    await this.library.writedp(
      `devices.${device}.positionQuality`,
      Math.round(raw.quality * 100) / 100,
      import_definition.genericStateObjects.positionQuality
    );
  }
  /**
   * Height for a learned position: that of the receiver in the room, otherwise the mean of the receivers on its floor.
   *
   * @param room cleaned room id
   * @param floor its floor
   * @returns height in m, undefined if no receiver has a position
   */
  receiverHeight(room, floor) {
    const own = this.house.floorOf(room) === floor ? this.roomDB[room] : void 0;
    const all = Object.entries(this.roomDB).filter(([, p]) => Array.isArray(p));
    const near = all.filter(([id]) => this.house.floorOf(id) === floor);
    const positions = own ? [own] : (near.length ? near : all).map(([, p]) => p);
    const heights = positions.map((p) => {
      var _a;
      return Number((_a = p == null ? void 0 : p[2]) != null ? _a : 0);
    }).filter((z) => Number.isFinite(z));
    return heights.length ? heights.reduce((sum, z) => sum + z, 0) / heights.length : void 0;
  }
  /**
   * Is called when adapter shuts down - callback has to be called under any circumstances!
   *
   * @param callback Invoked once teardown is complete; ioBroker waits for it before killing the process.
   */
  onUnload(callback) {
    var _a, _b;
    try {
      this.unload = true;
      const stored = this.deviceListLoaded ? this.writeDeviceList() : Promise.resolve();
      this.learning.shutdown();
      (_a = this.homePresence) == null ? void 0 : _a.shutdown();
      (_b = this.panels) == null ? void 0 : _b.destroy();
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
      stored.catch((e) => this.log.warn(`Persisting deviceDB failed: ${e}`)).finally(callback);
    } catch {
      callback();
    }
  }
  /**
   * The rooms of ioBroker or the system settings changed.
   *
   * @param id object id
   */
  onObjectChange(id) {
    if (id !== "system.config" && !id.startsWith(import_room_enums.ENUM_ROOMS)) {
      return;
    }
    this.clearTimeout(this.enumTimer);
    this.enumTimer = this.setTimeout(() => {
      this.roomEnums.refresh().catch((e) => this.log.warn(`Reading the rooms of ioBroker failed: ${e}`));
    }, 500);
  }
  /**
   * Is called if a subscribed state changes
   *
   * @param id Fully qualified state id including the adapter namespace.
   * @param state The new state object, or null/undefined when the state has been deleted.
   */
  async onStateChange(id, state) {
    var _a, _b, _c, _d;
    if ((_a = this.homePresence) == null ? void 0 : _a.state(id, state == null ? void 0 : state.val)) {
      return;
    }
    const button = this.homePresence && state && (0, import_home_presence.homeButton)(id.replace(`${this.namespace}.`, ""), state);
    if (button) {
      if (button.home !== void 0 && this.ownsDevice(button.device)) {
        (_b = this.homePresence) == null ? void 0 : _b.press(button.device, button.home);
        await this.setState(id, { val: false, ack: true });
      }
      return;
    }
    if (state && this.config.doorSensorId && id === this.config.doorSensorId) {
      if (state.lc !== void 0 && state.lc !== state.ts) {
        return;
      }
      const v = state.val;
      const open = v === true || v === 1 || typeof v === "string" && ["open", "true", "1", "on"].includes(v.toLowerCase());
      if (!open) {
        this.log.debug("Door closed, checking presence of devices");
        for (const presence of Object.values(this.presences)) {
          presence.doorClosed();
        }
      }
      return;
    }
    if (state && !state.ack) {
      id = id.replace(`${this.namespace}.`, "");
      const assigned = /^rooms\.([^.]+)\.roomEnum$/.exec(id);
      if (assigned) {
        this.roomEnums.choose(assigned[1], state.val);
        return;
      }
      if (await ((_c = this.panels) == null ? void 0 : _c.onRoomState(id, state.val))) {
        return;
      }
      const dbEntry = this.library.readdb(id);
      if (dbEntry && dbEntry.obj && dbEntry.obj.common && dbEntry.obj.common.write) {
        const native = dbEntry.obj.native;
        let val = state.val;
        if (native && native.convert) {
          const fn = new Function("val", `return ${native.convert}`);
          val = fn(val);
        }
        if (id.endsWith(".convert") && id.startsWith("devices.")) {
          const dist = this.library.readdb(`${id.substring(0, id.lastIndexOf("."))}.distance`);
          if (dist && val !== void 0 && val !== null && dist.val !== void 0 && dist.val !== null && !isNaN(val) && !isNaN(dist.val)) {
            val = val / dist.val;
            await this.library.writedp(id, 0, import_definition.statesObjects.devices.convert, true, { force: true });
            await this.library.writedp(
              `${id.substring(0, id.lastIndexOf("."))}.convertFactor`,
              val * 100,
              import_definition.statesObjects.devices.convertFactor,
              true,
              { force: true }
            );
            await this.library.writedp(
              `${id.substring(0, id.lastIndexOf("."))}.distanceConverted`,
              val * dist.val,
              import_definition.statesObjects.devices.distanceConverted,
              true,
              { force: true }
            );
          }
        } else if (id.endsWith(".max_distance_ioBroker") && id.startsWith("rooms.")) {
          await this.library.writedp(id, state.val, import_definition.statesObjects.rooms.max_distance_ioBroker, true);
        } else if (id.startsWith("settings.") && id.endsWith(".config.rssi_at_1m")) {
          const cleanId = id.slice("settings.".length, -".config.rssi_at_1m".length);
          const entry = this.settingsConfigs[cleanId];
          if (!entry) {
            this.log.warn(`No ESPresense settings known for ${cleanId}, cannot set rssi@1m`);
          } else {
            await this.publishDeviceConfig(entry.key, entry.config, state.val);
            await this.library.writedp(id, state.val, void 0, true);
          }
        } else if (id.startsWith("devices.") && id.endsWith(".calibrate2m")) {
          const [, device, room] = id.split(".");
          this.calibrations.start(device, room);
        } else if (id.endsWith(".positionsArray") && id.startsWith("rooms.")) {
          const data = state.val;
          if (typeof data == "string") {
            try {
              this.roomDB[id.split(".")[1]] = JSON.parse(data);
              this.learning.houseChanged();
              await this.library.writedp(id, state.val, void 0, true);
              if (this.roomEnums.update()) {
                await this.onRoomEnums();
              }
            } catch (e) {
              this.log.error(e);
              this.log.error(`Not a array in Room: ${id} data: ${data}`);
            }
          }
        } else {
          this.library.setdb(id, "state", state.val, void 0, state.ack, state.ts);
          const global = id.split(".")[0] === "global";
          const led = /^rooms\.([^.]+)\.(led_\d+)\.(.+)$/.exec(id);
          let topic = global ? `espresense/rooms/*/${id.split(".")[1]}/set` : `espresense/${id.split(".").join("/")}/set`;
          let payload = String(val);
          if (led) {
            topic = `espresense/rooms/${led[1]}/${led[2]}/set`;
            const cmd = {};
            if (led[3] === "state") {
              cmd.state = val ? "ON" : "OFF";
            } else if (led[3] === "brightness") {
              cmd.brightness = Number(val);
            } else if (led[3].startsWith("color.")) {
              const base = `rooms.${led[1]}.${led[2]}.color`;
              const c = (k) => {
                var _a2, _b2;
                return Number((_b2 = (_a2 = this.library.readdb(`${base}.${k}`)) == null ? void 0 : _a2.val) != null ? _b2 : 0);
              };
              cmd.color = { r: c("r"), g: c("g"), b: c("b"), [led[3].slice(6)]: Number(val) };
            }
            payload = JSON.stringify(cmd);
          }
          const key = led ? led[2] : (_d = id.split(".").pop()) != null ? _d : "";
          const neverRetain = ["restart", "update", "enroll", "cancelEnroll"].includes(key) || /^(output|led)_\d+$/.test(key);
          if (key === "update" && !payload.trim()) {
            this.log.warn(`${id}: empty value ignored (the node would restart without updating)`);
            return;
          }
          if (this.mqttClient) {
            if (key === "restart") {
              this.noteRestart(global ? "*" : id.split(".")[1]);
            }
            await this.mqttClient.publish(topic, payload, {
              retain: neverRetain ? false : !!this.config.retainGlobal
            });
            await this.library.writedp(id, state.val, void 0, true);
          }
        }
      } else {
        this.library.setdb(id, "state", state.val, void 0, state.ack, state.ts);
      }
    }
  }
  /**
   * Requests of the panel tab in the admin.
   *
   * @param obj message from admin
   */
  async onPanelMessage(obj) {
    let answer;
    if (obj.command === "panelAccess") {
      answer = await (0, import_panel_access.fetchPanelAccess)(this, obj.message.instance);
    } else if (!this.panels) {
      answer = { error: "panelError_disabled" };
    } else if (obj.command === "panelRooms") {
      answer = { native: { panels: this.panels.roomTable } };
    } else {
      answer = this.panels.onAdminCommand(obj.command, obj.message);
    }
    if (obj.callback) {
      this.sendTo(obj.from, obj.command, answer, obj.callback);
    }
  }
  //If you need to accept messages in your adapter, uncomment the following block and the corresponding line in the constructor.
  /**
   * Some message was sent to this instance over message box. Used by email, pushover, text2speech, ...
   * Using this method requires "common.messagebox" property to be set to true in io-package.json
   *
   * @param obj The ioBroker message envelope; .command selects the handler, .message holds the payload.
   */
  onMessage(obj) {
    var _a;
    if (typeof obj === "object" && obj.message) {
      if (obj.command === "roomEnums") {
        if (obj.callback) {
          const answer = { rooms: this.roomEnums.list, receivers: this.roomEnums.all };
          this.sendTo(obj.from, obj.command, answer, obj.callback);
        }
        return;
      }
      if (obj.command === "presenceGet") {
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, this.homeStatus, obj.callback);
        }
        return;
      }
      if (obj.command === "widgetMap") {
        this.onWidgetMessage(obj).catch((e) => this.log.warn(`${obj.command}: ${e}`));
        return;
      }
      if (/^house[A-Z]/.test(obj.command)) {
        this.house.command(obj.command, obj.message).then((answer) => {
          if (obj.callback) {
            this.sendTo(obj.from, obj.command, answer, obj.callback);
          }
        }).catch((e) => this.log.warn(`${obj.command}: ${e}`));
        return;
      }
      if (/^look[A-Z]/.test(obj.command)) {
        this.onLookMessage(obj).catch((e) => this.log.warn(`${obj.command}: ${e}`));
        return;
      }
      if (/^((learn|walk|route|test|calibrate)[A-Z]|receiverOffMap$)/.test(obj.command)) {
        try {
          this.onLearnMessage(obj);
        } catch (e) {
          this.log.warn(`${obj.command}: ${String(e)}`);
        }
        return;
      }
      this.log.debug(`Message: ${JSON.stringify(obj)}`);
      if (obj.command === "suggestPort") {
        this.suggestPort(obj).catch((e) => this.log.warn(`suggestPort: ${e}`));
        return;
      }
      if (["panelAccess", "panelRooms", "panelSearchStart", "panelSearchStop", "panelSearchGet"].includes(
        obj.command
      )) {
        this.onPanelMessage(obj).catch((e) => this.log.warn(`${obj.command}: ${e}`));
        return;
      }
      if (obj.command === "receiverRemove") {
        this.removeReceiver(obj.message.id).then((error) => {
          if (obj.callback) {
            const answer = error ? { error: `receiverError_${error}` } : {};
            this.sendTo(obj.from, obj.command, answer, obj.callback);
          }
        }).catch((e) => this.log.warn(`${obj.command}: ${e}`));
        return;
      }
      switch (obj.command) {
        case "getDevices":
          {
            let result = [];
            for (const device of this.config.selectedDevices) {
              result.push({
                label: device.name,
                value: device.id
              });
            }
            this.deviceList.prune();
            for (const [id, data] of Object.entries(this.deviceList.devices)) {
              if (id == "") {
                continue;
              }
              if (data.name == "") {
                data.name = id;
              }
              result.push({ label: data.name, value: id });
            }
            result = result.filter(
              (a, b) => result.findIndex((c) => {
                return c.value == a.value;
              }) == b
            );
            this.writeDeviceList().catch(() => {
            });
            if (obj.callback) {
              this.log.debug(result ? JSON.stringify(result) : "invalid result");
              const received = (id) => this.deviceList.isReceived(id, this.roomOptions.staleMs);
              const list = (result != null ? result : []).map((d) => ({ ...d, received: received(d.value) }));
              this.sendTo(obj.from, obj.command, list, obj.callback);
            }
          }
          break;
        case "addDevice":
          {
            if (this.config.selectedDevices.findIndex((i) => {
              return i.id == obj.message.id;
            }) == -1) {
              this.config.selectedDevices.push({
                id: obj.message.id,
                name: ((_a = this.deviceList.devices[obj.message.id]) == null ? void 0 : _a.name) || obj.message.id
              });
            }
            if (obj.callback) {
              this.sendTo(
                obj.from,
                obj.command,
                { native: { selectedDevices: this.config.selectedDevices } },
                obj.callback
              );
            }
          }
          break;
        case "removeDevice":
          {
            if (this.config.selectedDevices.findIndex((i) => i.id == obj.message.id) != -1) {
              this.config.selectedDevices.splice(
                this.config.selectedDevices.findIndex((i) => i.id == obj.message.id),
                1
              );
            }
            if (obj.callback) {
              this.sendTo(
                obj.from,
                obj.command,
                { native: { selectedDevices: this.config.selectedDevices } },
                obj.callback
              );
            }
          }
          break;
      }
      if (obj.command === "send") {
        this.log.info("send command");
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, "Message received", obj.callback);
        }
      }
    }
  }
}
if (require.main !== module) {
  module.exports = (options) => new Espresense(options);
} else {
  (() => new Espresense())();
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  Espresense
});
//# sourceMappingURL=main.js.map
