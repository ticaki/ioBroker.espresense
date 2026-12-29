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
var likely_area_exports = {};
__export(likely_area_exports, {
  AREA_SHARE: () => AREA_SHARE,
  AREA_SHARPNESS: () => AREA_SHARPNESS,
  likelyArea: () => likelyArea
});
module.exports = __toCommonJS(likely_area_exports);
const STEP = 0.25;
const BLUR = 0.7;
const MIN_AREA = 0.6;
const CORNERS = 0.6;
const MAX_CELLS = 4e4;
const AREA_SHARE = 0.9;
const AREA_SHARPNESS = 0.6;
function fieldOf(places) {
  const most = Math.max(0, ...places.map((p) => p.weight));
  const used = places.filter((p) => p.weight > most / 1e3);
  if (!used.length) {
    return void 0;
  }
  const reach = 3 * BLUR;
  const x0 = Math.min(...used.map((p) => p.x)) - reach - STEP;
  const y0 = Math.min(...used.map((p) => p.y)) - reach - STEP;
  const nx = Math.ceil((Math.max(...used.map((p) => p.x)) + reach + STEP - x0) / STEP) + 1;
  const ny = Math.ceil((Math.max(...used.map((p) => p.y)) + reach + STEP - y0) / STEP) + 1;
  if (nx * ny > MAX_CELLS) {
    return void 0;
  }
  const values = new Float64Array(nx * ny);
  for (const p of used) {
    const [cx, cy] = [(p.x - x0) / STEP, (p.y - y0) / STEP];
    const r = reach / STEP;
    for (let j = Math.ceil(cy - r); j <= cy + r; j++) {
      for (let i = Math.ceil(cx - r); i <= cx + r; i++) {
        const d2 = ((i - cx) ** 2 + (j - cy) ** 2) * STEP ** 2;
        values[j * nx + i] += p.weight * Math.exp(-d2 / (2 * BLUR ** 2));
      }
    }
  }
  return { x0, y0, nx, ny, values };
}
function levelOf(values, share) {
  const sorted = Float64Array.from(values).sort().reverse();
  const total = sorted.reduce((sum2, v) => sum2 + v, 0);
  let sum = 0;
  for (const v of sorted) {
    sum += v;
    if (sum >= share * total) {
      return v;
    }
  }
  return 0;
}
function outlines({ x0, y0, nx, ny, values }, level) {
  const next = /* @__PURE__ */ new Map();
  const corner = (edge) => {
    const from = edge >> 1;
    const to = edge & 1 ? from + nx : from + 1;
    const t = (level - values[from]) / (values[to] - values[from]);
    const [i, j] = [from % nx, Math.floor(from / nx)];
    return [x0 + (i + (edge & 1 ? 0 : t)) * STEP, y0 + (j + (edge & 1 ? t : 0)) * STEP];
  };
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const at = j * nx + i;
      const inside = [at, at + 1, at + nx + 1, at + nx].map((c) => values[c] >= level);
      const edges = [2 * at, 2 * (at + 1) + 1, 2 * (at + nx), 2 * at + 1];
      const out = [];
      const into = [];
      for (let e = 0; e < 4; e++) {
        if (inside[e] && !inside[(e + 1) % 4]) {
          out.push(e);
        } else if (!inside[e] && inside[(e + 1) % 4]) {
          into.push(e);
        }
      }
      for (const e of out) {
        const back = into.reduce((a, b) => (e - a + 4) % 4 < (e - b + 4) % 4 ? a : b);
        next.set(edges[e], edges[back]);
      }
    }
  }
  const result = [];
  while (next.size) {
    const loop = [];
    let [edge] = next.keys();
    for (let to = next.get(edge); to !== void 0; to = next.get(edge)) {
      loop.push(corner(edge));
      next.delete(edge);
      edge = to;
    }
    result.push(loop);
  }
  return result;
}
function areaOf(points) {
  return Math.abs(
    points.reduce((sum, [x, y], i) => {
      const [u, v] = points[(i + 1) % points.length];
      return sum + x * v - u * y;
    }, 0)
  ) / 2;
}
function even(loop) {
  const lengths = loop.map((a, i2) => {
    const b = loop[(i2 + 1) % loop.length];
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
  const total = lengths.reduce((sum, l) => sum + l, 0);
  const count = Math.max(Math.round(total / CORNERS), 6);
  const result = [];
  let i = 0;
  let passed = 0;
  for (let k = 0; k < count; k++) {
    const at = k * total / count;
    while (i < loop.length - 1 && passed + lengths[i] < at) {
      passed += lengths[i++];
    }
    const [a, b] = [loop[i], loop[(i + 1) % loop.length]];
    const t = lengths[i] ? Math.min((at - passed) / lengths[i], 1) : 0;
    result.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])].map((v) => Math.round(v * 100) / 100));
  }
  return result;
}
function likelyArea(places, share) {
  const field = fieldOf(places);
  if (!field) {
    return [];
  }
  return outlines(field, levelOf(field.values, share)).filter((loop) => areaOf(loop) >= MIN_AREA).map(even);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AREA_SHARE,
  AREA_SHARPNESS,
  likelyArea
});
//# sourceMappingURL=likely-area.js.map
