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
var write_throttle_exports = {};
__export(write_throttle_exports, {
  DISTANCE_DELTA_SHARE: () => DISTANCE_DELTA_SHARE,
  FAST_WRITE_MS: () => FAST_WRITE_MS,
  LEVEL_DELTA_DB: () => LEVEL_DELTA_DB,
  LIVE_ACCURACY_SHARE: () => LIVE_ACCURACY_SHARE,
  LIVE_DELTA_M: () => LIVE_DELTA_M,
  OCCASIONAL_WRITE_MS: () => OCCASIONAL_WRITE_MS,
  POSITION_DELTA_M: () => POSITION_DELTA_M,
  QUALITY_DELTA_M: () => QUALITY_DELTA_M,
  SLOW_WRITE_MS: () => SLOW_WRITE_MS,
  WriteThrottle: () => WriteThrottle,
  planeDistance: () => planeDistance,
  writeRule: () => writeRule
});
module.exports = __toCommonJS(write_throttle_exports);
const SLOW_WRITE_MS = 6e4;
const POSITION_DELTA_M = 0.25;
const QUALITY_DELTA_M = 0.3;
const LIVE_ACCURACY_SHARE = 0.25;
const LIVE_DELTA_M = 0.1;
const FAST_WRITE_MS = 4e3;
const OCCASIONAL_WRITE_MS = 6e5;
const LEVEL_DELTA_DB = 2;
const DISTANCE_DELTA_SHARE = 0.2;
const DISTANCE_FLOOR_M = 1;
function planeDistance(before, after) {
  const point = (value) => {
    try {
      const p = JSON.parse(String(value));
      const [x, y] = Array.isArray(p) ? p : [p.x, p.z];
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y, reference: p.reference } : void 0;
    } catch {
      return void 0;
    }
  };
  const a = point(before);
  const b = point(after);
  return a && b && a.reference === b.reference ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity;
}
const slow = { everyMs: SLOW_WRITE_MS };
const occasional = { everyMs: OCCASIONAL_WRITE_MS };
const never = { everyMs: Infinity, never: true };
const position = {
  everyMs: SLOW_WRITE_MS,
  delta: POSITION_DELTA_M,
  distance: planeDistance,
  minMs: FAST_WRITE_MS
};
const quality = { everyMs: SLOW_WRITE_MS, delta: QUALITY_DELTA_M, minMs: FAST_WRITE_MS };
const liveQuality = { everyMs: SLOW_WRITE_MS, delta: QUALITY_DELTA_M };
const level = { everyMs: SLOW_WRITE_MS, delta: LEVEL_DELTA_DB, minMs: FAST_WRITE_MS };
const distance = {
  everyMs: SLOW_WRITE_MS,
  delta: DISTANCE_DELTA_SHARE,
  minMs: FAST_WRITE_MS,
  distance: (before, after) => typeof before === "number" && typeof after === "number" ? Math.abs(after - before) / Math.max(Math.min(before, after), DISTANCE_FLOOR_M) : Infinity
};
const LEVELS = ["rssi", "rawRssi"];
const DISTANCES = ["distance", "distanceConverted"];
const STATISTICS = ["rssiVar", "var", "int"];
const LINK_UNTHROTTLED = ["presense", "rssiHour", "rssiHourCount", "calibrate2m"];
const LINK_HOURLY = ["rssiHour", "rssiHourCount"];
function writeRule(id, fullRate = false, positionLive = false, accuracy, details = "live") {
  const detail = (rule) => details === "off" ? never : details === "slow" ? occasional : rule;
  const [root, device, key, state] = id.split(".");
  if (root !== "devices" || !key) {
    return void 0;
  }
  if (state === void 0) {
    if (fullRate) {
      return void 0;
    }
    if (key === "position" || key === "positionHome3d") {
      if (!positionLive) {
        return position;
      }
      const error = accuracy == null ? void 0 : accuracy(device);
      const delta = Math.max(
        LIVE_DELTA_M,
        (typeof error === "number" && error > 0 ? error : 0) * LIVE_ACCURACY_SHARE
      );
      return { everyMs: SLOW_WRITE_MS, delta, distance: planeDistance };
    }
    return key === "positionQuality" ? positionLive ? liveQuality : quality : void 0;
  }
  if (device.startsWith("node_")) {
    if (details === "off") {
      return LINK_HOURLY.includes(state) ? void 0 : never;
    }
    return LINK_UNTHROTTLED.includes(state) ? void 0 : detail(slow);
  }
  if (STATISTICS.includes(state)) {
    return detail(slow);
  }
  if (LEVELS.includes(state)) {
    return detail(fullRate ? void 0 : level);
  }
  return DISTANCES.includes(state) ? detail(fullRate ? void 0 : distance) : void 0;
}
function isResetValue(value) {
  return value === -1 || value === false || value === "" || value === "{}" || value === "[]" || value === null;
}
class WriteThrottle {
  entries = /* @__PURE__ */ new Map();
  /** ids with a value that is not written yet */
  waiting = /* @__PURE__ */ new Set();
  /**
   * A new value of a state. If the result is true, the caller has to write it.
   *
   * @param id state id
   * @param val the value
   * @param now current time in ms
   * @param rule rule of the state
   * @param options options
   * @param options.force write it in any case, e.g. the answer to a command
   * @param options.reset the state is reset because nothing is known any more
   * @returns true if it is written now
   */
  offer(id, val, now, rule, options = {}) {
    const entry = this.entries.get(id);
    const reset = !!options.reset || isResetValue(val);
    if (rule.never) {
      this.entries.delete(id);
      this.waiting.delete(id);
      return false;
    }
    if (entry && !options.force) {
      entry.rule = rule;
      if (Object.is(entry.val, val)) {
        delete entry.pending;
        entry.expired = false;
        entry.reset = reset;
        this.waiting.delete(id);
        return false;
      }
      const early = rule.minMs !== void 0 && now >= entry.ts && now - entry.ts < rule.minMs;
      if (!reset && !entry.reset && !entry.expired && (early || !this.exceeds(entry, val)) && !this.isDue(entry, now)) {
        entry.pending = { val };
        this.waiting.add(id);
        return false;
      }
    }
    this.entries.set(id, { val, ts: now, reset, expired: false, rule });
    this.waiting.delete(id);
    return true;
  }
  /**
   * Values that were held back long enough; no newer value of them may arrive. The caller has to write them.
   *
   * @param now current time in ms
   * @returns id and value
   */
  due(now) {
    var _a;
    const result = [];
    for (const id of this.waiting) {
      const entry = this.entries.get(id);
      const changed = (entry == null ? void 0 : entry.pending) && this.exceeds(entry, entry.pending.val) && now - entry.ts >= ((_a = entry.rule.minMs) != null ? _a : 0);
      if ((entry == null ? void 0 : entry.pending) && (changed || this.isDue(entry, now))) {
        const { val } = entry.pending;
        this.entries.set(id, { val, ts: now, reset: isResetValue(val), expired: false, rule: entry.rule });
        this.waiting.delete(id);
        result.push([id, val]);
      }
    }
    return result;
  }
  /**
   * The database already holds this value, e.g. from before the start.
   *
   * @param id state id
   * @param val the value
   * @param rule rule of the state
   */
  seed(id, val, rule) {
    this.entries.set(id, { val, ts: 0, reset: isResetValue(val), expired: false, rule });
  }
  has(id) {
    return this.entries.has(id);
  }
  /**
   * Something happened that makes the next change of a state important.
   *
   * @param id state id
   */
  expire(id) {
    const entry = this.entries.get(id);
    if (entry) {
      entry.expired = true;
    }
  }
  /**
   * The state is gone.
   *
   * @param id state id
   */
  delete(id) {
    this.entries.delete(id);
    this.waiting.delete(id);
  }
  /**
   * A tree of states is gone.
   *
   * @param prefix id of the tree
   */
  forget(prefix) {
    for (const id of this.entries.keys()) {
      if (id === prefix || id.startsWith(`${prefix}.`)) {
        this.delete(id);
      }
    }
  }
  clear() {
    this.entries.clear();
    this.waiting.clear();
  }
  exceeds({ val, rule }, next) {
    if (rule.delta === void 0) {
      return false;
    }
    const delta = rule.delta - 1e-9;
    if (rule.distance) {
      return rule.distance(val, next) >= delta;
    }
    if (typeof val === "number" && typeof next === "number") {
      return Math.abs(next - val) >= delta;
    }
    return rule.delta === 0;
  }
  isDue({ ts, rule }, now) {
    return now - ts >= rule.everyMs || now < ts;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DISTANCE_DELTA_SHARE,
  FAST_WRITE_MS,
  LEVEL_DELTA_DB,
  LIVE_ACCURACY_SHARE,
  LIVE_DELTA_M,
  OCCASIONAL_WRITE_MS,
  POSITION_DELTA_M,
  QUALITY_DELTA_M,
  SLOW_WRITE_MS,
  WriteThrottle,
  planeDistance,
  writeRule
});
//# sourceMappingURL=write-throttle.js.map
