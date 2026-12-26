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
var signal_tracker_exports = {};
__export(signal_tracker_exports, {
  SignalTracker: () => SignalTracker,
  nodeFloor: () => nodeFloor
});
module.exports = __toCommonJS(signal_tracker_exports);
var import_reachability = require("./reachability");
var import_rssi_filter = require("./rssi-filter");
function nodeFloor(rssi1m, absorption, maxDistance, rxOffset = 0) {
  if (rssi1m === void 0 || absorption === void 0 || maxDistance === void 0 || ![rssi1m, absorption, maxDistance, rxOffset].every(Number.isFinite) || maxDistance <= 0 || absorption <= 0) {
    return void 0;
  }
  return Math.round((rssi1m - 10 * absorption * Math.log10(maxDistance) - rxOffset) * 10) / 10;
}
class SignalTracker {
  /**
   * @param staleMs a receiver without a report for this long does not hear the device
   * @param windowMs smoothing of reports that are not smoothed yet
   * @param works additional condition for a receiver, e.g. the scanner of a panel is switched on
   * @param now clock
   * @param limit level below which a receiver itself does not report a device, see nodeFloor
   */
  constructor(staleMs, windowMs, works = () => true, now = Date.now, limit = () => void 0) {
    this.staleMs = staleMs;
    this.windowMs = windowMs;
    this.works = works;
    this.now = now;
    this.limit = limit;
  }
  receivers = /* @__PURE__ */ new Map();
  devices = /* @__PURE__ */ new Map();
  /**
   * Level below which the receiver itself does not report the device now.
   *
   * @param deviceId cleaned device id
   * @param receiver room id
   * @returns dBm, undefined = no limit known
   */
  floor(deviceId, receiver) {
    const floor = this.limit(deviceId, receiver);
    return floor !== void 0 && Number.isFinite(floor) ? floor : void 0;
  }
  /**
   * A receiver announced itself as online or offline.
   *
   * @param receiver room id
   * @param online its status
   * @param since when it changed, if that was not just now
   */
  setOnline(receiver, online, since) {
    const now = this.now();
    const entry = this.receivers.get(receiver);
    if (!entry) {
      this.receivers.set(receiver, { online, since: since != null ? since : now, last: now });
      return;
    }
    if (entry.online !== online || now - entry.last > import_reachability.RECEIVER_TIMEOUT_MS) {
      entry.online = online;
      entry.since = since != null ? since : now;
    }
    entry.last = now;
  }
  /**
   * Any other message of a receiver. It may be stored by the broker, so it does not make a receiver online.
   *
   * @param receiver room id
   */
  seen(receiver) {
    const entry = this.receivers.get(receiver);
    if (entry == null ? void 0 : entry.online) {
      this.setOnline(receiver, true);
    }
  }
  /**
   * The receiver no longer exists or belongs to somebody else.
   *
   * @param receiver room id
   */
  removeReceiver(receiver) {
    this.receivers.delete(receiver);
    for (const device of this.devices.values()) {
      device.receivers.delete(receiver);
    }
  }
  isOnline(receiver) {
    const entry = this.receivers.get(receiver);
    return !!(entry == null ? void 0 : entry.online) && this.now() - entry.last <= import_reachability.RECEIVER_TIMEOUT_MS && this.works(receiver);
  }
  /**
   * @param receiver room id
   * @returns since when it works without interruption, undefined if it does not
   */
  onlineFrom(receiver) {
    var _a;
    return this.isOnline(receiver) ? (_a = this.receivers.get(receiver)) == null ? void 0 : _a.since : void 0;
  }
  /**
   * An empty tracker that smooths like this one, to evaluate stored reports.
   *
   * @param now its clock
   * @param limit see constructor
   * @returns the tracker
   */
  fresh(now, limit) {
    return new SignalTracker(this.staleMs, this.windowMs, () => true, now, limit);
  }
  /** All receivers seen since the start. */
  get receiverIds() {
    return [...this.receivers.keys()];
  }
  /**
   * Was the receiver working all the time since then?
   *
   * @param receiver room id
   * @param since time
   * @returns true if silence means that it did not hear the device
   */
  onlineSince(receiver, since) {
    var _a, _b;
    return this.isOnline(receiver) && ((_b = (_a = this.receivers.get(receiver)) == null ? void 0 : _a.since) != null ? _b : Infinity) <= since;
  }
  /**
   * Add a report.
   *
   * @param deviceId cleaned device id
   * @param receiver room id
   * @param report the report
   * @param smoothed true if the receiver itself already smooths (ESPresense node)
   */
  add(deviceId, receiver, report, smoothed) {
    const now = this.now();
    let device = this.devices.get(deviceId);
    if (!device) {
      device = { since: now, last: now, receivers: /* @__PURE__ */ new Map() };
      this.devices.set(deviceId, device);
    }
    device.last = now;
    let entry = device.receivers.get(receiver);
    if (!entry || report.t - entry.last > this.staleMs) {
      entry = { filter: new import_rssi_filter.RssiFilter(smoothed ? this.windowMs / 3 : this.windowMs), last: report.t, raw: 0 };
      device.receivers.set(receiver, entry);
    }
    entry.filter.add(report);
    if (report.t >= entry.last) {
      entry.raw = report.rssi;
    }
    entry.last = Math.max(entry.last, report.t);
  }
  /**
   * Current signals of a device. Receivers that are offline, or not online for long enough to say that they do not
   * hear the device, are missing.
   *
   * @param deviceId cleaned device id
   * @param rawMs only the last report of each receiver counts, as it came and not older than this; missing: smoothed
   * @returns the signals
   */
  signals(deviceId, rawMs) {
    const result = {};
    const device = this.devices.get(deviceId);
    if (!device) {
      return result;
    }
    const limit = this.now() - Math.min(rawMs != null ? rawMs : this.staleMs, this.staleMs);
    for (const receiver of this.receivers.keys()) {
      if (!this.isOnline(receiver)) {
        continue;
      }
      const entry = device.receivers.get(receiver);
      const floor = this.floor(deviceId, receiver);
      if (entry && entry.last >= limit) {
        const rssi = rawMs === void 0 ? entry.filter.value : entry.raw;
        result[receiver] = { heard: true, rssi, sd: 0, n: 1 };
      } else if (this.onlineSince(receiver, limit) && device.since <= limit) {
        result[receiver] = { heard: false };
      }
      if (floor !== void 0 && result[receiver]) {
        result[receiver].floor = floor;
      }
    }
    return result;
  }
  /** Forget devices that are gone. Call regularly. */
  prune() {
    for (const [id, device] of this.devices) {
      if (this.now() - device.last > 2 * this.staleMs) {
        this.devices.delete(id);
      }
    }
    for (const [id, receiver] of this.receivers) {
      if (this.now() - receiver.last > 24 * 60 * 6e4) {
        this.removeReceiver(id);
      }
    }
  }
  /** Sizes of the tables, for tests. */
  get sizes() {
    return { devices: this.devices.size, receivers: this.receivers.size };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SignalTracker,
  nodeFloor
});
//# sourceMappingURL=signal-tracker.js.map
