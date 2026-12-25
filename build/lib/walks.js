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
var walks_exports = {};
__export(walks_exports, {
  MAX_WALKS: () => MAX_WALKS,
  WALK_DELAYS_S: () => WALK_DELAYS_S,
  WALK_MAX_DECISIONS: () => WALK_MAX_DECISIONS,
  WALK_MAX_MARKS: () => WALK_MAX_MARKS,
  WALK_MAX_MS: () => WALK_MAX_MS,
  WALK_MAX_SAMPLES: () => WALK_MAX_SAMPLES,
  WALK_MAX_STEPS: () => WALK_MAX_STEPS,
  WALK_MIN_MS: () => WALK_MIN_MS,
  WALK_STEP_KINDS: () => WALK_STEP_KINDS,
  carryHeight: () => carryHeight,
  coordinate: () => coordinate,
  countReports: () => countReports,
  parseWalk: () => parseWalk,
  renameDecisions: () => renameDecisions,
  renameList: () => renameList,
  renameWalkReceiver: () => renameWalkReceiver,
  routePoints: () => routePoints,
  walkInfo: () => walkInfo,
  walkNote: () => walkNote,
  walkTimes: () => walkTimes
});
module.exports = __toCommonJS(walks_exports);
var import_route = require("./route");
const WALK_MIN_MS = 2e4;
const WALK_MAX_MS = 30 * 6e4;
const WALK_DELAYS_S = [0, 20, 60];
const WALK_MAX_SAMPLES = 12e4;
const WALK_MAX_DECISIONS = 5e3;
const MAX_WALKS = 200;
const WALK_MAX_MARKS = 500;
const WALK_MAX_STEPS = 50;
const WALK_STEP_KINDS = ["round", "lying", "free"];
const coordinate = (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e3 ? Math.round(v * 100) / 100 : void 0;
const carryHeight = (v) => typeof v === "number" && v >= 0 && v <= 2.5 ? Math.round(v * 10) / 10 : void 0;
function routePoints(v) {
  if (!Array.isArray(v) || v.length < import_route.ROUTE_MIN || v.length > import_route.ROUTE_MAX) {
    return void 0;
  }
  const points = v.flatMap((p) => {
    const [x, y] = Array.isArray(p) && p.length === 2 ? [coordinate(p[0]), coordinate(p[1])] : [];
    return x === void 0 || y === void 0 ? [] : [[x, y]];
  });
  return points.length === v.length ? points : void 0;
}
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v) => typeof v === "string" ? v.trim().slice(0, 100) : "";
const names = (v) => Array.isArray(v) ? [...new Set(v.map(text).filter(Boolean))] : [];
const isTime = (v) => typeof v === "number" && v >= 0 && v <= WALK_MAX_MS;
const isSample = (v) => Array.isArray(v) && v.length === 3 && isTime(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]) && v[2] > 0;
const isDecision = (v) => Array.isArray(v) && v.length === 3 && isTime(v[0]) && !!text(v[1]) && (v[2] === 0 || v[2] === 1);
const isMark = (v, length) => Array.isArray(v) && v.length === 3 && isTime(v[0]) && v[0] <= length && coordinate(v[1]) !== void 0 && coordinate(v[2]) !== void 0;
const isStep = (v, length) => Array.isArray(v) && v.length === 2 && isTime(v[0]) && v[0] <= length && WALK_STEP_KINDS.includes(v[1]);
function parseAnchor(v) {
  if (!isRecord(v)) {
    return void 0;
  }
  const [point, floor] = [text(v.point), text(v.floor)];
  const [x, y] = [coordinate(v.x), coordinate(v.y)];
  const [route, height] = [routePoints(v.route), carryHeight(v.height)];
  return (point || v.point === void 0) && x !== void 0 && y !== void 0 ? {
    ...point ? { point } : {},
    x,
    y,
    ...floor ? { floor } : {},
    ...route ? { route } : {},
    ...height === void 0 ? {} : { height }
  } : void 0;
}
function walkTimes(msg, now) {
  const { delay = 0, duration = WALK_MAX_MS / 1e3 } = msg;
  if (typeof delay !== "number" || !WALK_DELAYS_S.includes(delay)) {
    return void 0;
  }
  const length = typeof duration === "number" ? Math.round(duration * 1e3) : NaN;
  if (!(length >= WALK_MIN_MS && length <= WALK_MAX_MS)) {
    return void 0;
  }
  const start = now + delay * 1e3;
  return { start, end: start + length };
}
const walkNote = (value) => text(value);
function parseWalk(raw) {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.samples)) {
    return void 0;
  }
  const { id, start, end } = raw;
  const [room, device, note] = [text(raw.room), text(raw.device), text(raw.note)];
  if (typeof id !== "string" || !/^w[0-9a-z]{1,20}$/.test(id) || !room || !device) {
    return void 0;
  }
  if (typeof start !== "number" || typeof end !== "number" || !(end >= start && end - start <= WALK_MAX_MS)) {
    return void 0;
  }
  let left = WALK_MAX_SAMPLES;
  const samples = Object.entries(raw.samples).flatMap(([receiver, list]) => {
    const usable = Array.isArray(list) ? list.filter(isSample).slice(0, left) : [];
    left -= usable.length;
    return usable.length ? [[receiver, usable.sort((a, b) => a[0] - b[0])]] : [];
  });
  const decisions = Array.isArray(raw.decisions) ? raw.decisions.filter(isDecision).slice(0, WALK_MAX_DECISIONS) : [];
  const marks = (Array.isArray(raw.marks) ? raw.marks : []).filter((m) => isMark(m, end - start)).slice(0, WALK_MAX_MARKS).map(([ms, x, y]) => [ms, coordinate(x), coordinate(y)]).sort((a, b) => a[0] - b[0]);
  const anchor = parseAnchor(raw.anchor);
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).filter((s) => isStep(s, end - start)).slice(0, WALK_MAX_STEPS).sort((a, b) => a[0] - b[0]);
  const floors = Object.entries(isRecord(raw.floors) ? raw.floors : {}).filter(
    (entry) => typeof entry[1] === "number" && Number.isFinite(entry[1])
  );
  return {
    version: 1,
    id,
    room,
    device,
    start,
    end,
    ...note ? { note } : {},
    working: names(raw.working),
    smoothed: names(raw.smoothed),
    ...floors.length ? { floors: Object.fromEntries(floors.slice(0, 200)) } : {},
    samples: Object.fromEntries(samples),
    ...decisions.length ? { decisions } : {},
    ...marks.length ? { marks } : {},
    ...anchor ? { anchor } : {},
    ...steps.length ? { steps } : {}
  };
}
function countReports(samples) {
  return Object.fromEntries([...samples].map(([receiver, list]) => [receiver, list.length]));
}
function walkInfo(walk) {
  var _a;
  const { id, room, device, start, end, note, reports, marks, anchor, places } = walk;
  return {
    id,
    room,
    device,
    start,
    seconds: Math.round((end - start) / 1e3),
    ...note ? { note } : {},
    reports,
    marks: (_a = marks == null ? void 0 : marks.length) != null ? _a : 0,
    anchored: !!anchor,
    ...(anchor == null ? void 0 : anchor.height) === void 0 ? {} : { height: anchor.height },
    rounds: places.rounds.length
  };
}
const renameList = (list, from, to) => [
  ...new Set(list.map((id) => id === from ? to : id))
];
function renameDecisions(decisions, from, to) {
  let changed = false;
  for (const decision of decisions) {
    if (decision[1] === from && from !== to) {
      decision[1] = to;
      changed = true;
    }
  }
  return changed;
}
function renameWalkReceiver(walk, from, to) {
  var _a, _b, _c, _d;
  if (from === to) {
    return false;
  }
  const decided = renameDecisions((_a = walk.decisions) != null ? _a : [], from, to);
  if (!walk.samples[from] && !walk.working.includes(from) && !walk.smoothed.includes(from)) {
    return decided;
  }
  walk.working = renameList(walk.working, from, to);
  walk.smoothed = renameList(walk.smoothed, from, to);
  if (walk.samples[from]) {
    walk.samples[to] = [...(_b = walk.samples[to]) != null ? _b : [], ...walk.samples[from]].sort((a, b) => a[0] - b[0]);
    delete walk.samples[from];
  }
  if (((_c = walk.floors) == null ? void 0 : _c[from]) !== void 0) {
    walk.floors[to] = Math.max((_d = walk.floors[to]) != null ? _d : -Infinity, walk.floors[from]);
    delete walk.floors[from];
  }
  return true;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MAX_WALKS,
  WALK_DELAYS_S,
  WALK_MAX_DECISIONS,
  WALK_MAX_MARKS,
  WALK_MAX_MS,
  WALK_MAX_SAMPLES,
  WALK_MAX_STEPS,
  WALK_MIN_MS,
  WALK_STEP_KINDS,
  carryHeight,
  coordinate,
  countReports,
  parseWalk,
  renameDecisions,
  renameList,
  renameWalkReceiver,
  routePoints,
  walkInfo,
  walkNote,
  walkTimes
});
//# sourceMappingURL=walks.js.map
