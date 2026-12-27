"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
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
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var panel_bridge_exports = {};
__export(panel_bridge_exports, {
  PanelBridge: () => PanelBridge,
  migratePanelStates: () => migratePanelStates,
  parseIrks: () => parseIrks,
  parseMacs: () => parseMacs,
  roomId: () => roomId,
  sameBroker: () => sameBroker
});
module.exports = __toCommonJS(panel_bridge_exports);
var import_tuning = require("./tuning");
var import_definition = require("./definition");
var import_ble_identify = require("./ble-identify");
var import_library = require("./library");
var import_panel_mqtt = require("./panel-mqtt");
var import_panel_manager = require("./panel-manager");
const WARM_UP_MS = 5e3;
const WARM_UP_MAX_MS = 3e4;
const SEARCH_MAX_S = 900;
const ROOM_SETTINGS = [
  { state: "absorption", key: "absorption" },
  { state: "rx_offset_rssi", key: "rxOffset" },
  { state: "max_distance", key: "maxDistance" }
];
function roomId(name) {
  const map = { \u00E4: "ae", \u00F6: "oe", \u00FC: "ue", \u00C4: "Ae", \u00D6: "Oe", \u00DC: "Ue", \u00DF: "ss" };
  return name.normalize("NFC").replace(/[äöüÄÖÜß]/g, (c) => map[c]).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^0-9A-Za-z_-]+/g, "_").replace(/^_+|_+$/g, "");
}
function parseIrks(text) {
  const irks = [];
  let invalid = 0;
  for (const part of (text != null ? text : "").split(/[\s,;]+/).filter(Boolean)) {
    const match = /^(?:irk:)?([0-9a-f]{32})=([^=]+)$/i.exec(part);
    if (match && !/irk:/i.test(match[2])) {
      irks.push({ irk: match[1].toLowerCase(), id: match[2] });
    } else {
      invalid++;
    }
  }
  return { irks, invalid };
}
function parseMacs(text) {
  return new Set(
    (text != null ? text : "").toLowerCase().split(/[\s,;]+/).map((m) => m.replace(/[:-]/g, "")).filter((m) => /^[0-9a-f]{12}$/.test(m))
  );
}
const FOLDER = "scanners";
const CONNECTION_STATE = "info.scannerConnection";
function sameBroker(a, b) {
  const host = (h) => {
    const name = h.trim().toLowerCase();
    return name === "localhost" || name === "::1" ? "127.0.0.1" : name;
  };
  return Number(a.port) === Number(b.port) && !!host(a.host) && host(a.host) === host(b.host);
}
async function migratePanelStates(adapter) {
  const { library } = adapter;
  const old = library.getStates("^panels\\.");
  for (const [id, state] of Object.entries(old)) {
    const [, mac, key] = id.split(".");
    const value = state == null ? void 0 : state.val;
    if (value === void 0 || value === null) {
      continue;
    }
    if (mac === "epoch" && key === void 0) {
      await library.writedp(
        `${FOLDER}.epoch`,
        value,
        library.cloneGenericObject(import_definition.panelStateObjects.epoch)
      );
    } else if (key === "room" || key === "scannerRequested") {
      await library.writedp(`${FOLDER}`, void 0, import_definition.genericStateObjects.panels);
      await library.writedp(
        `${FOLDER}.${mac}`,
        void 0,
        library.cloneGenericObject(import_definition.panelStateObjects._channel)
      );
      await library.writedp(
        `${FOLDER}.${mac}.${key}`,
        value,
        library.cloneGenericObject(import_definition.panelStateObjects[key])
      );
    }
  }
  if (Object.keys(old).length || await adapter.getObjectAsync("panels")) {
    adapter.log.info(`The states below panels are called ${FOLDER} now, the old ones are removed`);
    await library.deleteTree("panels");
  }
  if (await adapter.getObjectAsync("info.panelConnection")) {
    await library.deleteTree("info.panelConnection");
  }
}
class PanelBridge extends import_library.BaseClass {
  manager;
  /** own connection for the NSPanels */
  connection;
  /** the connection of the adapter, for devices with their own firmware */
  shared;
  /** the way the last message of a scanner came */
  route = /* @__PURE__ */ new Map();
  /** the way of the message that is being processed */
  current;
  timer;
  startedAt = Date.now();
  firstConnection;
  /** names of real nodes, lower case */
  nodes = /* @__PURE__ */ new Set();
  /** last room per panel, also those of earlier runs */
  rooms = /* @__PURE__ */ new Map();
  constructor(adapter) {
    var _a, _b, _c, _d, _e, _f;
    super(adapter, "panels");
    const config = adapter.config;
    const requested = /* @__PURE__ */ new Set();
    for (const [id, state] of Object.entries(this.library.getStates(`^${FOLDER}\\.`))) {
      const [, mac, key] = id.split(".");
      if (key === "room" && typeof (state == null ? void 0 : state.val) === "string" && state.val) {
        this.rooms.set(mac, state.val);
      } else if (key === "scannerRequested" && (state == null ? void 0 : state.val) === true) {
        requested.add(mac);
      }
    }
    const { irks, invalid } = parseIrks(config.panelsIrks);
    if (invalid) {
      this.log.warn(
        `${invalid} additional key(s) ignored: the form is <32 hex characters>=<device id>, e.g. ...=phone:tim`
      );
    }
    const positive = (value, def) => Number(value) > 0 ? Number(value) : def;
    const refRssi = Number(config.panelsRefRssi);
    const tuning = (0, import_tuning.tuningOf)(config);
    const lastEpoch = Number((_b = (_a = this.library.readdb(`${FOLDER}.epoch`)) == null ? void 0 : _a.val) != null ? _b : 0);
    this.manager = new import_panel_manager.PanelManager(
      {
        log: this.log,
        publish: (topic, payload, retain) => this.linksOf(topic.split("/")[1]).forEach((link) => link.publish(topic, payload, retain)),
        requestInfo: (mac) => this.linksOf(mac).forEach((link) => link.requestInfo(mac)),
        watchLwt: (topic) => (this.current ? [this.current] : this.links).forEach((link) => link.watchLwt(topic)),
        emit: (topic, message) => {
          adapter.handleMessage(topic, message, true, true).catch((e) => this.log.error(`handleMessage ${topic}: ${e}`));
        },
        value: (device, room, value) => adapter.onPanelValue(device, room, value),
        prepareRoom: (mac, name) => this.prepareRoom(mac, name),
        setPanelState: (mac, key, value) => this.writePanelState(mac, key, value),
        saveEpoch: (epoch) => {
          this.write(`${FOLDER}.epoch`, epoch, import_definition.panelStateObjects.epoch);
        }
      },
      {
        scanner: config.panelsScanner === true,
        selected: new Set(((_c = config.selectedDevices) != null ? _c : []).map((d) => d.id)),
        refRssi: Number.isFinite(refRssi) && refRssi < 0 ? refRssi : import_panel_manager.defaultPanelOptions.refRssi,
        // the profile counts for nodes and panels, without one the panels have their own settings
        rssiWindowMs: positive((_d = tuning == null ? void 0 : tuning.windowMs) != null ? _d : config.panelsRssiWindowMs, import_panel_manager.defaultPanelOptions.rssiWindowMs),
        skipMs: tuning ? Math.max(tuning.skipMs, 1e3) : positive(config.panelsSkipMs, import_panel_manager.defaultPanelOptions.skipMs),
        skipDistance: positive((_e = tuning == null ? void 0 : tuning.distance) != null ? _e : config.panelsSkipDistance, import_panel_manager.defaultPanelOptions.skipDistance),
        reportMs: (0, import_panel_manager.panelReportMs)(tuning == null ? void 0 : tuning.skipMs),
        beaconS: (0, import_panel_manager.panelBeaconS)(config.panelsBeacon)
      },
      new import_ble_identify.DeviceDirectory(parseMacs(config.panelsKnownMacs), irks),
      Number.isFinite(lastEpoch) ? lastEpoch : 0,
      requested
    );
    const panelRooms = new Set([...this.rooms.values()].map((r) => r.toLowerCase()));
    for (const id of Object.keys(this.library.getStates("^rooms\\."))) {
      const room = (_f = id.split(".")[1]) == null ? void 0 : _f.toLowerCase();
      if (room && !panelRooms.has(room) && !adapter.learning.isStandalone(id.split(".")[1])) {
        this.nodes.add(room);
      }
    }
  }
  /** Create the states and connect. */
  async start() {
    var _a;
    const config = this.adapter.config;
    await this.library.writedp(CONNECTION_STATE, false, import_definition.panelStateObjects.connection);
    await this.library.writedp(FOLDER, void 0, import_definition.genericStateObjects.panels);
    const host = (config.panelsIp || "").trim();
    const port = Number(config.panelsPort);
    const own = config.panelsEnabled === true;
    const ownValid = !!host && Number.isInteger(port) && port >= 1 && port <= 65535;
    if (own && !ownValid) {
      this.log.error("The connection to the NSPanels is enabled, but address or port are missing or invalid");
    }
    const first = {
      host: config.MQTTUseServer ? "127.0.0.1" : config.MQTTServerIp || "",
      port: Number(config.MQTTServerPort)
    };
    const useShared = config.panelsOwnFirmware === true && !(own && ownValid && sameBroker({ host, port }, first));
    if (!useShared && !(own && ownValid)) {
      return;
    }
    if (!((_a = config.selectedDevices) != null ? _a : []).length) {
      this.log.info("No device is selected: the panels report nothing. Use the device search in the settings");
    }
    if (config.panelsScanner !== true) {
      this.log.info("The BLE scanner of the panels is switched off: the adapter only listens");
    }
    this.timer = this.adapter.setInterval(() => this.tick(), 1e3);
    const client = this.adapter.mqttClient;
    if (useShared && client) {
      this.log.info("Scanners with their own firmware are expected on the MQTT connection of the adapter");
      const shared = new import_panel_mqtt.SharedPanelLink(
        client.client,
        this.eventsOf(() => shared)
      );
      this.shared = shared;
      client.other = (topic, payload, retained) => shared.receive(topic, payload, retained);
    }
    if (!own || !ownValid) {
      return;
    }
    const connection = new import_panel_mqtt.PanelConnection(
      {
        host,
        port,
        username: config.panelsUsername || "",
        password: config.panelsPassword || "",
        tls: config.panelsTls !== false,
        rejectUnauthorized: config.panelsVerifyTls !== false,
        // differs from the first connection: a broker allows every id only once
        clientId: `${this.adapter.namespace}_panels`
      },
      this.eventsOf(() => connection)
    );
    this.connection = connection;
  }
  get links() {
    return [this.connection, this.shared].filter((l) => l !== void 0);
  }
  /**
   * The way to a scanner, both ways if it was not heard yet.
   *
   * @param mac the scanner
   * @returns one or two links
   */
  linksOf(mac) {
    const link = this.route.get(mac);
    return link ? [link] : this.links;
  }
  /**
   * What a connection reports, for the manager that knows only one.
   *
   * @param self the link these events belong to, it does not exist yet when this is called
   * @returns the callbacks
   */
  eventsOf(self) {
    const mine = (mac) => this.route.get(mac) === self();
    const other = () => this.links.some((l) => l !== self() && l.isConnected);
    return {
      log: this.log,
      onConnected: () => {
        this.write(CONNECTION_STATE, true, import_definition.panelStateObjects.connection);
        this.manager.onConnected(other() ? mine : void 0);
      },
      onDisconnected: () => {
        if (other()) {
          this.manager.onDisconnected(mine);
        } else {
          this.write(CONNECTION_STATE, false, import_definition.panelStateObjects.connection);
          this.manager.onDisconnected();
        }
      },
      onMessage: (topic, payload, retained) => {
        const [prefix, mac] = topic.split("/");
        if (prefix === "nlui-ble" && mac && this.route.get(mac) !== self() && this.route.size < 1e3) {
          this.route.set(mac, self());
        }
        this.current = self();
        try {
          this.manager.onMessage(topic, payload, retained);
        } catch (e) {
          this.log.error(`Message on ${topic}: ${String(e)}`);
        } finally {
          this.current = void 0;
        }
      }
    };
  }
  tick() {
    var _a, _b;
    const now = Date.now();
    if ((_a = this.adapter.mqttClient) == null ? void 0 : _a.client.connected) {
      (_b = this.firstConnection) != null ? _b : this.firstConnection = now;
    }
    if (this.firstConnection !== void 0 && now - this.firstConnection >= WARM_UP_MS || now - this.startedAt >= WARM_UP_MAX_MS) {
      this.manager.start();
    }
    this.manager.tick();
  }
  write(id, value, definition) {
    this.library.writedp(id, value, this.library.cloneGenericObject(definition)).catch((e) => this.log.warn(`Writing ${id} failed: ${e}`));
  }
  writePanelState(mac, key, value) {
    if (!this.library.readdb(`${FOLDER}.${mac}`)) {
      this.library.writedp(
        `${FOLDER}.${mac}`,
        void 0,
        this.library.cloneGenericObject(import_definition.panelStateObjects._channel)
      ).catch((e) => this.log.warn(`Writing ${FOLDER}.${mac} failed: ${e}`));
    }
    this.write(`${FOLDER}.${mac}.${key}`, value, import_definition.panelStateObjects[key]);
  }
  // ---------------------------------------------------------------- rooms
  async prepareRoom(mac, suggestedName) {
    var _a, _b, _c, _d;
    const configured = (_c = (_b = ((_a = this.adapter.config.panels) != null ? _a : []).find((p) => parseMacs(p.mac).has(mac))) == null ? void 0 : _b.name) == null ? void 0 : _c.trim();
    const before = this.rooms.get(mac);
    const room = configured ? roomId(configured) : before || roomId(suggestedName) || mac;
    const name = configured || suggestedName || room;
    if (!room) {
      this.log.warn(`Panel ${mac}: "${configured}" is no usable room name, the panel is not used`);
      return void 0;
    }
    if (this.nodes.has(room.toLowerCase())) {
      this.log.warn(
        `Panel ${mac} is not used: the room "${room}" belongs to an ESPresense node. Enter another room name in the settings, or delete the objects below rooms.${room} and restart the adapter if this node no longer exists`
      );
      return void 0;
    }
    const found = new Set(this.manager.found.map((p) => p.mac));
    const owner = [...this.rooms.entries()].find(
      ([other, r]) => other !== mac && found.has(other) && r.toLowerCase() === room.toLowerCase() && this.isCurrentRoom(other, r)
    );
    if (owner) {
      this.log.warn(
        `Panel ${mac} is not used: panel ${owner[0]} already has the room "${room}". Enter a room name for each panel in the settings`
      );
      return void 0;
    }
    this.rooms.set(mac, room);
    await this.adapter.receiverAppeared(room);
    this.adapter.setRoomName(room, name);
    await this.library.writedp(`rooms.${room}`, void 0, {
      ...this.library.cloneGenericObject(import_definition.statesObjects.rooms._channel),
      common: { name }
    });
    if (before && before !== room) {
      await this.moveRoom(before, room);
      this.adapter.roomEnums.rename(before, room);
    }
    this.adapter.roomEnums.register(room);
    const settings = { ...import_panel_manager.defaultPanelSettings };
    for (const { state, key } of ROOM_SETTINGS) {
      const value = (_d = await this.adapter.getStateAsync(`rooms.${room}.${state}`)) == null ? void 0 : _d.val;
      if (typeof value === "number" && (key !== "absorption" || value > 0)) {
        settings[key] = value;
      }
      await this.library.writedp(
        `rooms.${room}.${state}`,
        settings[key],
        this.library.cloneGenericObject(import_definition.statesObjects.rooms[state])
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
  isCurrentRoom(mac, room) {
    var _a, _b, _c;
    const configured = (_c = (_b = ((_a = this.adapter.config.panels) != null ? _a : []).find((p) => parseMacs(p.mac).has(mac))) == null ? void 0 : _b.name) == null ? void 0 : _c.trim();
    return !configured || roomId(configured) === room;
  }
  async moveRoom(from, to) {
    var _a;
    this.log.info(`Panel room ${from} is now called ${to}`);
    for (const key of ["positionsArray", "max_distance_ioBroker", ...ROOM_SETTINGS.map((s) => s.state)]) {
      const value = (_a = await this.adapter.getStateAsync(`rooms.${from}.${key}`)) == null ? void 0 : _a.val;
      if (value !== void 0 && value !== null) {
        await this.library.writedp(
          `rooms.${to}.${key}`,
          value,
          this.library.cloneGenericObject(import_definition.statesObjects.rooms[key])
        );
      }
    }
    this.adapter.roomDB[to] = this.adapter.roomDB[from];
    delete this.adapter.roomDB[from];
    this.adapter.house.renameReceiver(from, to);
    this.adapter.learning.renameReceiver(from, to);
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
  boost(on) {
    return this.manager.setBoost(on);
  }
  isPanelRoom(room) {
    return this.manager.isPanelRoom(room);
  }
  /**
   * Room of the panel that sends a beacon.
   *
   * @param id device id of the beacon
   * @returns undefined if it is no beacon of a panel in use
   */
  beaconRoom(id) {
    return this.manager.beaconRoom(id);
  }
  isScanning(room) {
    return this.manager.isScanning(room);
  }
  /** Rooms of all panels in use. */
  get panelRooms() {
    return this.manager.rooms;
  }
  rxOffset(room) {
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
  holdBonus(room, ts, validMs) {
    return this.manager.holdBonus(room, ts, validMs);
  }
  /**
   * The node was removed, a panel may take its room name.
   *
   * @param room cleaned room id
   */
  forgetNode(room) {
    this.nodes.delete(room.toLowerCase());
  }
  /**
   * Message of the first connection: device settings and the names of real nodes.
   *
   * @param topic the topic
   * @param message the parsed payload
   */
  onNodeMessage(topic, message) {
    const [, kind, key, sub, last] = topic.split("/");
    if (kind === "settings" && key && sub === "config" && last === void 0) {
      if (this.manager.directory.set(key, message)) {
        this.manager.devicesChanged();
      }
      return;
    }
    const node = kind === "rooms" && last !== "set" ? key : kind === "devices" ? sub : void 0;
    if (!node || node === "*" || message === "") {
      return;
    }
    const room = this.library.cleandp(node, false, true);
    if (this.nodes.has(room.toLowerCase())) {
      return;
    }
    this.nodes.add(room.toLowerCase());
    if (this.manager.releaseRoom(room)) {
      this.log.warn(
        `The ESPresense node "${room}" has the same name as a panel. The panel is no longer used, enter another room name in the settings`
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
  async onRoomState(id, value) {
    const [, room, ...rest] = id.split(".");
    if (!id.startsWith("rooms.") || !this.isPanelRoom(room)) {
      return false;
    }
    const state = rest.join(".");
    if (state === "roomEnum" || state === "positionsArray" || state === "max_distance_ioBroker") {
      return false;
    }
    const setting = ROOM_SETTINGS.find((s) => s.state === state);
    const number = Number(value);
    if (!setting) {
      this.log.warn(`${id} has no effect: ${room} is a panel, not an ESPresense node`);
    } else if (value === null || !Number.isFinite(number) || setting.key === "absorption" && number <= 0) {
      this.log.warn(`${id}: ${JSON.stringify(value)} is no valid value`);
    } else {
      this.manager.updateSettings(room, { [setting.key]: number });
      await this.library.writedp(id, number, void 0, true);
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
  onAdminCommand(command, message) {
    if (command === "panelSearchStart") {
      const seconds = Number(message == null ? void 0 : message.seconds);
      const error = this.manager.startSearch(
        Number.isFinite(seconds) ? Math.min(Math.max(Math.round(seconds), 10), SEARCH_MAX_S) : 300
      );
      if (error) {
        return { error: `panelError_${error}` };
      }
    } else if (command === "panelSearchStop") {
      this.manager.stopSearch();
    }
    return this.manager.searchResult;
  }
  /** Room table for the admin: the configured rows plus all panels found. */
  get roomTable() {
    var _a;
    const rows = ((_a = this.adapter.config.panels) != null ? _a : []).map((p) => ({ mac: p.mac, name: p.name }));
    for (const panel of this.manager.found) {
      if (!rows.some((r) => parseMacs(r.mac).has(panel.mac))) {
        rows.push({ mac: panel.mac, name: panel.name || panel.room });
      }
    }
    return rows;
  }
  destroy() {
    this.unload = true;
    if (this.timer) {
      this.adapter.clearInterval(this.timer);
    }
    this.manager.stopSearch();
    if (this.adapter.mqttClient && this.shared) {
      this.adapter.mqttClient.other = void 0;
    }
    this.links.forEach((link) => link.destroy());
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PanelBridge,
  migratePanelStates,
  parseIrks,
  parseMacs,
  roomId,
  sameBroker
});
//# sourceMappingURL=panel-bridge.js.map
