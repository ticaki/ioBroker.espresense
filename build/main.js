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
var import_ble_identify = require("./lib/ble-identify.js");
var import_panel_access = require("./lib/panel-access.js");
var import_panel_bridge = require("./lib/panel-bridge.js");
var import_rssi_filter = require("./lib/rssi-filter.js");
const RESTART_BONUS_MS = 15e3;
class Espresense extends utils.Adapter {
  library;
  unload = false;
  mqttClient;
  mqttServer;
  namedDevices = /* @__PURE__ */ Object.create(null);
  timeout = void 0;
  startDelay = void 0;
  unseenCheckTime = 5e3;
  deviceDB = /* @__PURE__ */ Object.create(null);
  delayedMessages = /* @__PURE__ */ Object.create(null);
  roomDB = /* @__PURE__ */ Object.create(null);
  calculateDelayTimeout = /* @__PURE__ */ Object.create(null);
  mqttHandleIntervalMs = 0;
  unseenTimeMs = 0;
  positionFilters = /* @__PURE__ */ Object.create(null);
  /** ESPresense settings per cleaned settings id: original MQTT key and last config JSON. */
  settingsConfigs = /* @__PURE__ */ Object.create(null);
  /** Device alias (config.id, e.g. phone:iphone-tim) -> original settings key (e.g. irk:...). */
  settingsKeyByAlias = /* @__PURE__ */ Object.create(null);
  /** Cleaned device id below devices. -> id as used by ESPresense. */
  rawDeviceIds = /* @__PURE__ */ Object.create(null);
  /** Running calibrations, key = `${device}.${room}`. */
  calibrations = /* @__PURE__ */ Object.create(null);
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
  /** Time of the last restart command sent by the adapter, per cleaned room id ('*' = all rooms). */
  restartedAt = /* @__PURE__ */ Object.create(null);
  firmwareWarned = /* @__PURE__ */ new Set();
  roomInterval = void 0;
  /** NSPanels as BLE receivers, only if the panel connection is enabled */
  panels;
  constructor(options = {}) {
    super({
      ...options,
      name: "espresense"
    });
    this.library = new import_library.Library(this);
    this.on("ready", this.onReady.bind(this));
    this.on("stateChange", this.onStateChange.bind(this));
    this.on("message", this.onMessage.bind(this));
    this.on("unload", this.onUnload.bind(this));
  }
  /**
   * Is called when databases are connected and adapter received configuration.
   */
  async onReady() {
    var _a;
    await this.setState("info.connection", false, true);
    await this.library.init();
    this.log.info(`Starting ${this.name} adapter v${this.version}`);
    await this.library.initStates(await this.getStatesAsync("*"));
    this.library.defaults.updateStateOnChangeOnly = false;
    await this.library.writedp("devices", void 0, import_definition.genericStateObjects.devices);
    await this.library.writedp("rooms", void 0, import_definition.genericStateObjects.rooms);
    await this.library.writedp("settings", void 0, import_definition.genericStateObjects.settings);
    await this.library.writedp("global", void 0, import_definition.genericStateObjects.global);
    const notGlobal = ["max_distance_ioBroker", "positionsArray", "status", "name", "enroll", "output"];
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
      this.deviceDB = Object.assign(/* @__PURE__ */ Object.create(null), JSON.parse(temp.val));
    }
    await this.subscribeStatesAsync("devices.*");
    await this.subscribeStatesAsync("rooms.*");
    await this.subscribeStatesAsync("global.*");
    await this.subscribeStatesAsync("settings.*");
    if (this.config.doorSensorId) {
      await this.subscribeForeignStatesAsync(this.config.doorSensorId);
    }
    this.namedDevices = {};
    let testIt = this.config.MQTTServerIp;
    if ((testIt == "" || typeof testIt != "string") && !this.config.MQTTUseServer) {
      this.log.error(`Invalid configuration mqtt server ip has unexpected value: ${testIt}`);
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
    this.mqttHandleIntervalMs = Math.min(Math.max(0, testIt) * 1e3, MAX_TIMEOUT_MS);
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
    if ((this.config.selectedDevices || []).length > 0) {
      await this.library.cleanUpTree(
        this.config.selectedDevices.map((a) => `devices.${this.library.cleandp(a.id, false, true)}`),
        [`devices.`],
        -1
      );
    }
    await this.library.initStates(await this.getStatesAsync("*"));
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
    if (this.config.panelsEnabled === true) {
      this.panels = new import_panel_bridge.PanelBridge(this);
    } else if (Object.values(this.library.getStates("^panels\\..*\\.scannerRequested$")).some((s) => (s == null ? void 0 : s.val) === true)) {
      this.log.warn(
        "The connection to the NSPanels is disabled, but their BLE scanner was not switched off before. Enable the connection, switch the scanner off and save"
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
    await ((_a = this.panels) == null ? void 0 : _a.start());
    await this.applyNodeTuning();
    this.doDelayedMessage();
    this.roomInterval = this.setInterval(() => {
      for (const device of Object.keys(this.roomAssignments)) {
        this.updateRoom(device).catch((e) => this.log.warn(`Room update ${device} failed: ${e}`));
      }
    }, 5e3);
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
      this.delayedMessages = Object.fromEntries(
        Object.entries(this.delayedMessages).filter(([_, v]) => v != void 0)
      );
      await this.delay(100);
      await this.library.garbageColleting("devices.", this.unseenTimeMs, false, (id, ts) => {
        var _a;
        const [, device, room] = id.split(".");
        const rooms = room === "presense" && this.panels ? Object.keys((_a = this.roomReadings[device]) != null ? _a : {}) : [];
        return Math.max(
          this.readingBonus(room, ts, this.unseenTimeMs),
          ...rooms.map((r) => {
            var _a2, _b;
            return (_b = (_a2 = this.panels) == null ? void 0 : _a2.holdBonus(r, ts, this.unseenTimeMs)) != null ? _b : 0;
          })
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
  async handleMessage(topic, message, delayed = true, fromPanel = false) {
    var _a, _b, _c, _d, _e, _f;
    if (!topic || message == void 0 || this.unload) {
      return;
    }
    if (delayed && !fromPanel) {
      (_a = this.panels) == null ? void 0 : _a.onNodeMessage(topic, message);
    }
    if (delayed && !fromPanel && typeof (message == null ? void 0 : message.rssi) === "number" && Object.keys(this.calibrations).length > 0) {
      const [, kind, dev, room] = topic.split("/");
      const calibration = kind === "devices" && dev && room ? this.calibrations[`${this.library.cleandp(dev, false, true)}.${this.library.cleandp(room, false, true)}`] : void 0;
      calibration == null ? void 0 : calibration.push({ value: message.rssi, weight: 1 });
    }
    if (delayed && this.mqttHandleIntervalMs > 0) {
      this.delayedMessages[topic] = message;
      return;
    }
    this.log.debug(
      (0, import_ble_identify.maskIrk)(`${topic}: ${typeof message} - ${typeof message == "object" ? JSON.stringify(message) : message}`)
    );
    const parts = topic.split("/");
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
      this.deviceDB[device] = { name: this.namedDevices[device] || device, lc: Date.now() };
      this.library.writedp("deviceDB", JSON.stringify(this.deviceDB), import_definition.genericStateObjects.deviceDB).catch((e) => this.log.warn(`Persisting deviceDB failed: ${e}`));
      if (this.config.selectedDevices.length > 0) {
        if (index == -1) {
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
          }
          const data = {};
          const t = parts.join(".");
          const numbered = /^(input|output|led|ds18b20_temperature)_(\d+)$/.exec((_b = parts[0]) != null ? _b : "");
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
            if (!((_c = this.panels) == null ? void 0 : _c.isPanelRoom(device))) {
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
            message.rssi_at_1m = (_d = message["rssi@1m"]) != null ? _d : null;
            delete message["rssi@1m"];
          }
          data[parts.join(".")] = message;
          await this.library.writeFromJson(`${typ}.${device}`, typ, import_definition.statesObjects, data);
        }
        break;
      case "devices": {
        if (this.calculateDelayTimeout[device] !== void 0) {
          this.clearTimeout(this.calculateDelayTimeout[device]);
        }
        let subDevice = parts.shift();
        subDevice = subDevice ? subDevice : "no_name";
        subDevice = this.library.cleandp(subDevice, false, true);
        this.rawDeviceIds[device] = rawDevice;
        const temp2 = this.library.cloneGenericObject(import_definition.statesObjects[typ]._channel);
        temp2.common.name = this.namedDevices[`node:${subDevice}`] || subDevice;
        message.friendlyRoomName = this.namedDevices[`node:${subDevice}`] || "Error: Report to developer";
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
            ((_f = (_e = this.roomReadings)[device]) != null ? _f : _e[device] = {})[subDevice] = {
              distance: message.distanceConverted,
              ts: Date.now()
            };
          }
          await this.updateRoom(device);
          this.calculateDelayTimeout[device] = this.setTimeout(
            async (_device) => this.calculatePosition(_device),
            150,
            device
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
   * Value of a panel for a running calibration.
   *
   * @param device device id
   * @param room cleaned room id
   * @param rssi corrected median
   * @param n number of packets behind it
   */
  addCalibrationValue(device, room, rssi, n) {
    var _a;
    (_a = this.calibrations[`${this.library.cleandp(device, false, true)}.${room}`]) == null ? void 0 : _a.push({ value: rssi, weight: n });
  }
  /**
   * Re-evaluate the room of a device (with hysteresis) and write device/room states on change.
   *
   * @param device cleaned device id below devices.
   */
  async updateRoom(device) {
    var _a, _b, _c, _d, _e, _f, _g, _h;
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
    const assignment = (_c = (_b = this.roomAssignments)[device]) != null ? _c : _b[device] = new import_room_assignment.RoomAssignment(this.roomOptions);
    const result = assignment.update(readings);
    let room = result.room;
    let roomDistance = result.distance;
    const entryRoom = this.getEntryRoom(device);
    if (entryRoom) {
      const restored = this.library.readdb(`devices.${device}.home`);
      const presence = (_e = (_d = this.presences)[device]) != null ? _e : _d[device] = new import_presence.Presence(
        { ...this.presenceOptions, entryRoom },
        !!(restored && restored.val === true)
      );
      const res = presence.update(result.room);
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
        roomDistance = null;
      }
    }
    const before = (_f = this.effectiveRooms[device]) != null ? _f : import_room_assignment.NOT_HOME;
    const changed = room !== before;
    this.effectiveRooms[device] = room;
    const last = this.lastRoomDistance[device];
    const distance = roomDistance === null ? null : Math.round(roomDistance * 100) / 100;
    const writeDistance = changed || distance === null || last === void 0 || last === null || Math.abs(distance - last) >= 0.2 ? distance : last;
    this.lastRoomDistance[device] = writeDistance;
    await this.library.writedp(`devices.${device}.room`, room, import_definition.genericStateObjects.room);
    await this.library.writedp(`devices.${device}.roomDistance`, writeDistance, import_definition.genericStateObjects.roomDistance);
    if (changed) {
      const details = this.panels ? ` (${readings.map((r) => `${r.room} ${r.distance.toFixed(2)} m, ${Math.max(0, Math.round((Date.now() - r.ts) / 1e3))} s old`).join("; ")})` : "";
      this.log.debug((0, import_ble_identify.maskIrk)(`Room ${device}: ${before} -> ${room}${details}`));
      for (const r of [before, room]) {
        if (r !== import_room_assignment.NOT_HOME) {
          await this.writeRoomOccupancy(r);
        }
      }
    }
    if (result.room === import_room_assignment.NOT_HOME && !((_g = this.presences[device]) == null ? void 0 : _g.home)) {
      const lastSeen = Math.max(0, ...Object.values((_h = this.roomReadings[device]) != null ? _h : {}).map((r) => r.ts));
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
    const profiles = {
      default: { skip_ms: "", rssi_window_ms: "", skip_distance: "" },
      balanced: { skip_ms: "3000", rssi_window_ms: "8000", skip_distance: "0.5" },
      fast: { skip_ms: "2000", rssi_window_ms: "5000", skip_distance: "0.3" },
      custom: {
        skip_ms: String(Math.min(Math.max(Math.round(Number(this.config.nodeSkipMs) || 0), 0), 3e6)),
        rssi_window_ms: String(
          Math.min(Math.max(Math.round(Number(this.config.nodeRssiWindowMs) || 15e3), 100), 6e4)
        ),
        skip_distance: String(Math.min(Math.max(Number(this.config.nodeSkipDistance) || 0, 0), 10))
      }
    };
    const values = profiles[profile];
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
   * Entry room for the coming-home logic: per device (selectedDevices) or the global default.
   * Only devices selected in the config or with an ESPresense alias take part.
   *
   * @param device cleaned device id below devices.
   * @returns node id or '' if the feature is not used for this device
   */
  getEntryRoom(device) {
    var _a;
    const rawId = (_a = this.rawDeviceIds[device]) != null ? _a : device;
    const selected = (this.config.selectedDevices || []).find((d) => d.id === rawId);
    if (!selected && !this.settingsKeyByAlias[rawId]) {
      return "";
    }
    const entry = ((selected == null ? void 0 : selected.entryRoom) || this.config.entryRoom || "").trim();
    return entry ? this.library.cleandp(entry, false, true) : "";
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
   * Calibrate rssi@1m of a device. The device has to lie 2 m away from the given node
   * (ESPresense recommends >= 2 m, closer readings are distorted by near-field effects).
   * Collects the node's RSSI for 45 s and derives rssi@1m with the node's absorption.
   *
   * @param device cleaned device id below devices.
   * @param room cleaned room (node) id
   */
  startCalibration(device, room) {
    const key = `${device}.${room}`;
    if (this.calibrations[key]) {
      this.log.warn(`Calibration for ${key} is already running`);
      return;
    }
    this.calibrations[key] = [];
    this.log.info(`Calibration ${key} started: device must be 2 m away from node ${room}, collecting 45 s`);
    this.setTimeout(async () => {
      var _a, _b, _c, _d;
      const samples = (_a = this.calibrations[key]) != null ? _a : [];
      delete this.calibrations[key];
      if (samples.length < 5) {
        this.log.warn(`Calibration ${key} aborted: only ${samples.length} readings received`);
        return;
      }
      const absorptionState = this.library.readdb(`rooms.${room}.absorption`);
      const absorption = absorptionState && typeof absorptionState.val === "number" && absorptionState.val > 0 ? absorptionState.val : 2.7;
      const middle = (0, import_rssi_filter.weightedMedian)(samples);
      const rssi1m = Math.round(middle + 10 * absorption * Math.log10(2));
      const rawId = (_b = this.rawDeviceIds[device]) != null ? _b : device;
      const settingsKey = (_c = this.settingsKeyByAlias[rawId]) != null ? _c : rawId;
      const entry = Object.values(this.settingsConfigs).find((e) => e.key === settingsKey);
      this.log.info(
        `Calibration ${key}: ${samples.length} readings, median rssi ${middle.toFixed(1)} dBm, absorption ${absorption} -> rssi@1m ${rssi1m}`
      );
      await this.publishDeviceConfig(settingsKey, (_d = entry == null ? void 0 : entry.config) != null ? _d : { id: rawId }, rssi1m);
    }, 45e3);
  }
  /**
   * Estimate the position of a device from all nodes with a known position and a fresh distance.
   *
   * Uses weighted least squares (3+ nodes, 2D if the nodes are coplanar) and a Kalman filter per
   * device. positionQuality is the fit residual in metres: 0 = perfect, larger = less reliable.
   *
   * @param device cleaned device id below devices.
   */
  async calculatePosition(device) {
    var _a, _b, _c, _d;
    const now = Date.now();
    const measurements = [];
    for (const room of Object.keys(this.roomDB)) {
      const pos = this.roomDB[room];
      if (!pos || !Array.isArray(pos) || pos.length < 2) {
        continue;
      }
      const state = this.library.readdb(`devices.${device}.${room}.distanceConverted`);
      if (!state || typeof state.val !== "number" || now - state.ts > this.unseenTimeMs) {
        continue;
      }
      measurements.push({
        pos: [Number(pos[0]), Number(pos[1]), Number((_a = pos[2]) != null ? _a : 0)],
        distance: state.val
      });
    }
    const filter = (_c = (_b = this.positionFilters)[device]) != null ? _c : _b[device] = new import_positioning.PositionFilter();
    const result = (0, import_positioning.multilaterate)(measurements, (_d = filter.position) != null ? _d : void 0);
    if (!result) {
      return;
    }
    const position = filter.update(result.position, result.rmse, now).map((v) => Math.round(v * 100) / 100);
    this.log.debug(
      `Position ${device}: raw ${JSON.stringify(result.position.map((v) => Math.round(v * 100) / 100))} filtered ${JSON.stringify(position)} rmse ${result.rmse.toFixed(2)} (${result.used} nodes${result.planar ? ", 2D" : ""})`
    );
    await this.library.writedp(
      `devices.${device}.position`,
      JSON.stringify(position),
      import_definition.genericStateObjects.position
    );
    await this.library.writedp(
      `devices.${device}.positionQuality`,
      Math.round(result.rmse * 100) / 100,
      import_definition.genericStateObjects.positionQuality
    );
  }
  /**
   * Is called when adapter shuts down - callback has to be called under any circumstances!
   *
   * @param callback Invoked once teardown is complete; ioBroker waits for it before killing the process.
   */
  onUnload(callback) {
    var _a;
    try {
      this.unload = true;
      (_a = this.panels) == null ? void 0 : _a.destroy();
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
  async onStateChange(id, state) {
    var _a, _b;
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
      if (await ((_a = this.panels) == null ? void 0 : _a.onRoomState(id, state.val))) {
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
            await this.library.writedp(id, 0, import_definition.statesObjects.devices.convert, true);
            await this.library.writedp(
              `${id.substring(0, id.lastIndexOf("."))}.convertFactor`,
              val * 100,
              import_definition.statesObjects.devices.convertFactor,
              true
            );
            await this.library.writedp(
              `${id.substring(0, id.lastIndexOf("."))}.distanceConverted`,
              val * dist.val,
              import_definition.statesObjects.devices.distanceConverted,
              true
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
          this.startCalibration(device, room);
        } else if (id.endsWith(".positionsArray") && id.startsWith("rooms.")) {
          const data = state.val;
          if (typeof data == "string") {
            try {
              this.roomDB[id.split(".")[1]] = JSON.parse(data);
              await this.library.writedp(id, state.val, void 0, true);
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
          const key = led ? led[2] : (_b = id.split(".").pop()) != null ? _b : "";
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
    if (typeof obj === "object" && obj.message) {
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
            for (const id in this.deviceDB) {
              const data = this.deviceDB[id];
              if (data.lc < Date.now() - 3e5) {
                delete this.deviceDB[id];
                continue;
              } else {
                if (id == "") {
                  continue;
                }
                if (data.name == "") {
                  data.name = id;
                }
                result.push({ label: data.name, value: id });
              }
            }
            result = result.filter(
              (a, b) => result.findIndex((c) => {
                return c.value == a.value;
              }) == b
            );
            this.library.writedp("deviceDB", JSON.stringify(this.deviceDB), import_definition.genericStateObjects.deviceDB).catch(() => {
            });
            if (obj.callback) {
              this.log.debug(result ? JSON.stringify(result) : "invalid result");
              this.sendTo(obj.from, obj.command, result != null ? result : [], obj.callback);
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
                name: this.deviceDB[obj.message.id] && this.deviceDB[obj.message.id].name || obj.message.id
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
