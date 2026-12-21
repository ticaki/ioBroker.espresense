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
  RECORD_MS: () => RECORD_MS,
  parseLearnData: () => parseLearnData,
  summarize: () => summarize
});
module.exports = __toCommonJS(learning_exports);
var import_fingerprint = require("./fingerprint");
var import_device_calibration = require("./device-calibration");
var import_extrapolate = require("./extrapolate");
var import_wall_model = require("./wall-model");
var import_house_plan = require("./house-plan");
var import_learned_room = require("./learned-room");
var import_room_assignment = require("./room-assignment");
var import_rssi_filter = require("./rssi-filter");
const RECORD_MS = 6e4;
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
const CHECK_POINTS = 60;
const CHECK_CELL_SIZE = 0.75;
const WALL_REACH = 0.3;
const SMALL_AREA = 1.5;
function sameName(room, other) {
  const words = (v) => v.toLowerCase().replace(/ae/g, "\xE4").replace(/oe/g, "\xF6").replace(/ue/g, "\xFC").split(/[^\p{L}\p{N}]+/u).filter((w) => w && w !== "nspanel");
  return words(room).join(" ") === words(other).join(" ");
}
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const coordinate = (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e3 ? Math.round(v * 100) / 100 : void 0;
const text = (v) => typeof v === "string" ? v.trim().slice(0, 100) : "";
const round1 = (v) => Math.round(v * 10) / 10;
function positionsOf(steps, signature) {
  return steps.map((step) => {
    const diffs = Object.entries(signature).flatMap(([r, mean]) => {
      const s = step == null ? void 0 : step[r];
      return (s == null ? void 0 : s.heard) ? [s.rssi - mean] : [];
    });
    return {
      diff: diffs.length ? round1(diffs.reduce((a, b) => a + b, 0) / diffs.length) : 0,
      heard: diffs.length
    };
  });
}
function shifted(signals, db) {
  if (!db) {
    return signals;
  }
  return Object.fromEntries(
    Object.entries(signals).map(([r, s]) => [r, s.heard ? { ...s, rssi: round1(s.rssi + db) } : s])
  );
}
const SIZES = ["small", "medium", "large"];
const STEPS = ["prepare", "rooms", "record", "check", "enable"];
const emptyData = () => ({ version: 1, enabled: false, rooms: [], points: [] });
function parseLearnData(raw) {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.rooms) || !Array.isArray(raw.points)) {
    return void 0;
  }
  const data = emptyData();
  data.enabled = raw.enabled === true;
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
    const [x, y] = [coordinate(p.x), coordinate(p.y)];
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
    }
    return {
      id: text(p.id),
      room: p.room,
      x,
      y,
      ...floorIn(p),
      signals,
      time: Number(p.time) || 0,
      device: text(p.device),
      quality: p.quality === "few" || p.quality === "moved" ? p.quality : "good"
    };
  };
  data.points = raw.points.map(point).filter((p) => p !== void 0);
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
    const [x, y] = [coordinate(raw.recording.x), coordinate(raw.recording.y)];
    if (x !== void 0 && y !== void 0) {
      data.recording = {
        room: raw.recording.room,
        x,
        y,
        ...floorIn(raw.recording),
        device: text(raw.recording.device),
        ...replacesOf(raw.recording)
      };
    }
  }
  const calibrations = (0, import_device_calibration.parseCalibrations)(raw.calibrations);
  if (Object.keys(calibrations).length) {
    data.calibrations = calibrations;
  }
  return data;
}
function floorIn(v) {
  return text(v.floor) ? { floor: text(v.floor) } : {};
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
  model = new import_fingerprint.FingerprintModel([]);
  /** influences of the walls, valid for one plan */
  features = /* @__PURE__ */ new Map();
  /** receivers the model without points was made for */
  modelReceivers = 0;
  /** there is a floor without learned points: receivers that appear there change the model */
  openFloor = false;
  recording;
  /** models with the points of other devices converted for one device, see extrapolate.ts */
  models = /* @__PURE__ */ new Map();
  /** factor of the uncertainty, see calibrate() */
  uncertaintyScale = 1;
  calibration = "idle";
  /** the plan was corrected before the learned points were loaded, e.g. while the adapter was not running */
  waitingFollow;
  rooms = /* @__PURE__ */ new Map();
  watched;
  /** one position of the calibration of a device in progress */
  calibrating;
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
    this.data = data != null ? data : emptyData();
    this.rebuild();
    this.ready = true;
    this.revision = Math.floor(this.host.now() / 1e3);
    if (this.data.recording) {
      this.host.log.info("The recording of a point was interrupted by a restart, please repeat it");
    }
    if (this.data.points.length) {
      this.host.log.info(
        `${this.data.points.length} learned points in ${new Set(this.data.points.map((p) => p.room)).size} rooms, ${this.active ? "used for rooms and positions" : "not used"}`
      );
    }
    if (this.waitingFollow) {
      this.followPlan(this.waitingFollow);
      this.waitingFollow = void 0;
    }
    this.houseChanged();
  }
  /** Learned points decide on rooms and positions. */
  get active() {
    return this.model.usable && (this.data.enabled || this.withoutPoints && !this.learned);
  }
  /** Enough was learned to do without the plan. */
  get learned() {
    const points = this.groupedPoints;
    return points.length >= import_fingerprint.MIN_POINTS && new Set(points.map((p) => p.room)).size >= import_fingerprint.MIN_ROOMS;
  }
  /** The user allowed to use the plan before anything was learned. */
  get withoutPoints() {
    return !!this.host.house() && this.host.houseOptions().withoutPoints === true;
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
    var _a, _b, _c;
    return this.active || ((_a = this.recording) == null ? void 0 : _a.device) === device || ((_b = this.calibrating) == null ? void 0 : _b.device) === device || ((_c = this.watched) == null ? void 0 : _c.device) === device && this.host.now() < this.watched.until;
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
    if (!this.wants(device)) {
      return;
    }
    this.tracker.add(device, receiver, report, smoothed);
    const recording = this.recording;
    if ((recording == null ? void 0 : recording.device) === device && report.t >= recording.start && report.t <= recording.end && recording.samples.length < MAX_SAMPLES) {
      recording.samples.push({ ...report, receiver });
    }
    const calibrating = this.calibrating;
    if ((calibrating == null ? void 0 : calibrating.device) === device && report.t >= calibrating.start && report.t <= calibrating.end && calibrating.samples.length < MAX_SAMPLES) {
      calibrating.samples.push({ ...report, receiver });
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
    if ((this.openFloor || this.withoutPoints && !this.learned) && this.tracker.receiverIds.length !== this.modelReceivers) {
      this.rebuild();
    }
    return this.active ? this.evaluate(device, byDistance) : void 0;
  }
  evaluate(device, byDistance) {
    let room = this.rooms.get(device);
    if (!room) {
      room = new import_learned_room.LearnedRoom(this.options);
      this.rooms.set(device, room);
    }
    const live = this.liveOf(device);
    const state = room.update(
      byDistance,
      this.modelFor(device).match(live.signals, void 0, live.offsetMax),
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
  }
  /**
   * Explain the current decision for the log.
   *
   * @param device cleaned device id
   * @param state the decision
   * @returns one line
   */
  explain(device, state) {
    var _a, _b, _c;
    const signals = this.tracker.signals(device);
    const live = this.liveOf(device);
    const result = this.modelFor(device).match(live.signals, void 0, live.offsetMax);
    const heard = Object.entries(signals).map(([r, s]) => `${r} ${s.heard ? Math.round(s.rssi) : "not heard"}`);
    const rooms = result == null ? void 0 : result.rooms.slice(0, 3).map((r) => `${r.room} ${r.deviation.toFixed(2)}`);
    const points = (_a = state.estimate) == null ? void 0 : _a.points.slice(0, 4).map(
      (p) => `${p.point.id} [${p.point.x},${p.point.y}] ${Math.round(p.weight * 100)} % deviation ${p.deviation.toFixed(2)}`
    );
    return `${state.learned ? `room ${state.room}` : "not used"}, trust ${state.trust.toFixed(2)}; signals: ${heard.join(", ") || "none"}; rooms: ${(_b = rooms == null ? void 0 : rooms.join(", ")) != null ? _b : "not comparable"}; points: ${(_c = points == null ? void 0 : points.join(", ")) != null ? _c : "none"}`;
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
   * The room of a receiver got another id.
   *
   * @param from old id
   * @param to new id
   */
  renameReceiver(from, to) {
    const { rooms, points, pending, recording, session } = this.data;
    this.tracker.removeReceiver(from);
    if (!rooms.some((r) => r.id === from) && !points.some((p) => p.signals[from])) {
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
    for (const place of [recording, session, this.recording]) {
      if ((place == null ? void 0 : place.room) === from) {
        place.room = to;
      }
    }
    this.store();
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
    } else if (command === "learnRoomSave") {
      error = this.saveRoom(msg);
    } else if (command === "learnRoomDelete") {
      error = this.deleteRoom(msg);
    } else if (command === "learnStart") {
      error = this.start(msg);
    } else if (command === "learnCalibrate") {
      error = this.calibrateStep(msg);
    } else if (command === "learnCalibrateReset") {
      error = this.resetCalibration(msg);
    } else if (command === "learnCancel") {
      this.cancel();
    } else if (command === "learnAccept") {
      error = this.accept(msg);
    } else if (command === "learnDiscard") {
      this.data.pending = void 0;
      this.data.recording = void 0;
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
    const offsets = this.deviceOffsets();
    return this.data.points.map((p) => {
      var _a;
      return {
        ...this.onFloor(p),
        room: this.canonical(p.room),
        signals: shifted(p.signals, -((_a = offsets.get(p.device)) != null ? _a : 0))
      };
    });
  }
  /**
   * Model for comparing the signals of a device: where it recorded a point at the place of a point of another device,
   * the other points of that device are converted for it.
   *
   * @param device cleaned device id
   * @returns the model
   */
  modelFor(device) {
    let model = this.models.get(device);
    if (!model) {
      const { points, converted } = (0, import_extrapolate.pointsFor)(this.groupedPoints, device);
      model = converted ? this.createModel(points) : this.model;
      model.uncertaintyScale = this.uncertaintyScale;
      if (converted) {
        this.host.log.debug(`Learned points for ${device}: ${converted} converted from other devices`);
      }
      this.models.set(device, model);
    }
    return model;
  }
  /**
   * How much louder each calibrated device is than the first one calibrated. All points and current signals are
   * compared as if they came from that one.
   *
   * @returns dB per device; calibrated devices only
   */
  deviceOffsets() {
    var _a, _b;
    const calibrated = Object.entries((_a = this.data.calibrations) != null ? _a : {}).filter(([, c]) => c.signature).sort(([, a], [, b]) => {
      var _a2, _b2;
      return ((_a2 = a.time) != null ? _a2 : 0) - ((_b2 = b.time) != null ? _b2 : 0);
    });
    const offsets = /* @__PURE__ */ new Map();
    const reference = (_b = calibrated[0]) == null ? void 0 : _b[1].signature;
    for (const [device, c] of calibrated) {
      const offset = reference && c.signature ? (0, import_device_calibration.offsetBetween)(c.signature, reference) : void 0;
      if (offset !== void 0) {
        offsets.set(device, offset);
      }
    }
    return offsets;
  }
  /**
   * Current signals of a device as if they came from the reference device, and the offset still allowed.
   *
   * @param device cleaned device id
   * @returns the signals and the offset allowed in the comparison (dB)
   */
  liveOf(device) {
    var _a, _b;
    const signals = this.tracker.signals(device);
    const offsets = this.deviceOffsets();
    const own = offsets.get(device);
    const spread = (_b = (_a = this.data.calibrations) == null ? void 0 : _a[device]) == null ? void 0 : _b.spread;
    const known = own !== void 0 && spread !== void 0 && this.data.points.every((p) => offsets.has(p.device));
    return {
      signals: shifted(signals, -(own != null ? own : 0)),
      offsetMax: known ? Math.min(Math.max(Math.ceil(2 * spread + 2), 3), 10) : 10
    };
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
    var _a;
    const house = this.host.house();
    const room = house && this.planRoomOf(id);
    if (!house || room) {
      return room == null ? void 0 : room.floor;
    }
    const known = this.data.rooms.find((r) => r.id === id);
    return known && !known.receiver ? (_a = this.data.points.find((p) => {
      var _a2;
      return p.room === id && ((_a2 = house.floors) == null ? void 0 : _a2.some((f) => f.id === p.floor));
    })) == null ? void 0 : _a.floor : this.host.floorOf(id);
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
  rebuild() {
    this.model = this.createModel(this.groupedPoints);
    this.model.uncertaintyScale = this.uncertaintyScale;
    this.models.clear();
    this.rooms.clear();
    if (this.ready) {
      this.calibrateLater();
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
   */
  async calibrate() {
    this.calibration = "running";
    const points = this.groupedPoints;
    const house = this.host.house();
    const plain = house ? void 0 : new import_fingerprint.FingerprintModel(points);
    const every = Math.max(Math.ceil(points.length / CHECK_POINTS), 1);
    const ratios = [];
    for (const [i, p] of points.entries()) {
      if (i % every || this.changedMeanwhile) {
        continue;
      }
      await new Promise((resolve) => setImmediate(resolve));
      const result = house ? this.createModel(points.filter((o) => o !== p)).match(p.signals) : plain == null ? void 0 : plain.match(p.signals, p.id);
      const best = result == null ? void 0 : result.rooms[0];
      const estimate = best && result.estimate(best.room);
      if (estimate) {
        ratios.push(Math.hypot(estimate.x - p.x, estimate.y - p.y) / Math.max(estimate.raw, 0.1));
      }
    }
    const again = this.changedMeanwhile;
    this.calibration = "idle";
    if (again) {
      this.calibrateLater();
      return;
    }
    ratios.sort((a, b) => a - b);
    const scale = ratios.length < CALIBRATE_MIN ? 1 : Math.min(Math.max(ratios[Math.ceil(ratios.length * CALIBRATE_SHARE) - 1], 0.3), 5);
    if (Math.abs(scale - this.uncertaintyScale) > 5e-3) {
      this.host.log.debug(
        `Uncertainty calibrated with ${ratios.length} learned points: factor ${scale.toFixed(2)} (was ${this.uncertaintyScale.toFixed(2)})`
      );
      this.uncertaintyScale = scale;
      this.model.uncertaintyScale = scale;
      for (const model of this.models.values()) {
        model.uncertaintyScale = scale;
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
    for (const place of [...data.points, data.pending, data.recording, data.session, this.recording]) {
      if ((place == null ? void 0 : place.room) === from) {
        place.room = to;
      }
    }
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
    if (!this.ready) {
      this.waitingFollow = plan;
      return;
    }
    const follow = (p) => {
      const { point, floor } = plan.follow([p.x, p.y], this.onFloor(p).floor);
      return { ...p, x: point[0], y: point[1], ...floor === void 0 ? {} : { floor } };
    };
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
    this.store(false);
  }
  houseChanged() {
    var _a;
    const house = this.host.house();
    this.revision++;
    this.features = /* @__PURE__ */ new Map();
    if (!this.ready) {
      return;
    }
    this.rebuild();
    if (!house) {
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
    if (this.host.houseOptions().onlyPoints && points.length >= import_fingerprint.MIN_POINTS) {
      return new import_fingerprint.FingerprintModel(points, [], false, floorOf);
    }
    this.modelReceivers = this.tracker.receiverIds.length;
    if (!house || !rooms.length || !(points.length || withoutPoints)) {
      return new import_fingerprint.FingerprintModel(points);
    }
    const ids = new Set(points.flatMap((p) => Object.keys(p.signals)));
    if (withoutPoints) {
      this.tracker.receiverIds.forEach((id) => ids.add(id));
    }
    const known = new Set(rooms.map((r) => r.room.floor));
    const learned = new Set(points.map((p) => {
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
    walls || (walls = points.length < import_fingerprint.MIN_POINTS);
    const plan = walls ? house : { ...house, walls: [], openings: [], obstacles: [] };
    const model = new import_wall_model.WallModel(
      plan,
      receivers.filter((r) => r.place || points.length),
      points,
      this.host.houseOptions().levels,
      walls ? this.features : /* @__PURE__ */ new Map()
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
  status(msg) {
    const now = this.host.now();
    const { data, recording } = this;
    const device = text(msg.device) || (recording == null ? void 0 : recording.device) || "";
    if (device) {
      this.watched = { device, until: now + WATCH_MS };
    }
    const signals = device ? this.tracker.signals(device) : {};
    return {
      rev: this.revision,
      enabled: data.enabled,
      usable: this.learned,
      needed: { points: import_fingerprint.MIN_POINTS, rooms: import_fingerprint.MIN_ROOMS, receivers: import_fingerprint.MIN_RECEIVERS },
      rooms: data.rooms.map((r) => ({ ...r, enumId: this.host.enumOf(r.id), floor: this.floorOf(r.id) })),
      // the points can be many: only if they changed
      ...msg.rev === this.revision ? {} : { points: data.points.map((p) => this.onFloor(p)) },
      session: data.session,
      pending: data.pending && this.onFloor(data.pending),
      interrupted: recording || !data.recording ? void 0 : this.onFloor(data.recording),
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
        const s = signals[id];
        return {
          id,
          state: !this.tracker.isOnline(id) ? "offline" : !s ? "waiting" : s.heard ? "heard" : "silent",
          rssi: (s == null ? void 0 : s.heard) ? Math.round(s.rssi) : void 0,
          enumId: this.host.enumOf(id)
        };
      }),
      live: device && msg.live === true ? this.live(device) : void 0,
      calibration: this.calibrationStatus(now),
      planRooms: this.planRooms()
    };
  }
  live(device) {
    var _a;
    const byDistance = this.host.roomByDistance(device);
    const state = this.evaluate(device, byDistance);
    const live = this.liveOf(device);
    const result = this.modelFor(device).match(live.signals, void 0, live.offsetMax);
    return {
      byDistance,
      room: state.learned ? state.room : byDistance,
      learned: state.learned,
      trust: state.trust,
      ...positionOf(state.estimate),
      rooms: result && shares(result),
      points: (_a = state.estimate) == null ? void 0 : _a.points.slice(0, 4).map((p) => p.point.id)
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
    const id = text(msg.id);
    const known = this.data.rooms.find((r) => r.id === id);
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
    const planRoom = (_a = this.host.house()) == null ? void 0 : _a.rooms.find((r) => r.id === msg.planRoom);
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
  deleteRoom(msg) {
    var _a;
    const room = this.data.rooms.find((r) => r.id === msg.id);
    if (!room) {
      return "noRoom";
    }
    if (((_a = this.recording) == null ? void 0 : _a.room) === room.id) {
      return "busy";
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
    if (((_a = data.session) == null ? void 0 : _a.room) && gone.has(data.session.room)) {
      data.session.room = void 0;
    }
    this.store();
    this.host.changed();
    for (const room of rooms) {
      this.host.removeRoom(room);
    }
  }
  reset() {
    this.recording = void 0;
    this.data.recording = void 0;
    this.data.pending = void 0;
    this.data.session = void 0;
    this.data.enabled = false;
    this.host.log.info(`All learned points deleted (${this.data.points.length})`);
    this.dropRooms([...this.data.rooms]);
  }
  deletePoint(msg) {
    const before = this.data.points.length;
    this.data.points = this.data.points.filter((p) => p.id !== msg.id);
    if (before === this.data.points.length) {
      return "invalid";
    }
    this.store();
    this.host.changed();
    return void 0;
  }
  /**
   * Place and room of a point. The floor plan knows better than the choice in which room the place lies.
   *
   * @param msg x, y, floor and room as chosen by the user
   * @returns the place or why it cannot be used
   */
  placeOf(msg) {
    var _a, _b, _c, _d, _e;
    const x = coordinate(msg.x);
    const y = coordinate(msg.y);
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
    this.data.points = this.data.points.map((p) => p === point ? { ...p, ...place } : p);
    this.host.log.debug(`Learned point ${point.id} moved to ${place.room} [${place.x},${place.y}]`);
    this.store();
    this.host.changed();
    return void 0;
  }
  enable(enabled) {
    if (enabled && !this.learned) {
      return "notEnough";
    }
    if (enabled !== this.data.enabled) {
      this.data.enabled = enabled;
      this.host.log.info(`Learned points are ${enabled ? "used" : "no longer used"} for rooms and positions`);
      this.store();
      this.host.changed();
    }
    return void 0;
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
    if (this.recording || this.calibrating) {
      return "busy";
    }
    const device = text(msg.device);
    if (!device) {
      return "noDevice";
    }
    const old = msg.replaces === void 0 ? void 0 : this.data.points.find((p) => p.id === msg.replaces);
    if (msg.replaces !== void 0 && !old) {
      return "invalid";
    }
    const chosen = old && msg.x === void 0 ? old : this.placeOf(old ? { ...msg, room: old.room } : msg);
    if (typeof chosen === "string") {
      return chosen;
    }
    const { room, x, y, floor } = chosen;
    if (!old && this.data.points.length >= MAX_POINTS) {
      return "tooMany";
    }
    const start = this.host.now();
    const place = { room, x, y, ...floor ? { floor } : {}, ...old ? { replaces: old.id } : {} };
    const recording = { ...place, device, start, end: start + RECORD_MS, samples: [] };
    this.recording = recording;
    this.data.pending = void 0;
    this.data.recording = { ...place, device };
    this.store(false);
    this.host.log.debug(`Learning ${room} [${x},${y}] with ${device}: recording started`);
    this.host.later(() => this.finish(recording), RECORD_MS + 1500);
    return void 0;
  }
  calibrationStatus(now) {
    var _a, _b;
    const offsets = this.deviceOffsets();
    const { calibrating } = this;
    const reference = (_a = [...offsets.entries()].find(([, o]) => o === 0)) == null ? void 0 : _a[0];
    return {
      steps: import_device_calibration.CALIBRATION_STEPS,
      running: calibrating && {
        device: calibrating.device,
        step: calibrating.step,
        remaining: Math.max(Math.ceil((calibrating.end - now) / 1e3), 0),
        total: import_device_calibration.CALIBRATION_STEP_MS / 1e3
      },
      reference,
      devices: Object.fromEntries(
        Object.entries((_b = this.data.calibrations) != null ? _b : {}).map(([device, c]) => [
          device,
          {
            done: c.steps.flatMap((s, i) => s ? [i] : []),
            offset: offsets.get(device),
            spread: c.spread,
            failed: c.steps.every((s) => s) && !c.signature,
            time: c.time,
            receivers: c.signature ? Object.keys(c.signature).length : void 0,
            // per position: how much louder than the mean of all positions, and how many receivers heard it
            positions: c.signature && positionsOf(c.steps, c.signature)
          }
        ])
      )
    };
  }
  /**
   * Record one position of the calibration of a device.
   *
   * @param msg device and step (0 to 7)
   * @returns an error
   */
  calibrateStep(msg) {
    if (this.recording || this.calibrating) {
      return "busy";
    }
    const device = text(msg.device);
    const step = Number(msg.step);
    if (!device) {
      return "noDevice";
    }
    if (!Number.isInteger(step) || step < 0 || step >= import_device_calibration.CALIBRATION_STEPS) {
      return "invalid";
    }
    const start = this.host.now();
    const calibrating = { device, step, start, end: start + import_device_calibration.CALIBRATION_STEP_MS, samples: [] };
    this.calibrating = calibrating;
    this.revision++;
    this.host.log.debug(`Calibrating ${device}: position ${step + 1} of ${import_device_calibration.CALIBRATION_STEPS} started`);
    this.host.later(() => this.finishCalibrationStep(calibrating), import_device_calibration.CALIBRATION_STEP_MS + 1500);
    return void 0;
  }
  finishCalibrationStep(calibrating) {
    var _a, _b, _c, _d;
    if (this.calibrating !== calibrating) {
      return;
    }
    this.calibrating = void 0;
    const { device, step, start, end, samples } = calibrating;
    const working = this.tracker.receiverIds.filter((r) => this.tracker.onlineSince(r, start));
    const { signals } = summarize(samples, start, end, working);
    const calibrations = (_b = (_a = this.data).calibrations) != null ? _b : _a.calibrations = {};
    const before = (_d = (_c = calibrations[device]) == null ? void 0 : _c.steps) != null ? _d : Array.from({ length: import_device_calibration.CALIBRATION_STEPS }, () => null);
    const steps = before.map((s, i) => i === step ? signals : s);
    calibrations[device] = { steps, time: end, ...(0, import_device_calibration.summary)(steps) };
    const done = calibrations[device];
    if (steps.every((s) => s)) {
      const offset = this.deviceOffsets().get(device);
      this.host.log.info(
        done.signature ? `Device ${device} calibrated: ${offset === void 0 ? "no common receivers with the reference device" : `${offset > 0 ? "+" : ""}${offset} dB compared with the reference device`}, spread ${done.spread} dB over the positions` : `Device ${device} could not be calibrated: heard by fewer than 3 receivers in most positions`
      );
    }
    this.store();
    this.host.changed();
  }
  resetCalibration(msg) {
    var _a, _b;
    const device = text(msg.device);
    if (!device || !((_a = this.data.calibrations) == null ? void 0 : _a[device])) {
      return "invalid";
    }
    if (((_b = this.calibrating) == null ? void 0 : _b.device) === device) {
      this.calibrating = void 0;
    }
    delete this.data.calibrations[device];
    this.store();
    this.host.changed();
    return void 0;
  }
  cancel() {
    this.calibrating = void 0;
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
    const { room, x, y, floor, device, start, end, samples, replaces } = recording;
    const working = this.tracker.receiverIds.filter((r) => this.tracker.onlineSince(r, start));
    const { signals, quality } = summarize(samples, start, end, working);
    this.data.pending = {
      id: replaces != null ? replaces : `p${start.toString(36)}`,
      room,
      x,
      y,
      ...floor ? { floor } : {},
      signals,
      quality,
      time: end,
      device,
      ...replaces ? { replaces } : {}
    };
    this.store(false);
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
      const summary2 = (c) => {
        const checked = c.points.filter((p) => p.found !== void 0);
        return {
          right: checked.filter((p) => p.found === p.room).length,
          total: checked.length,
          error: c.error
        };
      };
      check.plan = {
        walls: summary2(walls ? check : other),
        noWalls: summary2(walls ? other : check)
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
    const plain = house ? void 0 : new import_fingerprint.FingerprintModel(points);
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
          const others = points.filter((o) => o !== p);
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
  RECORD_MS,
  parseLearnData,
  summarize
});
//# sourceMappingURL=learning.js.map
