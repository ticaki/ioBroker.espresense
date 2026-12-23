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
var same_mark_exports = {};
__export(same_mark_exports, {
  SAME_MARK_M: () => SAME_MARK_M,
  groupMarks: () => groupMarks,
  sameMark: () => sameMark
});
module.exports = __toCommonJS(same_mark_exports);
const SAME_MARK_M = 0.05;
const sameMark = (a, b) => a.floor === b.floor && a.room === b.room && Math.hypot(a.x - b.x, a.y - b.y) <= SAME_MARK_M + 1e-9;
function groupMarks(points) {
  let groups = [];
  for (const point of points) {
    const near = groups.filter((g) => g.some((o) => sameMark(o, point)));
    groups = [...groups.filter((g) => !near.includes(g)), [...near.flat(), point]];
  }
  return groups;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SAME_MARK_M,
  groupMarks,
  sameMark
});
//# sourceMappingURL=same-mark.js.map
