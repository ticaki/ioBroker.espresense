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
var room_assignment_exports = {};
__export(room_assignment_exports, {
  GroupedRoomAssignment: () => GroupedRoomAssignment,
  NOT_HOME: () => NOT_HOME,
  RoomAssignment: () => RoomAssignment,
  defaultRoomAssignmentOptions: () => defaultRoomAssignmentOptions
});
module.exports = __toCommonJS(room_assignment_exports);
const NOT_HOME = "not_home";
const defaultRoomAssignmentOptions = {
  relativeMargin: 0.2,
  absoluteMargin: 0.3,
  minDwellMs: 5e3,
  staleMs: 3e4
};
function isValid(r, options, now) {
  return Number.isFinite(r.distance) && r.distance >= 0 && now - r.ts <= options.staleMs && (r.maxDistance === void 0 || r.maxDistance < 0 || r.distance <= r.maxDistance);
}
class RoomAssignment {
  constructor(options = defaultRoomAssignmentOptions) {
    this.options = options;
  }
  current = NOT_HOME;
  candidate = null;
  candidateSince = 0;
  /** The currently assigned room or NOT_HOME. */
  get room() {
    return this.current;
  }
  /**
   * Evaluate the latest readings of all rooms for this device.
   *
   * @param readings latest reading per room
   * @param now current time in ms
   * @returns the (possibly unchanged) room
   */
  update(readings, now = Date.now()) {
    const valid = readings.filter((r) => isValid(r, this.options, now));
    valid.sort((a, b) => a.distance - b.distance);
    const best = valid[0];
    const currentReading = valid.find((r) => r.room === this.current);
    if (!best) {
      return this.set(NOT_HOME, null);
    }
    if (!currentReading) {
      return this.set(best.room, best.distance);
    }
    if (best.room === this.current) {
      this.candidate = null;
      return { room: this.current, distance: currentReading.distance, changed: false };
    }
    const clearlyCloser = best.distance < currentReading.distance * (1 - this.options.relativeMargin) && currentReading.distance - best.distance >= this.options.absoluteMargin;
    if (!clearlyCloser) {
      this.candidate = null;
      return { room: this.current, distance: currentReading.distance, changed: false };
    }
    if (this.candidate !== best.room || now < this.candidateSince) {
      this.candidate = best.room;
      this.candidateSince = now;
    }
    if (now - this.candidateSince >= this.options.minDwellMs) {
      return this.set(best.room, best.distance);
    }
    return { room: this.current, distance: currentReading.distance, changed: false };
  }
  set(room, distance) {
    const changed = room !== this.current;
    this.current = room;
    this.candidate = null;
    return { room, distance, changed };
  }
}
class GroupedRoomAssignment {
  constructor(options = defaultRoomAssignmentOptions) {
    this.options = options;
    this.groups = new RoomAssignment(options);
  }
  groups;
  members;
  /** The current receiver or NOT_HOME. */
  get room() {
    var _a, _b;
    return (_b = (_a = this.members) == null ? void 0 : _a.assignment.room) != null ? _b : NOT_HOME;
  }
  /**
   * Evaluate the latest readings of all receivers for this device.
   *
   * @param readings latest reading per receiver
   * @param groupOf room of a receiver
   * @param now current time in ms
   * @returns the (possibly unchanged) receiver
   */
  update(readings, groupOf, now = Date.now()) {
    var _a;
    const nearest = /* @__PURE__ */ new Map();
    for (const reading of readings) {
      const group2 = groupOf(reading.room);
      const best = nearest.get(group2);
      if (isValid(reading, this.options, now) && (!best || reading.distance < best.distance)) {
        nearest.set(group2, { ...reading, room: group2 });
      }
    }
    const before = this.room;
    const { room: group } = this.groups.update([...nearest.values()], now);
    if (group === NOT_HOME) {
      this.members = void 0;
      return { room: NOT_HOME, distance: null, changed: before !== NOT_HOME };
    }
    if (((_a = this.members) == null ? void 0 : _a.group) !== group) {
      this.members = { group, assignment: new RoomAssignment(this.options) };
    }
    const { room, distance } = this.members.assignment.update(
      readings.filter((r) => groupOf(r.room) === group),
      now
    );
    return { room, distance, changed: room !== before };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  GroupedRoomAssignment,
  NOT_HOME,
  RoomAssignment,
  defaultRoomAssignmentOptions
});
//# sourceMappingURL=room-assignment.js.map
