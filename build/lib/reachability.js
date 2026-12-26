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
var reachability_exports = {};
__export(reachability_exports, {
  RECEIVER_TIMEOUT_MS: () => RECEIVER_TIMEOUT_MS,
  Reachability: () => Reachability
});
module.exports = __toCommonJS(reachability_exports);
const RECEIVER_TIMEOUT_MS = 5 * 6e4;
class Reachability {
  /**
   * @param now clock
   */
  constructor(now = Date.now) {
    this.now = now;
  }
  /** online: undefined = it did not report yet */
  receivers = /* @__PURE__ */ new Map();
  /**
   * A receiver known from an earlier run. From now on it has some time to report.
   *
   * @param receiver room id
   */
  expect(receiver) {
    if (!this.receivers.has(receiver)) {
      this.receivers.set(receiver, { online: void 0, last: this.now() });
    }
  }
  /** All receivers that reported or are expected to. */
  get receiverIds() {
    return [...this.receivers.keys()];
  }
  /**
   * The receiver was reported as online or offline, or it just reported a device.
   *
   * @param receiver room id
   * @param online its status
   */
  status(receiver, online) {
    this.receivers.set(receiver, { online, last: this.now() });
  }
  /**
   * Any other message of a receiver. It may be stored by the broker, so it does not make a receiver online.
   *
   * @param receiver room id
   */
  seen(receiver) {
    const entry = this.receivers.get(receiver);
    if (entry == null ? void 0 : entry.online) {
      entry.last = this.now();
    }
  }
  /**
   * The receiver no longer exists.
   *
   * @param receiver room id
   */
  forget(receiver) {
    this.receivers.delete(receiver);
  }
  /**
   * @param receiver room id
   * @returns undefined as long as nothing is known about it
   */
  unreachable(receiver) {
    const entry = this.receivers.get(receiver);
    if (!entry) {
      return void 0;
    }
    if (entry.online === false || this.now() - entry.last > RECEIVER_TIMEOUT_MS) {
      return true;
    }
    return entry.online ? false : void 0;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  RECEIVER_TIMEOUT_MS,
  Reachability
});
//# sourceMappingURL=reachability.js.map
