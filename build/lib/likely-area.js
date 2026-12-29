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
var import_house_plan = require("./house-plan");
const STEP = 0.125;
const REACH_ROOM = 0.35;
const REACH_OPEN = 0.7;
const MIN_AREA = 0.6;
const MIN_PART = 0.08;
const CORNER_DISTANCE = 0.4;
const MIN_CORNERS = 8;
const MAX_CELLS = 16e4;
const AREA_SHARE = 0.95;
const AREA_SHARPNESS = 0.6;
function fieldOf(places, outlineOf) {
  const most = Math.max(0, ...places.map((p) => p.weight));
  const used = places.filter((p) => p.weight > most / 1e3);
  if (!used.length) {
    return void 0;
  }
  const margin = 3 * REACH_OPEN + 3 * STEP;
  const x0 = Math.min(...used.map((p) => p.x)) - margin;
  const y0 = Math.min(...used.map((p) => p.y)) - margin;
  const nx = Math.ceil((Math.max(...used.map((p) => p.x)) + margin - x0) / STEP) + 1;
  const ny = Math.ceil((Math.max(...used.map((p) => p.y)) + margin - y0) / STEP) + 1;
  if (nx * ny > MAX_CELLS) {
    return void 0;
  }
  const values = new Float64Array(nx * ny);
  const masks = /* @__PURE__ */ new Map();
  const maskOf = (room) => {
    if (!masks.has(room)) {
      const outline = outlineOf(room);
      masks.set(
        room,
        outline && Uint8Array.from(
          values,
          (_v, c) => Number((0, import_house_plan.insidePolygon)([x0 + c % nx * STEP, y0 + Math.floor(c / nx) * STEP], outline))
        )
      );
    }
    return masks.get(room);
  };
  for (const p of used) {
    const mask = p.room === void 0 ? void 0 : maskOf(p.room);
    const reach = mask ? REACH_ROOM : REACH_OPEN;
    const [cx, cy] = [(p.x - x0) / STEP, (p.y - y0) / STEP];
    const r = 3 * reach / STEP;
    const cells = [];
    let sum = 0;
    for (let j = Math.ceil(cy - r); j <= cy + r; j++) {
      for (let i = Math.ceil(cx - r); i <= cx + r; i++) {
        const cell = j * nx + i;
        if (!mask || mask[cell]) {
          const d2 = ((i - cx) ** 2 + (j - cy) ** 2) * STEP ** 2;
          const v = Math.exp(-d2 / (2 * reach ** 2));
          cells.push([cell, v]);
          sum += v;
        }
      }
    }
    for (const [cell, v] of cells) {
      values[cell] += p.weight * v / sum;
    }
  }
  return { x0, y0, nx, ny, values };
}
function likeliest({ values, nx, ny, ...field }, share) {
  const sorted = Float64Array.from(values).sort().reverse();
  const total = sorted.reduce((sum2, v) => sum2 + v, 0);
  let level = 0;
  let sum = 0;
  for (const v of sorted) {
    sum += v;
    if (sum >= share * total) {
      level = v;
      break;
    }
  }
  let cells = Float64Array.from(values, (v) => v > 0 && v >= level ? 1 : 0);
  for (const step of [1, nx, 1, nx]) {
    const before = cells;
    cells = before.map((v, c) => {
      var _a, _b;
      return (((_a = before[c - step]) != null ? _a : 0) + 2 * v + ((_b = before[c + step]) != null ? _b : 0)) / 4;
    });
  }
  return { ...field, nx, ny, values: cells };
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
  const count = Math.max(Math.round(total / CORNER_DISTANCE), MIN_CORNERS);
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
function likelyArea(places, share, outlineOf = () => void 0) {
  const field = fieldOf(places, outlineOf);
  if (!field) {
    return [];
  }
  const loops = outlines(likeliest(field, share), 0.5).map((loop) => ({ loop, area: areaOf(loop) }));
  const least = Math.max(MIN_AREA, MIN_PART * loops.reduce((sum, l) => sum + l.area, 0));
  return loops.filter((l) => l.area >= least).map((l) => even(l.loop));
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AREA_SHARE,
  AREA_SHARPNESS,
  likelyArea
});
//# sourceMappingURL=likely-area.js.map
