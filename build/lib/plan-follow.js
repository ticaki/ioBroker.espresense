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
var plan_follow_exports = {};
__export(plan_follow_exports, {
  planFollow: () => planFollow
});
module.exports = __toCommonJS(plan_follow_exports);
const MAX_SHIFT = 1.5;
const MAX_ANGLE = 0.18;
const REACH = 5;
const EPSILON = 0.05;
const NO_CHANGE = 5e-3;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
function sidesOf(house, floor) {
  var _a;
  const sides = [];
  for (const room of house.rooms) {
    if (((_a = room.floor) != null ? _a : house.base) !== floor || room.points.length < 3) {
      continue;
    }
    let twice = 0;
    room.points.forEach(([x0, y0], i) => {
      const [x1, y1] = room.points[(i + 1) % room.points.length];
      twice += x0 * y1 - x1 * y0;
    });
    const left = twice > 0 ? 1 : -1;
    room.points.forEach((a, i) => {
      const b = room.points[(i + 1) % room.points.length];
      const [dx, dy] = sub(b, a);
      const length = Math.hypot(dx, dy);
      if (length > 0.05) {
        const dir = [dx / length, dy / length];
        sides.push({ a, b, dir, inward: [-dir[1] * left, dir[0] * left] });
      }
    });
  }
  return sides;
}
function candidates(side, after) {
  const length = Math.hypot(...sub(side.b, side.a));
  return after.filter((target) => {
    if (dot(side.inward, target.inward) < Math.cos(MAX_ANGLE)) {
      return false;
    }
    const ta = dot(sub(target.a, side.a), side.dir);
    const tb = dot(sub(target.b, side.a), side.dir);
    const overlap = Math.min(Math.max(ta, tb), length) - Math.max(Math.min(ta, tb), 0);
    return overlap > 0.05 && [side.a, side.b].some((p) => Math.abs(dot(sub(p, target.a), target.inward)) <= MAX_SHIFT);
  });
}
function shiftAt(foot, match) {
  let best;
  for (const target of match.targets) {
    const length = Math.hypot(...sub(target.b, target.a));
    const t = dot(sub(foot, target.a), target.dir);
    if (t < -0.05 || t > length + 0.05) {
      continue;
    }
    const shift = -dot(sub(foot, target.a), target.inward);
    if (Math.abs(shift) <= MAX_SHIFT && (!best || Math.abs(shift) < Math.abs(best.shift))) {
      best = { shift, normal: target.inward };
    }
  }
  return best;
}
function distanceToSide(p, side) {
  const length = Math.hypot(...sub(side.b, side.a));
  const t = Math.min(Math.max(dot(sub(p, side.a), side.dir), 0), length);
  const foot = [side.a[0] + side.dir[0] * t, side.a[1] + side.dir[1] * t];
  return { distance: Math.hypot(...sub(p, foot)), foot };
}
function sameFloor(floor, before, after) {
  var _a, _b;
  const old = (_a = before.floors) == null ? void 0 : _a.find((f) => f.id === floor);
  const floors = (_b = after.floors) != null ? _b : [];
  if (!old || floors.some((f) => f.id === floor)) {
    return floors.some((f) => f.id === floor) ? floor : after.base;
  }
  const named = floors.filter((f) => f.name === old.name);
  if (named.length === 1) {
    return named[0].id;
  }
  const level = floors.filter((f) => Math.abs(f.elevation - old.elevation) < 0.3);
  return level.length === 1 ? level[0].id : floor;
}
function planFollow(before, after) {
  var _a;
  const matches = /* @__PURE__ */ new Map();
  let moved = false;
  const floors = ((_a = before.floors) == null ? void 0 : _a.length) ? before.floors.map((f) => f.id) : [before.base];
  for (const floor of floors) {
    const target = sidesOf(after, sameFloor(floor, before, after));
    const found = [];
    for (const side of sidesOf(before, floor)) {
      const match = { side, targets: candidates(side, target) };
      if (match.targets.length) {
        found.push(match);
        const middle = [(side.a[0] + side.b[0]) / 2, (side.a[1] + side.b[1]) / 2];
        moved || (moved = [side.a, middle, side.b].some((p) => {
          var _a2, _b;
          return Math.abs((_b = (_a2 = shiftAt(p, match)) == null ? void 0 : _a2.shift) != null ? _b : 0) > NO_CHANGE;
        }));
      }
    }
    matches.set(floor, found);
  }
  moved || (moved = floors.some((f) => sameFloor(f, before, after) !== f));
  return {
    moved,
    follow: (p, floor) => {
      var _a2;
      const on = floor != null ? floor : before.base;
      const next = sameFloor(on, before, after);
      const found = (_a2 = matches.get(on)) != null ? _a2 : [];
      let [sxx, sxy, syy, bx, by, weights] = [0, 0, 0, 0, 0, 0];
      for (const m of found) {
        const { distance, foot } = distanceToSide(p, m.side);
        const there = distance <= REACH ? shiftAt(foot, m) : void 0;
        if (!there) {
          continue;
        }
        const w = 1 / (distance * distance + EPSILON * EPSILON);
        const [nx, ny] = there.normal;
        const { shift } = there;
        sxx += w * nx * nx;
        sxy += w * nx * ny;
        syy += w * ny * ny;
        bx += w * shift * nx;
        by += w * shift * ny;
        weights += w;
      }
      if (!weights) {
        return { point: p, floor: next };
      }
      const lambda = 1e-4;
      const [a, b, d] = [sxx + lambda, sxy, syy + lambda];
      const det = a * d - b * b;
      const vx = (d * bx - b * by) / det;
      const vy = (a * by - b * bx) / det;
      const round = (v) => Math.round(v * 1e3) / 1e3;
      return { point: [round(p[0] + vx), round(p[1] + vy)], floor: next };
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  planFollow
});
//# sourceMappingURL=plan-follow.js.map
