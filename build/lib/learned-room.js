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
const SLOW_SHARE = 0.85;
const SLOW_FACTOR = 12;
const SLOW_MIN_MS = 6e4;
const MAX_GAP_MS = 1e4;
const HOLD_POOR_MS = 2e4;
const HOLD_OUTAGE_MS = 6e4;
class LearnedRoom {
  constructor(options) {
    this.options = options;
  }
  current = null;
  /** the room is that old */
  since = 0;
  candidate = null;
  clearSince = null;
  lastGood = 0;
  lastUpdate = 0;
  /** the room that fitted best from then on, null = none; only changes, no older than the slow way needs them */
  best = [];
  /** Forget the room, e.g. because it was deleted. */
  reset() {
    this.current = null;
    this.candidate = null;
    this.clearSince = null;
    this.best = [];
  }
  /**
   * Begin with a room, as if the device had been there for long.
   *
   * @param room the room
   */
  start(room) {
    this.reset();
    this.current = room;
    this.since = -Infinity;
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
    const usable = !!best && (0, import_fingerprint.trustOf)(best.deviation) > 0;
    this.note(usable ? best.room : null, now);
    if (!result || !usable) {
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
      this.since = now;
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
  /** Time the slow way looks back (ms). */
  get slowMs() {
    return Math.max(SLOW_FACTOR * this.options.minDwellMs, SLOW_MIN_MS);
  }
  /**
   * Remember which room fits best.
   *
   * @param room the room, null if none does
   * @param now current time in ms
   */
  note(room, now) {
    var _a, _b;
    const { best } = this;
    if (now < this.lastUpdate) {
      best.length = 0;
      this.since = now;
      this.clearSince = null;
    } else if (best.length && now - this.lastUpdate > MAX_GAP_MS) {
      best.push({ room: null, from: this.lastUpdate + MAX_GAP_MS });
    }
    this.lastUpdate = now;
    if (((_a = best.at(-1)) == null ? void 0 : _a.room) !== room) {
      best.push({ room, from: now });
    }
    while (((_b = best[1]) == null ? void 0 : _b.from) <= now - this.slowMs) {
      best.shift();
    }
  }
  /**
   * Did a room fit best most of the time? Counted is the time, evaluations come irregularly.
   *
   * @param room the room
   * @param now current time in ms
   * @returns true if it did
   */
  fittedMostly(room, now) {
    const start = now - this.slowMs;
    if (this.since > start) {
      return false;
    }
    const time = this.best.reduce(
      (sum, b, i) => {
        var _a, _b;
        return b.room === room ? sum + ((_b = (_a = this.best[i + 1]) == null ? void 0 : _a.from) != null ? _b : now) - Math.max(b.from, start) : sum;
      },
      0
    );
    return time >= SLOW_SHARE * this.slowMs;
  }
  mayChange(room, deviation, result, now) {
    var _a;
    if (room === this.current) {
      this.candidate = null;
      this.clearSince = null;
      return false;
    }
    if (this.candidate !== room) {
      this.candidate = room;
      this.clearSince = null;
    }
    const before = result.rooms.find((r) => r.room === this.current);
    if (!before || deviation <= before.deviation * (1 - this.options.relativeMargin)) {
      (_a = this.clearSince) != null ? _a : this.clearSince = now;
    } else {
      this.clearSince = null;
    }
    return this.clearSince !== null && now - this.clearSince >= this.options.minDwellMs || this.fittedMostly(room, now);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LearnedRoom
});
//# sourceMappingURL=learned-room.js.map
