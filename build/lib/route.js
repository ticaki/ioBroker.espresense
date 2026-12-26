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
  ROUTE_DISTANCE: () => ROUTE_DISTANCE,
  ROUTE_MAX: () => ROUTE_MAX,
  ROUTE_MIN: () => ROUTE_MIN,
  blocksWay: () => blocksWay,
  orientation: () => orientation,
  suggestRoute: () => suggestRoute
});
module.exports = __toCommonJS(route_exports);
var import_house_plan = require("./house-plan");
const ROUTE_MIN = 2;
const ROUTE_MAX = 60;
const ROUTE_DISTANCE = 0.45;
const NEAREST = 0.15;
const HALF_GAP = 0.15;
const PASSABLE = 0.28;
const WIDEN = 0.2;
const SPACING = 1.25;
const SAME = 0.15;
const CLOSE = 0.35;
const BEND = 0.09;
const AT_ANCHOR = 0.25;
const TOLERANCE = 0.05;
const TALL = 1;
const LARGE_AREA = 1;
const LARGE_DEPTH = 0.6;
const STEP = 0.05;
const MAX_STEPS = 150;
const round = (v) => Math.round(v * 100) / 100;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function orientation(points) {
  return points.reduce((sum, [x0, y0], i) => {
    const [x1, y1] = points[(i + 1) % points.length];
    return sum + x0 * y1 - x1 * y0;
  }, 0);
}
function blocksWay({ points, height }) {
  if (height >= TALL || points.length < 4) {
    return true;
  }
  const [a, b] = [distance(points[0], points[1]), distance(points[1], points[2])];
  return a * b >= LARGE_AREA && Math.min(a, b) > LARGE_DEPTH;
}
function crosses(a, b, c, d) {
  const side = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}
