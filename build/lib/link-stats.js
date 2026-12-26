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
var link_stats_exports = {};
__export(link_stats_exports, {
  LinkStats: () => LinkStats
});
module.exports = __toCommonJS(link_stats_exports);
const HOUR_MS = 36e5;
const MAX_LINKS = 500;
const MIN_READINGS = 40;
function middleMean(histogram) {
  const { n, bins } = histogram;
  const low = n / 4;
  const high = n - low;
  let seen = 0;
  let sum = 0;
  for (const [bin, count] of [...bins].sort((a, b) => a[0] - b[0])) {
    sum += bin * Math.max(0, Math.min(seen + count, high) - Math.max(seen, low));
    seen += count;
  }
  return Math.round(sum / (high - low)) / 10;
}
class LinkStats {
  /**
   * @param minReadings an hour with fewer readings is not reported
   */
  constructor(minReadings = MIN_READINGS) {
    this.minReadings = minReadings;
  }
  links = /* @__PURE__ */ new Map();
  /**
   * One reading of a link.
   *
   * @param sender cleaned id of the sending receiver
   * @param receiver cleaned room id
   * @param rssi dBm without receiver offset
   * @param t time of the reading
   */
  add(sender, receiver, rssi, t) {
    var _a;
    if (!(rssi >= -127 && rssi < 20)) {
      return;
    }
    const hour = Math.floor(t / HOUR_MS);
    const key = `${sender}/${receiver}`;
    let link = this.links.get(key);
    if (!link) {
      if (this.links.size >= MAX_LINKS) {
        return;
      }
      link = { sender, receiver, lastHour: hour, hours: /* @__PURE__ */ new Map() };
      this.links.set(key, link);
    }
    link.lastHour = Math.max(link.lastHour, hour);
    let histogram = link.hours.get(hour);
    if (!histogram) {
      histogram = { n: 0, bins: /* @__PURE__ */ new Map() };
      link.hours.set(hour, histogram);
    }
    const bin = Math.round(rssi * 10);
    histogram.n++;
    histogram.bins.set(bin, ((_a = histogram.bins.get(bin)) != null ? _a : 0) + 1);
  }
  /**
   * Hours that are over, each one only once.
   *
   * @param now current time
   * @returns the hours with enough readings, oldest first per link
   */
  take(now) {
    const current = Math.floor(now / HOUR_MS);
    const result = [];
    for (const [key, link] of this.links) {
      for (const [hour, histogram] of [...link.hours].sort((a, b) => a[0] - b[0])) {
        if (hour >= current) {
          continue;
        }
        link.hours.delete(hour);
        if (histogram.n >= this.minReadings) {
          const { sender, receiver } = link;
          result.push({ sender, receiver, rssi: middleMean(histogram), n: histogram.n });
        }
      }
      if (current - link.lastHour > 1) {
        this.links.delete(key);
      }
    }
    return result;
  }
  /**
   * The receiver was removed: its links in both directions are gone.
   *
   * @param receiver cleaned room id
   */
  remove(receiver) {
    for (const [key, link] of this.links) {
      if (link.receiver === receiver || link.sender === `node_${receiver}`) {
        this.links.delete(key);
      }
    }
  }
  /** Number of links, for tests. */
  get size() {
    return this.links.size;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LinkStats
});
//# sourceMappingURL=link-stats.js.map
