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
var test_record_exports = {};
__export(test_record_exports, {
  MOVED_M: () => MOVED_M,
  TestRun: () => TestRun,
  noteReport: () => noteReport,
  noteTick: () => noteTick,
  parseTestRecord: () => parseTestRecord,
  receiversChanged: () => receiversChanged,
  renameInRecord: () => renameInRecord
});
module.exports = __toCommonJS(test_record_exports);
var import_fingerprint = require("./fingerprint");
var import_learned_room = require("./learned-room");
var import_room_test = require("./room-test");
const MAX_REPORTS = 2e4;
const MOVED_M = 1;
const FIELDS = 5;
const MAX_MS = 2 * (import_room_test.TEST_LEAD_MS + import_room_test.TEST_STILL_MS + import_room_test.TEST_CARRIED_MS);
function noteReport(record, receiver, report, smoothed) {
  if (record.reports.length >= MAX_REPORTS * FIELDS) {
    return;
  }
  const time = (t) => Math.round(t - record.start);
  const rssi = Math.round(report.rssi * 10) / 10;
  record.reports.push(time(report.at), indexOf(record, receiver), time(report.t), rssi, report.n);
  if (smoothed && !record.smoothed.includes(receiver)) {
    record.smoothed.push(receiver);
  }
}
function noteTick(record, now, nearest, live) {
  const ms = Math.round(now - record.start);
  for (const receiver of live.receiverIds) {
    const index = indexOf(record, receiver);
    const from = live.onlineFrom(receiver);
    const since = from === void 0 ? null : Math.round(from - record.start);
    const before = record.online.findLast(([, i]) => i === index);
    if (before ? before[2] !== since : since !== null) {
      record.online.push([ms, index, since]);
    }
  }
  record.ticks.push([ms, nearest, record.reports.length / FIELDS]);
}
function indexOf(record, receiver) {
  const index = record.receivers.indexOf(receiver);
  return index < 0 ? record.receivers.push(receiver) - 1 : index;
}
class TestRun {
  /**
   * @param record the record, may still grow
   * @param live tracker of the adapter: the same smoothing is used, nothing else of it
   * @param options inertia as in operation
   * @param model what the signals are compared with
   */
  constructor(record, live, options, model) {
    this.record = record;
    this.model = model;
    this.clock = record.start;
    this.learned = new import_learned_room.LearnedRoom(options);
    this.tracker = live.fresh(
      () => this.clock,
      (_device, receiver) => {
        var _a;
        return (_a = record.floors) == null ? void 0 : _a[receiver];
      }
    );
  }
  tally = new import_room_test.PartsTally();
  learned;
  tracker;
  online = /* @__PURE__ */ new Map();
  started = false;
  clock;
  ticks = 0;
  reports = 0;
  changes = 0;
  /**
   * Go on to the next evaluation.
   *
   * @returns false if there is none
   */
  step() {
    var _a;
    const { record, tracker } = this;
    const tick = record.ticks[this.ticks];
    if (!tick) {
      return false;
    }
    this.ticks++;
    const [ms, nearest, count] = tick;
    for (; this.reports < count; this.reports++) {
      const [at, index, t, rssi, n] = record.reports.slice(this.reports * FIELDS, (this.reports + 1) * FIELDS);
      const receiver = record.receivers[index];
      this.clock = record.start + at;
      tracker.add(record.device, receiver, { rssi, n, t: record.start + t }, record.smoothed.includes(receiver));
    }
    this.clock = record.start + ms;
    for (; ((_a = record.online[this.changes]) == null ? void 0 : _a[0]) <= ms; this.changes++) {
      const [, index, since] = record.online[this.changes];
      tracker.setOnline(record.receivers[index], false);
      this.online.set(index, since);
    }
    for (const [index, since] of this.online) {
      if (since !== null) {
        tracker.setOnline(record.receivers[index], true, record.start + since);
      }
    }
    const { roomOf } = this.model;
    const result = this.model.match(tracker.signals(record.device));
    if (!this.started && (result == null ? void 0 : result.rooms.length) && (0, import_fingerprint.trustOf)(result.rooms[0].deviation) > 0) {
      this.started = true;
      const other = result.rooms.find((r) => roomOf(r.room) !== roomOf(record.room));
      if (other) {
        this.learned.start(other.room);
      }
    }
    const found = this.learned.update(nearest, result, this.clock);
    if (ms > import_room_test.TEST_LEAD_MS) {
      const { stillUntil } = record;
      const part = stillUntil === void 0 ? void 0 : ms > stillUntil ? "carried" : "still";
      this.tally.add(roomOf(found.room), roomOf(nearest), roomOf(record.room), part);
    }
    return true;
  }
}
function receiversChanged(record, known, places) {
  return known.some((r) => !record.receivers.includes(r)) || Object.entries(record.places).some(([receiver, before]) => {
    const now = places[receiver];
    return !!now && (Math.hypot(now.x - before.x, now.y - before.y) >= MOVED_M || !!now.floor && !!before.floor && now.floor !== before.floor);
  });
}
function renameInRecord(record, from, to) {
  var _a;
  if (from === to || !record.receivers.includes(from)) {
    return false;
  }
  const both = record.receivers.includes(to);
  const rename = (id) => id === from ? to : id;
  record.ticks = record.ticks.map(([ms, nearest, count]) => [ms, rename(nearest), count]);
  record.receivers = record.receivers.map(rename);
  record.smoothed = record.smoothed.map(rename);
  for (const list of [record.places, (_a = record.floors) != null ? _a : {}]) {
    if (list[from] !== void 0) {
      list[to] = list[from];
      delete list[from];
    }
  }
  return both ? "both" : true;
}
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === "string" && !!v && v.length <= 100;
const isTime = (v) => typeof v === "number" && v >= 0 && v <= MAX_MS;
function parseTestRecord(raw) {
  if (!isRecord(raw) || raw.version !== 1 || !isText(raw.room) || !isText(raw.device)) {
    return void 0;
  }
  const { id, room, device, start, stillUntil, receivers, smoothed, reports, online, ticks } = raw;
  if (typeof id !== "string" || !/^t[0-9a-z]{1,20}$/.test(id) || typeof start !== "number") {
    return void 0;
  }
  if (stillUntil !== void 0 && !isTime(stillUntil)) {
    return void 0;
  }
  if (![receivers, smoothed, reports, online, ticks].every(Array.isArray)) {
    return void 0;
  }
  const ids = receivers;
  const isReceiver = (v) => Number.isInteger(v) && v >= 0 && v < ids.length;
  const numbers = reports;
  const count = numbers.length / FIELDS;
  let before = 0;
  const usable = ids.every(isText) && smoothed.every(isText) && Number.isInteger(count) && count <= MAX_REPORTS && numbers.every((v, i) => Number.isFinite(v) && (i % FIELDS !== 1 || isReceiver(v))) && online.every(
    (o) => Array.isArray(o) && isTime(o[0]) && isReceiver(o[1]) && (o[2] === null || Number.isFinite(o[2]))
  ) && ticks.every((t) => {
    const ok = Array.isArray(t) && isTime(t[0]) && isText(t[1]) && Number.isInteger(t[2]);
    const next = ok ? t[2] : -1;
    const inOrder = next >= before && next <= count;
    before = next;
    return inOrder;
  });
  if (!usable) {
    return void 0;
  }
  const places = Object.entries(isRecord(raw.places) ? raw.places : {}).flatMap(
    ([receiver, p]) => isRecord(p) && Number.isFinite(p.x) && Number.isFinite(p.y) ? [[receiver, { x: p.x, y: p.y, ...isText(p.floor) ? { floor: p.floor } : {} }]] : []
  );
  const floors = Object.entries(isRecord(raw.floors) ? raw.floors : {}).filter(
    (entry) => Number.isFinite(entry[1])
  );
  return {
    version: 1,
    id,
    room,
    device,
    start,
    ...stillUntil === void 0 ? {} : { stillUntil },
    receivers: ids,
    places: Object.fromEntries(places),
    smoothed,
    ...floors.length ? { floors: Object.fromEntries(floors) } : {},
    reports: numbers,
    online,
    ticks
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MOVED_M,
  TestRun,
  noteReport,
  noteTick,
  parseTestRecord,
  receiversChanged,
  renameInRecord
});
//# sourceMappingURL=test-record.js.map
