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
var device_list_exports = {};
__export(device_list_exports, {
  DEVICE_LIST_INTERVAL_MS: () => DEVICE_LIST_INTERVAL_MS,
  DEVICE_LIST_KEEP_MS: () => DEVICE_LIST_KEEP_MS,
  DeviceList: () => DeviceList
});
module.exports = __toCommonJS(device_list_exports);
const DEVICE_LIST_INTERVAL_MS = 10 * 6e4;
const DEVICE_LIST_KEEP_MS = 5 * 6e4;
class DeviceList {
  devices = /* @__PURE__ */ Object.create(null);
  cycleStart;
  /**
   * @param now current time in ms
   */
  constructor(now = Date.now()) {
    this.cycleStart = now;
  }
  /**
   * Take over the list of an earlier run.
   *
   * @param json value of the state
   * @param now current time in ms
   */
  load(json, now = Date.now()) {
    this.devices = Object.assign(/* @__PURE__ */ Object.create(null), JSON.parse(json));
    this.cycleStart = now;
  }
  /**
   * A device reported.
   *
   * @param id device id
   * @param name its name
   * @param now current time in ms
   * @returns true if the list has to be written: new device or new name
   */
  see(id, name, now = Date.now()) {
    const before = this.devices[id];
    this.devices[id] = { name, lc: now };
    return (before == null ? void 0 : before.name) !== name;
  }
  /**
   * Is a device received at the moment? Devices the user did not choose have no states that would tell it.
   *
   * @param id device id
   * @param withinMs its last report is not older than this
   * @param now current time in ms
   * @returns true if it is
   */
  isReceived(id, withinMs, now = Date.now()) {
    const device = this.devices[id];
    return !!device && now - device.lc <= withinMs;
  }
  /**
   * Remove the devices not heard lately.
   *
   * @param now current time in ms
   */
  prune(now = Date.now()) {
    for (const [id, device] of Object.entries(this.devices)) {
      if (device.lc < now - DEVICE_LIST_KEEP_MS) {
        delete this.devices[id];
      }
    }
  }
  /**
   * Regular clean up.
   *
   * @param now current time in ms
   * @returns true every DEVICE_LIST_INTERVAL_MS, after old devices are removed: the list has to be written
   */
  maintain(now = Date.now()) {
    if (now - this.cycleStart < DEVICE_LIST_INTERVAL_MS && now >= this.cycleStart) {
      return false;
    }
    this.cycleStart = now;
    this.prune(now);
    return true;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEVICE_LIST_INTERVAL_MS,
  DEVICE_LIST_KEEP_MS,
  DeviceList
});
//# sourceMappingURL=device-list.js.map