function freeDistance(grid, room, furniture, walls) {
  const free = new Float64Array(grid.nx * grid.ny).fill(-1);
  const own = walls.filter(
    (w) => !w.exterior && [w.a, w.b].every((p) => (0, import_house_plan.insidePolygon)(p, room) || (0, import_house_plan.nearestOnPolygon)(p, room).distance < 0.05)
  );
  for (let i = 0; i < free.length; i++) {
    const p = [grid.x0 + i % grid.nx * grid.step, grid.y0 + Math.floor(i / grid.nx) * grid.step];
    if (!(0, import_house_plan.insidePolygon)(p, room) || furniture.some((f) => (0, import_house_plan.insidePolygon)(p, f))) {
      continue;
    }
    free[i] = Math.min(
      (0, import_house_plan.nearestOnPolygon)(p, room).distance,
      ...furniture.map((f) => (0, import_house_plan.nearestOnPolygon)(p, f).distance),
      ...own.map((w) => (0, import_house_plan.nearestOnPolygon)(p, [w.a, w.b]).distance - w.thickness / 2)
    );
  }
  return free;
}
function neighbourhood(grid, radius) {
  const reach = Math.floor(radius / grid.step);
  const steps = [];
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const d = Math.hypot(dx, dy) * grid.step;
      if (d < radius) {
        steps.push([dx, dy, d]);
      }
    }
  }
  return (i, use) => {
    const [x, y] = [i % grid.nx, Math.floor(i / grid.nx)];
    for (const [dx, dy, d] of steps) {
      if (x + dx >= 0 && x + dx < grid.nx && y + dy >= 0 && y + dy < grid.ny) {
        use(i + dx + dy * grid.nx, d);
      }
    }
  };
}
function narrowPlaces(grid, free) {
  const parent = new Int32Array(free.length).fill(-1);
  const widest = Float64Array.from(free);
  const rootOf = (i) => {
    let root = i;
    while (parent[root] !== root) {
      root = parent[root] = parent[parent[root]];
    }
    return root;
  };
  const result = [];
  const nodes = [...free.keys()].filter((i) => free[i] >= PASSABLE).sort((a, b) => free[b] - free[a]);
  for (const i of nodes) {
    parent[i] = i;
    for (const j of [i - 1, i + 1, i - grid.nx, i + grid.nx]) {
      if (parent[j] < 0) {
        continue;
      }
      const [a, b] = [rootOf(i), rootOf(j)];
      if (a === b) {
        continue;
      }
      if (Math.min(widest[a], widest[b]) > free[i] + grid.step * 0.75) {
        result.push(i);
      }
      const [big, small] = widest[a] >= widest[b] ? [a, b] : [b, a];
      parent[small] = big;
    }
  }
  return result;
}
function insideRoute(grid, free) {
  const wide = ROUTE_DISTANCE + HALF_GAP;
  const wantedAt = (half) => Math.min(Math.max(half - HALF_GAP, NEAREST), ROUTE_DISTANCE);
  const width = Float64Array.from(free);
  const around = neighbourhood(grid, wide);
  free.forEach((own, i) => {
    const radius = Math.min(own, wide);
    if (radius >= PASSABLE) {
      around(i, (j, d) => {
        if (d < radius && width[j] < radius && free[j] >= 0) {
          width[j] = radius;
        }
      });
    }
  });
  const wanted = new Float64Array(free.length).fill(ROUTE_DISTANCE);
  free.forEach((own, i) => {
    if (width[i] >= PASSABLE && own >= wantedAt(width[i])) {
      wanted[i] = wantedAt(width[i]);
    }
  });
  for (const i of narrowPlaces(grid, free)) {
    wanted[i] = Math.min(wanted[i], wantedAt(free[i]));
  }
  const [side, diagonal] = [grid.step * WIDEN, grid.step * WIDEN * Math.SQRT2];
  const { nx } = grid;
  const ease = (i, back) => {
    for (const [j, more] of [
      [i - back, side],
      [i - back * nx, side],
      [i - back * nx - 1, diagonal],
      [i - back * nx + 1, diagonal]
    ]) {
      if (j >= 0 && j < wanted.length) {
        wanted[i] = Math.min(wanted[i], wanted[j] + more);
      }
    }
  };
  for (let i = 0; i < wanted.length; i++) {
    ease(i, 1);
  }
  for (let i = wanted.length - 1; i >= 0; i--) {
    ease(i, -1);
  }
  const inside = free.map((own, i) => own - wanted[i]);
  const beside = neighbourhood(grid, PASSABLE);
  free.forEach((own, i) => {
    if (own < PASSABLE && inside[i] >= 0) {
      let best = -grid.step;
      beside(i, (j, d) => {
        if (free[j] >= PASSABLE) {
          best = Math.max(best, inside[j] - d);
        }
      });
      inside[i] = Math.min(inside[i], best);
    }
  });
  return inside;
}
function largestPart(grid, inside) {
  const part = new Int32Array(inside.length);
  let best = { id: 0, size: 0 };
  let id = 0;
  for (let start = 0; start < inside.length; start++) {
    if (inside[start] < 0 || part[start]) {
      continue;
    }
    part[start] = ++id;
    const queue = [start];
    for (let n = 0; n < queue.length; n++) {
      const i = queue[n];
      const x = i % grid.nx;
      for (const j of [x > 0 ? i - 1 : -1, x < grid.nx - 1 ? i + 1 : -1, i - grid.nx, i + grid.nx]) {
        if (j >= 0 && j < inside.length && inside[j] >= 0 && !part[j]) {
          part[j] = id;
          queue.push(j);
        }
      }
    }
    if (queue.length > best.size) {
      best = { id, size: queue.length };
    }
  }
  inside.forEach((v, i) => {
    if (v >= 0 && part[i] !== best.id) {
      inside[i] = -grid.step;
    }
  });
}
function border(grid, inside) {
  const places = /* @__PURE__ */ new Map();
  const next = /* @__PURE__ */ new Map();
  const cut = (i, j) => {
    const [a, b] = i < j ? [i, j] : [j, i];
    const key = `${a}-${b}`;
    if (!places.has(key)) {
      const k = inside[a] / (inside[a] - inside[b]);
      const at = (n) => [n % grid.nx, Math.floor(n / grid.nx)];
      const [p, q] = [at(a), at(b)];
      places.set(key, [
        grid.x0 + (p[0] + (q[0] - p[0]) * k) * grid.step,
        grid.y0 + (p[1] + (q[1] - p[1]) * k) * grid.step
      ]);
    }
    return key;
  };
  for (let y = 0; y < grid.ny - 1; y++) {
    for (let x = 0; x < grid.nx - 1; x++) {
      const i = x + y * grid.nx;
      const cell = [i, i + 1, i + 1 + grid.nx, i + grid.nx];
      const isIn = cell.map((n) => inside[n] >= 0);
      for (let k = 0; k < 4; k++) {
        if (!isIn[k] || isIn[(k + 3) % 4]) {
          continue;
        }
        let end = k;
        while (isIn[(end + 1) % 4]) {
          end++;
        }
        next.set(cut(cell[(k + 3) % 4], cell[k]), cut(cell[end % 4], cell[(end + 1) % 4]));
      }
    }
  }
  let best = [];
  while (next.size) {
    const line = [];
    let key = next.keys().next().value;
    while (key !== void 0 && next.has(key)) {
      line.push(places.get(key));
      const following = next.get(key);
      next.delete(key);
      key = following;
    }
    if (Math.abs(orientation(line)) > Math.abs(orientation(best))) {
      best = line;
    }
  }
  return orientation(best) > 0 ? best.reverse() : best;
}
function simplify(line) {
  const [a, b] = [line[0], line[line.length - 1]];
  let far = { i: 0, d: 0 };
  for (let i = 1; i < line.length - 1; i++) {
    const d = (0, import_house_plan.nearestOnPolygon)(line[i], [a, b]).distance;
    if (d > far.d) {
      far = { i, d };
    }
  }
  return far.d > TOLERANCE ? [...simplify(line.slice(0, far.i + 1)).slice(0, -1), ...simplify(line.slice(far.i))] : [a, b];
}
function cornersOf(line) {
  const outermost = (from) => line.reduce((best, p, i) => from(p) > from(line[best]) ? i : best, 0);
  const first = outermost((p) => p[0] + p[1] * 0.37);
  const turned = [...line.slice(first), ...line.slice(0, first)];
  const second = turned.reduce(
    (best, p, i) => distance(p, turned[0]) > distance(turned[best], turned[0]) ? i : best,
    0
  );
  const corners = [
    ...simplify(turned.slice(0, second + 1)).slice(0, -1),
    ...simplify([...turned.slice(second), turned[0]]).slice(0, -1)
  ];
  const result = [];
  for (const p of corners) {
    if (!result.length || distance(result[result.length - 1], p) >= SAME) {
      result.push(p);
    }
  }
  while (result.length > 1 && distance(result[0], result[result.length - 1]) < SAME) {
    result.pop();
  }
  while (result.length > ROUTE_MIN + 1) {
    let least = { i: -1, bend: BEND };
    result.forEach((p, i) => {
      const [before, after] = [result[(i || result.length) - 1], result[(i + 1) % result.length]];
      if (Math.min(distance(p, before), distance(p, after)) < CLOSE) {
        const bend = (0, import_house_plan.nearestOnPolygon)(p, [before, after]).distance;
        least = bend < least.bend ? { i, bend } : least;
      }
    });
    if (least.i < 0) {
      break;
    }
    result.splice(least.i, 1);
  }
  return result;
}
const subdivide = (corners, spacing) => corners.flatMap((a, i) => {
  const b = corners[(i + 1) % corners.length];
  const parts = Math.max(Math.ceil(distance(a, b) / spacing), 1);
  return Array.from({ length: parts }, (_, k) => [
    round(a[0] + (b[0] - a[0]) * k / parts),
    round(a[1] + (b[1] - a[1]) * k / parts)
  ]);
});
function openAt(points, anchor, room) {
  const count = points.length;
  const at = (i) => points[i % count];
  const crossings = (to, cutAt) => points.filter((p, i) => i !== cutAt && crosses(anchor, to, p, at(i + 1))).length + room.filter((p, i) => crosses(anchor, to, p, room[(i + 1) % room.length])).length;
  let best = { start: 0, cost: Infinity };
  for (let i = 0; i < count; i++) {
    const [end, start] = [at(i), at(i + 1)];
    const cost = (crossings(start, i) + crossings(end, i)) * 1e3 + // equally long: start with the closer one
    distance(anchor, start) * 1.01 + distance(anchor, end);
    if (cost < best.cost) {
      best = { start: (i + 1) % count, cost };
    }
  }
  const route = [...points.slice(best.start), ...points.slice(0, best.start)];
  if (route.length > ROUTE_MIN && distance(route[0], anchor) < AT_ANCHOR) {
    route.shift();
  }
  if (route.length > ROUTE_MIN && distance(route[route.length - 1], anchor) < AT_ANCHOR) {
    route.pop();
  }
  return route;
}
function suggestRoute(room, anchor, furniture = [], walls = []) {
  if (room.length < 3) {
    return [];
  }
  const [xs, ys] = [room.map((p) => p[0]), room.map((p) => p[1])];
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
  const step = Math.max(STEP, Math.max(w, h) / MAX_STEPS);
  const grid = {
    x0: x0 - step,
    y0: y0 - step,
    step,
    nx: Math.ceil(w / step) + 3,
    ny: Math.ceil(h / step) + 3
  };
  const inside = insideRoute(grid, freeDistance(grid, room, furniture, walls));
  largestPart(grid, inside);
  const line = border(grid, inside);
  if (line.length < 3) {
    return [];
  }
  const corners = cornersOf(line);
  let points = subdivide(corners, SPACING);
  for (let spacing = SPACING * 1.5; points.length > ROUTE_MAX && spacing < 100; spacing *= 1.5) {
    points = subdivide(corners, spacing);
  }
  points = points.slice(0, ROUTE_MAX);
  return points.length < ROUTE_MIN + 1 ? [] : openAt(points, anchor, room);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ROUTE_DISTANCE,
  ROUTE_MAX,
  ROUTE_MIN,
  blocksWay,
  orientation,
  suggestRoute
});
//# sourceMappingURL=route.js.map
