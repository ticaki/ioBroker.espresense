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
var extrapolate_exports = {};
__export(extrapolate_exports, {
  basesOf: () => basesOf,
  conversionOf: () => conversionOf,
  differenceFor: () => differenceFor,
  pointsFor: () => pointsFor
});
module.exports = __toCommonJS(extrapolate_exports);
const SAME_PLACE = 0.011;
const same = (a, b) => Math.abs(a.x - b.x) < SAME_PLACE && Math.abs(a.y - b.y) < SAME_PLACE;
function difference(target, source) {
  const diff = {};
  for (const [r, t] of Object.entries(target)) {
    const s = source[r];
    if (t.heard && (s == null ? void 0 : s.heard)) {
      diff[r] = t.rssi - s.rssi;
    }
  }
  return diff;
}
function basesOf(points, source, target) {
  const bases = [];
  for (const t of points.filter((p) => p.device === target)) {
    const s = points.find((p) => p.device === source && same(p, t));
    if (s) {
      const diff = difference(t.signals, s.signals);
      if (Object.keys(diff).length) {
        bases.push({ room: t.room, time: Math.max(t.time, s.time), diff });
      }
    }
  }
  return bases.sort((a, b) => a.time - b.time);
}
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
function differenceFor(bases, room, method) {
  var _a;
  if (!bases.length) {
    return void 0;
  }
  if (method === "room") {
    return ((_a = bases.find((b) => b.room === room)) != null ? _a : bases[0]).diff;
  }
  const receivers = new Set(bases.flatMap((b) => Object.keys(b.diff)));
  return Object.fromEntries(
    [...receivers].map((r) => [r, median(bases.flatMap((b) => b.diff[r] === void 0 ? [] : [b.diff[r]]))])
  );
}
function miss(predicted, actual) {
  let sum = 0;
  let n = 0;
  for (const [r, d] of Object.entries(actual)) {
    if (predicted[r] !== void 0) {
      sum += (predicted[r] - d) ** 2;
      n++;
    }
  }
  return [sum, n];
}
function conversionOf(points, source, target) {
  const bases = basesOf(points, source, target);
  if (!bases.length) {
    return void 0;
  }
  if (bases.length < 3) {
    return { bases, method: "room" };
  }
  const total = { room: [0, 0], median: [0, 0] };
  bases.forEach((base, i) => {
    const others = bases.filter((_, k) => k !== i);
    for (const method of ["room", "median"]) {
      const predicted = differenceFor(others, base.room, method);
      if (predicted) {
        const [sum, n] = miss(predicted, base.diff);
        total[method][0] += sum;
        total[method][1] += n;
      }
    }
  });
  const rms = (t) => t[1] ? Math.sqrt(t[0] / t[1]) : Infinity;
  return { bases, method: rms(total.median) < rms(total.room) ? "median" : "room" };
}
function pointsFor(points, target) {
  const own = points.filter((p) => p.device === target);
  const conversions = /* @__PURE__ */ new Map();
  let converted = 0;
  const result = [...own];
  for (const p of points) {
    if (p.device === target) {
      continue;
    }
    if (own.some((o) => same(o, p))) {
      continue;
    }
    if (!conversions.has(p.device)) {
      conversions.set(p.device, conversionOf(points, p.device, target));
    }
    const conversion = conversions.get(p.device);
    const diff = conversion && differenceFor(conversion.bases, p.room, conversion.method);
    if (!diff) {
      result.push(p);
      continue;
    }
    const values = Object.values(diff);
    const common = values.reduce((a, b) => a + b, 0) / values.length;
    const signals = Object.fromEntries(
      Object.entries(p.signals).map(([r, s]) => {
        var _a;
        return [
          r,
          s.heard ? { ...s, rssi: Math.round((s.rssi + ((_a = diff[r]) != null ? _a : common)) * 10) / 10 } : s
        ];
      })
    );
    result.push({ ...p, id: `${p.id}~${target}`, device: target, signals });
    converted++;
  }
  return { points: result, converted };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  basesOf,
  conversionOf,
  differenceFor,
  pointsFor
});
//# sourceMappingURL=extrapolate.js.map
