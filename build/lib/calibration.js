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
var calibration_exports = {};
__export(calibration_exports, {
  CALIBRATION_MS: () => CALIBRATION_MS,
  Calibrations: () => Calibrations
});
module.exports = __toCommonJS(calibration_exports);
var import_rssi_filter = require("./rssi-filter");
const CALIBRATION_MS = 45e3;
const KEEP_MS = 10 * 6e4;
const MAX_KEPT = 20;
const MIN_READINGS = 5;
const MAX_OFFSET_DB = 25;
class Calibrations {
  constructor(host, now = Date.now) {
    this.host = host;
    this.now = now;
  }
  runs = /* @__PURE__ */ new Map();
  /**
   * Start to collect values.
   *
   * @param device cleaned device id
   * @param room cleaned room id of the receiver 2 m away
   * @param target what is corrected
   * @returns the reason if it is not possible
   */
  start(device, room, target = "device") {
    var _a;
    const key = `${device}.${room}`;
    this.prune();
    if (((_a = this.runs.get(key)) == null ? void 0 : _a.status) === "running") {
      this.host.log.warn(`Calibration for ${key} is already running`);
      return "running";
    }
    if (target === "offset" && this.host.panelOffset(room) === void 0) {
      return "notPanel";
    }
    const run = { device, room, target, status: "running", end: this.now() + CALIBRATION_MS, samples: [] };
    this.runs.set(key, run);
    this.host.log.info(
      `Calibration ${key} started: device must be 2 m away from node ${room}, collecting ${CALIBRATION_MS / 1e3} s`
    );
    this.host.later(() => {
      this.finish(key, run).catch((e) => {
        run.status = "failed";
        run.error = "failed";
        this.host.log.warn(`Calibration ${key} failed: ${e}`);
      });
    }, CALIBRATION_MS);
    return void 0;
  }
  /**
   * Value of a receiver, ignored unless a calibration is running.
   *
   * @param device cleaned device id
   * @param room cleaned room id
   * @param rssi corrected signal strength
   * @param n number of packets behind it
   * @param rssi1m rssi@1m the receiver uses for this device
   */
  add(device, room, rssi, n, rssi1m) {
    const run = this.runs.size ? this.runs.get(`${device}.${room}`) : void 0;
    if ((run == null ? void 0 : run.status) === "running") {
      run.samples.push({ value: rssi, weight: n });
      run.rssi1m = rssi1m != null ? rssi1m : run.rssi1m;
    }
  }
  async finish(key, run) {
    var _a;
    const { device, room, samples } = run;
    const fail = (error, text2) => {
      run.status = "failed";
      run.error = error;
      this.host.log.warn(`Calibration ${key} aborted: ${text2}`);
    };
    if (samples.length < MIN_READINGS) {
      return fail("few", `only ${samples.length} readings received`);
    }
    const absorption = this.host.absorption(room);
    const median = (0, import_rssi_filter.weightedMedian)(samples);
    const loss = 10 * absorption * Math.log10(2);
    const text = `${samples.length} readings, median rssi ${median.toFixed(1)} dBm, absorption ${absorption}`;
    if (run.target === "offset") {
      const before = this.host.panelOffset(room);
      if (before === void 0) {
        return fail("notPanel", `${room} is no panel`);
      }
      if (run.rssi1m === void 0) {
        return fail("noRssi1m", "rssi@1m of the device is unknown");
      }
      const after = Math.round(before + run.rssi1m - loss - median);
      if (Math.abs(after) > MAX_OFFSET_DB) {
        return fail("implausible", `${text} -> offset ${after} dB is not plausible`);
      }
      this.host.log.info(`Calibration ${key}: ${text} -> rx_offset_rssi ${after} (was ${before})`);
      await this.host.applyOffset(room, after);
      Object.assign(run, { before, after });
    } else {
      if (!this.host.connected()) {
        return fail("notConnected", "no connection to the MQTT broker");
      }
      const after = Math.round(median + loss);
      this.host.log.info(`Calibration ${key}: ${text} -> rssi@1m ${after}`);
      const before = (_a = this.host.deviceRssi1m(device)) != null ? _a : run.rssi1m;
      await this.host.applyDevice(device, after);
      Object.assign(run, { before, after });
    }
    run.status = "done";
  }
  /**
   * The receiver was removed.
   *
   * @param room cleaned room id
   */
  forget(room) {
    for (const [key, run] of this.runs) {
      if (run.room === room) {
        this.runs.delete(key);
      }
    }
  }
  prune() {
    for (const [key, run] of this.runs) {
      if (run.status !== "running" && (this.now() - run.end > KEEP_MS || this.runs.size > MAX_KEPT)) {
        this.runs.delete(key);
      }
    }
  }
  /** Running and recently finished calibrations. */
  get list() {
    this.prune();
    return [...this.runs.values()].map(({ end, samples, rssi1m: _rssi1m, ...run }) => ({
      ...run,
      remaining: run.status === "running" ? Math.max(Math.ceil((end - this.now()) / 1e3), 0) : 0,
      total: CALIBRATION_MS / 1e3,
      readings: samples.length
    }));
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CALIBRATION_MS,
  Calibrations
});
//# sourceMappingURL=calibration.js.map
