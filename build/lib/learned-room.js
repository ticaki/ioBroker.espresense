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
var learned_room_exports = {};
__export(learned_room_exports, {
  LearnedRoom: () => LearnedRoom
});
module.exports = __toCommonJS(learned_room_exports);
var import_fingerprint = require("./fingerprint");
var import_room_assignment = require("./room-assignment");
const SLOW_FACTOR = 12;
const SLOW_MIN_MS = 6e4;
const HOLD_POOR_MS = 2e4;
const HOLD_OUTAGE_MS = 6e4;
class LearnedRoom {
  constructor(options) {
    this.options = options;
  }
  current = null;
  candidate = null;
  candidateSince = 0;
  clearSince = null;
  lastGood = 0;
  /** Forget the room, e.g. because it was deleted. */
  reset() {
    this.current = null;
    this.candidate = null;
    this.clearSince = null;
  }
  /**
   * Evaluate the current comparison.
   *
   * @param byDistance room found by distance; it alone decides whether the device is there at all
   * @param result comparison with the learned points, undefined if there is not enough to compare
   * @param now current time in ms
   * @returns the room
   */
  update(byDistance, result, now = Date.now()) {
    if (byDistance === import_room_assignment.NOT_HOME) {
      this.reset();
      return { room: import_room_assignment.NOT_HOME, learned: false, trust: 0 };
    }
    const best = result == null ? void 0 : result.rooms[0];
    if (!result || !best || (0, import_fingerprint.trustOf)(best.deviation) === 0) {
      this.candidate = null;
      this.clearSince = null;
      const hold = result ? HOLD_POOR_MS : HOLD_OUTAGE_MS;
      if (this.current === null || now - this.lastGood > hold || now < this.lastGood) {
        this.reset();
        return { room: byDistance, learned: false, trust: 0 };
      }
      return { room: this.current, learned: true, trust: 0 };
    }
    this.lastGood = now;
    if (this.current === null || this.mayChange(best.room, best.deviation, result, now)) {
      this.reset();
      this.current = best.room;
    }
    const estimate = result.estimate(this.current);
    const own = estimate ? void 0 : result.rooms.find((r) => r.room === this.current);
    if (own) {
      return { room: this.current, learned: true, noPlace: true, trust: (0, import_fingerprint.trustOf)(own.deviation) };
    }
    return {
      room: this.current,
      learned: true,
      estimate,
      trust: estimate ? (0, import_fingerprint.trustOf)(estimate.deviation) : 0
    };
  }
  mayChange(room, deviation, result, now) {
    var _a;
    if (room === this.current) {
      this.candidate = null;
      this.clearSince = null;
      return false;
    }
    if (this.candidate !== room || now < this.candidateSince) {
      this.candidate = room;
      this.candidateSince = now;
      this.clearSince = null;
    }
    const before = result.rooms.find((r) => r.room === this.current);
    if (!before || deviation <= before.deviation * (1 - this.options.relativeMargin)) {
      (_a = this.clearSince) != null ? _a : this.clearSince = now;
    } else {
      this.clearSince = null;
    }
    const { minDwellMs } = this.options;
    return this.clearSince !== null && now - this.clearSince >= minDwellMs || now - this.candidateSince >= Math.max(SLOW_FACTOR * minDwellMs, SLOW_MIN_MS);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LearnedRoom
});
//# sourceMappingURL=learned-room.js.map
