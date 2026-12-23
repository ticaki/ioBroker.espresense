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
  for (const t of points.filter((p) => p.device === target && !p.walk)) {
    const s = points.find((p) => p.device === source && !p.walk && same(p, t));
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
const meanOf = (diff) => {
  const values = Object.values(diff);
  return values.reduce((a, b) => a + b, 0) / values.length;
};
function differenceFor(bases, room, method) {
  var _a;
  if (!bases.length) {
    return void 0;
  }
  if (method === "room") {
    return meanOf(((_a = bases.find((b) => b.room === room)) != null ? _a : bases[0]).diff);
  }
  return median(bases.map((b) => meanOf(b.diff)));
}
function miss(predicted, actual) {
  const values = Object.values(actual);
  return [values.reduce((sum, d) => sum + (predicted - d) ** 2, 0), values.length];
}
function conversionOf(points, source, target) {
  const bases = basesOf(points, source, target);
  if (!bases.length) {
    return void 0;
  }
  if (bases.length < 3) {
    return { bases, method: "room" };
  }
  const methods = ["room", "median"];
  const total = Object.fromEntries(methods.map((m) => [m, [0, 0]]));
  bases.forEach((base, i) => {
    const others = bases.filter((_, k) => k !== i);
    for (const method of methods) {
      const predicted = differenceFor(others, base.room, method);
      if (predicted !== void 0) {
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
    if (!p.walk && own.some((o) => !o.walk && same(o, p))) {
      continue;
    }
    if (!conversions.has(p.device)) {
      conversions.set(p.device, conversionOf(points, p.device, target));
    }
    const conversion = conversions.get(p.device);
    const diff = conversion && differenceFor(conversion.bases, p.room, conversion.method);
    if (diff === void 0) {
      result.push(p);
      continue;
    }
    const signals = Object.fromEntries(
      Object.entries(p.signals).map(([r, s]) => [
        r,
        s.heard ? { ...s, rssi: Math.round((s.rssi + diff) * 10) / 10 } : s
      ])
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
