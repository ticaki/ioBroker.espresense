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
var route_exports = {};
__export(route_exports, {
  ROUTE_MAX: () => ROUTE_MAX,
  ROUTE_MIN: () => ROUTE_MIN,
  orientation: () => orientation,
  suggestRoute: () => suggestRoute
});
module.exports = __toCommonJS(route_exports);
var import_house_plan = require("./house-plan");
const ROUTE_MIN = 2;
const ROUTE_MAX = 60;
const OFFSETS = [0.5, 0.3, 0.15];
const NEAREST = 0.6;
const SPACING = 1.25;
const SAME = 0.35;
const round = (v) => Math.round(v * 100) / 100;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function orientation(points) {
  return points.reduce((sum, [x0, y0], i) => {
    const [x1, y1] = points[(i + 1) % points.length];
    return sum + x0 * y1 - x1 * y0;
  }, 0);
}
function inset(corners, offset) {
  const edges = corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length];
    const length = distance(a, b);
    const dir = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    return { dir, normal: [dir[1], -dir[0]] };
  });
  return corners.map((corner, i) => {
    const before = edges[(i + edges.length - 1) % edges.length];
    const after = edges[i];
    const cos = before.normal[0] * after.normal[0] + before.normal[1] * after.normal[1];
    const k = offset / Math.max(1 + cos, 0.4);
    return [
      corner[0] + (before.normal[0] + after.normal[0]) * k,
      corner[1] + (before.normal[1] + after.normal[1]) * k
    ];
  });
}
function along(corners, offset, spacing, obstacles, room) {
  const usable = (p) => (0, import_house_plan.insidePolygon)(p, room) && (0, import_house_plan.nearestOnPolygon)(p, room).distance >= offset * NEAREST && !obstacles.some((o) => (0, import_house_plan.insidePolygon)(p, o));
  const moved = inset(corners, offset);
  const found = [];
  moved.forEach((a, i) => {
    const b = moved[(i + 1) % moved.length];
    const parts = Math.max(Math.ceil(distance(a, b) / spacing), 1);
    for (let k = 0; k < parts; k++) {
      const p = [a[0] + (b[0] - a[0]) * k / parts, a[1] + (b[1] - a[1]) * k / parts];
      if (usable(p)) {
        found.push({ p, corner: k === 0 });
      }
    }
  });
  const result = [];
  for (const next of found) {
    const last = result[result.length - 1];
    if (!last || distance(last.p, next.p) >= SAME) {
      result.push(next);
    } else if (next.corner && !last.corner) {
      result[result.length - 1] = next;
    }
  }
  if (result.length > 1 && distance(result[0].p, result[result.length - 1].p) < SAME) {
    result.pop();
  }
  return result.map((r) => [round(r.p[0]), round(r.p[1])]);
}
function suggestRoute(room, anchor, obstacles = []) {
  let corners = room.filter((p, i) => distance(p, room[(i + 1) % room.length]) > 0.01);
  if (corners.length < 3) {
    return [];
  }
  if (orientation(corners) > 0) {
    corners = [...corners].reverse();
  }
  for (const offset of OFFSETS) {
    let spacing = SPACING;
    let points = along(corners, offset, spacing, obstacles, room);
    while (points.length > ROUTE_MAX && spacing < 100) {
      spacing *= 1.5;
      points = along(corners, offset, spacing, obstacles, room);
    }
    points = points.slice(0, ROUTE_MAX);
    if (points.length < ROUTE_MIN + 1) {
      continue;
    }
    const start = points.reduce(
      (best, p, i) => distance(p, anchor) < distance(points[best], anchor) ? i : best,
      0
    );
    const route = [...points.slice(start), ...points.slice(0, start)];
    return distance(route[0], anchor) < SAME ? route.slice(1) : route;
  }
  return [];
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ROUTE_MAX,
  ROUTE_MIN,
  orientation,
  suggestRoute
});
//# sourceMappingURL=route.js.map
