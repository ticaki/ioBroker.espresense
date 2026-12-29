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
var learning_exports = {};
__export(learning_exports, {
  Learning: () => Learning,
  RAW_MS: () => RAW_MS,
  RECORD_MS: () => RECORD_MS,
  parseLearnData: () => parseLearnData,
  summarize: () => summarize
});
module.exports = __toCommonJS(learning_exports);
var import_node_util = require("node:util");
var import_fingerprint = require("./fingerprint");
var import_extrapolate = require("./extrapolate");
var import_likely_area = require("./likely-area");
var import_wall_model = require("./wall-model");
var import_house_plan = require("./house-plan");
var import_route = require("./route");
var import_learned_room = require("./learned-room");
var import_room_assignment = require("./room-assignment");
var import_rssi_filter = require("./rssi-filter");
var import_walks = require("./walks");
var import_room_test = require("./room-test");
var import_test_record = require("./test-record");
var import_same_mark = require("./same-mark");
var import_walk_places = require("./walk-places");
var import_room_quality = require("./room-quality");
const RECORD_MS = 3e4;
const MAX_POINTS = 500;
const MAX_ROOMS = 100;
const MAX_TARGET = 20;
const MAX_SAMPLES = 5e3;
const WATCH_MS = 12e4;
const CALIBRATE_DELAY_MS = 1e4;
const CALIBRATE_MIN = 5;
const CALIBRATE_SHARE = 2 / 3;
const FEW_PACKETS_SD = 5;
const MOVED_DB = 8;
const GOOD_PACKETS = 4;
const NARROW = 1.15;
const RAW_MS = 1e4;
const percent = (share) => `${Math.round(share * 100)} %`;
const recognised = (result) => {
  const { learned, still, carried } = result;
  const parts = still && carried;
  return `${percent(learned)} of the time${parts ? ` (lying ${percent(still.learned)}, carried ${percent(carried.learned)})` : ""}`;
};
const OUTSIDE_MS = 1e4;
const CHECK_POINTS = 60;
const CHECK_CELL_SIZE = 0.75;
const WALL_REACH = 0.3;
const SMALL_AREA = 1.5;
function sameName(room, other) {
  const words = (v) => v.toLowerCase().replace(/ae/g, "\xE4").replace(/oe/g, "\xF6").replace(/ue/g, "\xFC").split(/[^\p{L}\p{N}]+/u).filter((w) => w && w !== "nspanel");
  return words(room).join(" ") === words(other).join(" ");
}
const enough = (points) => points.length >= import_fingerprint.MIN_POINTS && new Set(points.map((p) => p.room)).size >= import_fingerprint.MIN_ROOMS;
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v) => typeof v === "string" ? v.trim().slice(0, 100) : "";
const round1 = (v) => Math.round(v * 10) / 10;
const pointHeight = (v) => typeof v === "number" && v >= 0 && v <= 3 ? Math.round(v * 20) / 20 : void 0;
const heightIn = (v) => {
  const z = isRecord(v) ? pointHeight(v.z) : void 0;
  return z === void 0 ? {} : { z };
};
const SIZES = ["small", "medium", "large"];
const STEPS = ["prepare", "rooms", "record", "check", "enable"];
const emptyData = () => ({ version: 1, enabled: false, rooms: [], points: [] });
function parseLearnData(raw) {
  var _a, _b, _c, _d;
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.rooms) || !Array.isArray(raw.points)) {
    return void 0;
  }
  const data = emptyData();
  data.enabled = raw.enabled === true;
  if (raw.useWalks === true) {
    data.useWalks = true;
  }
  if (raw.weak === true) {
    data.weak = true;
  }
  if (typeof raw.auto === "boolean") {
    data.auto = raw.auto;
  }
  const offMap = (Array.isArray(raw.offMap) ? raw.offMap : []).map(text).filter((id) => !!id);
  if (offMap.length) {
    data.offMap = [...new Set(offMap)];
  }
  for (const d of Array.isArray(raw.devices) ? raw.devices : []) {
    const device = isRecord(d) ? text(d.device) : "";
    if (isRecord(d) && device && !((_a = data.devices) == null ? void 0 : _a.some((o) => o.device === device))) {
      const by = d.by === "test" ? "test" : "user";
      ((_b = data.devices) != null ? _b : data.devices = []).push({ device, on: d.on === true, by });
    }
  }
  for (const r of raw.rooms) {
    if (isRecord(r) && text(r.id) && !data.rooms.some((o) => o.id === r.id)) {
      data.rooms.push({
        id: text(r.id),
        name: text(r.name) || text(r.id),
        receiver: r.receiver === true,
        size: SIZES.includes(r.size) ? r.size : "medium",
        target: Math.min(Math.max(Math.round(Number(r.target)) || 0, 0), MAX_TARGET),
        ...text(r.planRoom) ? { planRoom: text(r.planRoom) } : {}
      });
    }
  }
  const point = (p) => {
    if (!isRecord(p) || !text(p.id) || !isRecord(p.signals) || !data.rooms.some((r) => r.id === p.room)) {
      return void 0;
    }
    const [x, y] = [(0, import_walks.coordinate)(p.x), (0, import_walks.coordinate)(p.y)];
    if (x === void 0 || y === void 0) {
      return void 0;
    }
    const signals = {};
    for (const [receiver, s] of Object.entries(p.signals)) {
      if (isRecord(s) && s.heard === false) {
        signals[receiver] = { heard: false };
      } else if (isRecord(s) && [s.rssi, s.sd, s.n].every((v) => typeof v === "number" && Number.isFinite(v))) {
        signals[receiver] = { heard: true, rssi: s.rssi, sd: s.sd, n: s.n };
      }
      if (signals[receiver] && isRecord(s) && typeof s.floor === "number" && Number.isFinite(s.floor)) {
        signals[receiver].floor = s.floor;
      }
    }
    return {
      id: text(p.id),
      room: p.room,
      x,
      y,
      ...floorIn(p),
      ...heightIn(p),
      signals,
      time: Number(p.time) || 0,
      device: text(p.device),
      quality: p.quality === "few" || p.quality === "moved" ? p.quality : "good"
    };
  };
  data.points = raw.points.map(point).filter((p) => p !== void 0);
  for (const r of Array.isArray(raw.routes) ? raw.routes : []) {
    const points = isRecord(r) ? (0, import_walks.routePoints)(r.points) : void 0;
    if (!isRecord(r) || !points || !data.rooms.some((o) => o.id === r.room) || ((_c = data.routes) == null ? void 0 : _c.some((o) => o.room === r.room))) {
      continue;
    }
    const start = r.anchor === void 0 ? routeStartIn(r.start) : void 0;
    if (start || data.points.some((p) => p.id === r.anchor)) {
      const from = start ? { start } : { anchor: r.anchor };
      ((_d = data.routes) != null ? _d : data.routes = []).push({ room: r.room, ...from, points });
    }
  }
  const pending = point(raw.pending);
  if (pending) {
    data.pending = { ...pending, ...replacesOf(raw.pending) };
  }
  if (isRecord(raw.session) && text(raw.session.device)) {
    data.session = {
      device: text(raw.session.device),
      step: STEPS.includes(raw.session.step) ? raw.session.step : "prepare",
      ...text(raw.session.room) ? { room: text(raw.session.room) } : {}
    };
  }
  if (isRecord(raw.recording) && data.rooms.some((r) => r.id === raw.recording.room)) {
    const [x, y] = [(0, import_walks.coordinate)(raw.recording.x), (0, import_walks.coordinate)(raw.recording.y)];
    if (x !== void 0 && y !== void 0) {
      data.recording = {
        room: raw.recording.room,
        x,
        y,
        ...floorIn(raw.recording),
        ...heightIn(raw.recording),
        device: text(raw.recording.device),
        ...replacesOf(raw.recording)
      };
    }
  }
  const { walking } = raw;
  const walked = isRecord(walking) ? walking.room : void 0;
  if (isRecord(walking) && text(walking.device) && (walked === import_room_assignment.NOT_HOME || data.rooms.some((r) => r.id === walked))) {
    data.walking = {
      room: walking.room,
      device: text(walking.device),
      start: Number(walking.start) || 0
    };
  }
  const tests = (Array.isArray(raw.tests) ? raw.tests : []).flatMap((t) => {
    const test = (0, import_room_test.parseRoomTest)(t);
    return test && data.rooms.some((r) => r.id === test.room) ? [test] : [];
  });
  if (tests.length) {
    data.tests = tests;
  }
  return data;
}
function floorIn(v) {
  return text(v.floor) ? { floor: text(v.floor) } : {};
}
function routeStartIn(v) {
  const [x, y] = isRecord(v) ? [(0, import_walks.coordinate)(v.x), (0, import_walks.coordinate)(v.y)] : [];
  return x === void 0 || y === void 0 ? void 0 : { x, y, ...floorIn(v) };
}
function replacesOf(v) {
  const id = isRecord(v) ? text(v.replaces) : "";
  return id ? { replaces: id } : {};
}
function summarize(samples, start, end, silent) {
  const signals = {};
  for (const receiver of silent) {
    signals[receiver] = { heard: false };
  }
  const parts = [];
  const mean = (list) => list.reduce((sum, s) => sum + s.rssi * s.n, 0) / list.reduce((sum, s) => sum + s.n, 0);
  let packets = [];
  for (const receiver of new Set(samples.map((s) => s.receiver))) {
    const own = samples.filter((s) => s.receiver === receiver);
    const n = own.reduce((sum, s) => sum + s.n, 0);
    const sd = Math.sqrt((0, import_rssi_filter.weightedVariance)(own.map((s) => ({ value: s.rssi, weight: s.n }))));
    signals[receiver] = {
      heard: true,
      rssi: round1(mean(own)),
      sd: round1(n < 3 ? Math.max(sd, FEW_PACKETS_SD) : sd),
      n
    };
    packets.push(n);
    const thirds = [0, 1, 2].map(
      (i) => own.filter((s) => Math.min(Math.floor((s.t - start) / (end - start) * 3), 2) === i)
    );
    if (thirds.every((list) => list.reduce((sum, s) => sum + s.n, 0) >= 2)) {
      parts.push(thirds.map(mean));
    }
  }
  packets = packets.sort((a, b) => b - a);
  const change = (a, b) => Math.sqrt(parts.reduce((sum, p) => sum + (p[a] - p[b]) ** 2, 0) / parts.length);
  const moved = parts.length >= 2 && Math.max(change(0, 1), change(1, 2), change(0, 2)) > MOVED_DB;
  const few = packets.length < 2 || packets[1] < GOOD_PACKETS || Object.keys(signals).length < import_fingerprint.MIN_RECEIVERS;
  return { signals, quality: few ? "few" : moved ? "moved" : "good" };
}
class Learning {
  constructor(host, tracker, options) {
    this.host = host;
    this.tracker = tracker;
    this.options = options;
  }
  data = emptyData();
  /** see chosen; undefined: something changed, it is made again when it is needed */
  built = {
    walkPoints: [],
    points: [],
    enough: false,
    model: new import_fingerprint.FingerprintModel([]),
    models: /* @__PURE__ */ new Map()
  };
  /** points and walks together, made when it is needed */
  everything;
  /** devices that sound like the walks outside, since when */
  outsideSince = /* @__PURE__ */ new Map();
  /** the same and the places of the walks outside, only for fitsNotHome; null: there are none */
  outside;
  /** the learned points alone are enough to compare rooms */
  pointsEnough = false;
  /** what does not change as long as the plan stays, with and without its walls */
  planCaches = { walls: (0, import_wall_model.planCache)(), open: (0, import_wall_model.planCache)() };
  /** receivers the model without points was made for */
  modelReceivers = 0;
  /** there is a floor without learned points: receivers that appear there change the model */
  openFloor = false;
  recording;
  walking;
  testing;
  /** why the last test has no result, for the admin */
  testFailed;
  /** raw values of the stored tests by id */
  records = /* @__PURE__ */ new Map();
  /** evaluating the stored tests again, see calibration */
  recalculation = "idle";
  stopped = false;
  storedWalks = [];
  /** walks whose windows are taken from their reports again */
  rereading = 0;
  /** see chooseWindows; that takes a moment with many walks, so it is only done again if one of them changed */
  chosenWindows = /* @__PURE__ */ new Map();
  /** factor of the uncertainty, see calibrate() */
  uncertaintyScale = 1;
  /** how well the rooms are found again, see calibrate(); empty until that ran */
  quality = /* @__PURE__ */ new Map();
  /** learned points that are found in another room without themselves -> that room */
  conflicts = /* @__PURE__ */ new Map();
  calibration = "idle";
  /** result of the last recording, for the admin: the point is already stored */
  last;
  /** the plan was corrected before the learned points were loaded, e.g. while the adapter was not running */
  waitingFollow;
  rooms = /* @__PURE__ */ new Map();
  watched;
  revision = 1;
  ready = false;
  /** rooms of the floor plan for the admin, valid for one revision */
  planRoomCache;
  /**
   * Take over the stored data.
   *
   * @param data the data, undefined if there is none
   */
  load(data) {
    var _a, _b;
    this.data = data != null ? data : emptyData();
    const { points, enabled, useWalks } = this.data;
    if (!points.length && !this.storedWalks.length && !enabled && !useWalks) {
      (_b = (_a = this.data).auto) != null ? _b : _a.auto = true;
    }
    this.pruneRecords();
    this.rebuild();
    this.ready = true;
    this.revision = Math.floor(this.host.now() / 1e3);
    if (this.data.recording) {
      this.host.log.info("The recording of a point was interrupted by a restart, please repeat it");
    }
    if (this.data.walking) {
      this.host.log.info(
        `The walk in ${this.data.walking.room} was interrupted by a restart and is lost, please repeat it`
      );
    }
    if (this.waitingFollow) {
      this.followPlan(this.waitingFollow);
      this.waitingFollow = void 0;
    }
    if (this.data.pending) {
      this.accept({});
    }
    this.houseChanged();
  }
  /**
   * Take over the stored walks, before load(): a plan that was corrected meanwhile moves their marks too.
   *
   * @param walks all readable ones
   */
  loadWalks(walks) {
    this.storedWalks = [...walks].sort((a, b) => a.start - b.start);
    this.revision++;
    if (walks.length) {
      this.host.log.info(`${walks.length} recorded walks`);
    }
  }
  get walks() {
    return this.storedWalks;
  }
  /**
   * Take over the raw values of the final tests, before load().
   *
   * @param records all readable ones
   */
  loadTests(records) {
    for (const record of records) {
      this.records.set(record.id, record);
    }
  }
  /** The adapter stops: a walk in progress is lost, the receivers go back to their rate. */
  shutdown() {
    this.stopWalking();
    this.stopped = true;
  }
  /** Learned rooms are used for the devices without a decision of their own. */
  get active() {
    return !!this.usedFor("");
  }
  /** Tell in the log what is used. Only once everything is loaded: the model has to be made for it. */
  logUse() {
    const { points } = this.data;
    if (points.length) {
      this.host.log.info(
        `${points.length} learned points in ${new Set(points.map((p) => p.room)).size} rooms, ${this.active ? "used for rooms and positions" : "not used"}`
      );
    }
  }
  useOf(device) {
    var _a;
    return (_a = this.data.devices) == null ? void 0 : _a.find((d) => d.device === device);
  }
  /**
   * What was learned and is used for a device.
   *
   * @param device cleaned device id
   * @returns undefined if it is switched off or not enough
   */
  learnedFor(device) {
    var _a;
    const use = this.useOf(device);
    if (!((_a = use == null ? void 0 : use.on) != null ? _a : this.data.enabled)) {
      return void 0;
    }
    const from = use ? this.all : this.chosen;
    return from.enough && from.model.usable ? from : void 0;
  }
  /**
   * What decides on room and position of a device.
   *
   * @param device cleaned device id
   * @returns undefined if only the distances do
   */
  usedFor(device) {
    var _a;
    const computed = this.withoutPoints && !this.pointsEnough && this.chosen.model.usable;
    return (_a = this.learnedFor(device)) != null ? _a : computed ? this.chosen : void 0;
  }
  /** What is checked for the quality of the rooms: that what is used, if only for some devices */
  get checked() {
    var _a;
    return ((_a = this.data.devices) == null ? void 0 : _a.some((d) => d.on)) ? this.all : this.chosen;
  }
  /** Points and walks together, whatever is switched on. */
  get all() {
    if (this.data.useWalks) {
      return this.chosen;
    }
    if (!this.everything) {
      const { chosen } = this;
      const receivers = this.modelReceivers;
      const walkPoints = this.placesOfWalks();
      this.everything = walkPoints.length ? this.compareWith(walkPoints) : chosen;
      this.modelReceivers = receivers;
    }
    return this.everything;
  }
  /**
   * What the switches for all devices allow: the learned points, and the walks if they are used. Several changes in a
   * row, as at the start, make it only once.
   */
  get chosen() {
    var _a;
    (_a = this.built) != null ? _a : this.built = this.compareWith(this.data.useWalks ? this.placesOfWalks() : []);
    return this.built;
  }
  compareWith(walkPoints) {
    const points = [...this.groupedPoints, ...walkPoints];
    const model = this.createModel(points);
    model.uncertaintyScale = this.uncertaintyScale;
    return { walkPoints, points, enough: enough(points), model, models: /* @__PURE__ */ new Map() };
  }
  /** The user allowed to use the plan before anything was learned. */
  get withoutPoints() {
    return !!this.host.house() && this.host.houseOptions().withoutPoints === true;
  }
  /** Nodes shall report weak devices too: since the first walk, or as learned rooms are used. */
  get needsWeak() {
    var _a;
    return this.data.weak === true || this.data.enabled || ((_a = this.data.devices) == null ? void 0 : _a.some((d) => d.on)) === true;
  }
  /** Devices with recordings: those with points in the order of their first one, then those with walks only */
  get recordedDevices() {
    const { points } = this.data;
    const walks = [...this.storedWalks].sort((a, b) => a.start - b.start);
    return [...new Set([...[...points].sort((a, b) => a.time - b.time), ...walks].map((r) => r.device))];
  }
  get learnRooms() {
    return this.data.rooms;
  }
  /**
   * Room that has no receiver and only exists because it was learned.
   *
   * @param id cleaned room id
   * @returns true if it is one
   */
  isStandalone(id) {
    return this.data.rooms.some((r) => r.id === id && !r.receiver);
  }
  /**
   * Signals of this device are needed.
   *
   * @param device cleaned device id
   * @returns true if they are
   */
  wants(device) {
    var _a, _b, _c, _d, _e, _f;
    return !!this.usedFor(device) || !!this.withOutside || ((_b = (_a = this.host).measures) == null ? void 0 : _b.call(_a, device)) === true || ((_c = this.recording) == null ? void 0 : _c.device) === device || ((_d = this.walking) == null ? void 0 : _d.device) === device || ((_e = this.testing) == null ? void 0 : _e.device) === device || ((_f = this.watched) == null ? void 0 : _f.device) === device && this.host.now() < this.watched.until;
  }
  /**
   * Report of a receiver, before anything is merged or smoothed by the adapter.
   *
   * @param device cleaned device id
   * @param receiver room id
   * @param report raw values
   * @param smoothed the receiver smooths itself
   */
  add(device, receiver, report, smoothed) {
    var _a, _b;
    if (!this.wants(device)) {
      return;
    }
    this.tracker.add(device, receiver, report, smoothed);
    if (((_a = this.testing) == null ? void 0 : _a.device) === device) {
      (0, import_test_record.noteReport)(this.testing.record, receiver, { ...report, at: this.host.now() }, smoothed);
    }
    const recording = this.recording;
    if ((recording == null ? void 0 : recording.device) === device && report.t >= recording.start && report.t <= recording.end && recording.samples.length < MAX_SAMPLES) {
      recording.samples.push({ ...report, receiver });
    }
    const walking = this.walking;
    if ((walking == null ? void 0 : walking.device) === device && report.t >= walking.start && report.t <= walking.end && walking.count < import_walks.WALK_MAX_SAMPLES) {
      const list = (_b = walking.samples.get(receiver)) != null ? _b : [];
      list.push([Math.round(report.t - walking.start), round1(report.rssi), report.n]);
      walking.samples.set(receiver, list);
      walking.count++;
      if (smoothed) {
        walking.smoothed.add(receiver);
      }
    }
  }
  /**
   * Room and position of a device from the learned points.
   *
   * @param device cleaned device id
   * @param byDistance room by distance
   * @returns undefined if the learned points are not used
   */
  decide(device, byDistance) {
    var _a, _b, _c;
    if (this.built && (this.openFloor || this.withoutPoints && !this.pointsEnough) && this.tracker.receiverIds.length !== this.modelReceivers) {
      this.rebuild();
    }
    const from = this.usedFor(device);
    const state = from && this.evaluate(device, byDistance, from);
    if (from && byDistance !== import_room_assignment.NOT_HOME && this.fitsNotHome(device)) {
      this.outsideSince.set(device, (_a = this.outsideSince.get(device)) != null ? _a : this.host.now());
    } else {
      this.outsideSince.delete(device);
    }
    if (((_b = this.walking) == null ? void 0 : _b.device) === device) {
      this.noteDecision(this.walking, (_c = state == null ? void 0 : state.room) != null ? _c : byDistance, (state == null ? void 0 : state.learned) ? 1 : 0);
    }
    return state;
  }
  /**
   * The device is received, but has been sounding like the walks outside for a while: at a window it does for a moment.
   *
   * @param device cleaned device id
   * @returns true if it does; only for showing it
   */
  soundsOutside(device) {
    const since = this.outsideSince.get(device);
    return since !== void 0 && this.host.now() - since >= OUTSIDE_MS;
  }
  noteDecision(walking, room, learned) {
    const { decisions, start, end } = walking;
    const last = decisions[decisions.length - 1];
    const now = this.host.now();
    const time = now - start;
    const changed = (last == null ? void 0 : last[1]) !== room || last[2] !== learned;
    if (changed && time >= 0 && now <= end && decisions.length < import_walks.WALK_MAX_DECISIONS) {
      decisions.push([time, room, learned]);
    }
  }
  /** Rooms and the walks outside (room NOT_HOME). Nothing but fitsNotHome may use it. */
  get withOutside() {
    var _a;
    if (this.outside === void 0) {
      const walks = this.storedWalks.filter((w) => w.room === import_room_assignment.NOT_HOME);
      const { enough: known, points } = walks.length ? this.all : { enough: false, points: [] };
      const places = known ? this.comparedPlaces(walks, () => ({ room: import_room_assignment.NOT_HOME })) : [];
      this.outside = places.length ? { points: [...points, ...places], models: /* @__PURE__ */ new Map() } : null;
    }
    return (_a = this.outside) != null ? _a : void 0;
  }
  /**
   * Does the device sound like the walks recorded outside, more than like any room? Without smoothing and inertia: the
   * last report of every receiver counts. This says nothing about the room and changes nothing.
   *
   * @param device cleaned device id
   * @returns undefined if nothing was recorded outside, less than two rooms are learned or too few receivers report
   */
  fitsNotHome(device) {
    var _a;
    const from = this.withOutside;
    if (!from) {
      return void 0;
    }
    let model = from.models.get(device);
    if (!model) {
      model = new import_fingerprint.FingerprintModel((0, import_extrapolate.pointsFor)(from.points, device).points);
      from.models.set(device, model);
    }
    const best = (_a = model.match(this.tracker.signals(device, RAW_MS))) == null ? void 0 : _a.rooms[0];
    return best && best.room === import_room_assignment.NOT_HOME;
  }
  /**
   * What the last report of every receiver says, without smoothing and inertia, compared with everything there is:
   * points, walks and the rooms computed from the floor plan. Also if learned rooms are switched off for the device.
   *
   * @param device cleaned device id
   * @param enough the rooms that can be recognised are enough
   * @returns the room that fits best; outside: none of them fits, or the walks outside fit better; unclear: too few
   *   receivers; undefined if there is nothing to compare with
   */
  measure(device, enough2) {
    var _a;
    const from = this.all;
    if (!from.model.usable || !enough2(from.model.rooms)) {
      return void 0;
    }
    const best = (_a = this.modelFor(device, from).match(this.tracker.signals(device, RAW_MS))) == null ? void 0 : _a.rooms[0];
    if (!best) {
      return "unclear";
    }
    return (0, import_fingerprint.trustOf)(best.deviation) === 0 || this.fitsNotHome(device) ? "outside" : { room: best.room };
  }
  evaluate(device, byDistance, from) {
    let room = this.rooms.get(device);
    if (!room) {
      room = new import_learned_room.LearnedRoom(this.options);
      this.rooms.set(device, room);
    }
    const state = room.update(
      byDistance,
      this.modelFor(device, from).match(this.tracker.signals(device)),
      this.host.now()
    );
    const planRoom = state.estimate && this.planRoomOf(state.room);
    if (state.estimate && planRoom) {
      const [x, y] = (0, import_house_plan.clampIntoRoom)([state.estimate.x, state.estimate.y], planRoom);
      return { ...state, estimate: { ...state.estimate, x, y } };
    }
    return state;
  }
  /**
   * Forget a device that is gone.
   *
   * @param device cleaned device id
   */
  forget(device) {
    this.rooms.delete(device);
    this.outsideSince.delete(device);
  }
  /**
   * Explain the current decision for the log.
   *
   * @param device cleaned device id
   * @param state the decision
   * @returns one line
   */
  explain(device, state) {
    var _a, _b, _c, _d;
    const signals = this.tracker.signals(device);
    const result = this.modelFor(device, (_a = this.usedFor(device)) != null ? _a : this.chosen).match(signals);
    const heard = Object.entries(signals).map(([r, s]) => `${r} ${s.heard ? Math.round(s.rssi) : "not heard"}`);
    const rooms = result == null ? void 0 : result.rooms.slice(0, 3).map((r) => `${r.room} ${r.deviation.toFixed(2)}`);
    const points = (_b = state.estimate) == null ? void 0 : _b.points.slice(0, 4).map(
      (p) => `${p.point.id} [${p.point.x},${p.point.y}] ${Math.round(p.weight * 100)} % deviation ${p.deviation.toFixed(2)}`
    );
    return `${state.learned ? `room ${state.room}` : "not used"}, trust ${state.trust.toFixed(2)}; signals: ${heard.join(", ") || "none"}; rooms: ${(_c = rooms == null ? void 0 : rooms.join(", ")) != null ? _c : "not comparable"}; points: ${(_d = points == null ? void 0 : points.join(", ")) != null ? _d : "none"}`;
  }
  /**
   * Where the device lies in about 9 of 10 cases, for the plan of the admin.
   *
   * @param device cleaned device id
   * @returns outlines on the likeliest floor; undefined if the position does not come from what was learned
   */
  areaOf(device) {
    var _a;
    const from = this.usedFor(device);
    const result = from && this.host.roomByDistance(device) !== import_room_assignment.NOT_HOME && !this.soundsOutside(device) ? this.modelFor(device, from).match(this.tracker.signals(device)) : void 0;
    if (!result || (0, import_fingerprint.trustOf)(result.rooms[0].deviation) === 0) {
      return void 0;
    }
    const floors = /* @__PURE__ */ new Map();
    const known = /* @__PURE__ */ new Map();
    const places = result.likely(import_likely_area.AREA_SHARPNESS).flatMap((p) => p.rough ? this.wholeRoom(p) : p);
    if (places.reduce((sum, p) => sum + p.weight, 0) < 0.5) {
      return void 0;
    }
    for (const place of places) {
      if (!known.has(place.room)) {
        known.set(place.room, this.floorOf(place.room));
      }
      const floor2 = known.get(place.room);
      const entry = (_a = floors.get(floor2)) != null ? _a : { weight: 0, places: [] };
      entry.weight += place.weight;
      entry.places.push(place);
      floors.set(floor2, entry);
    }
    if (!floors.size) {
      return void 0;
    }
    const [floor, best] = [...floors].reduce((a, b) => b[1].weight > a[1].weight ? b : a);
    const outlines = (0, import_likely_area.likelyArea)(best.places, import_likely_area.AREA_SHARE, (room) => {
      var _a2;
      return (_a2 = this.planRoomOf(room)) == null ? void 0 : _a2.points;
    });
    return outlines.length ? { floor, outlines } : void 0;
  }
  /**
   * A room that was only walked: evenly around the place that is known of it, or its receiver, as large as it is said to be.
   *
   * @param place the room with its share
   * @returns places with together the same share; none if nothing tells where the room is
   */
  wholeRoom(place) {
    var _a, _b;
    const same = this.belongsTo(place.room);
    const at = place.rough === "near" ? [place.x, place.y] : (_a = this.host.receivers().find((r) => r.position && this.belongsTo(r.id) === same)) == null ? void 0 : _a.position;
    if (!at) {
      return [];
    }
    const size = (_b = this.data.rooms.find((r) => this.canonical(r.id) === place.room)) == null ? void 0 : _b.size;
    const radius = size === "small" ? 1 : size === "large" ? 2.5 : 1.7;
    const steps = [-1, -0.5, 0, 0.5, 1];
    const spots = steps.flatMap((x) => steps.map((y) => [x, y])).filter(([x, y]) => Math.hypot(x, y) <= 1);
    return spots.map(([x, y]) => ({
      room: place.room,
      x: at[0] + x * radius,
      y: at[1] + y * radius,
      weight: place.weight / spots.length
    }));
  }
  // ---------------------------------------------------------------- receivers
  /**
   * A receiver with this room id exists: a room learned without receiver has one now.
   *
   * @param id cleaned room id
   * @returns true if the room was one without receiver
   */
  receiverAppeared(id) {
    const room = this.data.rooms.find((r) => r.id === id && !r.receiver);
    if (!room) {
      return false;
    }
    this.host.log.info(`The learned room ${id} has a receiver now`);
    room.receiver = true;
    this.store();
    return true;
  }
  /**
   * The receiver was removed. A learned room with points or walks goes on without receiver, any other one goes.
   *
   * @param id cleaned room id
   * @returns the room if it stays, its objects have to be created again
   */
  receiverRemoved(id) {
    var _a, _b, _c, _d;
    if (!this.ready) {
      return void 0;
    }
    const { data } = this;
    for (const test of (_a = data.tests) != null ? _a : []) {
      if ((_b = this.recordOf(test)) == null ? void 0 : _b.receivers.includes(id)) {
        test.stale = true;
      }
    }
    this.setOffMap({ id, off: false });
    const room = data.rooms.find((r) => r.id === id && r.receiver);
    const used = !!room && [...data.points, ...this.storedWalks, data.pending, data.recording, this.recording, this.walking].some(
      (p) => (p == null ? void 0 : p.room) === id
    );
    if (room && used) {
      room.receiver = false;
      this.host.log.info(`The learned room ${id} has no receiver any more`);
    } else if (room) {
      data.rooms = data.rooms.filter((r) => r !== room);
      if (((_c = data.session) == null ? void 0 : _c.room) === id) {
        data.session.room = void 0;
      }
      if (((_d = data.walking) == null ? void 0 : _d.room) === id) {
        data.walking = void 0;
      }
      this.pruneRoutes();
      this.dropTests(id);
    }
    this.store();
    this.host.changed();
    return used ? room : void 0;
  }
  /**
   * The room of a receiver got another id.
   *
   * @param from old id
   * @param to new id
   */
  renameReceiver(from, to) {
    var _a, _b;
    const { rooms, points, pending, recording, session } = this.data;
    this.tracker.removeReceiver(from);
    const walked = this.renameInWalks(from, to);
    this.renameInTests(from, to);
    if ((_a = this.data.offMap) == null ? void 0 : _a.includes(from)) {
      this.data.offMap = (0, import_walks.renameList)(this.data.offMap, from, to);
      this.store(false);
    }
    const mistaken = ((_b = this.data.tests) != null ? _b : []).filter((t) => (0, import_room_test.renameConfused)(t, from, to)).length > 0;
    if (!rooms.some((r) => r.id === from) && !points.some((p) => p.signals[from]) && !mistaken) {
      if (walked) {
        this.walksChanged();
      }
      return;
    }
    if (rooms.some((r) => r.id === to)) {
      this.data.rooms = rooms.filter((r) => r.id !== from);
    }
    for (const room of rooms) {
      if (room.id === from) {
        room.name = room.name === from ? to : room.name;
        room.id = to;
      }
    }
    for (const point of [...points, ...pending ? [pending] : []]) {
      point.room = point.room === from ? to : point.room;
      if (point.signals[from]) {
        point.signals[to] = point.signals[from];
        delete point.signals[from];
      }
    }
    for (const place of [recording, session, this.data.walking, this.recording, this.testing]) {
      if ((place == null ? void 0 : place.room) === from) {
        place.room = to;
      }
    }
    this.moveWalks(from, to);
    this.moveRoutes(from, to);
    this.moveTests(from, to);
    this.store();
  }
  /**
   * Walks know receivers without a learned room too.
   *
   * @param from old id of the receiver
   * @param to new id
   * @returns true if a stored walk knew the receiver
   */
  renameInWalks(from, to) {
    var _a;
    const changed = this.storedWalks.filter((w) => (0, import_walk_places.renameHead)(w, from, to));
    for (const walk of changed) {
      this.changeWalk(walk, (w) => (0, import_walks.renameWalkReceiver)(w, from, to), true);
    }
    if (changed.length) {
      this.revision++;
    }
    const walking = this.walking;
    if (!walking) {
      return changed.length > 0;
    }
    (0, import_walks.renameDecisions)(walking.decisions, from, to);
    const list = walking.samples.get(from);
    if (list) {
      walking.samples.set(
        to,
        [...(_a = walking.samples.get(to)) != null ? _a : [], ...list].sort((a, b) => a[0] - b[0])
      );
      walking.samples.delete(from);
    }
    if (walking.smoothed.delete(from)) {
      walking.smoothed.add(to);
    }
    return changed.length > 0;
  }
  /**
   * The walks of a room go to another id, also what was decided during all walks.
   *
   * @param from old id of the room
   * @param to new id
   */
  moveWalks(from, to) {
    for (const walk of this.storedWalks) {
      if (walk.room !== from && !walk.decided.includes(from)) {
        continue;
      }
      const room = walk.room === from ? to : walk.room;
      walk.room = room;
      walk.decided = (0, import_walks.renameList)(walk.decided, from, to);
      this.changeWalk(walk, (w) => {
        var _a;
        w.room = room;
        (0, import_walks.renameDecisions)((_a = w.decisions) != null ? _a : [], from, to);
      });
    }
    if (this.walking) {
      (0, import_walks.renameDecisions)(this.walking.decisions, from, to);
      if (this.walking.room === from) {
        this.walking.room = to;
      }
    }
  }
  /**
   * Change the file of a walk like the walk in memory.
   *
   * @param walk the walk, changed already
   * @param change the same change for its file
   * @param windows its windows depend on it
   */
  changeWalk(walk, change, windows = false) {
    this.rereading += windows ? 1 : 0;
    this.host.changeWalk(walk.id, change, (changed) => {
      if (!windows) {
        return;
      }
      if (changed) {
        walk.places = (0, import_walk_places.walkHead)(changed).places;
      }
      if (!--this.rereading && !this.stopped) {
        this.walksChanged();
      }
    });
  }
  // ---------------------------------------------------------------- admin
  store(rebuild = true) {
    this.revision++;
    if (rebuild) {
      this.rebuild();
    }
    this.host.save(this.data);
  }
  /**
   * Command of the admin.
   *
   * @param command name of the command
   * @param message its data
   * @returns the current state or an error
   */
  command(command, message) {
    const msg = isRecord(message) ? message : {};
    let error;
    if (!this.ready) {
      error = "notReady";
    } else if (command === "learnSession") {
      error = this.setSession(msg);
    } else if (command === "learnArea") {
      return { area: this.areaOf(text(msg.device)) };
    } else if (command === "learnRoomSave") {
      error = this.saveRoom(msg);
    } else if (command === "learnRoomDelete") {
      error = this.deleteRoom(msg);
    } else if (command === "learnStart") {
      error = this.start(msg);
    } else if (command === "learnCancel") {
      this.cancel();
    } else if (command === "walkStart") {
      error = this.walkStart(msg);
    } else if (command === "walkStop") {
      error = this.walkStop();
    } else if (command === "walkCancel") {
      this.endWalk();
      this.forgetLostWalk();
    } else if (command === "walkMark") {
      error = this.walkMark(msg);
    } else if (command === "walkUnmark") {
      error = this.walkUnmark();
    } else if (command === "walkStep") {
      error = this.walkStep(msg);
    } else if (command === "routeSave") {
      error = this.routeSave(msg);
    } else if (command === "routeDelete") {
      error = this.routeDelete(msg);
    } else if (command === "routeSuggest") {
      const suggestion = this.routeSuggest(msg);
      return typeof suggestion === "string" ? { error: `learnError_${suggestion}` } : { ...this.status(msg), suggestion };
    } else if (command === "testStart") {
      error = this.testStart(msg);
    } else if (command === "testStop") {
      this.testing = void 0;
      this.testFailed = void 0;
    } else if (command === "learnPointHeight") {
      error = this.setHeight(msg);
    } else if (command === "walkDelete") {
      error = this.walkDelete(msg);
    } else if (command === "learnAccept") {
      error = this.accept(msg);
    } else if (command === "learnDiscard") {
      this.data.pending = void 0;
      this.data.recording = void 0;
      if (!this.walking) {
        this.data.walking = void 0;
      }
      this.store(false);
    } else if (command === "learnSkip") {
      error = this.skip(msg);
    } else if (command === "learnPointDelete") {
      error = this.deletePoint(msg);
    } else if (command === "learnPointMove") {
      error = this.movePoint(msg);
    } else if (command === "learnReset") {
      this.reset();
    } else if (command === "learnEnable") {
      error = this.enable(msg.enabled === true);
    } else if (command === "learnDeviceEnable") {
      error = this.enableDevice(msg);
    } else if (command === "learnUseWalks") {
      this.useWalks(msg.on === true);
    } else if (command === "receiverOffMap") {
      if (this.tracker.receiverIds.includes(text(msg.id))) {
        this.setOffMap(msg);
      } else {
        error = "invalid";
      }
    } else if (command !== "learnGet") {
      error = "invalid";
    }
    return error ? { error: `learnError_${error}` } : this.status(msg);
  }
  // ---------------------------------------------------------------- floor plan
  /**
   * Learned rooms with the same ioBroker room are one room, e.g. two receivers in the living room.
   *
   * @param id learned room
   * @returns the learned room that stands for all of them
   */
  canonical(id) {
    var _a, _b, _c;
    const enumId = this.host.enumOf(id);
    const same = enumId ? this.data.rooms.filter((r) => this.host.enumOf(r.id) === enumId) : [];
    return (_c = (_b = (_a = same.find((r) => r.receiver)) != null ? _a : same[0]) == null ? void 0 : _b.id) != null ? _c : id;
  }
  /** Points with the room that stands for all with the same ioBroker room; the stored ones are not changed. */
  get groupedPoints() {
    return this.data.points.map((p) => ({ ...this.onFloor(p), room: this.canonical(p.room) }));
  }
  /**
   * Model for comparing the signals of a device: where it recorded a point at the place of a point of another device,
   * the other points of that device are converted for it.
   *
   * @param device cleaned device id
   * @param from what may be compared with
   * @returns the model
   */
  modelFor(device, from) {
    let model = from.models.get(device);
    if (!model) {
      const { points, converted } = (0, import_extrapolate.pointsFor)(from.points, device);
      model = converted ? this.createModel(points) : from.model;
      model.uncertaintyScale = this.uncertaintyScale;
      if (converted) {
        this.host.log.debug(`Learned points for ${device}: ${converted} converted from other devices`);
      }
      from.models.set(device, model);
    }
    return model;
  }
  /**
   * Floor of a receiver or learned room.
   *
   * @param id receiver or learned room
   * @returns id of the floor; undefined without a floor plan
   */
  floorOf(id) {
    var _a, _b;
    return (_b = this.knownFloorOf(id)) != null ? _b : (_a = this.host.house()) == null ? void 0 : _a.base;
  }
  knownFloorOf(id) {
    var _a, _b, _c, _d, _e;
    const house = this.host.house();
    const room = house && this.planRoomOf(id);
    if (!house || room) {
      return room == null ? void 0 : room.floor;
    }
    const known = this.data.rooms.find((r) => r.id === id);
    if (!known || known.receiver) {
      return this.host.floorOf(id);
    }
    const drawn = (floor) => {
      var _a2;
      return !!((_a2 = house.floors) == null ? void 0 : _a2.some((f) => f.id === floor));
    };
    return (_e = (_a = this.data.points.find((p) => p.room === id && drawn(p.floor))) == null ? void 0 : _a.floor) != null ? _e : (_d = (_c = (_b = this.data.routes) == null ? void 0 : _b.find((r) => {
      var _a2;
      return r.room === id && drawn((_a2 = r.start) == null ? void 0 : _a2.floor);
    })) == null ? void 0 : _c.start) == null ? void 0 : _d.floor;
  }
  /**
   * The room knows best on which floor a point lies: points of earlier versions do not know it themselves.
   *
   * @param p point or recording
   * @returns the same with its floor, if there is a plan
   */
  onFloor(p) {
    var _a, _b, _c, _d;
    const house = this.host.house();
    if (!house) {
      return p;
    }
    const known = ((_a = house.floors) == null ? void 0 : _a.some((f) => f.id === p.floor)) ? p.floor : void 0;
    const floor = (_d = (_c = (_b = this.planRoomOf(p.room)) == null ? void 0 : _b.floor) != null ? _c : known) != null ? _d : house.base;
    return floor === void 0 ? p : { ...p, floor };
  }
  placesOfWalks() {
    const points = this.groupedPoints;
    const walks = this.storedWalks.filter((w) => this.data.rooms.some((r) => r.id === w.room));
    return this.comparedPlaces(walks, (walk) => {
      var _a;
      const room = this.canonical(walk.room);
      const own = points.filter((p) => p.room === room);
      const mean = (value) => own.reduce((sum, p) => sum + value(p), 0) / own.length;
      const mark = (_a = walk.marks) == null ? void 0 : _a[0];
      let at = own.length ? [mean((p) => p.x), mean((p) => p.y)] : walk.anchor ? [walk.anchor.x, walk.anchor.y] : mark && [mark[1], mark[2]];
      const outline = this.planRoomOf(room);
      if (at && outline) {
        at = (0, import_house_plan.clampIntoRoom)(at, outline);
      }
      return { room, ...at ? { at: { x: at[0], y: at[1] } } : {} };
    });
  }
  /**
   * Places of walks to compare with.
   *
   * @param walks the walks
   * @param inRoom room the places of a walk belong to, and a place inside it if one is known
   * @returns the places
   */
  comparedPlaces(walks, inRoom) {
    var _a;
    const rooms = walks.map(inRoom);
    const from = walks.flatMap((w, i) => [w.places, w.marks, w.anchor, w.device, rooms[i].room]);
    const kind = ((_a = rooms[0]) == null ? void 0 : _a.room) === import_room_assignment.NOT_HOME ? import_room_assignment.NOT_HOME : "";
    let chosen = this.chosenWindows.get(kind);
    if ((chosen == null ? void 0 : chosen.from.length) !== from.length || !from.every((v, i) => v === chosen.from[i])) {
      const groups = new Map(walks.map((w, i) => [w, `${rooms[i].room} ${w.device}`]));
      chosen = { from, windows: (0, import_walk_places.chooseWindows)(walks, (w) => groups.get(w)) };
      this.chosenWindows.set(kind, chosen);
    }
    const { windows } = chosen;
    return walks.flatMap(
      (walk, i) => (0, import_walk_places.placesOf)(walk, rooms[i].at, windows == null ? void 0 : windows[i]).map((p) => ({
        ...this.onFloor({ ...p, room: rooms[i].room }),
        device: walk.device,
        time: walk.start,
        quality: "good"
      }))
    );
  }
  /**
   * A walk was added, deleted or changed: that only matters if walks are used.
   *
   * @param room its room, undefined: several
   */
  walksChanged(room) {
    var _a;
    this.outside = void 0;
    if (room === import_room_assignment.NOT_HOME) {
      return;
    }
    this.everything = void 0;
    if (this.data.useWalks || ((_a = this.data.devices) == null ? void 0 : _a.some((d) => d.on))) {
      this.rebuild();
      this.host.changed();
    } else {
      this.recalculateLater();
    }
  }
  useWalks(on) {
    if (on !== (this.data.useWalks === true)) {
      this.data.useWalks = on;
      this.host.log.info(`Recorded walks are ${on ? "used" : "no longer used"} for rooms and positions`);
      this.store();
      this.host.changed();
    }
  }
  rebuild() {
    this.built = void 0;
    this.everything = void 0;
    this.outside = void 0;
    this.pointsEnough = enough(this.groupedPoints);
    this.rooms.clear();
    if (this.ready) {
      this.calibrateLater();
      this.recalculateLater();
    }
  }
  /** the points changed while calibrating */
  get changedMeanwhile() {
    return this.calibration === "again";
  }
  calibrateLater() {
    if (this.calibration === "running") {
      this.calibration = "again";
    } else if (this.calibration === "idle") {
      this.calibration = "due";
      this.host.later(() => {
        this.calibrate().catch((e) => this.host.log.warn(`Calibrating the uncertainty failed: ${e}`));
      }, CALIBRATE_DELAY_MS);
    }
  }
  /**
   * Every learned point is left out once and found with the others. The uncertainty is scaled so that the error lies
   * within it in two of three cases. Calibrated with the own flat, own receivers and own devices.
   *
   * The same run tells how well each room is found again, with the places of the walks if they are used.
   */
  async calibrate() {
    var _a, _b, _c, _d;
    this.calibration = "running";
    const points = this.groupedPoints;
    const house = this.host.house();
    const { walkPoints: walked, model: full } = this.checked;
    const all = [...points, ...walked];
    const plain = house ? void 0 : new import_fingerprint.FingerprintModel(all);
    const every = Math.max(Math.ceil(points.length / CHECK_POINTS), 1);
    const ratios = [];
    const checks = [];
    const conflicts = /* @__PURE__ */ new Map();
    const note = (room, result) => {
      if (!(result == null ? void 0 : result.rooms.some((r) => r.room === room))) {
        return void 0;
      }
      const found = result.rooms[0].room;
      checks.push({ room, found });
      return found;
    };
    for (const [i, p] of points.entries()) {
      if (this.changedMeanwhile) {
        break;
      }
      await new Promise((resolve) => setImmediate(resolve));
      const out = (0, import_room_quality.samePlaceAs)(p);
      const result = house ? this.createModel(all.filter((o) => !out(o))).match(p.signals) : plain == null ? void 0 : plain.match(p.signals, out);
      const found = note(p.room, result);
      if (found !== void 0 && found !== p.room) {
        conflicts.set(p.id, found);
      }
      const best = result == null ? void 0 : result.rooms[0];
      const estimate = best && i % every === 0 ? result.estimate(best.room) : void 0;
      if (estimate) {
        ratios.push(Math.hypot(estimate.x - p.x, estimate.y - p.y) / Math.max(estimate.raw, 0.1));
      }
    }
    const nth = Math.max(Math.ceil(walked.length / import_room_quality.CHECK_WALK_PLACES), 1);
    const walksOf = /* @__PURE__ */ new Map();
    for (const p of walked) {
      walksOf.set(p.room, ((_a = walksOf.get(p.room)) != null ? _a : /* @__PURE__ */ new Set()).add((_b = p.walk) != null ? _b : ""));
    }
    for (const [i, p] of walked.entries()) {
      if (i % nth || this.changedMeanwhile) {
        continue;
      }
      await new Promise((resolve) => setImmediate(resolve));
      note(p.room, full.match(p.signals, (0, import_room_quality.neighboursOf)(p, ((_d = (_c = walksOf.get(p.room)) == null ? void 0 : _c.size) != null ? _d : 0) > 1)));
    }
    const again = this.changedMeanwhile;
    this.calibration = "idle";
    if (again) {
      this.calibrateLater();
      return;
    }
    this.quality = (0, import_room_quality.roomQuality)(checks);
    this.conflicts = conflicts;
    if (checks.length) {
      this.revision++;
    }
    ratios.sort((a, b) => a - b);
    const scale = ratios.length < CALIBRATE_MIN ? 1 : Math.min(Math.max(ratios[Math.ceil(ratios.length * CALIBRATE_SHARE) - 1], 0.3), 5);
    if (Math.abs(scale - this.uncertaintyScale) > 5e-3) {
      this.host.log.debug(
        `Uncertainty calibrated with ${ratios.length} learned points: factor ${scale.toFixed(2)} (was ${this.uncertaintyScale.toFixed(2)})`
      );
      this.uncertaintyScale = scale;
      for (const { model, models } of [this.chosen, ...this.everything ? [this.everything] : []]) {
        for (const m of [model, ...models.values()]) {
          m.uncertaintyScale = scale;
        }
      }
      this.revision++;
    }
  }
  /**
   * ioBroker room that home3d knows for a receiver or learned room.
   *
   * @param id receiver or learned room
   * @returns enum id
   */
  planEnumOf(id) {
    var _a, _b, _c;
    const house = this.host.house();
    if (!house) {
      return void 0;
    }
    const receiver = this.host.receivers().find((r) => r.id === id);
    const learned = (_a = this.data.rooms.find((r) => r.id === id)) == null ? void 0 : _a.planRoom;
    const near = house.rooms.filter((r) => !receiver || r.floor === receiver.floor);
    const room = (_c = (_b = house.rooms.find((r) => r.id === learned)) != null ? _b : near.find((r) => sameName(r.name, id) || receiver && sameName(r.name, receiver.name))) != null ? _c : (receiver == null ? void 0 : receiver.position) && (0, import_house_plan.roomAt)(house, receiver.position, receiver.floor);
    return room == null ? void 0 : room.enumId;
  }
  /**
   * The learned room in the floor plan.
   *
   * @param id room id
   * @returns the room of the plan, if both are known
   */
  planRoomOf(id) {
    const house = this.host.house();
    const learned = this.data.rooms.find((r) => r.id === id);
    const enumId = this.host.enumOf(id);
    const room = house == null ? void 0 : house.rooms.find((r) => r.id === (learned == null ? void 0 : learned.planRoom) || enumId && r.enumId === enumId);
    if (room || !house || learned) {
      return room;
    }
    const receiver = this.host.receivers().find((r) => r.id === id);
    return (receiver == null ? void 0 : receiver.position) && this.roomNear(house, receiver.position, receiver.floor);
  }
  /**
   * The user says that a receiver is not on the map, or that it is.
   *
   * @param msg receiver and whether it is off the map
   */
  setOffMap(msg) {
    const { offMap = [] } = this.data;
    const id = text(msg.id);
    if (offMap.includes(id) !== (msg.off === true)) {
      const after = msg.off === true ? [...offMap, id] : offMap.filter((r) => r !== id);
      this.data.offMap = after.length ? after : void 0;
      this.store(false);
    }
  }
  /**
   * Can the position of a device be told? A room that is recognised but was learned without any place leaves only the
   * distances to the receivers. If the room is not on the map either, they would lead to some place on it.
   *
   * @param state the learned room of the device
   * @returns false if there is no position: the room is only held, or is not on the map and has no learned place
   */
  hasPlace(state) {
    var _a, _b;
    const { room, estimate, noPlace } = state;
    if (estimate || !noPlace) {
      return !!estimate;
    }
    const same = this.belongsTo(room);
    if (this.planRoomOf(room) || this.host.receivers().some((r) => r.position && this.belongsTo(r.id) === same)) {
      return true;
    }
    return !((_a = this.host.house()) == null ? void 0 : _a.rooms.length) && !((_b = this.data.offMap) == null ? void 0 : _b.includes(room));
  }
  roomNear(house, p, floor) {
    const inside = (0, import_house_plan.roomAt)(house, p, floor);
    if (inside) {
      return inside;
    }
    const near = house.rooms.filter((r) => r.floor === floor).map((r) => ({ r, distance: (0, import_house_plan.nearestOnPolygon)(p, r.points).distance })).sort((a, b) => a.distance - b.distance)[0];
    return (near == null ? void 0 : near.distance) <= WALL_REACH ? near.r : void 0;
  }
  /**
   * A receiver was taken to another floor. The learned room it stood for stays where it is, with all its points: from
   * now on another receiver in this room stands for it, or it goes on without one.
   *
   * @param id the receiver
   */
  receiverMoved(id) {
    var _a, _b;
    const house = this.host.house();
    const floor = this.host.floorOf(id);
    const enumId = this.host.enumOf(id);
    const room = this.data.rooms.find((r) => r.id === id);
    const linked = enumId ? house == null ? void 0 : house.rooms.find((r) => r.enumId === enumId) : void 0;
    const before = (_a = house == null ? void 0 : house.rooms.find((r) => r.id === (room == null ? void 0 : room.planRoom))) != null ? _a : linked;
    if (!house || !before || before.floor === floor) {
      return;
    }
    if (room) {
      const other = this.host.receivers().find(
        (r) => r.id !== id && r.floor === before.floor && (enumId ? this.host.enumOf(r.id) === enumId : r.position && (0, import_house_plan.roomAt)(house, r.position, r.floor) === before)
      );
      const to = (_b = other == null ? void 0 : other.id) != null ? _b : this.freeRoomId(before.name);
      if (to) {
        this.replaceRoom(room, to, !other, enumId);
      }
    }
    this.host.release(id);
    this.host.log.info(`${id} is on another floor now (${floor})`);
  }
  freeRoomId(name) {
    const id = this.host.roomId(name);
    const taken = [...this.host.roomIds(), ...this.tracker.receiverIds, ...this.data.rooms.map((r) => r.id)].map(
      (t) => t.toLowerCase()
    );
    return id && ["", "_2", "_3", "_4"].map((s) => id + s).find((i) => i !== import_room_assignment.NOT_HOME && !taken.includes(i.toLowerCase()));
  }
  /**
   * A learned room with all its points gets another id.
   *
   * @param room the room
   * @param to its new id, may be a learned room already
   * @param standalone there is no receiver with this id
   * @param enumId its room of ioBroker
   */
  replaceRoom(room, to, standalone, enumId) {
    const { data } = this;
    const from = room.id;
    if (data.rooms.some((r) => r.id === to)) {
      data.rooms = data.rooms.filter((r) => r !== room);
    } else {
      room.id = to;
      room.receiver = !standalone;
    }
    for (const place of [
      ...data.points,
      data.pending,
      data.recording,
      data.walking,
      data.session,
      this.recording,
      this.testing
    ]) {
      if ((place == null ? void 0 : place.room) === from) {
        place.room = to;
      }
    }
    this.moveWalks(from, to);
    this.moveRoutes(from, to);
    this.moveTests(from, to);
    this.host.log.info(`The learned room ${from} is called ${to} now`);
    if (standalone) {
      this.host.writeRoom(room);
      if (enumId) {
        this.host.assign(to, enumId);
      }
    }
    this.store();
  }
  /** The floor plan, its place or the rooms of ioBroker changed: connect the rooms that are the same. */
  /**
   * The plan was corrected: the learned points were recorded at real places, so they follow the walls next to them.
   * Called before the plan is replaced; houseChanged() comes afterwards.
   *
   * @param plan comparison of the plan before and after
   */
  followPlan(plan) {
    var _a;
    if (!this.ready) {
      this.waitingFollow = plan;
      return;
    }
    const follow = (p) => {
      const { point, floor } = plan.follow([p.x, p.y], this.onFloor(p).floor);
      return { ...p, x: point[0], y: point[1], ...floor === void 0 ? {} : { floor } };
    };
    for (const route of (_a = this.data.routes) != null ? _a : []) {
      const start = this.startOf(route);
      route.points = route.points.map((p) => plan.follow(p, start == null ? void 0 : start.floor).point);
      if (route.start && start) {
        const { point, floor } = plan.follow([start.x, start.y], start.floor);
        route.start = { x: point[0], y: point[1], ...floor === void 0 ? {} : { floor } };
      }
    }
    this.data.points = this.data.points.map(follow);
    if (this.data.pending) {
      this.data.pending = follow(this.data.pending);
    }
    if (this.data.recording) {
      this.data.recording = follow(this.data.recording);
    }
    if (this.recording) {
      this.recording = follow(this.recording);
    }
    this.followWalks(plan);
    this.followTests(plan);
    this.store(false);
  }
  /**
   * The marks, anchors and routes of the walks are real places too.
   *
   * @param plan comparison of the plan before and after
   */
  followWalks(plan) {
    const follow = (walk) => {
      var _a, _b;
      const { floor } = this.onFloor({ room: walk.room, x: 0, y: 0 });
      if (walk.marks) {
        walk.marks = walk.marks.map(([ms, x, y]) => [ms, ...plan.follow([x, y], floor).point]);
      }
      const { anchor } = walk;
      if (anchor) {
        const moved = plan.follow([anchor.x, anchor.y], (_a = anchor.floor) != null ? _a : floor);
        const [x, y] = moved.point;
        const route = (_b = anchor.route) == null ? void 0 : _b.map((p) => {
          var _a2;
          return plan.follow(p, (_a2 = anchor.floor) != null ? _a2 : floor).point;
        });
        walk.anchor = {
          ...anchor,
          x,
          y,
          ...moved.floor === void 0 ? {} : { floor: moved.floor },
          ...route ? { route } : {}
        };
      }
    };
    for (const walk of this.storedWalks) {
      if (walk.marks || walk.anchor) {
        follow(walk);
        const { marks, anchor } = walk;
        const moved = { ...marks ? { marks } : {}, ...anchor ? { anchor } : {} };
        this.changeWalk(walk, (w) => Object.assign(w, moved), true);
      }
    }
    if (this.walking) {
      follow(this.walking);
    }
  }
  houseChanged() {
    var _a;
    const house = this.host.house();
    this.revision++;
    this.planCaches = { walls: (0, import_wall_model.planCache)(), open: (0, import_wall_model.planCache)() };
    if (!this.ready) {
      return;
    }
    if (!house) {
      this.rebuild();
      return;
    }
    let changed = false;
    const proposals = this.receiversInPlan(house);
    for (const room of this.data.rooms) {
      if (house.rooms.some((r) => r.id === room.planRoom)) {
        continue;
      }
      const enumId = this.host.enumOf(room.id);
      const linked = enumId && house.rooms.find((r) => r.enumId === enumId);
      const own = this.data.points.filter((p) => p.room === room.id);
      const votes = house.rooms.filter((r) => !this.data.rooms.some((o) => o.planRoom === r.id)).map((r) => ({
        r,
        votes: own.filter((p) => (0, import_house_plan.roomAt)(house, [p.x, p.y], this.onFloor(p).floor) === r).length
      })).sort((a, b) => b.votes - a.votes);
      const found = linked || (votes[0] && votes[0].votes * 2 > own.length ? votes[0].r : (_a = votes.find(
        ({ r }) => sameName(r.name, room.name) && r.floor === this.floorOf(room.id) || proposals.get(r.id) === room.id
      )) == null ? void 0 : _a.r);
      if (found) {
        room.planRoom = found.id;
        changed = true;
      }
    }
    if (changed) {
      this.store();
    } else {
      this.rebuild();
    }
  }
  /**
   * Prepare the comparison. With a floor plan every place of the rooms takes part, not only the learned points.
   *
   * @param points learned points
   * @param walls also estimate the loss of the walls
   * @param size distance of the places in metres
   * @returns the model
   */
  createModel(points, walls = this.host.houseOptions().walls === true, size) {
    var _a, _b, _c;
    const house = this.host.house();
    const rooms = this.data.rooms.flatMap(({ id }) => {
      const room = this.canonical(id) === id ? this.planRoomOf(id) : void 0;
      return room ? [{ id, room }] : [];
    });
    const several = ((_b = (_a = house == null ? void 0 : house.floors) == null ? void 0 : _a.length) != null ? _b : 0) > 1;
    const floors = /* @__PURE__ */ new Map();
    const floorOf = several ? {
      room: (id) => {
        if (!floors.has(id)) {
          floors.set(id, this.floorOf(id));
        }
        return floors.get(id);
      },
      receiver: (id) => this.host.floorOf(id)
    } : void 0;
    this.openFloor = false;
    const withoutPoints = this.withoutPoints;
    const measured = points.filter((p) => !p.walk);
    if (this.host.houseOptions().onlyPoints && measured.length >= import_fingerprint.MIN_POINTS) {
      return new import_fingerprint.FingerprintModel(points, [], false, floorOf);
    }
    this.modelReceivers = this.tracker.receiverIds.length;
    if (!house || !rooms.length || !(measured.length || withoutPoints)) {
      return new import_fingerprint.FingerprintModel(points, [], false, floorOf);
    }
    const ids = new Set(measured.flatMap((p) => Object.keys(p.signals)));
    if (withoutPoints) {
      this.tracker.receiverIds.forEach((id) => ids.add(id));
    }
    const known = new Set(rooms.map((r) => r.room.floor));
    const learned = new Set(measured.map((p) => {
      var _a2;
      return (_a2 = p.floor) != null ? _a2 : house.base;
    }));
    this.openFloor = several && ((_c = house.floors) == null ? void 0 : _c.some((f) => !learned.has(f.id))) === true;
    for (const receiver of this.openFloor ? this.host.receivers() : []) {
      const room = this.planRoomOf(receiver.id);
      if (!receiver.position || !room || room.floor !== receiver.floor || learned.has(room.floor)) {
        continue;
      }
      ids.add(receiver.id);
      if (!known.has(room.floor) && !rooms.some((r) => r.room === room)) {
        rooms.push({ id: receiver.id, room });
      }
    }
    const receivers = [...ids].map((id) => {
      const place = this.host.placeOf(id);
      const room = this.planRoomOf(id);
      if (!place || !room || room.floor !== place.floor || (0, import_house_plan.nearestOnPolygon)([place.x, place.y], room.points).distance > WALL_REACH) {
        return { id, place };
      }
      const [x, y] = (0, import_house_plan.clampIntoRoom)([place.x, place.y], room);
      return { id, place: { ...place, x, y } };
    });
    walls || (walls = measured.length < import_fingerprint.MIN_POINTS);
    const plan = walls ? house : { ...house, walls: [], openings: [], obstacles: [] };
    const model = new import_wall_model.WallModel(
      plan,
      receivers.filter((r) => r.place || measured.length),
      measured,
      this.host.houseOptions().levels,
      walls ? this.planCaches.walls : this.planCaches.open
    );
    return new import_fingerprint.FingerprintModel(points, model.cells(rooms, size), withoutPoints, floorOf);
  }
  /**
   * Receiver of every room: the one with the same ioBroker room or name, otherwise one that hangs in it.
   *
   * @param house the plan
   * @returns room of the plan -> receiver
   */
  receiversInPlan(house) {
    const result = /* @__PURE__ */ new Map();
    const receivers = this.host.receivers();
    const free = (id) => ![...result.values()].includes(id);
    for (const room of house.rooms.filter((r) => r.enumId)) {
      const found = receivers.find((r) => free(r.id) && this.host.enumOf(r.id) === room.enumId);
      if (found) {
        result.set(room.id, found.id);
      }
    }
    for (const room of house.rooms.filter((r) => !result.has(r.id))) {
      const found = receivers.find(
        (r) => r.floor === room.floor && free(r.id) && (sameName(room.name, r.name) || sameName(room.name, r.id))
      );
      if (found) {
        result.set(room.id, found.id);
      }
    }
    for (const receiver of receivers) {
      const room = receiver.position && (0, import_house_plan.roomAt)(house, receiver.position, receiver.floor);
      if (room && free(receiver.id) && !result.has(room.id)) {
        result.set(room.id, receiver.id);
      }
    }
    return result;
  }
  /** Rooms of the floor plan with everything the guided way needs. */
  planRooms() {
    var _a;
    const house = this.host.house();
    if (!house) {
      return void 0;
    }
    if (((_a = this.planRoomCache) == null ? void 0 : _a.revision) !== this.revision) {
      const proposals = this.receiversInPlan(house);
      const positions = this.host.receivers();
      this.planRoomCache = {
        revision: this.revision,
        rooms: house.rooms.map((r) => {
          const learned = this.data.rooms.find(
            (l) => l.planRoom === r.id || !!r.enumId && this.host.enumOf(l.id) === r.enumId
          );
          const own = learned ? this.groupedPoints.filter((p) => p.room === this.canonical(learned.id)) : [];
          const proposal = proposals.get(r.id);
          return {
            id: r.id,
            name: r.name,
            floor: r.floor,
            area: round1(r.area),
            points: (0, import_house_plan.pointsForArea)(r.area),
            small: r.area < SMALL_AREA,
            room: learned == null ? void 0 : learned.id,
            receiver: this.data.rooms.some((l) => l.id === proposal) ? void 0 : proposal,
            receivers: positions.filter((p) => p.position && (0, import_house_plan.roomAt)(house, p.position, p.floor) === r).map((p) => p.id),
            places: learned ? (0, import_house_plan.suggestPlaces)(
              r,
              Math.max(learned.target - own.length, 1),
              own.map((p) => [p.x, p.y])
            ) : []
          };
        })
      };
    }
    return this.planRoomCache.rooms;
  }
  /** Learning makes sense with enough receivers only, a node that is just switched off counts too */
  get setup() {
    const ids = this.tracker.receiverIds;
    return {
      receivers: ids.length,
      online: ids.filter((r) => this.tracker.isOnline(r)).length,
      needed: import_fingerprint.MIN_RECEIVERS,
      enough: ids.length >= import_fingerprint.MIN_RECEIVERS
    };
  }
  status(msg) {
    var _a, _b, _c, _d;
    const now = this.host.now();
    const { data, recording } = this;
    const { walking } = this;
    const device = text(msg.device) || (recording == null ? void 0 : recording.device) || (walking == null ? void 0 : walking.device) || ((_a = this.testing) == null ? void 0 : _a.device) || "";
    if (device) {
      this.watched = { device, until: now + WATCH_MS };
    }
    const signals = device ? this.tracker.signals(device) : {};
    return {
      rev: this.revision,
      setup: this.setup,
      enabled: data.enabled,
      useWalks: data.useWalks === true,
      walkPlaces: this.checked.walkPoints.length,
      devices: this.deviceStates(device),
      outside: [...this.outsideSince.keys()].filter((id) => this.soundsOutside(id)),
      usable: this.chosen.enough,
      testable: this.recordedRooms().size >= import_fingerprint.MIN_ROOMS,
      needed: { points: import_fingerprint.MIN_POINTS, rooms: import_fingerprint.MIN_ROOMS, receivers: import_fingerprint.MIN_RECEIVERS },
      rooms: data.rooms.map((r) => ({
        ...r,
        enumId: this.host.enumOf(r.id),
        floor: this.floorOf(r.id),
        quality: this.quality.get(this.canonical(r.id))
      })),
      // the points can be many: only if they changed
      ...msg.rev === this.revision ? {} : {
        points: data.points.map((p) => ({ ...this.onFloor(p), conflict: this.conflicts.get(p.id) })),
        routes: (_b = data.routes) != null ? _b : [],
        walks: this.storedWalks.filter((w) => w.room !== import_room_assignment.NOT_HOME).map(import_walks.walkInfo),
        notHome: this.storedWalks.filter((w) => w.room === import_room_assignment.NOT_HOME).map(import_walks.walkInfo)
      },
      walking: walking && {
        room: walking.room,
        device: walking.device,
        phase: now < walking.start ? "delay" : "walk",
        delay: Math.max(Math.ceil((walking.start - now) / 1e3), 0),
        elapsed: Math.floor(((_c = this.walkedMs(walking)) != null ? _c : 0) / 1e3),
        remaining: Math.max(Math.ceil((walking.end - Math.max(now, walking.start)) / 1e3), 0),
        max: (walking.end - walking.start) / 1e3,
        reports: (0, import_walks.countReports)(walking.samples),
        marks: walking.marks.map(([, x, y]) => [x, y]),
        anchor: walking.anchor,
        steps: walking.steps
      },
      testing: this.testing && this.testStatus(this.testing, now),
      testFailed: this.testFailed,
      tests: ((_d = data.tests) != null ? _d : []).map((t) => ({ ...(0, import_room_test.withoutRecord)(t), outdated: this.isOutdated(t) })),
      recalculating: this.recalculation !== "idle",
      session: data.session,
      pending: data.pending && this.onFloor(data.pending),
      last: this.last && data.points.some((p) => {
        var _a2;
        return p.id === ((_a2 = this.last) == null ? void 0 : _a2.id);
      }) ? this.last : void 0,
      interrupted: recording || !data.recording ? void 0 : this.onFloor(data.recording),
      walkInterrupted: walking ? void 0 : data.walking,
      recording: recording && {
        room: recording.room,
        x: recording.x,
        y: recording.y,
        floor: this.onFloor(recording).floor,
        replaces: recording.replaces,
        device: recording.device,
        remaining: Math.max(Math.ceil((recording.end - now) / 1e3), 0),
        total: RECORD_MS / 1e3,
        // messages, not packets: a node sends one for several packets, so the numbers would not be comparable
        reports: Object.fromEntries(
          this.tracker.receiverIds.map((r) => [
            r,
            recording.samples.reduce((sum, s) => sum + (s.receiver === r ? 1 : 0), 0)
          ])
        )
      },
      receivers: this.tracker.receiverIds.map((id) => {
        var _a2;
        const s = signals[id];
        return {
          id,
          state: !this.tracker.isOnline(id) ? "offline" : !s ? "waiting" : s.heard ? "heard" : "silent",
          rssi: (s == null ? void 0 : s.heard) ? Math.round(s.rssi) : void 0,
          enumId: this.host.enumOf(id),
          ...((_a2 = this.data.offMap) == null ? void 0 : _a2.includes(id)) ? { offMap: true } : {}
        };
      }),
      live: device && msg.live === true ? this.live(device) : void 0,
      planRooms: this.planRooms()
    };
  }
  live(device) {
    var _a, _b;
    const byDistance = this.host.roomByDistance(device);
    const from = (_a = this.usedFor(device)) != null ? _a : this.chosen.enough ? this.chosen : this.all;
    const state = this.evaluate(device, byDistance, from);
    const result = this.modelFor(device, from).match(this.tracker.signals(device));
    return {
      byDistance,
      room: state.learned ? state.room : byDistance,
      learned: state.learned,
      trust: state.trust,
      ...positionOf(state.estimate),
      rooms: result && shares(result),
      points: (_b = state.estimate) == null ? void 0 : _b.points.filter((p) => !p.point.walk).slice(0, 4).map((p) => p.point.id)
    };
  }
  setSession(msg) {
    var _a, _b, _c;
    const device = text(msg.device) || ((_a = this.data.session) == null ? void 0 : _a.device);
    if (!device) {
      return "noDevice";
    }
    const step = STEPS.includes(msg.step) ? msg.step : (_b = this.data.session) == null ? void 0 : _b.step;
    const room = text(msg.room) || ((_c = this.data.session) == null ? void 0 : _c.room);
    this.data.session = {
      device,
      step: step != null ? step : "prepare",
      ...room && this.data.rooms.some((r) => r.id === room) ? { room } : {}
    };
    this.store(false);
    return void 0;
  }
  saveRoom(msg) {
    var _a;
    const name = text(msg.name);
    const size = SIZES.includes(msg.size) ? msg.size : void 0;
    const target = Number.isFinite(msg.target) ? Math.min(Math.max(Math.round(msg.target), 0), MAX_TARGET) : void 0;
    const planRoom = (_a = this.host.house()) == null ? void 0 : _a.rooms.find((r) => r.id === msg.planRoom);
    const id = text(msg.id) || this.receiverCalled(name, planRoom);
    const known = msg.id ? this.data.rooms.find((r) => r.id === id) : void 0;
    if (known) {
      const renamed = !!name && name !== known.name;
      Object.assign(known, {
        name: name || known.name,
        size: size != null ? size : known.size,
        target: target != null ? target : known.target
      });
      if (renamed && !known.receiver) {
        this.host.writeRoom(known);
      }
      this.store(false);
      return void 0;
    }
    if (this.data.rooms.length >= MAX_ROOMS) {
      return "tooMany";
    }
    const room = { id, name: name || id, receiver: true, size: size != null ? size : "medium", target: target != null ? target : 3 };
    const enumId = text(msg.enumId) || id && this.host.enumOf(id) || (planRoom == null ? void 0 : planRoom.enumId);
    if (enumId && this.data.rooms.some((r) => this.host.enumOf(r.id) === enumId)) {
      return "roomExists";
    }
    if (planRoom) {
      if (this.data.rooms.some((r) => r.planRoom === planRoom.id)) {
        return "roomExists";
      }
      room.planRoom = planRoom.id;
      room.target = (0, import_house_plan.pointsForArea)(planRoom.area);
      room.size = room.target < 3 ? "small" : room.target < 5 ? "medium" : "large";
    }
    if (id) {
      if (![...this.tracker.receiverIds, ...this.host.roomIds()].includes(id)) {
        return "noRoom";
      }
    } else {
      room.receiver = false;
      room.id = this.host.roomId(name);
      if (!room.id || room.id === import_room_assignment.NOT_HOME) {
        return "invalid";
      }
      const taken = [...this.host.roomIds(), ...this.tracker.receiverIds, ...this.data.rooms.map((r) => r.id)];
      if (taken.some((t) => t.toLowerCase() === room.id.toLowerCase())) {
        return "roomExists";
      }
      this.host.writeRoom(room);
    }
    this.data.rooms.push(room);
    this.store(!!room.planRoom);
    if (text(msg.enumId) && this.host.enumOf(room.id) !== text(msg.enumId)) {
      this.host.assign(room.id, text(msg.enumId));
    }
    return void 0;
  }
  /**
   * Receiver a new room belongs to because both have the same name.
   *
   * @param name name of the room
   * @param planRoom the room in the floor plan, if it was chosen there
   * @returns id of the receiver, empty if there is none or its room is learned already
   */
  receiverCalled(name, planRoom) {
    const wanted = this.host.roomId(name).toLowerCase();
    const receivers = this.host.receivers().filter((r) => !planRoom || r.floor === planRoom.floor);
    const found = wanted && receivers.find((r) => r.id.toLowerCase() === wanted) || wanted && receivers.find((r) => sameName(name, r.name) || sameName(name, r.id));
    return found && !this.data.rooms.some((r) => r.id === found.id) ? found.id : "";
  }
  deleteRoom(msg) {
    var _a, _b, _c, _d;
    if (msg.id === import_room_assignment.NOT_HOME) {
      if (((_a = this.walking) == null ? void 0 : _a.room) === import_room_assignment.NOT_HOME) {
        return "busy";
      }
      this.deleteWalks((w) => w.room === import_room_assignment.NOT_HOME);
      this.walksChanged(import_room_assignment.NOT_HOME);
      return void 0;
    }
    const room = this.data.rooms.find((r) => r.id === msg.id);
    if (!room) {
      return "noRoom";
    }
    if (((_b = this.recording) == null ? void 0 : _b.room) === room.id || ((_c = this.walking) == null ? void 0 : _c.room) === room.id) {
      return "busy";
    }
    if (((_d = this.testing) == null ? void 0 : _d.room) === room.id) {
      return "testRunning";
    }
    this.dropRooms([room]);
    return void 0;
  }
  dropRooms(rooms) {
    var _a;
    const gone = new Set(rooms.map((r) => r.id));
    const { data } = this;
    data.rooms = data.rooms.filter((r) => !gone.has(r.id));
    data.points = data.points.filter((p) => !gone.has(p.room));
    if (data.pending && gone.has(data.pending.room)) {
      data.pending = void 0;
    }
    if (data.recording && gone.has(data.recording.room)) {
      data.recording = void 0;
    }
    if (data.walking && gone.has(data.walking.room)) {
      data.walking = void 0;
    }
    if (((_a = data.session) == null ? void 0 : _a.room) && gone.has(data.session.room)) {
      data.session.room = void 0;
    }
    if (this.walking && gone.has(this.walking.room)) {
      this.endWalk();
    }
    if (this.testing && gone.has(this.testing.room)) {
      this.testing = void 0;
    }
    gone.forEach((id) => this.dropTests(id));
    this.deleteWalks((w) => gone.has(w.room));
    this.pruneRoutes();
    this.store();
    this.host.changed();
    for (const room of rooms) {
      this.host.removeRoom(room);
    }
  }
  reset() {
    this.recording = void 0;
    this.endWalk();
    this.deleteWalks(() => true);
    this.data.recording = void 0;
    this.data.walking = void 0;
    this.data.pending = void 0;
    this.data.session = void 0;
    this.data.enabled = false;
    this.data.useWalks = void 0;
    this.data.weak = void 0;
    this.data.devices = void 0;
    this.data.auto = true;
    this.host.log.info(`All learned points deleted (${this.data.points.length})`);
    this.dropRooms([...this.data.rooms]);
  }
  deletePoint(msg) {
    const point = this.data.points.find((p) => p.id === msg.id);
    if (!point) {
      return "invalid";
    }
    this.data.points = this.data.points.filter((p) => p !== point);
    this.outdateTests(point.room, point.time);
    this.pruneRoutes();
    this.store();
    this.host.changed();
    return void 0;
  }
  setHeight(msg) {
    const point = this.data.points.find((p) => p.id === msg.id);
    const z = pointHeight(msg.z);
    if (!point || z === void 0 && msg.z !== void 0 && msg.z !== null) {
      return "invalid";
    }
    const { z: _before, ...rest } = point;
    const next = z === void 0 ? rest : { ...rest, z };
    this.data.points = this.data.points.map((p) => p === point ? next : p);
    this.store();
    this.host.changed();
    return void 0;
  }
  // ---------------------------------------------------------------- routes
  /** A route needs its room, and its learned point in this room if it starts at one. */
  pruneRoutes() {
    const { routes, rooms, points } = this.data;
    this.data.routes = routes == null ? void 0 : routes.filter((route) => {
      const anchor = points.find((p) => p.id === route.anchor);
      return rooms.some((r) => r.id === route.room) && (!!route.start || !!anchor && this.canonical(anchor.room) === this.canonical(route.room));
    });
  }
  /**
   * Where a route starts.
   *
   * @param route the route
   * @returns the place with its floor in the plan, undefined if its learned point is gone
   */
  startOf(route) {
    var _a;
    const from = (_a = route.start) != null ? _a : this.data.points.find((p) => p.id === route.anchor);
    if (!from) {
      return void 0;
    }
    const { x, y, floor } = this.onFloor({
      room: route.room,
      x: from.x,
      y: from.y,
      ...from.floor ? { floor: from.floor } : {}
    });
    return { x, y, ...floor === void 0 ? {} : { floor } };
  }
  moveRoutes(from, to) {
    var _a;
    const { routes } = this.data;
    const taken = routes == null ? void 0 : routes.some((r) => r.room === to);
    this.data.routes = routes == null ? void 0 : routes.filter((r) => !(taken && r.room === from));
    for (const route of (_a = this.data.routes) != null ? _a : []) {
      route.room = route.room === from ? to : route.room;
    }
  }
  /**
   * Route of a room.
   *
   * @param room room id
   * @returns the route; rooms that are one room share it
   */
  routeOf(room) {
    var _a;
    return (_a = this.data.routes) == null ? void 0 : _a.find((r) => this.canonical(r.room) === this.canonical(room));
  }
  /**
   * Room and start of a route as the admin names them.
   *
   * @param msg room and anchor (id of a learned point) or x, y, floor
   * @returns a route without waypoints and its start on the floor, or why they cannot be used
   */
  routeStart(msg) {
    var _a;
    const room = (_a = this.data.rooms.find((r) => r.id === msg.room)) == null ? void 0 : _a.id;
    if (!room) {
      return "noRoom";
    }
    if (msg.anchor === void 0 || msg.anchor === "") {
      const place = this.placeInside(room, msg);
      if (typeof place === "string") {
        return place;
      }
      const { x, y, floor } = place;
      const start = { x, y, ...floor ? { floor } : {} };
      return { route: { room, start }, start };
    }
    const anchor = this.data.points.find((p) => p.id === msg.anchor);
    if (!anchor || this.canonical(anchor.room) !== this.canonical(room)) {
      return "invalid";
    }
    return { route: { room, anchor: anchor.id }, start: this.onFloor(anchor) };
  }
  routeSave(msg) {
    var _a;
    const from = this.routeStart(msg);
    if (typeof from === "string") {
      return from;
    }
    const { route, start } = from;
    const points = (0, import_walks.routePoints)(msg.points);
    if (!points) {
      return "invalid";
    }
    const house = this.host.house();
    const own = this.planRoomOf(route.room);
    const elsewhere = (p) => {
      const at = house && (0, import_house_plan.roomAt)(house, p, start.floor);
      return !!at && at.id !== (own == null ? void 0 : own.id) && !(own && (0, import_house_plan.nearestOnPolygon)(p, own.points).distance <= WALL_REACH);
    };
    if (points.some(elsewhere)) {
      return "otherRoom";
    }
    const before = this.routeOf(route.room);
    this.data.routes = [...((_a = this.data.routes) != null ? _a : []).filter((r) => r !== before), { ...route, points }];
    this.store(false);
    return void 0;
  }
  routeDelete(msg) {
    var _a;
    const route = this.routeOf(text(msg.room));
    if (!route) {
      return "invalid";
    }
    this.data.routes = (_a = this.data.routes) == null ? void 0 : _a.filter((r) => r !== route);
    this.store(false);
    return void 0;
  }
  /**
   * Proposal for a route, nothing is stored.
   *
   * @param msg as for routeSave, without the waypoints
   * @returns the proposal, no points without an outline of the room; or an error
   */
  routeSuggest(msg) {
    var _a, _b;
    const from = this.routeStart(msg);
    if (typeof from === "string") {
      return from;
    }
    const { route, start } = from;
    const outline = this.planRoomOf(route.room);
    const house = this.host.house();
    const here = (items = []) => items.filter((i) => i.floor === (outline == null ? void 0 : outline.floor));
    const furniture = here([...(_a = house == null ? void 0 : house.obstacles) != null ? _a : [], ...(_b = house == null ? void 0 : house.furniture) != null ? _b : []]).filter(import_route.blocksWay);
    let points = [];
    for (const blocks of [furniture, here(house == null ? void 0 : house.obstacles), []]) {
      points = outline ? (0, import_route.suggestRoute)(
        outline.points,
        [start.x, start.y],
        blocks.map((f) => f.points),
        here(house == null ? void 0 : house.walls)
      ) : [];
      if (points.length) {
        break;
      }
    }
    return { ...route, points };
  }
  /**
   * Place and room of a point. The floor plan knows better than the choice in which room the place lies.
   *
   * @param msg x, y, floor and room as chosen by the user
   * @returns the place or why it cannot be used
   */
  placeOf(msg) {
    var _a, _b, _c, _d, _e;
    const x = (0, import_walks.coordinate)(msg.x);
    const y = (0, import_walks.coordinate)(msg.y);
    if (x === void 0 || y === void 0) {
      return "invalid";
    }
    const house = this.host.house();
    const floor = ((_a = house == null ? void 0 : house.floors) == null ? void 0 : _a.some((f) => f.id === msg.floor)) ? msg.floor : this.floorOf(text(msg.room));
    const planRoom = house && (0, import_house_plan.roomAt)(house, [x, y], floor);
    const room = (_d = planRoom && ((_c = (_b = this.planRooms()) == null ? void 0 : _b.find((r) => r.id === planRoom.id)) == null ? void 0 : _c.room)) != null ? _d : text(msg.room);
    if (!this.data.rooms.some((r) => r.id === room) || ((_e = this.knownFloorOf(room)) != null ? _e : floor) !== floor) {
      return "noRoom";
    }
    return { room, x, y, ...floor ? { floor } : {} };
  }
  /**
   * A place that has to lie in a certain room.
   *
   * @param room the room
   * @param msg x, y, floor
   * @returns the place or why it cannot be used
   */
  placeInside(room, msg) {
    const place = this.placeOf({ ...msg, room });
    if (typeof place === "string") {
      return place === "noRoom" ? "otherRoom" : place;
    }
    const house = this.host.house();
    const own = this.planRoomOf(room);
    const at = house && (0, import_house_plan.roomAt)(house, [place.x, place.y], place.floor);
    return this.canonical(place.room) !== this.canonical(room) || own && at && at.id !== own.id ? "otherRoom" : place;
  }
  /**
   * The user was at another place than marked: the values stay, only the place is corrected.
   *
   * @param msg id, x, y
   * @returns error
   */
  movePoint(msg) {
    const point = this.data.points.find((p) => p.id === msg.id);
    if (!point) {
      return "invalid";
    }
    const place = this.placeOf({ ...msg, room: point.room });
    if (typeof place === "string") {
      return place;
    }
    const mark = new Set((0, import_same_mark.groupMarks)(this.data.points).find((g) => g.includes(point)));
    this.data.points = this.data.points.map((p) => mark.has(p) ? { ...p, ...place } : p);
    this.pruneRoutes();
    this.host.log.debug(`Learned point ${point.id} moved to ${place.room} [${place.x},${place.y}]`);
    this.store();
    this.host.changed();
    return void 0;
  }
  /**
   * By hand for all devices, also for those with a decision of their own.
   *
   * @param enabled use the learned rooms
   * @returns error
   */
  enable(enabled) {
    var _a, _b;
    if (enabled && !this.chosen.enough) {
      return "notEnough";
    }
    if (enabled !== this.data.enabled || ((_a = this.data.devices) == null ? void 0 : _a.some((d) => d.on !== enabled))) {
      this.data.enabled = enabled;
      this.data.devices = (_b = this.data.devices) == null ? void 0 : _b.map((d) => d.on === enabled ? d : { ...d, on: enabled, by: "user" });
      if (!enabled) {
        this.data.auto = false;
      }
      this.host.log.info(`Learned points are ${enabled ? "used" : "no longer used"} for rooms and positions`);
      this.store();
      this.host.changed();
    }
    return void 0;
  }
  /**
   * By hand for one device.
   *
   * @param msg device, enabled
   * @returns error
   */
  enableDevice(msg) {
    const device = text(msg.device);
    if (!device) {
      return "noDevice";
    }
    if (typeof msg.enabled !== "boolean") {
      return "invalid";
    }
    if (msg.enabled && !this.all.enough) {
      return "notLearned";
    }
    this.decideFor({ device, on: msg.enabled, by: "user" });
    return void 0;
  }
  decideFor(use) {
    var _a;
    this.data.devices = [...((_a = this.data.devices) != null ? _a : []).filter((d) => d.device !== use.device), use];
    this.host.log.info(
      `Learned points and walks are ${use.on ? "used" : "not used"} for the rooms of ${use.device}${use.by === "test" ? ": all rooms were tested" : ""}`
    );
    this.store();
    this.host.changed();
  }
  skip(msg) {
    var _a, _b, _c;
    const room = this.data.rooms.find((r) => r.id === msg.room);
    if (!room) {
      return "noRoom";
    }
    const count = this.data.points.filter((p) => p.room === room.id).length;
    const replaces = (_c = (_a = this.data.pending) == null ? void 0 : _a.replaces) != null ? _c : (_b = this.data.recording) == null ? void 0 : _b.replaces;
    if (!replaces) {
      room.target = Math.max(count, room.target - 1);
    }
    this.data.pending = void 0;
    this.data.recording = void 0;
    this.store(false);
    return void 0;
  }
  // ---------------------------------------------------------------- recording
  start(msg) {
    var _a;
    if (this.recording || this.walking) {
      return "busy";
    }
    if (this.testing) {
      return "testRunning";
    }
    this.last = void 0;
    const device = text(msg.device);
    if (!device) {
      return "noDevice";
    }
    const old = msg.replaces === void 0 ? void 0 : this.data.points.find((p) => p.id === msg.replaces);
    if (msg.replaces !== void 0 && !old) {
      return "invalid";
    }
    if (old && old.device !== device) {
      return "otherDevice";
    }
    const chosen = old && msg.x === void 0 ? old : this.placeOf(old ? { ...msg, room: old.room } : msg);
    if (typeof chosen === "string") {
      return chosen;
    }
    const { room, x, y, floor } = chosen;
    if (msg.z !== void 0 && msg.z !== null && pointHeight(msg.z) === void 0) {
      return "invalid";
    }
    const z = (_a = pointHeight(msg.z)) != null ? _a : old == null ? void 0 : old.z;
    if (!old && this.data.points.length >= MAX_POINTS) {
      return "tooMany";
    }
    const start = this.host.now();
    const place = {
      room,
      x,
      y,
      ...floor ? { floor } : {},
      ...z === void 0 ? {} : { z },
      ...old ? { replaces: old.id } : {}
    };
    const recording = { ...place, device, start, end: start + RECORD_MS, samples: [] };
    this.recording = recording;
    this.data.pending = void 0;
    this.data.recording = { ...place, device };
    this.store(false);
    this.host.log.debug(`Learning ${room} [${x},${y}] with ${device}: recording started`);
    this.host.later(() => this.finish(recording), RECORD_MS + 1500);
    return void 0;
  }
  cancel() {
    this.recording = void 0;
    this.data.recording = void 0;
    this.store(false);
  }
  finish(recording) {
    if (this.recording !== recording) {
      return;
    }
    this.recording = void 0;
    this.data.recording = void 0;
    const { room, x, y, floor, z, device, start, end, samples, replaces } = recording;
    const working = this.tracker.receiverIds.filter((r) => this.tracker.onlineSince(r, start));
    const { signals, quality } = summarize(samples, start, end, working);
    for (const [receiver, signal] of Object.entries(signals)) {
      const limit = this.tracker.floor(device, receiver);
      if (limit !== void 0) {
        signal.floor = limit;
      }
    }
    this.data.pending = {
      id: replaces != null ? replaces : `p${start.toString(36)}`,
      room,
      x,
      y,
      ...floor ? { floor } : {},
      ...z === void 0 ? {} : { z },
      signals,
      quality,
      time: end,
      device,
      ...replaces ? { replaces } : {}
    };
    this.accept({});
    this.last = { id: replaces != null ? replaces : `p${start.toString(36)}`, room, quality, signals, replaced: !!replaces };
    this.host.log.debug(
      `Learning ${room} [${x},${y}]: ${quality}, ${Object.entries(signals).map(([r, s]) => `${r} ${s.heard ? `${s.rssi} dBm \xB1${s.sd} (${s.n})` : "not heard"}`).join(", ")}`
    );
  }
  accept(msg) {
    const { pending } = this.data;
    if (!pending) {
      return "nothingPending";
    }
    const place = msg.x === void 0 ? pending : this.placeOf({ ...msg, room: pending.room });
    if (typeof place === "string") {
      return place;
    }
    const { replaces, ...recorded } = pending;
    const { room, x, y, floor } = place;
    const point = { ...recorded, room, x, y, ...floor ? { floor } : {} };
    this.data.points = [...this.data.points.filter((p) => p.id !== replaces && p.id !== point.id), point];
    this.data.pending = void 0;
    this.store();
    this.host.changed();
    return void 0;
  }
  // ---------------------------------------------------------------- walks
  walkStart(msg) {
    var _a;
    if (this.recording || this.walking) {
      return "busy";
    }
    if (this.testing) {
      return "testRunning";
    }
    const device = text(msg.device);
    if (!device) {
      return "noDevice";
    }
    const outside = msg.room === import_room_assignment.NOT_HOME;
    const room = outside ? import_room_assignment.NOT_HOME : (_a = this.data.rooms.find((r) => r.id === msg.room)) == null ? void 0 : _a.id;
    if (!room) {
      return "noRoom";
    }
    if (this.storedWalks.length >= import_walks.MAX_WALKS) {
      return "tooMany";
    }
    const anchor = this.walkAnchor(room, msg);
    if (outside && anchor) {
      return "invalid";
    }
    if (typeof anchor === "string") {
      return anchor;
    }
    const now = this.host.now();
    const times = (0, import_walks.walkTimes)(msg, now);
    if (!times) {
      return "invalid";
    }
    const { start, end } = times;
    const walking = {
      room,
      device,
      note: (0, import_walks.walkNote)(msg.note),
      start,
      end,
      samples: /* @__PURE__ */ new Map(),
      smoothed: /* @__PURE__ */ new Set(),
      count: 0,
      decisions: [],
      marks: [],
      ...anchor ? { anchor } : {},
      steps: []
    };
    this.walking = walking;
    this.data.walking = { room, device, start };
    if (!outside) {
      this.data.weak = true;
    }
    this.store(false);
    this.host.boost(true);
    this.host.log.debug(
      `Walk in ${room} with ${device}: starts in ${(start - now) / 1e3} s, at most ${(end - start) / 1e3} s`
    );
    this.host.later(
      () => {
        if (this.walking === walking) {
          this.finishWalk(walking, end);
        }
      },
      end - now + 1500
    );
    return void 0;
  }
  /**
   * Start of a guided walk, on the stored route of its room.
   *
   * @param room the room
   * @param msg point (id of a learned point) or x, y, floor; height
   * @returns undefined for a free walk, or why the walk cannot be guided
   */
  walkAnchor(room, msg) {
    const byPoint = msg.point !== void 0 && msg.point !== "";
    if (!byPoint && msg.x === void 0 && msg.y === void 0) {
      return void 0;
    }
    const from = this.routeStart({ ...msg, room, anchor: byPoint ? msg.point : void 0 });
    if (typeof from === "string") {
      return from;
    }
    const route = this.routeOf(room);
    const start = route && this.startOf(route);
    if (!start || (byPoint ? route.anchor !== msg.point : !(0, import_same_mark.sameMark)(start, from.start))) {
      return "noRoute";
    }
    const height = (0, import_walks.carryHeight)(msg.height);
    if (height === void 0) {
      return "invalid";
    }
    return {
      ...route.anchor === void 0 ? {} : { point: route.anchor },
      ...start,
      route: route.points.map(([x, y]) => [x, y]),
      height
    };
  }
  walkStop() {
    const walking = this.walking;
    if (!walking) {
      return void 0;
    }
    const now = this.host.now();
    if (now - walking.start < import_walks.WALK_MIN_MS) {
      this.endWalk();
      return "tooShort";
    }
    this.finishWalk(walking, Math.min(now, walking.end));
    return void 0;
  }
  /** Every end of a walk goes through here. */
  stopWalking() {
    if (!this.walking) {
      return false;
    }
    this.walking = void 0;
    this.revision++;
    this.host.boost(false);
    return true;
  }
  /** Every end but a restart: there is nothing left to report. */
  endWalk() {
    if (this.stopWalking()) {
      this.forgetLostWalk();
    }
  }
  forgetLostWalk() {
    if (this.data.walking && !this.walking) {
      this.data.walking = void 0;
      this.store(false);
    }
  }
  /**
   * Time within the walk, for what the user says meanwhile.
   *
   * @param walking the walk
   * @returns ms since its start, undefined if it did not start yet
   */
  walkedMs(walking) {
    const now = this.host.now();
    return now < walking.start ? void 0 : Math.min(now, walking.end) - walking.start;
  }
  /**
   * The user says where the device is now.
   *
   * @param msg x, y, floor
   * @returns error
   */
  walkMark(msg) {
    const walking = this.walking;
    const time = walking && this.walkedMs(walking);
    if (!walking || time === void 0) {
      return "invalid";
    }
    if (walking.marks.length >= import_walks.WALK_MAX_MARKS) {
      return "tooMany";
    }
    const place = walking.room === import_room_assignment.NOT_HOME ? "invalid" : this.placeInside(walking.room, msg);
    if (typeof place === "string") {
      return place;
    }
    walking.marks.push([time, place.x, place.y]);
    return void 0;
  }
  walkUnmark() {
    if (!this.walking) {
      return "invalid";
    }
    this.walking.marks.pop();
    return void 0;
  }
  /**
   * Hint of the user, no order is expected. Rounds are only made of "lying" hints and of marks at the anchor (see
   * roundsOf in walk-places.ts): without both, a guided walk has no places along its route. Only how long the device
   * lies around such a moment is found in the signals.
   *
   * @param msg kind
   * @returns error
   */
  walkStep(msg) {
    const walking = this.walking;
    const time = walking && this.walkedMs(walking);
    const kind = msg.kind;
    if (!walking || time === void 0 || !import_walks.WALK_STEP_KINDS.includes(kind)) {
      return "invalid";
    }
    if (walking.steps.length >= import_walks.WALK_MAX_STEPS) {
      return "tooMany";
    }
    walking.steps.push([time, kind]);
    return void 0;
  }
  finishWalk(walking, end) {
    this.endWalk();
    const { room, device, note, start, samples, smoothed, count, decisions, marks, anchor, steps } = walking;
    const floors = this.tracker.receiverIds.map((r) => [r, this.tracker.floor(device, r)]).filter((entry) => entry[1] !== void 0);
    const walk = {
      version: 1,
      id: `w${start.toString(36)}`,
      room,
      device,
      start,
      end,
      ...note ? { note } : {},
      working: this.tracker.receiverIds.filter((r) => this.tracker.onlineSince(r, start)),
      smoothed: [...smoothed],
      ...floors.length ? { floors: Object.fromEntries(floors) } : {},
      // panels send their values with their own time: not necessarily in order
      samples: Object.fromEntries([...samples].map(([r, list]) => [r, list.sort((a, b) => a[0] - b[0])])),
      ...decisions.length ? { decisions } : {},
      ...marks.length ? { marks } : {},
      ...anchor ? { anchor } : {},
      ...steps.length ? { steps } : {}
    };
    this.storedWalks.push((0, import_walk_places.walkHead)(walk));
    this.host.saveWalk(walk);
    this.walksChanged(room);
    this.host.log.debug(
      `Walk in ${room} with ${device}: ${count} reports in ${Math.round((end - start) / 1e3)} s`
    );
  }
  walkDelete(msg) {
    const walk = this.storedWalks.find((w) => w.id === msg.id);
    if (!walk) {
      return "invalid";
    }
    this.deleteWalks((w) => w.id === msg.id);
    if (this.data.tests) {
      this.host.save(this.data);
    }
    this.walksChanged(walk.room);
    return void 0;
  }
  deleteWalks(which) {
    const gone = this.storedWalks.filter(which);
    if (!gone.length) {
      return;
    }
    this.storedWalks = this.storedWalks.filter((w) => !gone.includes(w));
    this.revision++;
    for (const walk of gone) {
      this.host.deleteWalk(walk.id);
      this.outdateTests(walk.room, walk.end);
    }
  }
  // ---------------------------------------------------------------- final test, see room-test.ts
  /**
   * Learned room a receiver belongs to.
   *
   * @param id receiver or learned room
   * @returns the learned room that stands for all with the same ioBroker room or room of the plan, else the id itself
   */
  belongsTo(id) {
    const room = this.canonical(id);
    if (this.data.rooms.some((r) => r.id === room)) {
      return room;
    }
    const plan = this.planRoomOf(id);
    const learned = plan && this.data.rooms.find((r) => this.planRoomOf(r.id) === plan);
    return learned ? this.canonical(learned.id) : id;
  }
  /**
   * Learned rooms with a recording.
   *
   * @returns ids, one for all rooms that are the same
   */
  recordedRooms() {
    const known = new Set(this.data.rooms.map((r) => r.id));
    return new Set(
      [...this.data.points, ...this.storedWalks].filter((p) => known.has(p.room)).map((p) => this.canonical(p.room))
    );
  }
  testStart(msg) {
    var _a;
    if (this.recording || this.walking) {
      return "busy";
    }
    if (this.testing) {
      return "testRunning";
    }
    const device = text(msg.device);
    if (!device) {
      return "noDevice";
    }
    const room = (_a = this.data.rooms.find((r) => r.id === msg.room)) == null ? void 0 : _a.id;
    if (!room) {
      return "noRoom";
    }
    if (this.setup.online < import_fingerprint.MIN_RECEIVERS) {
      return "tooFewReceivers";
    }
    if (!this.recordedRooms().has(this.canonical(room))) {
      return "roomNotLearned";
    }
    if (!this.all.enough) {
      return "notLearned";
    }
    const start = this.host.now();
    const floors = this.tracker.receiverIds.flatMap((r) => {
      const floor = this.tracker.floor(device, r);
      return floor === void 0 ? [] : [[r, floor]];
    });
    const record = {
      version: 1,
      id: `t${start.toString(36)}`,
      room,
      device,
      start,
      stillUntil: import_room_test.TEST_LEAD_MS + import_room_test.TEST_STILL_MS,
      receivers: [...this.tracker.receiverIds],
      places: {},
      smoothed: [],
      ...floors.length ? { floors: Object.fromEntries(floors) } : {},
      reports: [],
      online: [],
      ticks: []
    };
    const testing = { room, device, start, record, run: this.runOf(record) };
    this.testing = testing;
    this.testFailed = void 0;
    this.host.log.debug(`Test of ${room} with ${device}: started`);
    this.testTick(testing);
    return void 0;
  }
  /**
   * Evaluate the device under test like decide() does, with everything that was recorded, switched on or not.
   *
   * @param testing the test
   */
  testTick(testing) {
    if (this.testing !== testing) {
      return;
    }
    const now = this.host.now();
    (0, import_test_record.noteTick)(testing.record, now, this.host.roomByDistance(testing.device), this.tracker);
    testing.run.step();
    if (now >= testing.start + import_room_test.TEST_LEAD_MS + import_room_test.TEST_STILL_MS + import_room_test.TEST_CARRIED_MS) {
      this.finishTest(testing);
    } else {
      this.host.later(() => this.testTick(testing), import_room_test.TEST_TICK_MS);
    }
  }
  /**
   * Evaluation of a test, while it runs or later: the same reports and the same learned rooms give the same result.
   *
   * @param record its raw values
   * @returns the evaluation, nothing of it is done yet
   */
  runOf(record) {
    return new import_test_record.TestRun(record, this.tracker, this.options, {
      match: (signals) => this.modelFor(record.device, this.all).match(signals),
      roomOf: (id) => this.belongsTo(id)
    });
  }
  finishTest({ room: tested, device, record, run, mixed }) {
    var _a, _b;
    this.testing = void 0;
    const { tally } = run;
    const { result } = tally;
    if (!result) {
      this.testFailed = { device, room: tested, error: "learnError_notHeard", part: tally.unheard };
      this.host.log.debug(
        `Test of ${tested} with ${device}: received only ${tally.heard} of ${tally.ticks} times${tally.unheard === "still" ? ", too rarely while it lay" : ""}`
      );
      return;
    }
    const room = this.canonical(tested);
    const same = (t) => t.device === device && this.canonical(t.room) === room;
    const verdict = (0, import_room_test.verdictOf)(result, this.walksOf({ room, device }), (_a = this.data.tests) == null ? void 0 : _a.find(same));
    this.data.tests = [
      ...((_b = this.data.tests) != null ? _b : []).filter((t) => !same(t)),
      { device, room, time: this.host.now(), ...result, verdict, record: record.id }
    ];
    record.places = this.receiverPlaces();
    this.records.set(record.id, record);
    this.host.saveTest(record);
    this.pruneRecords();
    this.host.log.info(
      `Test of ${room} with ${device}: recognised ${recognised(result)}, by the nearest receiver ${percent(result.nearest)}${result.confused ? `, taken for ${result.confused} most often` : ""}`
    );
    this.store(false);
    if (mixed) {
      this.recalculateLater();
    }
    if (this.recalculation === "idle") {
      this.enableTested(device);
    }
  }
  recordOf(test) {
    return test.record === void 0 ? void 0 : this.records.get(test.record);
  }
  /** Only the raw values of the last test per device and room are kept. */
  pruneRecords() {
    var _a;
    for (const id of [...this.records.keys()]) {
      if (!((_a = this.data.tests) == null ? void 0 : _a.some((t) => t.record === id))) {
        this.records.delete(id);
        this.host.deleteTest(id);
      }
    }
  }
  receiverPlaces() {
    return Object.fromEntries(
      this.host.receivers().flatMap(
        ({ id, position, floor }) => position ? [[id, { x: position[0], y: position[1], ...floor ? { floor } : {} }]] : []
      )
    );
  }
  /** What the tests are compared with was changed: evaluate them again, once for a series of changes. */
  recalculateLater() {
    var _a;
    if (this.testing) {
      this.testing.mixed = true;
    }
    if (this.recalculation === "running") {
      this.recalculation = "again";
    } else if (this.recalculation === "idle" && ((_a = this.data.tests) == null ? void 0 : _a.some((t) => this.recordOf(t)))) {
      this.recalculation = "due";
      this.host.later(() => {
        this.recalculate().catch((e) => {
          this.recalculation = "idle";
          this.host.log.warn(`Evaluating the tests again failed: ${e}`);
        });
      }, CALIBRATE_DELAY_MS);
    }
  }
  /** Evaluate the stored tests with what is learned now, in small steps: the adapter goes on working in between. */
  async recalculate() {
    var _a, _b, _c;
    this.recalculation = "running";
    const again = () => this.recalculation === "again";
    const results = [];
    for (const test of (_a = this.data.tests) != null ? _a : []) {
      const record = this.recordOf(test);
      if (!record || this.isOutdated(test)) {
        continue;
      }
      const run = this.runOf(record);
      do {
        await new Promise((resolve) => setImmediate(resolve));
        if (this.stopped) {
          return;
        }
      } while (!again() && run.step());
      const { result } = run.tally;
      if (result) {
        results.push([test, result]);
      }
    }
    const repeat = again();
    this.recalculation = "idle";
    if (repeat) {
      this.recalculateLater();
      return;
    }
    let changed = false;
    for (const [test, result] of results) {
      if (!((_b = this.data.tests) == null ? void 0 : _b.includes(test))) {
        continue;
      }
      const shares2 = (0, import_room_test.sharesAgain)(result, test);
      const after = { ...test, ...shares2, verdict: (0, import_room_test.verdictAgain)(shares2, this.walksOf(test), test) };
      if (!shares2.confused) {
        delete after.confused;
      }
      if (!(0, import_node_util.isDeepStrictEqual)(after, test)) {
        this.host.log.debug(
          `Test of ${test.room} with ${test.device} evaluated again: recognised ${recognised(after)}, was ${recognised(test)}`
        );
        this.data.tests = this.data.tests.map((t) => t === test ? after : t);
        changed = true;
      }
    }
    if (changed) {
      this.store(false);
    }
    if (this.setup.online >= import_fingerprint.MIN_RECEIVERS) {
      for (const device of new Set((_c = this.data.tests) == null ? void 0 : _c.map((t) => t.device))) {
        this.enableTested(device);
      }
    }
  }
  walksOf(test) {
    const room = this.canonical(test.room);
    return this.storedWalks.filter((w) => w.device === test.device && this.canonical(w.room) === room).length;
  }
  /**
   * After the final test the learned rooms are switched on for the device, if they are better for it than the nearest
   * receiver. What was switched off by hand stays off, the admin only offers it.
   *
   * @param device the device that was tested
   */
  enableTested(device) {
    const use = this.useOf(device);
    const allowed = !use && (this.data.enabled || this.data.auto === true);
    if (allowed && (0, import_room_test.isReady)(this.roomStates(device).map((r) => r.state))) {
      this.decideFor({ device, on: true, by: "test" });
    }
  }
  /**
   * What is missing before the learned rooms are switched on for a device.
   *
   * @param device cleaned device id
   * @param recorded rooms with recordings
   * @returns every learned room and every receiver without one; rooms that are the same count once
   */
  roomStates(device, recorded = this.recordedRooms()) {
    var _a;
    const tested = ((_a = this.data.tests) != null ? _a : []).filter((t) => t.device === device);
    const receivers = [...this.tracker.receiverIds, ...tested.flatMap((t) => {
      var _a2, _b;
      return (_b = (_a2 = this.usableRecord(t)) == null ? void 0 : _a2.receivers) != null ? _b : [];
    })];
    const rooms = /* @__PURE__ */ new Set([
      ...this.data.rooms.map((r) => this.canonical(r.id)),
      ...receivers.map((r) => this.belongsTo(r))
    ]);
    return [...rooms].map((room) => {
      var _a2;
      const test = (_a2 = this.data.tests) == null ? void 0 : _a2.find((t) => t.device === device && this.canonical(t.room) === room);
      return { room, state: (0, import_room_test.roomState)(recorded.has(room), test, !!test && this.isOutdated(test)) };
    });
  }
  /**
   * Use of the learned rooms per device, for the admin.
   *
   * @param device device chosen in the admin
   * @returns this one and all with recordings, tests or a decision of their own
   */
  deviceStates(device) {
    const { devices = [], tests = [], points } = this.data;
    const walks = this.storedWalks.filter((w) => w.room !== import_room_assignment.NOT_HOME);
    const known = new Set([...devices, ...tests, ...points, ...walks].map((d) => d.device));
    if (device) {
      known.add(device);
    }
    known.delete("");
    const recorded = this.recordedRooms();
    return [...known].map((id) => {
      var _a;
      const use = this.useOf(id);
      const on = !!this.learnedFor(id);
      const rooms = this.roomStates(id, recorded);
      const ready = (0, import_room_test.isReady)(rooms.map((r) => r.state));
      return {
        device: id,
        on,
        by: (_a = use == null ? void 0 : use.by) != null ? _a : this.data.enabled ? "all" : void 0,
        ready,
        offer: ready && !on,
        rooms
      };
    });
  }
  testStatus({ room, device, start, run: { tally } }, now) {
    const until = (ms) => Math.max(Math.ceil((start + ms - now) / 1e3), 0);
    const still = import_room_test.TEST_LEAD_MS + import_room_test.TEST_STILL_MS;
    const end = still + import_room_test.TEST_CARRIED_MS;
    const phase = now < start + import_room_test.TEST_LEAD_MS ? { phase: "lead", remaining: until(import_room_test.TEST_LEAD_MS), total: import_room_test.TEST_LEAD_MS / 1e3 } : now < start + still ? { phase: "still", remaining: until(still), total: import_room_test.TEST_STILL_MS / 1e3 } : { phase: "carried", remaining: until(end), total: import_room_test.TEST_CARRIED_MS / 1e3 };
    return {
      room,
      device,
      ...phase,
      remainingAll: until(end),
      heard: tally.heard,
      learned: tally.learned,
      nearest: tally.nearest
    };
  }
  /**
   * @param test a stored result
   * @returns its raw values, undefined as well if they cannot stand for it any more
   */
  usableRecord(test) {
    return test.stale ? void 0 : this.recordOf(test);
  }
  /**
   * The result is not true any more and cannot be calculated again: the receivers are not the same as in the test, or
   * its raw values are missing and something was recorded since. Every room competes with every other one.
   *
   * @param test the result
   * @returns true if the room should be tested again
   */
  isOutdated(test) {
    const record = this.usableRecord(test);
    if (record) {
      return !this.all.enough || (0, import_test_record.receiversChanged)(record, this.tracker.receiverIds, this.receiverPlaces());
    }
    const known = new Set(this.data.rooms.map((r) => r.id));
    return test.stale === true || this.data.points.some((p) => p.time > test.time) || this.storedWalks.some((w) => w.end > test.time && known.has(w.room));
  }
  /**
   * A recording is deleted: tests of its room that were made with it say nothing any more, unless they can be evaluated
   * again.
   *
   * @param room room of the recording
   * @param recorded time of the recording
   */
  outdateTests(room, recorded) {
    var _a;
    for (const test of (_a = this.data.tests) != null ? _a : []) {
      const made = test.time >= recorded && this.canonical(test.room) === this.canonical(room);
      if (made && !this.recordOf(test)) {
        test.stale = true;
      }
    }
  }
  dropTests(room) {
    var _a;
    this.data.tests = (_a = this.data.tests) == null ? void 0 : _a.filter((t) => t.room !== room);
    this.pruneRecords();
  }
  moveTests(from, to) {
    var _a, _b;
    for (const test of (_a = this.data.tests) != null ? _a : []) {
      test.room = test.room === from ? to : test.room;
      (0, import_room_test.renameConfused)(test, from, to);
      const record = this.recordOf(test);
      if (record && record.room !== test.room) {
        record.room = test.room;
        this.host.saveTest(record);
      }
    }
    if (((_b = this.testing) == null ? void 0 : _b.record.room) === from) {
      this.testing.record.room = to;
    }
  }
  renameInTests(from, to) {
    var _a;
    for (const test of (_a = this.data.tests) != null ? _a : []) {
      const record = this.recordOf(test);
      const renamed = record && (0, import_test_record.renameInRecord)(record, from, to);
      if (renamed) {
        this.host.saveTest(record);
      }
      if (renamed === "both") {
        test.stale = true;
        this.store(false);
      }
    }
    if (this.testing) {
      (0, import_test_record.renameInRecord)(this.testing.record, from, to);
    }
  }
  /**
   * The receivers follow the walls of a corrected plan, that does not mean that they were moved.
   *
   * @param plan comparison of the plan before and after
   */
  followTests(plan) {
    for (const record of this.records.values()) {
      for (const [receiver, { x, y, floor }] of Object.entries(record.places)) {
        const moved = plan.follow([x, y], floor);
        const place = { x: moved.point[0], y: moved.point[1] };
        record.places[receiver] = { ...place, ...moved.floor === void 0 ? {} : { floor: moved.floor } };
      }
      this.host.saveTest(record);
    }
  }
  // ---------------------------------------------------------------- check
  /**
   * Leave out every point once and look what the others say about it. With a floor plan this takes some time, therefore
   * the adapter goes on working in between.
   *
   * @returns the result, with a floor plan also with and without walls
   */
  async check() {
    if (!this.ready) {
      return { error: "learnError_notReady" };
    }
    const walls = this.host.houseOptions().walls === true;
    const check = await this.checkVariant(walls);
    const places = this.host.house() && !this.host.houseOptions().onlyPoints;
    if (places && this.data.rooms.some((r) => this.planRoomOf(r.id)) && check.points.length) {
      const other = await this.checkVariant(!walls);
      const summary = (c) => {
        const checked = c.points.filter((p) => p.found !== void 0);
        return {
          right: checked.filter((p) => p.found === p.room).length,
          total: checked.length,
          error: c.error
        };
      };
      check.plan = {
        walls: summary(walls ? check : other),
        noWalls: summary(walls ? other : check)
      };
    }
    return { check };
  }
  async checkVariant(walls) {
    const points = this.groupedPoints;
    const rooms = this.data.rooms.filter((r) => this.canonical(r.id) === r.id);
    const house = this.host.house();
    const count = (room) => points.filter((p) => p.room === room).length;
    const places = !this.host.houseOptions().onlyPoints;
    const checkable = (room) => count(room) > 1 || places && !!this.planRoomOf(room);
    const all = [...points, ...this.checked.walkPoints];
    const plain = house ? void 0 : new import_fingerprint.FingerprintModel(all);
    const every = Math.max(Math.ceil(points.length / CHECK_POINTS), 1);
    const pairs = /* @__PURE__ */ new Map();
    const note = (a, b, kind) => {
      var _a;
      const pair = a < b ? [a, b] : [b, a];
      const entry = (_a = pairs.get(pair.join("|"))) != null ? _a : { rooms: pair, count: 0, narrow: 0 };
      entry[kind]++;
      pairs.set(pair.join("|"), entry);
    };
    const errors = [];
    const result = [];
    for (const [i, p] of points.entries()) {
      let match;
      if (checkable(p.room) && i % every === 0) {
        if (house) {
          await new Promise((resolve) => setImmediate(resolve));
          const others = all.filter((o) => o !== p);
          match = this.createModel(others, walls, CHECK_CELL_SIZE).match(p.signals);
        } else {
          match = plain == null ? void 0 : plain.match(p.signals, p.id);
        }
      }
      const best = match == null ? void 0 : match.rooms[0];
      if (!match || !best) {
        result.push({ id: p.id, room: p.room });
        continue;
      }
      const position = match.estimate(best.room);
      const error = position && round1(Math.hypot(position.x - p.x, position.y - p.y));
      if (error !== void 0) {
        errors.push(error);
      }
      const second = match.rooms[1];
      const narrow = best.room === p.room && second && second.deviation < best.deviation * NARROW ? second.room : void 0;
      if (best.room !== p.room) {
        note(p.room, best.room, "count");
      } else if (narrow) {
        note(p.room, narrow, "narrow");
      }
      result.push({ id: p.id, room: p.room, found: best.room, error, narrow });
    }
    errors.sort((a, b) => a - b);
    const receivers = this.tracker.receiverIds.filter((r) => this.tracker.isOnline(r));
    return {
      points: result,
      confused: [...pairs.values()].sort((a, b) => b.count - a.count || b.narrow - a.narrow),
      single: rooms.filter((r) => count(r.id) === 1 && !checkable(r.id)).map((r) => r.id),
      empty: rooms.filter((r) => count(r.id) === 0).map((r) => r.id),
      unknownReceivers: receivers.map((receiver) => ({ receiver, points: points.filter((p) => !p.signals[receiver]).length })).filter((r) => r.points > 0),
      error: errors.length ? errors[errors.length >> 1] : void 0
    };
  }
}
function shares(result) {
  const best = result.rooms[0].deviation;
  const weights = result.rooms.map((r) => Math.exp(-result.receivers * (r.deviation ** 2 - best ** 2)));
  const total = weights.reduce((sum, w) => sum + w, 0);
  return result.rooms.slice(0, 4).map((r, i) => ({ room: r.room, fit: Math.round(100 * (0, import_fingerprint.trustOf)(best) * weights[i] / total) }));
}
function positionOf(estimate) {
  return estimate ? {
    position: [round1(estimate.x * 10) / 10, round1(estimate.y * 10) / 10],
    uncertainty: round1(estimate.uncertainty)
  } : {};
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  Learning,
  RAW_MS,
  RECORD_MS,
  parseLearnData,
  summarize
});
//# sourceMappingURL=learning.js.map
