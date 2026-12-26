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
var wall_model_exports = {};
__export(wall_model_exports, {
  WallModel: () => WallModel,
  defaultLevel: () => defaultLevel,
  gridOf: () => gridOf,
  planCache: () => planCache
});
module.exports = __toCommonJS(wall_model_exports);
var import_house_plan = require("./house-plan");
const LOUDNESS = { value: -60, sd: 10 };
const EXPONENT = { value: 2, sd: 0.3 };
const OFFSET = { value: 0, sd: 3 };
const INTERIOR = { value: 30, sd: 25 };
const EXTERIOR = { value: 50, sd: 25 };
const DOOR = { value: 1.5, sd: 1.5 };
const WINDOW = { value: 12, sd: 6 };
const CEILING = { value: 15, sd: 7 };
const OBSTACLE = {
  empty: { value: 2, sd: 3 },
  normal: { value: 8, sd: 6 },
  full: { value: 20, sd: 10 }
};
const MAX_SLANT = 3;
const DEVICE_HEIGHT = 1;
const RECEIVER_HEIGHT = 1.2;
const FIELD_SD = 4.5;
const FIELD_RANGE = 1.6;
const FIELD_OTHER_ROOM = 0.4;
const POINT_SD = 2;
const HIDDEN_SD = 8;
const CELL_SIZE = 0.5;
const METAL = /fridge|freezer|water_heater|boiler|battery|server|rack|meter|oven|safe|aquarium/i;
const planCache = () => ({ grids: /* @__PURE__ */ new Map(), features: /* @__PURE__ */ new Map() });
function defaultLevel(type) {
  return METAL.test(type) ? "full" : "normal";
}
function crossing(a, b, c, d) {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const det = rx * sy - ry * sx;
  if (Math.abs(det) < 1e-12) {
    return void 0;
  }
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / det;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / det;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? [t, u] : void 0;
}
function cholesky(A) {
  const n = A.length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i][j];
      for (let k = 0; k < j; k++) {
        sum -= A[i][k] * A[j][k];
      }
      A[i][j] = i === j ? Math.sqrt(Math.max(sum, 1e-9)) : sum / A[j][j];
    }
  }
  return (b, x = []) => {
    for (let i = 0; i < n; i++) {
      x[i] = b[i];
      for (let k = 0; k < i; k++) {
        x[i] -= A[i][k] * x[k];
      }
      x[i] /= A[i][i];
    }
    for (let i = n - 1; i >= 0; i--) {
      for (let k = i + 1; k < n; k++) {
        x[i] -= A[k][i] * x[k];
      }
      x[i] /= A[i][i];
    }
    return x;
  };
}
class WallModel {
  /**
   * @param house placed floor plan
   * @param receivers receivers with a known position
   * @param points learned points, may be empty
   * @param levels furniture that was classified by the user
   * @param cache what was calculated before for the same plan
   */
  constructor(house, receivers, points, levels = {}, cache = planCache()) {
    this.house = house;
    this.receivers = receivers;
    this.levels = levels;
    this.cache = cache;
    this.keys = receivers.map(({ id, place: p }) => `${id} ${p == null ? void 0 : p.x} ${p == null ? void 0 : p.y} ${p == null ? void 0 : p.z} ${p == null ? void 0 : p.floor}`);
    for (const p of points) {
      this.roomOf.set(p, this.room([p.x, p.y], this.floorOf(p)));
    }
    this.fit(points);
    receivers.forEach((_, r) => this.learnField(r, points));
  }
  /** estimated value per property, the prior where nothing was learned */
  values = /* @__PURE__ */ new Map();
  fields = /* @__PURE__ */ new Map();
  /** only used within expectedAt(), which runs for every place and receiver */
  scratch = { similar: [], solved: [] };
  /** receiver and where it hangs, for the cache */
  keys;
  plans = /* @__PURE__ */ new Map();
  priors = /* @__PURE__ */ new Map();
  roomOf = /* @__PURE__ */ new Map();
  floorOf(p) {
    var _a;
    return (_a = p.floor) != null ? _a : this.house.base;
  }
  room(p, floor) {
    return this.house.rooms.find((r) => r.floor === floor && (0, import_house_plan.insidePolygon)(p, r.points));
  }
  planOf(floor) {
    let plan = this.plans.get(floor);
    if (!plan) {
      const { walls, openings, obstacles } = this.house;
      plan = {
        walls: walls.flatMap(
          (wall, index) => wall.floor === floor ? [{ index, wall, length: Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]) }] : []
        ),
        openings: openings.filter((o) => o.floor === floor).map((o) => ({ door: o.kind === "door", line: [o.a, o.b] })),
        obstacles: obstacles.filter((o) => o.floor === floor),
        elevation: (0, import_house_plan.elevationOf)(this.house, floor)
      };
      this.plans.set(floor, plan);
    }
    return plan;
  }
  prior(key) {
    let prior = this.priors.get(key);
    if (!prior) {
      prior = this.usual(key[0], key.slice(1));
      this.priors.set(key, prior);
    }
    return prior;
  }
  usual(kind, id) {
    var _a, _b, _c;
    switch (kind) {
      case "L":
        return LOUDNESS;
      case "N":
        return EXPONENT;
      case "O":
        return OFFSET;
      case "W":
        return this.house.walls[Number(id)].exterior ? EXTERIOR : INTERIOR;
      case "D":
        return DOOR;
      case "C":
        return CEILING;
      case "G":
        return WINDOW;
      default:
        return OBSTACLE[(_c = this.levels[id]) != null ? _c : defaultLevel((_b = (_a = this.house.obstacles.find((o) => o.id === id)) == null ? void 0 : _a.type) != null ? _b : "")];
    }
  }
  /**
   * Everything that has an influence on the signal between a receiver and a place.
   *
   * @param r index of the receiver
   * @param place the place
   * @param floor its floor
   * @returns properties with their factors
   */
  features(r, place, floor) {
    const key = `${this.keys[r]} ${place[0]} ${place[1]} ${floor != null ? floor : ""}`;
    let result = this.cache.features.get(key);
    if (!result) {
      result = this.calculate(this.receivers[r], place, floor);
      this.cache.features.set(key, result);
    }
    return result;
  }
  gridIn(room, size) {
    var _a;
    const sizes = (_a = this.cache.grids.get(room)) != null ? _a : /* @__PURE__ */ new Map();
    this.cache.grids.set(room, sizes);
    let grid = sizes.get(size);
    if (!grid) {
      const spots = gridOf(room, size).map(([x, y]) => ({ x, y, floor: room.floor, room }));
      grid = { spots, features: /* @__PURE__ */ new Map() };
      sizes.set(size, grid);
    }
    return grid;
  }
  /**
   * The same as features() for all places of a room.
   *
   * @param r index of the receiver
   * @param grid the places
   * @returns the influences per place
   */
  featuresIn(r, grid) {
    let result = grid.features.get(this.keys[r]);
    if (!result) {
      result = grid.spots.map((s) => this.calculate(this.receivers[r], [s.x, s.y], s.floor));
      grid.features.set(this.keys[r], result);
    }
    return result;
  }
  calculate(receiver, place, floor) {
    var _a;
    if (!receiver.place) {
      return [
        ["L", 1],
        [`O${receiver.id}`, 1]
      ];
    }
    const { x, y, z } = receiver.place;
    const from = [x, y];
    const own = this.floorOf(receiver.place);
    const plan = this.planOf(floor);
    const distance = Math.hypot(
      place[0] - from[0],
      place[1] - from[1],
      this.planOf(own).elevation + (z != null ? z : RECEIVER_HEIGHT) - plan.elevation - DEVICE_HEIGHT
    );
    const result = [
      ["L", 1],
      ["N", -10 * Math.log10(Math.max(distance, 0.5))],
      [`O${receiver.id}`, 1]
    ];
    if (own !== floor) {
      const floors = ((_a = this.house.floors) != null ? _a : []).map((f) => f.id);
      const between = Math.abs(floors.indexOf(own != null ? own : "") - floors.indexOf(floor != null ? floor : ""));
      result.push(["C", -Math.max(between, 1)]);
      return result;
    }
    const flat = Math.hypot(place[0] - from[0], place[1] - from[1]) || 1;
    for (const { index, wall, length } of plan.walls) {
      const hit = crossing(from, place, wall.a, wall.b);
      if (!hit) {
        continue;
      }
      const at = [from[0] + (place[0] - from[0]) * hit[0], from[1] + (place[1] - from[1]) * hit[0]];
      const opening = plan.openings.find((o) => (0, import_house_plan.nearestOnPolygon)(at, o.line).distance < 0.05);
      if (opening) {
        const key = opening.door ? "D" : "G";
        const before = result.find((f) => f[0] === key);
        if (before) {
          before[1]--;
        } else {
          result.push([key, -1]);
        }
        continue;
      }
      const sine = Math.abs(
        (place[0] - from[0]) * (wall.b[1] - wall.a[1]) - (place[1] - from[1]) * (wall.b[0] - wall.a[0])
      ) / (flat * length);
      result.push([`W${index}`, -wall.thickness * Math.min(1 / Math.max(sine, 0.01), MAX_SLANT)]);
    }
    for (const { id, points } of plan.obstacles) {
      let hits = 0;
      let first = Infinity;
      let last = -Infinity;
      for (let i = 0; i < points.length; i++) {
        const hit = crossing(from, place, points[i], points[(i + 1) % points.length]);
        if (hit) {
          hits++;
          first = Math.min(first, hit[0]);
          last = Math.max(last, hit[0]);
        }
      }
      if ((0, import_house_plan.insidePolygon)(from, points)) {
        hits++;
        first = 0;
        last = Math.max(last, 0);
      }
      if ((0, import_house_plan.insidePolygon)(place, points)) {
        hits++;
        first = Math.min(first, 1);
        last = 1;
      }
      if (hits > 1) {
        result.push([`F${id}`, -(last - first) * flat]);
      }
    }
    return result;
  }
  sum(features) {
    var _a;
    let result = 0;
    for (let i = 0; i < features.length; i++) {
      const feature = features[i];
      result += feature[1] * ((_a = this.values.get(feature[0])) != null ? _a : this.prior(feature[0]).value);
    }
    return result;
  }
  /**
   * Estimate the properties from the learned points. Each one only moves away from its usual value as far as the
   * points demand it, so a few points cannot produce nonsense.
   *
   * @param points learned points
   */
  fit(points) {
    const rows = [];
    for (const p of points) {
      this.receivers.forEach(({ id }, r) => {
        const s = p.signals[id];
        if (s == null ? void 0 : s.heard) {
          const features = this.features(r, [p.x, p.y], this.floorOf(p));
          rows.push({ features, error: s.rssi - this.sum(features) });
        }
      });
    }
    const keys = [...new Set(rows.flatMap((r) => r.features.map((f) => f[0])))];
    if (!keys.length) {
      return;
    }
    const index = new Map(keys.map((k, i) => [k, i]));
    const A = keys.map((k, i) => keys.map((_k, j) => i === j ? 1 / this.prior(k).sd ** 2 : 0));
    const b = keys.map(() => 0);
    const weight = 1 / (FIELD_SD ** 2 + POINT_SD ** 2);
    for (const { features, error } of rows) {
      for (const [k, u] of features) {
        const i = index.get(k);
        b[i] += weight * u * error;
        for (const [l, v] of features) {
          A[i][index.get(l)] += weight * u * v;
        }
      }
    }
    const solution = cholesky(A)(b);
    keys.forEach((k, i) => {
      const value = this.prior(k).value + solution[i];
      this.values.set(k, "WDGFC".includes(k[0]) ? Math.max(value, 0) : value);
    });
    const exponent = this.values.get("N");
    if (exponent !== void 0) {
      this.values.set("N", Math.min(Math.max(exponent, 1.5), 3.5));
    }
  }
  similarity(a, b) {
    if (a.floor !== b.floor) {
      return 0;
    }
    const d2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
    return FIELD_SD ** 2 * Math.exp(-d2 / (2 * FIELD_RANGE ** 2)) * (a.room === b.room ? 1 : FIELD_OTHER_ROOM);
  }
  spotOf(p) {
    return { x: p.x, y: p.y, floor: this.floorOf(p), room: this.roomOf.get(p) };
  }
  /**
   * What the properties do not explain at the learned points also applies to their surroundings.
   *
   * @param r index of the receiver
   * @param points learned points
   */
  learnField(r, points) {
    const { id } = this.receivers[r];
    const known = points.filter((p) => {
      var _a;
      return (_a = p.signals[id]) == null ? void 0 : _a.heard;
    });
    if (!known.length) {
      return;
    }
    const spots = known.map((p) => this.spotOf(p));
    const K = spots.map((p, i) => spots.map((q, j) => this.similarity(p, q) + (i === j ? POINT_SD ** 2 : 0)));
    const errors = known.map((p) => {
      const s = p.signals[id];
      return (s == null ? void 0 : s.heard) ? s.rssi - this.sum(this.features(r, [p.x, p.y], this.floorOf(p))) : 0;
    });
    const solve = cholesky(K);
    this.fields.set(id, { spots, weights: solve(errors), solve });
  }
  /**
   * Expected signal strengths at a place.
   *
   * @param place the place
   * @param room its room
   * @returns value and variance per receiver
   */
  expected(place, room = this.room(place, this.house.base)) {
    const floor = room ? room.floor : this.house.base;
    return this.expectedAt({ x: place[0], y: place[1], floor, room }, (r) => this.features(r, place, floor));
  }
  expectedAt(spot, featuresOf) {
    const result = {};
    for (let r = 0; r < this.receivers.length; r++) {
      const receiver = this.receivers[r];
      let rssi = this.sum(featuresOf(r));
      let variance = FIELD_SD ** 2;
      const field = this.fields.get(receiver.id);
      if (field) {
        const { similar, solved } = this.scratch;
        const n = field.spots.length;
        for (let i = 0; i < n; i++) {
          similar[i] = this.similarity(spot, field.spots[i]);
        }
        field.solve(similar, solved);
        let learned = 0;
        let explained = 0;
        for (let i = 0; i < n; i++) {
          learned += similar[i] * field.weights[i];
          explained += similar[i] * solved[i];
        }
        rssi += learned;
        variance -= explained;
      }
      variance = Math.max(variance, 0);
      result[receiver.id] = { rssi, variance, hidden: (HIDDEN_SD / FIELD_SD) ** 2 * variance };
    }
    return result;
  }
  /**
   * Places spread evenly over rooms.
   *
   * @param rooms rooms of the plan and the id they get
   * @param size distance of the places in metres
   * @returns the places with their expected signals
   */
  cells(rooms, size = CELL_SIZE) {
    return rooms.flatMap(({ id, room }) => {
      const grid = this.gridIn(room, size);
      const features = this.receivers.map((_, r) => this.featuresIn(r, grid));
      return grid.spots.map((spot, i) => ({
        room: id,
        x: spot.x,
        y: spot.y,
        expected: this.expectedAt(spot, (r) => features[r][i])
      }));
    });
  }
  /** Estimated properties for the log and tests. */
  get properties() {
    return Object.fromEntries(this.values);
  }
}
function gridOf(room, size = CELL_SIZE) {
  const xs = room.points.map((p) => p[0]);
  const ys = room.points.map((p) => p[1]);
  const steps = (min, max) => {
    const n = Math.max(Math.round((max - min) / size), 1);
    return Array.from({ length: n }, (_, i) => min + (i + 0.5) * (max - min) / n);
  };
  const result = steps(Math.min(...xs), Math.max(...xs)).flatMap(
    (x) => steps(Math.min(...ys), Math.max(...ys)).map((y) => [x, y]).filter((p) => (0, import_house_plan.insidePolygon)(p, room.points))
  );
  return result.length ? result : [room.points[0]];
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  WallModel,
  defaultLevel,
  gridOf,
  planCache
});
//# sourceMappingURL=wall-model.js.map
