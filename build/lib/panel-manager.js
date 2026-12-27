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
var panel_manager_exports = {};
__export(panel_manager_exports, {
  PANEL_BEACON_UUID: () => PANEL_BEACON_UUID,
  PANEL_PREFIX: () => PANEL_PREFIX,
  PanelManager: () => PanelManager,
  buildRuleMessages: () => buildRuleMessages,
  defaultPanelOptions: () => defaultPanelOptions,
  defaultPanelSettings: () => defaultPanelSettings,
  panelBeaconKey: () => panelBeaconKey,
  panelBeaconS: () => panelBeaconS,
  panelReportMs: () => panelReportMs
});
module.exports = __toCommonJS(panel_manager_exports);
var import_ble_identify = require("./ble-identify");
var import_rssi_filter = require("./rssi-filter");
const PANEL_PREFIX = "nlui-ble";
const PANEL_BEACON_UUID = "6e6c7569-2d62-6c65-2d70-616e656c7631";
const PANEL_BEACON_ID = new RegExp(`^iBeacon:${PANEL_BEACON_UUID}-(\\d{1,5})-(\\d{1,5})$`);
const PROTOCOL_VERSION = 1;
const MAX_MESSAGE_BYTES = 1e3;
const PANEL_TIMEOUT_MS = 15e4;
const DEVICE_TIMEOUT_MS = 15e4;
const OUTAGE_HOLD_MS = 6e4;
const RETURN_HOLD_MS = 15e3;
const ADDRESS_TTL_MS = 60 * 6e4;
const MAX_ADDRESSES = 5e3;
const PUSH_RECENT_MS = 15 * 6e4;
const REPEAT_MS = 3e4;
const UNKNOWN_TTL_S = 3600;
const MIN_REPORT_MS = 1e3;
const RECEIVER_REPORT_MS = 2e4;
const CLOSE_ON_DBM = -40;
const CLOSE_OFF_DBM = -50;
const ADDRESS_SILENT_MS = 15e3;
const CFG_RETRY_MS = 1e4;
const CFG_RETRY_MAX_MS = 3e5;
const EPOCH_DELAY_MS = 3e3;
const EPOCH_DELAY_MAX_MS = 1e4;
const MAX_HITS = 300;
const MAX_PANELS = 100;
const MAX_WAITING = 50;
const HIT_FRESH_MS = 15e3;
const defaultPanelSettings = { absorption: 2.7, rxOffset: 0, maxDistance: 0 };
const defaultPanelOptions = {
  scanner: false,
  selected: /* @__PURE__ */ new Set(),
  refRssi: -65,
  rssiWindowMs: 15e3,
  skipMs: 5e3,
  skipDistance: 0.5,
  reportMs: 1e3,
  beaconS: 30
};
function panelReportMs(skipMs) {
  return skipMs === void 0 ? defaultPanelOptions.reportMs : Math.min(Math.max(skipMs, 500), 1e4);
}
function panelBeaconS(value) {
  const seconds = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(seconds)) {
    return defaultPanelOptions.beaconS;
  }
  return seconds === 0 ? 0 : Math.min(Math.max(Math.round(seconds), 2), 3600);
}
function panelBeaconKey(id) {
  const match = PANEL_BEACON_ID.exec(id);
  if (!match) {
    return void 0;
  }
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 65535 || minor > 65535 ? void 0 : major.toString(16).padStart(4, "0") + minor.toString(16).padStart(4, "0");
}
class Panel {
  constructor(mac) {
    this.mac = mac;
  }
  info;
  room;
  preparing = false;
  /** messages received while the room is prepared */
  waiting = [];
  /** sent something itself; a retained info also remains of a panel that was removed */
  live = false;
  rejected = false;
  settings = defaultPanelSettings;
  online = false;
  lastMessage = 0;
  infoRequested = 0;
  up;
  /** the scanner is running, as far as the panel reported it */
  scanning;
  /** readings before `since` stay valid until `until` */
  hold;
  confirmed = false;
  cfgAt = 0;
  cfgTries = 0;
  conflictWarned = false;
  /** remaining repetitions of `on: 0` */
  offRetries = 0;
  addresses = /* @__PURE__ */ new Map();
  series = /* @__PURE__ */ new Map();
}
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
const text = (v) => typeof v === "string" ? v.slice(0, 200) : "";
const round2 = (v) => Math.round(v * 100) / 100;
function buildRuleMessages(epoch, rules) {
  const result = [];
  const head = `{"e":${epoch},"r":[`;
  let body = "";
  for (const rule of rules) {
    const entry = JSON.stringify(rule);
    if (body && head.length + body.length + entry.length + 3 > MAX_MESSAGE_BYTES) {
      result.push(`${head}${body}]}`);
      body = "";
    }
    body += (body ? "," : "") + entry;
  }
  if (body) {
    result.push(`${head}${body}]}`);
  }
  return result;
}
class PanelManager {
  /**
   * @param host connection to ioBroker and MQTT
   * @param options settings of all panels
   * @param directory known devices
   * @param lastEpoch last epoch used before the start
   * @param requested panels on which this adapter switched the scanner on and not off yet
   * @param now clock
   */
  constructor(host, options, directory, lastEpoch = 0, requested = /* @__PURE__ */ new Set(), now = Date.now) {
    this.host = host;
    this.options = options;
    this.directory = directory;
    this.requested = requested;
    this.now = now;
    this.epoch = Number.isInteger(lastEpoch) && lastEpoch > 0 ? lastEpoch : 0;
  }
  panels = /* @__PURE__ */ new Map();
  addresses = /* @__PURE__ */ new Map();
  lastActivity = /* @__PURE__ */ new Map();
  started = false;
  connected = false;
  boosted = false;
  epoch;
  epochDue;
  search;
  hits = /* @__PURE__ */ new Map();
  unknownHits = /* @__PURE__ */ new Set();
  warned = /* @__PURE__ */ new Set();
  lastPrune = 0;
  // ---------------------------------------------------------------- connection
  /** Device settings and node names are known now: take over the panels and start sending. */
  start() {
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
  onConnected(only) {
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
  onDisconnected(only) {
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
  onMessage(topic, payload, retained = false) {
    const parts = topic.split("/");
    if (parts[0] !== PANEL_PREFIX) {
      this.onLwt(topic, payload, retained);
      return;
    }
    const [, mac, kind] = parts;
    if (parts.length !== 3 || !/^[0-9a-f]{12}$/.test(mac) || !["info", "new", "rssi", "stat"].includes(kind)) {
      return;
    }
    let message;
    try {
      message = payload.length <= 4096 ? JSON.parse(payload) : void 0;
    } catch {
      message = void 0;
    }
    if (!isRecord(message)) {
      if (payload !== "") {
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
    if (kind === "info") {
      this.onInfo(panel, message, retained);
      return;
    }
    if (!panel.info) {
      this.requestInfo(panel);
      return;
    }
    if (retained) {
      return;
    }
    this.alive(panel);
    if (panel.room === void 0) {
      if (panel.preparing && panel.waiting.length < MAX_WAITING) {
        panel.waiting.push({ kind, message });
      }
      return;
    }
    this.process(panel, kind, message);
  }
  process(panel, kind, message) {
    if (kind === "stat") {
      this.onStat(panel, message);
    } else if (kind === "new") {
      this.onNew(panel, message);
    } else {
      this.onRssi(panel, message);
    }
  }
  // ---------------------------------------------------------------- panels
  onInfo(panel, message, retained) {
    var _a;
    if (message.v !== PROTOCOL_VERSION) {
      this.warnOnce(
        `version ${panel.mac}`,
        `Panel ${panel.mac} uses protocol version ${(_a = JSON.stringify(message.v)) != null ? _a : "?"}, supported is ${PROTOCOL_VERSION}. The panel is ignored, please update the adapter.`
      );
      panel.info = void 0;
      this.drop(panel);
      return;
    }
    const info = {
      name: text(message.name).trim(),
      ip: text(message.ip),
      lwt: text(message.lwt),
      fw: text(message.fw),
      boot: num(message.boot),
      slots: num(message.slots),
      adv: message.adv === 1,
      model: text(message.model).trim().slice(0, 32),
      driver: message.drv !== void 0
    };
    const before = panel.info;
    panel.info = info;
    if ((before == null ? void 0 : before.boot) !== void 0 && info.boot !== void 0 && before.boot !== info.boot) {
      this.rebooted(panel);
    }
    if (info.lwt && !/[+#]/.test(info.lwt) && !info.lwt.startsWith("$") && info.lwt !== (before == null ? void 0 : before.lwt)) {
      this.host.watchLwt(info.lwt);
    }
    this.host.log.debug(`Panel ${panel.mac}: ${JSON.stringify(info)}`);
    this.writeInfo(panel);
    if (!retained) {
      this.alive(panel);
    }
    if (!before || before.adv !== info.adv) {
      this.sendCfg(panel);
    }
  }
  writeInfo(panel) {
    if (panel.info && panel.room !== void 0) {
      this.host.setPanelState(panel.mac, "name", panel.info.name);
      this.host.setPanelState(panel.mac, "ip", panel.info.ip);
      this.host.setPanelState(panel.mac, "firmware", panel.info.fw);
    }
  }
  prepare(panel) {
    if (!this.started || !panel.live || !panel.info || panel.preparing || panel.rejected || panel.room !== void 0) {
      return;
    }
    panel.preparing = true;
    this.host.prepareRoom(panel.mac, panel.info.name).then((result) => {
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
      this.host.setPanelState(panel.mac, "room", panel.room);
      this.writeInfo(panel);
      if (this.connected) {
        this.setOnline(panel, true);
      }
      for (const { kind, message } of panel.waiting.splice(0)) {
        this.process(panel, kind, message);
      }
    }).catch((e) => {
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
  releaseRoom(room) {
    const panel = [...this.panels.values()].find((p) => {
      var _a;
      return ((_a = p.room) == null ? void 0 : _a.toLowerCase()) === room.toLowerCase();
    });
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
  reject(panel) {
    panel.rejected = true;
    if (this.options.scanner && this.connected && this.requested.delete(panel.mac)) {
      this.host.setPanelState(panel.mac, "scannerRequested", false);
      this.publishOff(panel.mac, true);
    }
  }
  drop(panel) {
    panel.room = void 0;
    panel.online = false;
    panel.series.clear();
    this.host.setPanelState(panel.mac, "online", false);
  }
  onLwt(topic, payload, retained) {
    var _a;
    for (const panel of this.panels.values()) {
      if (((_a = panel.info) == null ? void 0 : _a.lwt) !== topic) {
        continue;
      }
      if (payload === "Online") {
        if (!retained) {
          this.alive(panel);
        }
      } else if (payload === "Offline") {
        this.setOnline(panel, false);
      }
    }
  }
  alive(panel) {
    panel.lastMessage = this.now();
    panel.live = true;
    this.prepare(panel);
    this.setOnline(panel, true);
  }
  setOnline(panel, online) {
    if (panel.online === online || panel.room === void 0) {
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
    this.host.log.info(`Panel ${panel.room} is ${online ? "online" : "offline"}`);
    this.host.emit(`espresense/rooms/${panel.room}/status`, online ? "online" : "offline");
    this.host.setPanelState(panel.mac, "online", online);
  }
  startHold(panel) {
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
  holdBonus(room, ts, validMs) {
    var _a;
    const hold = (_a = [...this.panels.values()].find((p) => p.room === room)) == null ? void 0 : _a.hold;
    if (!hold || ts > hold.until || hold.since - ts > validMs) {
      return 0;
    }
    return Math.max(0, hold.until - ts - validMs);
  }
  rebooted(panel) {
    var _a;
    this.host.log.info(`Panel ${(_a = panel.room) != null ? _a : panel.mac} was restarted`);
    panel.up = void 0;
    panel.confirmed = false;
    panel.cfgTries = 0;
    panel.cfgAt = this.now();
    panel.addresses.clear();
    if (panel.room !== void 0) {
      this.startHold(panel);
    }
  }
  requestInfo(panel) {
    const now = this.now();
    if (now - panel.infoRequested >= REPEAT_MS) {
      panel.infoRequested = now;
      this.host.requestInfo(panel.mac);
    }
  }
  onStat(panel, message) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i;
    const up = num(message.up);
    if (up !== void 0) {
      if (panel.up !== void 0 && up < panel.up) {
        this.rebooted(panel);
        if (panel.info) {
          panel.info.boot = void 0;
        }
        panel.infoRequested = 0;
        this.requestInfo(panel);
      }
      panel.up = up;
    }
    const on = message.on === 1;
    panel.scanning = on;
    this.host.setPanelState(panel.mac, "scanning", on);
    this.host.setPanelState(panel.mac, "lost", (_a = num(message.lost)) != null ? _a : 0);
    this.host.emit(`espresense/rooms/${panel.room}/telemetry`, {
      ip: (_c = (_b = panel.info) == null ? void 0 : _b.ip) != null ? _c : "",
      uptime: up != null ? up : 0,
      firm: ((_d = panel.info) == null ? void 0 : _d.model) || (((_e = panel.info) == null ? void 0 : _e.driver) ? "nspanel" : "scanner"),
      adverts: (_f = num(message.adv)) != null ? _f : 0,
      seen: (_g = num(message.used)) != null ? _g : 0,
      reported: (_h = num(message.rep)) != null ? _h : 0,
      freeHeap: (_i = num(message.heap)) != null ? _i : 0
    });
    const epoch = num(message.e);
    if (epoch !== void 0 && on) {
      this.checkEpoch(panel, epoch);
    }
    if (this.options.scanner) {
      if (!on && !panel.confirmed) {
        this.retryCfg(panel);
      }
    } else if (on && panel.offRetries > 0 && this.now() - panel.cfgAt > 1e3) {
      panel.offRetries--;
      this.publishOff(panel.mac, false);
    }
  }
  // ---------------------------------------------------------------- cfg and epoch
  nextEpoch() {
    this.epoch = Math.max(Math.floor(this.now() / 1e3), this.epoch + 1);
    this.epochDue = void 0;
    this.host.saveEpoch(this.epoch);
    for (const panel of this.panels.values()) {
      panel.confirmed = false;
      panel.cfgTries = 0;
      for (const entry of panel.addresses.values()) {
        entry.sent = void 0;
      }
    }
  }
  /** Device settings changed: ask again for all decisions, several changes at once. */
  devicesChanged() {
    var _a, _b;
    const now = this.now();
    const first = (_b = (_a = this.epochDue) == null ? void 0 : _a.first) != null ? _b : now;
    this.epochDue = { first, due: Math.min(now + EPOCH_DELAY_MS, first + EPOCH_DELAY_MAX_MS) };
  }
  /**
   * All panels report as often as they accept, e.g. while a walk is recorded. The stored cfg of the broker keeps the
   * configured values, so a panel or adapter that restarts is back to normal.
   *
   * @param on false: as configured
   * @returns a panel was told
   */
  setBoost(on) {
    if (on === this.boosted) {
      return false;
    }
    this.boosted = on;
    let told = false;
    for (const panel of this.panels.values()) {
      panel.cfgTries = 0;
      told = this.sendCfg(panel) || told;
    }
    return told;
  }
  /** How often the panels shall report now (ms). */
  get reportMs() {
    return this.boosted ? panelReportMs(0) : this.options.reportMs;
  }
  sendCfg(panel, retain = true) {
    if (!this.options.scanner || !this.started || !this.connected || !panel.info || panel.rejected) {
      return false;
    }
    if (!this.requested.has(panel.mac)) {
      this.requested.add(panel.mac);
      this.host.setPanelState(panel.mac, "scannerRequested", true);
    }
    panel.cfgAt = this.now();
    if (!panel.confirmed) {
      this.host.setPanelState(panel.mac, "configConfirmed", false);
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
        quiet: this.boosted ? this.reportMs : Math.max(3e3, this.reportMs),
        minrssi: -95,
        hits: 2,
        forget: 150,
        ...panel.info.adv ? { adv: this.options.beaconS } : {}
      }),
      retain && !this.boosted
    );
    return true;
  }
  /**
   * cfg did not arrive: a retained message can get lost in the broker of the NSPanel adapter.
   *
   * @param panel the panel
   */
  retryCfg(panel) {
    var _a;
    const wait = Math.min(CFG_RETRY_MS * 2 ** panel.cfgTries, CFG_RETRY_MAX_MS);
    if (this.now() - panel.cfgAt < wait) {
      return;
    }
    panel.cfgTries++;
    this.host.log.debug(
      `Panel ${(_a = panel.room) != null ? _a : panel.mac}: cfg not confirmed, sending it again (${panel.cfgTries})`
    );
    this.sendCfg(panel, false);
    if (panel.cfgTries >= 5 && !panel.conflictWarned) {
      panel.conflictWarned = true;
      this.host.log.warn(
        `Panel ${panel.room} does not accept the configuration of this adapter. Does another program control the BLE scanner of this panel?`
      );
    }
  }
  /** Scanner switched off: tell every panel once on which this adapter had switched it on. */
  sendOff() {
    if (this.options.scanner || !this.started || !this.connected || !this.requested.size) {
      return;
    }
    this.epoch = Math.max(Math.floor(this.now() / 1e3), this.epoch + 1);
    this.host.saveEpoch(this.epoch);
    for (const mac of this.requested) {
      let panel = this.panels.get(mac);
      if (!panel) {
        panel = new Panel(mac);
        this.panels.set(mac, panel);
      }
      panel.offRetries = 3;
      this.publishOff(mac, true);
      this.host.setPanelState(mac, "scannerRequested", false);
    }
    this.requested.clear();
  }
  publishOff(mac, retain) {
    var _a;
    const panel = this.panels.get(mac);
    if (panel) {
      panel.cfgAt = this.now();
    }
    this.host.log.info(`Panel ${(_a = panel == null ? void 0 : panel.room) != null ? _a : mac}: scanner switched off`);
    this.host.publish(
      `${PANEL_PREFIX}/${mac}/cfg`,
      JSON.stringify({ v: PROTOCOL_VERSION, e: this.epoch, on: 0 }),
      retain
    );
  }
  /**
   * Compare the epoch of a message with the current one.
   *
   * @param panel the panel
   * @param epoch value of the message
   * @returns true if decisions for this message may be sent
   */
  checkEpoch(panel, epoch) {
    if (!this.options.scanner) {
      return false;
    }
    if (epoch === this.epoch) {
      if (!panel.confirmed) {
        panel.confirmed = true;
        panel.cfgTries = 0;
        panel.conflictWarned = false;
        this.host.setPanelState(panel.mac, "configConfirmed", true);
      }
      return true;
    }
    panel.confirmed = false;
    this.retryCfg(panel);
    return false;
  }
  // ---------------------------------------------------------------- addresses and decisions
  searching() {
    return !!this.search && this.now() < this.search.until;
  }
  identity(address) {
    const identity = address.identify(this.directory, this.options.refRssi);
    const beacon = identity && address.candidateId((id) => panelBeaconKey(id) !== void 0);
    return beacon ? { ...identity, id: beacon, source: beacon, name: void 0, ambiguous: false, secret: false } : identity;
  }
  /**
   * Room of the panel that sends a beacon.
   *
   * @param id device id of the beacon
   * @returns undefined if it is no beacon of a panel in use
   */
  beaconRoom(id) {
    var _a;
    const key = panelBeaconKey(id);
    return key === void 0 ? void 0 : (_a = [...this.panels.values()].find((p) => !p.rejected && p.room !== void 0 && p.mac.endsWith(key))) == null ? void 0 : _a.room;
  }
  /**
   * Receivers hear each other: a node (it names its own beacon `node:<name>` in its settings) or the beacon of a panel.
   *
   * @param id device id
   * @returns undefined for an ordinary device, else whether the sender is a receiver in use
   */
  receiver(id) {
    if (id.startsWith("node:")) {
      return true;
    }
    return panelBeaconKey(id) === void 0 ? void 0 : this.beaconRoom(id) !== void 0;
  }
  wanted(address) {
    const identity = this.identity(address);
    if (!identity) {
      return 0;
    }
    const receiver = this.receiver(identity.id);
    if (receiver !== void 0) {
      return receiver ? 1 : 0;
    }
    return this.options.selected.has(identity.id) && !identity.secret || this.searching() ? 1 : 0;
  }
  rule(panel, address, entry) {
    const wanted = this.wanted(address);
    entry.sent = wanted;
    entry.sentAt = this.now();
    const identity = this.identity(address);
    let ttl = 0;
    if (!identity) {
      ttl = UNKNOWN_TTL_S;
    } else if (wanted && !this.options.selected.has(identity.id) && this.receiver(identity.id) === void 0 && this.search) {
      ttl = Math.max(1, Math.ceil((this.search.until - this.now()) / 1e3));
    }
    this.host.log.debug(
      `Panel ${panel.room}: ${address.key} (${identity ? (0, import_ble_identify.maskIrk)(identity.id) : "not recognised"}) -> ${wanted ? "report" : "ignore"}${ttl ? ` for ${ttl} s` : ""}`
    );
    return [address.key, wanted, ttl];
  }
  sendRules(panel, rules) {
    if (!this.options.scanner || !this.connected) {
      return;
    }
    for (const payload of buildRuleMessages(this.epoch, rules)) {
      this.host.publish(`${PANEL_PREFIX}/${panel.mac}/rule`, payload, false);
    }
  }
  touch(panel, key) {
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
  onNew(panel, message) {
    var _a;
    const epoch = num(message.e);
    if (epoch === void 0 || !Array.isArray(message.d)) {
      return;
    }
    const mayAnswer = this.checkEpoch(panel, epoch);
    const rules = [];
    for (const item of message.d) {
      if (!Array.isArray(item)) {
        continue;
      }
      const [key, rssi, payload] = item;
      if (typeof key !== "string" || !/^[0-9a-f]{12}[0-3]$/.test(key) || typeof payload !== "string") {
        continue;
      }
      let address = this.addresses.get(key);
      const before = address && ((_a = this.identity(address)) == null ? void 0 : _a.id);
      if (!address) {
        address = new import_ble_identify.BleAddress(key, this.now());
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
          `Address ${key} (${address.kind}): id ${(0, import_ble_identify.maskIrk)(identity.id)} from ${(0, import_ble_identify.maskIrk)(identity.source)}, rssi@1m ${identity.rssi1m} (${identity.rssi1mSource})${before ? `, was ${(0, import_ble_identify.maskIrk)(before)}` : ""}`
        );
      }
      const value = num(rssi);
      if (value !== void 0 && value < 20 && value >= -127) {
        this.noteHit(panel, address, value, this.now());
      }
      if (mayAnswer) {
        rules.push(this.rule(panel, address, entry));
      }
    }
    this.sendRules(panel, rules);
    this.sync();
  }
  onRssi(panel, message) {
    var _a, _b, _c, _d;
    const epoch = num(message.e);
    if (epoch === void 0 || !Array.isArray(message.d)) {
      return;
    }
    const mayAnswer = this.checkEpoch(panel, epoch);
    const now = this.now();
    const reportMs = (_a = num(message.iv)) != null ? _a : 1e3;
    if (mayAnswer && message.iv !== void 0 && reportMs !== this.reportMs && now - panel.cfgAt >= CFG_RETRY_MS) {
      this.sendCfg(panel);
    }
    const rules = [];
    for (const item of message.d) {
      if (!Array.isArray(item)) {
        continue;
      }
      const [key, rawN, rawMedian, rawAge] = item;
      const n = num(rawN);
      const median = num(rawMedian);
      const age = num(rawAge);
      if (typeof key !== "string" || !/^[0-9a-f]{12}[0-3]$/.test(key) || n === void 0 || n < 1 || median === void 0 || median < -127 || median >= 20 || age === void 0 || age < 0 || age > DEVICE_TIMEOUT_MS) {
        continue;
      }
      const entry = this.touch(panel, key);
      const address = this.addresses.get(key);
      if (!address) {
        if (mayAnswer && now - ((_b = entry.asked) != null ? _b : -Infinity) >= REPEAT_MS) {
          entry.asked = now;
          rules.push([key, 2, 0]);
        }
        continue;
      }
      const identity = this.identity(address);
      this.noteHit(panel, address, median, now - age);
      const report = identity && ((_c = this.receiver(identity.id)) != null ? _c : !identity.secret && this.options.selected.has(identity.id));
      if (identity && report) {
        this.feed(panel, address, identity, { t: now - age, rssi: median, n: Math.min(n, 1e3) }, reportMs);
      } else if (mayAnswer && !this.wanted(address) && now - ((_d = entry.sentAt) != null ? _d : -Infinity) >= REPEAT_MS) {
        rules.push(this.rule(panel, address, entry));
      }
    }
    this.sendRules(panel, rules);
  }
  /** Send changed decisions without being asked. */
  sync() {
    var _a, _b;
    if (!this.options.scanner || !this.connected) {
      return;
    }
    const now = this.now();
    for (const panel of this.panels.values()) {
      if (!panel.online || !panel.confirmed || panel.room === void 0) {
        continue;
      }
      const rules = [];
      for (const [key, entry] of panel.addresses) {
        const address = this.addresses.get(key);
        if (!address) {
          continue;
        }
        const wanted = this.wanted(address);
        const recent = now - entry.last < PUSH_RECENT_MS || this.receiver((_b = (_a = this.identity(address)) == null ? void 0 : _a.id) != null ? _b : "") !== void 0;
        if (wanted ? entry.sent !== 1 && recent : entry.sent === 1) {
          rules.push(this.rule(panel, address, entry));
        }
      }
      this.sendRules(panel, rules);
    }
  }
  // ---------------------------------------------------------------- distance
  feed(panel, address, identity, sample, reportMs) {
    var _a;
    const now = this.now();
    let series = panel.series.get(identity.id);
    if (!series) {
      series = {
        filter: new import_rssi_filter.RssiFilter(this.options.rssiWindowMs),
        address,
        addressSeen: now,
        lastPacket: sample.t,
        pending: false,
        lastEmit: -Infinity,
        lastDistance: NaN,
        close: false,
        reportMs,
        n: 0
      };
      panel.series.set(identity.id, series);
    }
    if (series.address !== address) {
      if (address.firstSeen < series.address.firstSeen && now - series.addressSeen < ADDRESS_SILENT_MS) {
        return;
      }
      this.host.log.debug(
        `Panel ${panel.room}: ${identity.id} now uses address ${address.key} instead of ${series.address.key}`
      );
      series.address = address;
    }
    series.addressSeen = now;
    series.lastPacket = Math.max(series.lastPacket, sample.t);
    series.reportMs = reportMs;
    series.n += sample.n;
    series.pending = true;
    series.filter.add(sample);
    this.host.value(identity.id, (_a = panel.room) != null ? _a : "", {
      raw: sample.rssi,
      rssi: sample.rssi + panel.settings.rxOffset,
      n: sample.n,
      t: sample.t,
      rssi1m: identity.rssi1m
    });
    this.report(panel, identity.id, series);
  }
  report(panel, id, series) {
    const now = this.now();
    const identity = this.identity(series.address);
    if (!series.pending || !identity || identity.id !== id || now - series.lastEmit < MIN_REPORT_MS) {
      return;
    }
    const { absorption, rxOffset, maxDistance } = panel.settings;
    const toDistance = (rssi2) => (0, import_rssi_filter.rssiToDistance)(identity.rssi1m, rssi2 + rxOffset, absorption);
    const raw = series.filter.value;
    const distance = toDistance(raw);
    const fixed = this.receiver(id) !== void 0;
    if (fixed ? now - series.lastEmit < RECEIVER_REPORT_MS : now - series.lastEmit < this.options.skipMs && Math.abs(distance - series.lastDistance) < this.options.skipDistance) {
      return;
    }
    const rssi = raw + rxOffset;
    series.close = series.close ? rssi >= CLOSE_OFF_DBM : rssi > CLOSE_ON_DBM;
    const outOfRange = !fixed && maxDistance > 0 && distance > maxDistance;
    this.host.log.debug(
      `Panel ${panel.room}: ${id} ${distance.toFixed(2)} m${outOfRange ? ` > max_distance ${maxDistance}, not reported` : ""} (address ${series.address.key}, ${series.n} packets, median ${series.filter.median} smoothed ${raw.toFixed(1)} offset ${rxOffset} dB, rssi@1m ${identity.rssi1m} from ${identity.rssi1mSource}, absorption ${absorption})`
    );
    series.pending = false;
    series.n = 0;
    series.lastEmit = now;
    series.lastDistance = distance;
    if (outOfRange) {
      return;
    }
    const message = {
      mac: series.address.mac,
      id,
      ...identity.name ? { name: identity.name } : {},
      "rssi@1m": identity.rssi1m,
      rssi: round2(rssi),
      rawRssi: round2(raw),
      rssiVar: round2(series.filter.variance),
      distance: round2(distance),
      var: round2(series.filter.distanceVariance(toDistance)),
      int: Math.round(series.filter.interval(series.reportMs))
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
  updateSettings(room, change) {
    const panel = [...this.panels.values()].find((p) => p.room === room);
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
  rxOffset(room) {
    var _a;
    return (_a = [...this.panels.values()].find((p) => p.room === room)) == null ? void 0 : _a.settings.rxOffset;
  }
  /**
   * Would this panel hear a device?
   *
   * @param room cleaned room id
   * @returns false if its scanner is switched off
   */
  isScanning(room) {
    var _a;
    return ((_a = [...this.panels.values()].find((p) => p.room === room)) == null ? void 0 : _a.scanning) !== false;
  }
  /** Rooms of all panels in use. */
  get rooms() {
    return [...this.panels.values()].map((p) => p.room).filter((r) => r !== void 0);
  }
  isPanelRoom(room) {
    return [...this.panels.values()].some((p) => p.room === room);
  }
  /** Panels that announced themselves, used or not. */
  get found() {
    return [...this.panels.values()].filter((p) => p.info && p.live).map((p) => {
      var _a, _b, _c;
      return { mac: p.mac, name: (_b = (_a = p.info) == null ? void 0 : _a.name) != null ? _b : "", room: (_c = p.room) != null ? _c : "" };
    });
  }
  // ---------------------------------------------------------------- search
  /**
   * Report all recognised devices for a limited time. The hits are kept in memory only.
   *
   * @param seconds duration
   * @returns the reason if it is not possible
   */
  startSearch(seconds) {
    if (!this.options.scanner) {
      return "scannerOff";
    }
    if (!this.connected || !this.started) {
      return "notConnected";
    }
    const panels = [...this.panels.values()].filter((p) => p.online && p.room !== void 0);
    if (!panels.length) {
      return "noPanels";
    }
    if (!this.searching()) {
      this.hits.clear();
      this.unknownHits.clear();
    }
    this.search = { until: this.now() + seconds * 1e3, ended: false };
    this.host.log.info(`Device search started for ${seconds} s on ${panels.length} panel(s)`);
    this.nextEpoch();
    for (const panel of this.panels.values()) {
      this.sendCfg(panel);
    }
    return void 0;
  }
  /** End the search now. The hits stay until the next search. */
  stopSearch() {
    if (this.search && !this.search.ended) {
      this.search = { until: Math.min(this.search.until, this.now()), ended: true };
      this.host.log.info(
        `Device search finished: ${this.hits.size} devices, ${this.unknownHits.size} addresses not recognised`
      );
      this.sync();
    }
  }
  noteHit(panel, address, rssi, t) {
    var _a;
    if (!this.searching()) {
      return;
    }
    const identity = this.identity(address);
    if (identity && this.receiver(identity.id) !== void 0) {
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
    const kind = source.includes(":") ? source.slice(0, source.indexOf(":")) : "mac";
    const id = identity.secret ? "" : identity.id;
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
        selectable: !identity.secret && !id.includes("/"),
        panels: /* @__PURE__ */ new Map(),
        lastSeen: t
      };
      this.hits.set(id, hit);
    }
    hit.name = (_a = identity.name) != null ? _a : hit.name;
    hit.kind = kind;
    hit.ambiguous = identity.ambiguous;
    hit.lastSeen = Math.max(hit.lastSeen, t);
    const before = hit.panels.get(panel.mac);
    hit.panels.set(panel.mac, {
      rssi: before && t - before.t < HIT_FRESH_MS ? (before.rssi + rssi) / 2 : rssi,
      t
    });
  }
  /** Current result of the search, strongest first, ambiguous ids at the end. */
  get searchResult() {
    const now = this.now();
    const hits = [...this.hits.values()].map((hit) => {
      var _a, _b, _c, _d;
      const readings = [...hit.panels.entries()].map(([mac, r]) => ({ mac, ...r }));
      const newest = Math.max(...readings.map((r) => r.t));
      const current = readings.filter((r) => newest - r.t < HIT_FRESH_MS).sort((a, b) => b.rssi - a.rssi)[0];
      return {
        id: hit.id,
        name: (_a = hit.name) != null ? _a : "",
        kind: hit.kind,
        ambiguous: hit.ambiguous,
        selectable: hit.selectable,
        selected: this.options.selected.has(hit.id),
        panel: ((_c = (_b = this.panels.get(current.mac)) == null ? void 0 : _b.info) == null ? void 0 : _c.name) || ((_d = this.panels.get(current.mac)) == null ? void 0 : _d.room) || current.mac,
        rssi: Math.round(current.rssi),
        age: Math.max(0, Math.round((now - hit.lastSeen) / 1e3)),
        fresh: now - hit.lastSeen < HIT_FRESH_MS
      };
    });
    hits.sort(
      (a, b) => Number(a.ambiguous) - Number(b.ambiguous) || Number(b.fresh) - Number(a.fresh) || b.rssi - a.rssi
    );
    return {
      active: this.searching(),
      remaining: this.searching() && this.search ? Math.ceil((this.search.until - now) / 1e3) : 0,
      hits: hits.map(({ fresh: _fresh, ...hit }) => hit),
      unknown: this.unknownHits.size,
      panels: [...this.panels.values()].filter((p) => p.online && p.room !== void 0).map((p) => {
        var _a;
        return ((_a = p.info) == null ? void 0 : _a.name) || p.room || p.mac;
      })
    };
  }
  // ---------------------------------------------------------------- clock
  /** Call once per second. */
  tick() {
    const now = this.now();
    if (this.search && !this.search.ended && now >= this.search.until) {
      this.stopSearch();
    }
    if (this.started && this.epochDue && now >= this.epochDue.due) {
      this.epochDue = void 0;
      if (this.options.scanner) {
        this.host.log.debug("Devices changed: new epoch");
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
        } else if (panel.room !== void 0) {
          this.report(panel, id, series);
        }
      }
    }
    this.sync();
    if (now - this.lastPrune >= 6e4) {
      this.lastPrune = now;
      this.prune(now);
    }
  }
  prune(now) {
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
  get sizes() {
    const panels = [...this.panels.values()];
    return {
      addresses: this.addresses.size,
      perPanel: Math.max(0, ...panels.map((p) => p.addresses.size)),
      series: panels.reduce((sum, p) => sum + p.series.size, 0),
      hits: this.hits.size
    };
  }
  warnOnce(key, message) {
    if (!this.warned.has(key)) {
      this.warned.add(key);
      this.host.log.warn(message);
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PANEL_BEACON_UUID,
  PANEL_PREFIX,
  PanelManager,
  buildRuleMessages,
  defaultPanelOptions,
  defaultPanelSettings,
  panelBeaconKey,
  panelBeaconS,
  panelReportMs
});
//# sourceMappingURL=panel-manager.js.map
