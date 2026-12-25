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
  PartsTally: () => PartsTally,
  TEST_CARRIED_MS: () => TEST_CARRIED_MS,
  TEST_LEAD_MS: () => TEST_LEAD_MS,
  TEST_STILL_MS: () => TEST_STILL_MS,
  TEST_TICK_MS: () => TEST_TICK_MS,
  TestTally: () => TestTally,
  WALKS_ENOUGH: () => WALKS_ENOUGH,
  isReady: () => isReady,
  parseRoomTest: () => parseRoomTest,
  renameConfused: () => renameConfused,
  roomState: () => roomState,
  sharesAgain: () => sharesAgain,
  verdictAgain: () => verdictAgain,
  verdictOf: () => verdictOf,
  withoutRecord: () => withoutRecord
});
module.exports = __toCommonJS(room_test_exports);
var import_room_assignment = require("./room-assignment");
const TEST_LEAD_MS = 8e4;
const TEST_STILL_MS = 45e3;
const TEST_CARRIED_MS = 45e3;
const TEST_TICK_MS = 2e3;
const PASS_SHARE = 0.8;
const EQUAL_SHARE = 0.1;
const WALKS_ENOUGH = 3;
const MIN_HEARD = 0.5;
const PARTS = ["still", "carried"];
const isText = (v) => typeof v === "string" && !!v;
function parseShares(raw) {
  const isShare = (v) => typeof v === "number" && v >= 0 && v <= 1;
  const { learned, nearest, confused } = typeof raw === "object" && raw ? raw : {};
  return isShare(learned) && isShare(nearest) ? { learned, nearest, ...isText(confused) ? { confused } : {} } : void 0;
}
function parseRoomTest(raw) {
  const t = typeof raw === "object" && raw ? raw : {};
  const { device, room, time, verdict, record, stale } = t;
  const shares = parseShares(raw);
  const still = parseShares(t.still);
  const carried = parseShares(t.carried);
  return isText(device) && isText(room) && typeof time === "number" && shares ? {
    device,
    room,
    time,
    ...shares,
    ...still && carried ? { still, carried } : {},
    verdict: verdict === "pass" || verdict === "inseparable" ? verdict : "again",
    ...isText(record) ? { record } : {},
    ...stale === true ? { stale } : {}
  } : void 0;
}
function withoutRecord(test) {
  const { device, room, time, learned, nearest, confused, still, carried, verdict } = test;
  const parts = still && carried ? { still, carried } : {};
  return { device, room, time, learned, nearest, ...confused ? { confused } : {}, ...parts, verdict };
}
function renameConfused(test, from, to) {
  const wrong = [test, test.still, test.carried].filter((s) => (s == null ? void 0 : s.confused) === from);
  for (const shares of wrong) {
    shares.confused = to;
  }
  return !!wrong.length;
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
class PartsTally extends TestTally {
  parts = { still: new TestTally(), carried: new TestTally() };
  /**
   * @param found room recognised by what was learned
   * @param nearest room of the nearest receiver, NOT_HOME if the device is not received
   * @param room the room the user is in
   * @param part part of the test, none in a test from before there were any
   */
  add(found, nearest, room, part) {
    super.add(found, nearest, room);
    if (part) {
      this.parts[part].add(found, nearest, room);
    }
  }
  /** First part in which the device was hardly received. */
  get unheard() {
    return PARTS.find((p) => this.parts[p].ticks && !this.parts[p].result);
  }
  /** Shares over all and for each part, undefined if the device was hardly received in one of them. */
  get result() {
    const all = super.result;
    const still = this.parts.still.result;
    const carried = this.parts.carried.result;
    return all && !this.unheard ? { ...all, ...still && carried ? { still, carried } : {} } : void 0;
  }
}
function verdictOf(result, walks, before) {
  var _a, _b;
  const { still, carried } = result;
  const parts = still && carried ? [
    [still, (_a = before == null ? void 0 : before.still) != null ? _a : before],
    [carried, (_b = before == null ? void 0 : before.carried) != null ? _b : before]
  ] : [[result, before]];
  const failed = parts.filter(([{ learned }]) => learned < PASS_SHARE);
  if (!failed.length) {
    return "pass";
  }
  const again = (before == null ? void 0 : before.verdict) !== "pass" && failed.some(([now, last]) => !!last && last.learned < PASS_SHARE && last.confused === now.confused);
  return again && walks >= WALKS_ENOUGH ? "inseparable" : "again";
}
function sharesAgain(result, test) {
  const keep = (now, last) => ({
    learned: now.learned,
    nearest: (last != null ? last : now).nearest,
    ...now.confused ? { confused: now.confused } : {}
  });
  const { still, carried } = result;
  return {
    ...keep(result, test),
    ...still && carried ? { still: keep(still, test.still), carried: keep(carried, test.carried) } : {}
  };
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
  const gain = ({ learned, nearest }) => Math.round((learned - nearest) * 100) / 100;
  if (gain(test) < -EQUAL_SHARE || PARTS.some((p) => test[p] && gain(test[p]) < -2 * EQUAL_SHARE)) {
    return "worse";
  }
  return gain(test) > EQUAL_SHARE ? "better" : "same";
}
const isReady = (states) => states.every((s) => s === "same" || s === "better") && states.includes("better");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  EQUAL_SHARE,
  PASS_SHARE,
  PartsTally,
  TEST_CARRIED_MS,
  TEST_LEAD_MS,
  TEST_STILL_MS,
  TEST_TICK_MS,
  TestTally,
  WALKS_ENOUGH,
  isReady,
  parseRoomTest,
  renameConfused,
  roomState,
  sharesAgain,
  verdictAgain,
  verdictOf,
  withoutRecord
});
//# sourceMappingURL=room-test.js.map
