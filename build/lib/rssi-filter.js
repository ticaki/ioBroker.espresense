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
var rssi_filter_exports = {};
__export(rssi_filter_exports, {
  RssiFilter: () => RssiFilter,
  rssiToDistance: () => rssiToDistance,
  weightedMedian: () => weightedMedian,
  weightedVariance: () => weightedVariance
});
module.exports = __toCommonJS(rssi_filter_exports);
const OUTLIER_DB = 5;
const CALM_DB = 3;
const JUMP_DB = 6;
function weightedMedian(values) {
  const sorted = values.filter((v) => v.weight > 0).sort((a, b) => a.value - b.value);
  const half = sorted.reduce((sum2, v) => sum2 + v.weight, 0) / 2;
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i].weight;
    if (sum > half) {
      return sorted[i].value;
    }
    if (sum === half) {
      return (sorted[i].value + sorted[i + 1].value) / 2;
    }
  }
  return NaN;
}
function weightedVariance(values) {
  const total = values.reduce((sum, v) => sum + v.weight, 0);
  if (total <= 0) {
    return 0;
  }
  const mean = values.reduce((sum, v) => sum + v.value * v.weight, 0) / total;
  return values.reduce((sum, v) => sum + v.weight * (v.value - mean) ** 2, 0) / total;
}
function rssiToDistance(rssi1m, rssi, absorption) {
  return 10 ** ((rssi1m - rssi) / (10 * absorption));
}
class RssiFilter {
  /** @param windowMs length of the window */
  constructor(windowMs) {
    this.windowMs = windowMs;
  }
  samples = [];
  smoothed;
  updatedAt = 0;
  /**
   * Add a report.
   *
   * @param sample the report; older ones than the last are sorted in
   */
  add(sample) {
    this.samples.push(sample);
    this.samples.sort((a, b) => a.t - b.t);
    const latest = this.samples[this.samples.length - 1].t;
    this.samples = this.samples.filter((s) => s.t > latest - this.windowMs);
    const target = this.center;
    if (this.smoothed === void 0) {
      this.smoothed = target;
    } else {
      const deviation = Math.abs(target - this.smoothed);
      const speed = Math.min(Math.max((deviation - CALM_DB) / (JUMP_DB - CALM_DB), 0), 1);
      const tau = this.windowMs / 2 * (1 - speed);
      const dt = Math.max(latest - this.updatedAt, 0);
      this.smoothed += (target - this.smoothed) * (tau > 0 ? 1 - Math.exp(-dt / tau) : 1);
    }
    this.updatedAt = latest;
  }
  /** Smoothed RSSI without any correction, NaN before the first report. */
  get value() {
    var _a;
    return (_a = this.smoothed) != null ? _a : NaN;
  }
  /** Median of the window. */
  get median() {
    return weightedMedian(this.samples.map((s) => ({ value: s.rssi, weight: s.n })));
  }
  /** Mean of the values near the median: without outliers, but finer than the whole numbers of the reports. */
  get center() {
    const median = this.median;
    const near = this.samples.filter((s) => Math.abs(s.rssi - median) <= OUTLIER_DB);
    const weight = near.reduce((sum, s) => sum + s.n, 0);
    return weight ? near.reduce((sum, s) => sum + s.rssi * s.n, 0) / weight : median;
  }
  /** Variance of the RSSI values in the window. */
  get variance() {
    return weightedVariance(this.samples.map((s) => ({ value: s.rssi, weight: s.n })));
  }
  /**
   * Variance of the distances in the window.
   *
   * @param toDistance RSSI without correction -> distance
   * @returns the variance
   */
  distanceVariance(toDistance) {
    return weightedVariance(this.samples.map((s) => ({ value: toDistance(s.rssi), weight: s.n })));
  }
  /**
   * Mean time between two packets in the window.
   *
   * @param reportMs time covered by a single report, used as long as there is only one
   * @returns the interval in ms
   */
  interval(reportMs) {
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (!first) {
      return 0;
    }
    if (last.t === first.t) {
      return reportMs / this.samples.reduce((sum, s) => sum + s.n, 0);
    }
    return (last.t - first.t) / this.samples.slice(1).reduce((sum, s) => sum + s.n, 0);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  RssiFilter,
  rssiToDistance,
  weightedMedian,
  weightedVariance
});
//# sourceMappingURL=rssi-filter.js.map
