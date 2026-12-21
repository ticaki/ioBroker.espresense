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
var device_calibration_exports = {};
__export(device_calibration_exports, {
  CALIBRATION_STEPS: () => CALIBRATION_STEPS,
  CALIBRATION_STEP_MS: () => CALIBRATION_STEP_MS,
  offsetBetween: () => offsetBetween,
  parseCalibrations: () => parseCalibrations,
  summary: () => summary
});
module.exports = __toCommonJS(device_calibration_exports);
const CALIBRATION_STEPS = 8;
const CALIBRATION_STEP_MS = 25e3;
const HEARD_IN = 6;
const MIN_RECEIVERS = 3;
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const round1 = (v) => Math.round(v * 10) / 10;
function parseCalibrations(raw) {
  const result = {};
  if (!isRecord(raw)) {
    return result;
  }
  for (const [device, c] of Object.entries(raw).slice(0, 50)) {
    if (!isRecord(c) || !Array.isArray(c.steps)) {
      continue;
    }
    const steps = Array.from({ length: CALIBRATION_STEPS }, (_, i) => {
      const s = c.steps[i];
      if (!isRecord(s)) {
        return null;
      }
      const signals = {};
      for (const [receiver, v] of Object.entries(s)) {
        if (isRecord(v) && v.heard === false) {
          signals[receiver] = { heard: false };
        } else if (isRecord(v) && [v.rssi, v.sd, v.n].every((n) => typeof n === "number" && Number.isFinite(n))) {
          signals[receiver] = { heard: true, rssi: v.rssi, sd: v.sd, n: v.n };
        }
      }
      return signals;
    });
    result[device] = { steps, ...Number.isFinite(c.time) ? { time: c.time } : {}, ...summary(steps) };
  }
  return result;
}
function summary(steps) {
  if (steps.length < CALIBRATION_STEPS || steps.some((s) => !s)) {
    return {};
  }
  const receivers = new Set(steps.flatMap((s) => Object.keys(s != null ? s : {})));
  const signature = {};
  let variance = 0;
  for (const receiver of receivers) {
    const values = steps.flatMap((s) => {
      const v = s == null ? void 0 : s[receiver];
      return (v == null ? void 0 : v.heard) ? [v.rssi] : [];
    });
    if (values.length < HEARD_IN) {
      continue;
    }
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    signature[receiver] = round1(mean);
    variance += values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  }
  const count = Object.keys(signature).length;
  if (count < MIN_RECEIVERS) {
    return {};
  }
  return { signature, spread: round1(Math.sqrt(variance / count)) };
}
function offsetBetween(device, reference) {
  const common = Object.keys(device).filter((r) => reference[r] !== void 0);
  if (common.length < MIN_RECEIVERS) {
    return void 0;
  }
  return round1(common.reduce((sum, r) => sum + device[r] - reference[r], 0) / common.length);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CALIBRATION_STEPS,
  CALIBRATION_STEP_MS,
  offsetBetween,
  parseCalibrations,
  summary
});
//# sourceMappingURL=device-calibration.js.map
