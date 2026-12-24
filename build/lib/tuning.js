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
var tuning_exports = {};
__export(tuning_exports, {
  nodeSettings: () => nodeSettings,
  tuningOf: () => tuningOf
});
module.exports = __toCommonJS(tuning_exports);
const PROFILES = {
  default: { skipMs: 5e3, windowMs: 15e3, distance: 0.5, handleS: 10 },
  balanced: { skipMs: 3e3, windowMs: 9e3, distance: 0.5, handleS: 6 },
  fast: { skipMs: 2e3, windowMs: 6e3, distance: 0.3, handleS: 4 }
};
const limit = (value, def, min, max) => Math.min(Math.max(Number.isFinite(Number(value)) ? Number(value) : def, min), max);
function tuningOf(config) {
  if (config.nodeTuning === "custom") {
    return {
      skipMs: Math.round(limit(config.nodeSkipMs, 0, 0, 3e6)),
      windowMs: Math.round(limit(config.nodeRssiWindowMs || 15e3, 15e3, 100, 6e4)),
      distance: limit(config.nodeSkipDistance, 0, 0, 10),
      handleS: Math.max(Number(config.MQTTHandleInterval) || 0, 0)
    };
  }
  return config.nodeTuning ? PROFILES[config.nodeTuning] : void 0;
}
function nodeSettings(config) {
  const tuning = tuningOf(config);
  if (!tuning) {
    return void 0;
  }
  const reset = config.nodeTuning === "default";
  return {
    skip_ms: reset ? "" : String(tuning.skipMs),
    rssi_window_ms: reset ? "" : String(tuning.windowMs),
    skip_distance: reset ? "" : String(tuning.distance)
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  nodeSettings,
  tuningOf
});
//# sourceMappingURL=tuning.js.map
