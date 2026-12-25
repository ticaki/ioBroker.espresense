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
var room_test_exports = {};
__export(room_test_exports, {
  EQUAL_SHARE: () => EQUAL_SHARE,
  PASS_SHARE: () => PASS_SHARE,
  TEST_COUNT_MS: () => TEST_COUNT_MS,
  TEST_LEAD_MS: () => TEST_LEAD_MS,
  TEST_TICK_MS: () => TEST_TICK_MS,
  TestTally: () => TestTally,
  WALKS_ENOUGH: () => WALKS_ENOUGH,
  isReady: () => isReady,
  parseRoomTest: () => parseRoomTest,
  roomState: () => roomState,
  verdictAgain: () => verdictAgain,
  verdictOf: () => verdictOf,
  withoutRecord: () => withoutRecord
});
module.exports = __toCommonJS(room_test_exports);
var import_room_assignment = require("./room-assignment");
const TEST_LEAD_MS = 6e4;
const TEST_COUNT_MS = 6e4;
const TEST_TICK_MS = 2e3;
const PASS_SHARE = 0.8;
const EQUAL_SHARE = 0.1;
const WALKS_ENOUGH = 3;
const MIN_HEARD = 0.5;
function parseRoomTest(raw) {
  const t = typeof raw === "object" && raw ? raw : {};
  const isText = (v) => typeof v === "string" && !!v;
  const isShare = (v) => typeof v === "number" && v >= 0 && v <= 1;
  const { device, room, time, learned, nearest, confused, verdict, record, stale } = t;
  return isText(device) && isText(room) && typeof time === "number" && isShare(learned) && isShare(nearest) ? {
    device,
    room,
    time,
    learned,
    nearest,
    ...isText(confused) ? { confused } : {},
    verdict: verdict === "pass" || verdict === "inseparable" ? verdict : "again",
    ...isText(record) ? { record } : {},
    ...stale === true ? { stale } : {}
  } : void 0;
}
function withoutRecord(test) {
  const { device, room, time, learned, nearest, confused, verdict } = test;
  return { device, room, time, learned, nearest, ...confused ? { confused } : {}, verdict };
}
const share = (part, all) => Math.round(part / all * 100) / 100;
class TestTally {
  /** evaluations */
  ticks = 0;
  /** those in which the device was received */
  heard = 0;
  learned = 0;
  nearest = 0;
  wrong = /* @__PURE__ */ new Map();
  /**
   * @param found room recognised by what was learned
   * @param nearest room of the nearest receiver, NOT_HOME if the device is not received
   * @param room the room the user is in
   */
  add(found, nearest, room) {
    var _a;
    this.ticks++;
    if (nearest === import_room_assignment.NOT_HOME) {
      return;
    }
    this.heard++;
    if (nearest === room) {
      this.nearest++;
    }
    if (found === room) {
      this.learned++;
    } else {
      this.wrong.set(found, ((_a = this.wrong.get(found)) != null ? _a : 0) + 1);
    }
  }
  /** Shares of the time the device was received, undefined if that was not long enough. */
  get result() {
    if (!this.heard || this.heard < this.ticks * MIN_HEARD) {
      return void 0;
    }
    const [confused] = [...this.wrong].sort((a, b) => b[1] - a[1]);
    return {
      learned: share(this.learned, this.heard),
      nearest: share(this.nearest, this.heard),
      ...confused ? { confused: confused[0] } : {}
    };
  }
}
function verdictOf(result, walks, before) {
  if (result.learned >= PASS_SHARE) {
    return "pass";
  }
  const again = !!before && before.verdict !== "pass" && before.confused === result.confused;
  return again && walks >= WALKS_ENOUGH ? "inseparable" : "again";
}
function verdictAgain(result, walks, test) {
  return test.verdict === "inseparable" ? verdictOf(result, walks, test) : verdictOf(result, 0, void 0);
}
function roomState(recorded, test, outdated) {
  if (!recorded) {
    return "record";
  }
  if (!test) {
    return "test";
  }
  if (outdated) {
    return "retest";
  }
  const gain = Math.round((test.learned - test.nearest) * 100) / 100;
  return gain < -EQUAL_SHARE ? "worse" : gain > EQUAL_SHARE ? "better" : "same";
}
const isReady = (states) => states.every((s) => s === "same" || s === "better") && states.includes("better");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  EQUAL_SHARE,
  PASS_SHARE,
  TEST_COUNT_MS,
  TEST_LEAD_MS,
  TEST_TICK_MS,
  TestTally,
  WALKS_ENOUGH,
  isReady,
  parseRoomTest,
  roomState,
  verdictAgain,
  verdictOf,
  withoutRecord
});
//# sourceMappingURL=room-test.js.map
