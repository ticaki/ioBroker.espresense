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
var room_quality_exports = {};
__export(room_quality_exports, {
  CHECK_WALK_PLACES: () => CHECK_WALK_PLACES,
  MIN_CHECKS: () => MIN_CHECKS,
  NEIGHBOUR_MS: () => NEIGHBOUR_MS,
  SAME_PLACE_M: () => SAME_PLACE_M,
  neighboursOf: () => neighboursOf,
  roomQuality: () => roomQuality,
  samePlaceAs: () => samePlaceAs
});
module.exports = __toCommonJS(room_quality_exports);
const NEIGHBOUR_MS = 3e4;
const CHECK_WALK_PLACES = 300;
const SAME_PLACE_M = 0.5;
const MIN_CHECKS = 10;
function neighboursOf(place, whole = false) {
  return (other) => {
    var _a, _b;
    return other.walk === place.walk && (whole || Math.abs(((_a = other.at) != null ? _a : 0) - ((_b = place.at) != null ? _b : 0)) < NEIGHBOUR_MS);
  };
}
function samePlaceAs(point) {
  return (other) => other.id === point.id || !other.vague && other.floor === point.floor && Math.hypot(other.x - point.x, other.y - point.y) <= SAME_PLACE_M;
}
function roomQuality(checks) {
  var _a, _b;
  const rooms = /* @__PURE__ */ new Map();
  for (const { room, found } of checks) {
    const entry = (_a = rooms.get(room)) != null ? _a : { right: 0, n: 0, wrong: /* @__PURE__ */ new Map() };
    rooms.set(room, entry);
    entry.n++;
    if (found === room) {
      entry.right++;
    } else {
      entry.wrong.set(found, ((_b = entry.wrong.get(found)) != null ? _b : 0) + 1);
    }
  }
  return new Map(
    [...rooms].map(([room, { right, n, wrong }]) => {
      const [confused] = [...wrong].sort((a, b) => b[1] - a[1]);
      return [
        room,
        {
          share: right / n,
          n,
          ...confused ? { confused: confused[0] } : {},
          ...n < MIN_CHECKS ? { few: true } : {}
        }
      ];
    })
  );
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CHECK_WALK_PLACES,
  MIN_CHECKS,
  NEIGHBOUR_MS,
  SAME_PLACE_M,
  neighboursOf,
  roomQuality,
  samePlaceAs
});
//# sourceMappingURL=room-quality.js.map
