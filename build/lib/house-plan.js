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
var house_plan_exports = {};
__export(house_plan_exports, {
  clampIntoRoom: () => clampIntoRoom,
  elevationOf: () => elevationOf,
  floorView: () => floorView,
  houseChoices: () => houseChoices,
  insidePolygon: () => insidePolygon,
  middleOfOpening: () => middleOfOpening,
  middleOfWall: () => middleOfWall,
  nearestOnLine: () => nearestOnLine,
  nearestOnPolygon: () => nearestOnPolygon,
  originOf: () => originOf,
  placeHouse: () => placeHouse,
  pointsForArea: () => pointsForArea,
  polygonArea: () => polygonArea,
  readHouse: () => readHouse,
  roomAt: () => roomAt,
  roomCentre: () => roomCentre,
  suggestPlaces: () => suggestPlaces,
  toHome3d: () => toHome3d
});
module.exports = __toCommonJS(house_plan_exports);
const MAX_ROOMS = 100;
const MAX_FLOORS = 50;
const MAX_POINTS = 200;
const MAX_ITEMS = 2e3;
const MAX_SIZE = 500;
const SAME = 0.02;
const DEFAULT_EXTERIOR = 0.24;
const DEFAULT_INTERIOR = 0.12;
const DEFAULT_HEIGHT = 2.5;
const MAX_THICKNESS = 2;
const OBSTACLE_HEIGHT = 1.2;
const OBSTACLE_AREA = 0.2;
const NO_OBSTACLE = /lamp|light|rug|stairwell|parking|awning|camera|wifi|switch|socket|curtain|window|door|plant|frame/i;
const FURNITURE_AREA = 0.1;
const NO_FURNITURE = /lamp|light|(^|_)(led|rug|carpet|door|window|switch|socket)(_|$)|wall_panel|ac_unit|parking|awning|camera|wifi|curtain|plant|picture|photo/i;
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
class PlanError extends Error {
}
function fail(text) {
  throw new PlanError(text);
}
function record(v, what) {
  return isRecord(v) ? v : fail(`${what} is missing`);
}
function list(v, what, max, optional = false) {
  if (optional && (v === void 0 || v === null)) {
    return [];
  }
  if (!Array.isArray(v) || v.length > max) {
    return fail(`${what} is no list or too long`);
  }
  return v;
}
function num(v, what, min = -MAX_SIZE, max = MAX_SIZE) {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fail(`${what} is no valid number`);
}
function str(v, what) {
  return typeof v === "string" && v ? v.slice(0, 100) : fail(`${what} is missing`);
}
function point(v, what) {
  const p = list(v, what, 2);
  return [num(p[0], what), -num(p[1], what)];
}
function polygonArea(points) {
  let sum = 0;
  points.forEach(([x0, y0], i) => {
    const [x1, y1] = points[(i + 1) % points.length];
    sum += x0 * y1 - x1 * y0;
  });
  return Math.abs(sum) / 2;
}
function insidePolygon(p, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > p[1] !== yj > p[1] && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
function nearestOnLine(p, a, b) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.min(Math.max(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0), 1) : 0;
  return [a[0] + t * dx, a[1] + t * dy];
}
function nearestOnPolygon(p, points) {
  let best = { point: p, distance: Infinity };
  points.forEach((a, i) => {
    const q = nearestOnLine(p, a, points[(i + 1) % points.length]);
    const distance = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (distance < best.distance) {
      best = { point: q, distance };
    }
  });
  return best;
}
function plansOf(raw) {
  var _a;
  const data = record(raw, "content");
  if (data.version !== 2) {
    fail(`version ${(_a = JSON.stringify(data.version)) == null ? void 0 : _a.slice(0, 20)} is unknown`);
  }
  return record(data.plans, "plans");
}
function floorsOf(plan, id) {
  var _a;
  const building = record(record(plan, `plan ${id}`).building, "building");
  if (building.version !== 1) {
    fail(`building version ${(_a = JSON.stringify(building.version)) == null ? void 0 : _a.slice(0, 20)} is unknown`);
  }
  return list(building.floors, "floors", MAX_FLOORS);
}
const nameOf = (v, fallback) => typeof v === "string" && v ? v.slice(0, 100) : fallback;
function usedFloors(plan, id) {
  return floorsOf(plan, id).map((f) => record(f, "floor")).filter((raw) => list(raw.rooms, "rooms", MAX_ROOMS).length).map((raw) => {
    var _a, _b;
    return {
      id: str(raw.id, "floor id"),
      name: nameOf(raw.name, "floor"),
      elevation: num((_a = raw.elevation) != null ? _a : 0, "elevation of the floor"),
      height: num((_b = raw.height) != null ? _b : DEFAULT_HEIGHT, "height of the floor", 0, 50) || DEFAULT_HEIGHT,
      raw
    };
  }).sort((a, b) => a.elevation - b.elevation);
}
function houseChoices(raw) {
  return Object.entries(plansOf(raw)).flatMap(([plan, data]) => {
    const floors = usedFloors(data, plan);
    if (!floors.length) {
      return [];
    }
    const name = nameOf(isRecord(data) ? data.name : void 0, plan);
    const base = floors.reduce((a, b) => Math.abs(b.elevation) < Math.abs(a.elevation) ? b : a);
    return [
      {
        plan,
        floor: base.id,
        name: `${name}: ${floors.map((f) => f.name).join(", ")}`,
        floors: floors.map((f) => ({ id: f.id, name: f.name }))
      }
    ];
  });
}
function readHouse(raw, planId, floorId) {
  var _a;
  const plans = plansOf(raw);
  const plan = Object.hasOwn(plans, planId) ? plans[planId] : fail(`plan ${planId} no longer exists`);
  const floors = usedFloors(plan, planId);
  if (!floors.some((f) => f.id === floorId)) {
    record(
      floorsOf(plan, planId).find((f) => isRecord(f) && f.id === floorId),
      `floor ${floorId}`
    );
    fail("the floor has no rooms");
  }
  if (new Set(floors.map((f) => f.id)).size !== floors.length) {
    fail("two floors have the same id");
  }
  const { settings } = plan.building;
  const house = { rooms: [], walls: [], openings: [], obstacles: [] };
  const furniture = [];
  for (const { id: floor, raw: raw2 } of [...floors].sort((a, b) => Number(b.id === floorId) - Number(a.id === floorId))) {
    const part = readFloor(raw2, settings);
    const unique = (items, taken) => {
      const ids = new Set(taken.map((t) => t.id));
      return items.map((i) => ({ ...i, id: ids.has(i.id) ? `${floor}:${i.id}` : i.id, floor }));
    };
    house.rooms.push(...unique(part.rooms, house.rooms));
    house.walls.push(...part.walls.map((w) => ({ ...w, floor })));
    house.openings.push(...part.openings.map((o) => ({ ...o, floor })));
    house.obstacles.push(...unique(part.obstacles, house.obstacles));
    furniture.push(...unique((_a = part.furniture) != null ? _a : [], furniture));
  }
  house.furniture = furniture;
  house.base = floorId;
  house.floors = floors.map(({ raw: _raw, ...floor }) => floor);
  return { ...placeHouse(house, { x: 0, y: 0, turns: 0 }), corner: cornerOf(house) };
}
function readFloor(floor, settings) {
  const thicknessOf = (key, def) => {
    const value = isRecord(settings) ? settings[key] : void 0;
    return value === void 0 || value === null ? def : num(value, key, 0, 2);
  };
  const exterior = thicknessOf("wall_exterior", DEFAULT_EXTERIOR);
  const interior = thicknessOf("wall_interior", DEFAULT_INTERIOR);
  const rooms = list(floor.rooms, "rooms", MAX_ROOMS).map((r) => {
    const room = record(r, "room");
    const id = str(room.id, "room id");
    const points = list(room.points, `room ${id}`, MAX_POINTS).map((p) => point(p, `corner of ${id}`));
    if (points.length < 3 || polygonArea(points) < 0.01) {
      fail(`room ${id} has no area`);
    }
    const thickness = list(room.wall_thickness, "wall_thickness", MAX_POINTS, true);
    const heights = list(room.wall_heights, "wall_heights", MAX_POINTS, true);
    return {
      id,
      name: typeof room.name === "string" && room.name.trim() ? room.name.trim().slice(0, 100) : id,
      points,
      area: polygonArea(points),
      ...typeof room.area_id === "string" && room.area_id.startsWith("enum.rooms.") ? { enumId: room.area_id.slice(0, 200) } : {},
      thickness: points.map(
        (_p, i) => typeof thickness[i] === "number" ? num(thickness[i], "wall_thickness", 0, 2) : void 0
      ),
      // a height of 0 is an open passage without wall
      open: points.map((_p, i) => heights[i] === 0)
    };
  });
  if (new Set(rooms.map((r) => r.id)).size !== rooms.length) {
    fail("two rooms have the same id");
  }
  const walls = wallsOf(rooms, exterior, interior);
  for (const w of list(floor.walls, "walls", MAX_ITEMS, true)) {
    const wall = record(w, "wall");
    if (typeof wall.thickness === "number" && wall.thickness > MAX_THICKNESS) {
      continue;
    }
    walls.push({
      a: point(wall.a, "wall"),
      b: point(wall.b, "wall"),
      thickness: typeof wall.thickness === "number" ? num(wall.thickness, "thickness", 0, MAX_THICKNESS) : interior,
      exterior: false
    });
  }
  const openings = list(floor.openings, "openings", MAX_ITEMS, true).map(
    (o) => openingOf(record(o, "opening"), rooms, floor)
  );
  const items = list(floor.furniture, "furniture", MAX_ITEMS, true);
  const obstacles = items.flatMap((f) => obstacleOf(record(f, "furniture")));
  const furniture = items.flatMap(furnitureOf);
  return {
    rooms: rooms.map(({ thickness: _thickness, open: _open, ...room }) => room),
    walls,
    openings: openings.filter((o) => o !== void 0),
    obstacles,
    furniture
  };
}
function wallsOf(rooms, exterior, interior) {
  const corners = rooms.flatMap((r) => r.points);
  const parts = [];
  for (const room of rooms) {
    room.points.forEach((a, i) => {
      const b = room.points[(i + 1) % room.points.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < SAME) {
        return;
      }
      const cuts = corners.filter((c) => {
        const q = nearestOnLine(c, a, b);
        return Math.hypot(c[0] - q[0], c[1] - q[1]) < SAME;
      }).map((c) => ((c[0] - a[0]) * (b[0] - a[0]) + (c[1] - a[1]) * (b[1] - a[1])) / length).filter((t) => t > SAME && t < length - SAME).concat(0, length).sort((u, v) => u - v);
      for (let k = 1; k < cuts.length; k++) {
        if (cuts[k] - cuts[k - 1] >= SAME) {
          const at = (t) => [
            a[0] + (b[0] - a[0]) * t / length,
            a[1] + (b[1] - a[1]) * t / length
          ];
          parts.push({
            a: at(cuts[k - 1]),
            b: at(cuts[k]),
            room: room.id,
            thickness: room.thickness[i],
            open: room.open[i]
          });
        }
      }
    });
  }
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 2 * SAME;
  const walls = [];
  const used = /* @__PURE__ */ new Set();
  parts.forEach((part, i) => {
    if (used.has(i)) {
      return;
    }
    const j = parts.findIndex(
      (o, k) => k > i && !used.has(k) && o.room !== part.room && (near(o.a, part.a) && near(o.b, part.b) || near(o.a, part.b) && near(o.b, part.a))
    );
    const other = j >= 0 ? parts[j] : void 0;
    if (other) {
      used.add(j);
    }
    if (part.open || (other == null ? void 0 : other.open)) {
      return;
    }
    const set = [part.thickness, other == null ? void 0 : other.thickness].filter((t) => t !== void 0 && t > 0);
    walls.push({
      a: part.a,
      b: part.b,
      thickness: set.length ? Math.max(...set) : other ? interior : exterior,
      exterior: !other
    });
  });
  return walls;
}
function openingOf(o, rooms, floor) {
  var _a;
  const kind = o.type === "door" ? "door" : o.type === "window" ? "window" : void 0;
  let line;
  if (typeof o.wall === "string" && o.wall) {
    const wall = list(floor.walls, "walls", MAX_ITEMS, true).find((w) => isRecord(w) && w.id === o.wall);
    line = isRecord(wall) ? [point(wall.a, "wall"), point(wall.b, "wall")] : void 0;
  } else {
    const points = (_a = rooms.find((r) => r.id === o.room_id)) == null ? void 0 : _a.points;
    const edge = num(o.edge, "edge of an opening", 0, MAX_POINTS);
    line = (points == null ? void 0 : points[edge]) && [points[edge], points[(edge + 1) % points.length]];
  }
  if (!kind || !line) {
    return void 0;
  }
  const [a, b] = line;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const offset = num(o.offset, "offset of an opening");
  const half = num(o.width, "width of an opening", 0, 50) / 2;
  const at = (t) => {
    const share = length ? Math.min(Math.max(t / length, 0), 1) : 0;
    return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
  };
  return { a: at(offset - half), b: at(offset + half), kind };
}
function obstacleOf(f) {
  const type = typeof f.type === "string" ? f.type.slice(0, 100) : "";
  const [w, d, height] = [
    num(f.w, "furniture", 0, 100),
    num(f.d, "furniture", 0, 100),
    num(f.h, "furniture", 0, 100)
  ];
  if (height < OBSTACLE_HEIGHT || w * d < OBSTACLE_AREA || NO_OBSTACLE.test(type)) {
    return [];
  }
  return [shapeOf(f, type, w, d, height)];
}
function furnitureOf(f) {
  if (!isRecord(f)) {
    return [];
  }
  const type = typeof f.type === "string" ? f.type.slice(0, 100) : "";
  try {
    const [w, d, height] = [
      num(f.w, "furniture", 0, 100),
      num(f.d, "furniture", 0, 100),
      num(f.h, "furniture", 0, 100)
    ];
    return w * d < FURNITURE_AREA || NO_FURNITURE.test(type) ? [] : [shapeOf(f, type, w, d, height)];
  } catch {
    return [];
  }
}
function shapeOf(f, type, w, d, height) {
  var _a;
  const [x, z] = [num(f.x, "furniture"), num(f.z, "furniture")];
  const angle = num((_a = f.rotation) != null ? _a : 0, "furniture", -3600, 3600) * Math.PI / 180;
  const corner = (sx, sz) => {
    const [lx, lz] = [sx * w / 2, sz * d / 2];
    return [x + lx * Math.cos(angle) - lz * Math.sin(angle), -(z + lx * Math.sin(angle) + lz * Math.cos(angle))];
  };
  return {
    id: str(f.id, "furniture id"),
    type,
    name: typeof f.name === "string" && f.name ? f.name.slice(0, 100) : "",
    points: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
    height
  };
}
const mapHouse = (house, f) => ({
  rooms: house.rooms.map((r) => ({ ...r, points: r.points.map(f) })),
  walls: house.walls.map((w) => ({ ...w, a: f(w.a), b: f(w.b) })),
  openings: house.openings.map((o) => ({ ...o, a: f(o.a), b: f(o.b) })),
  obstacles: house.obstacles.map((o) => ({ ...o, points: o.points.map(f) })),
  ...house.furniture ? { furniture: house.furniture.map((o) => ({ ...o, points: o.points.map(f) })) } : {},
  ...house.floors ? { floors: house.floors } : {},
  ...house.base ? { base: house.base } : {}
});
const turn = ([x, y], turns) => {
  let p = [x, y];
  for (let i = 0; i < (turns % 4 + 4) % 4; i++) {
    p = [-p[1], p[0]];
  }
  return p;
};
function cornerOf(house, turns = 0) {
  const points = floorView(house, house.base).rooms.flatMap((r) => r.points).map((p) => turn(p, turns));
  return [Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1]))];
}
function floorView(house, floor) {
  if (!house.floors || house.floors.length < 2) {
    return house;
  }
  const on = (o) => o.floor === floor;
  return {
    ...house,
    rooms: house.rooms.filter(on),
    walls: house.walls.filter(on),
    openings: house.openings.filter(on),
    obstacles: house.obstacles.filter(on),
    ...house.furniture ? { furniture: house.furniture.filter(on) } : {}
  };
}
function elevationOf(house, floor) {
  var _a, _b, _c;
  const floors = house == null ? void 0 : house.floors;
  return (_c = (_b = (_a = floors == null ? void 0 : floors.find((f) => f.id === floor)) != null ? _a : floors == null ? void 0 : floors.find((f) => f.id === (house == null ? void 0 : house.base))) == null ? void 0 : _b.elevation) != null ? _c : 0;
}
function placeHouse(house, placement) {
  const [x0, y0] = cornerOf(house, placement.turns);
  const round = (v) => Math.round(v * 1e3) / 1e3;
  return mapHouse(house, (p) => {
    const [x, y] = turn(p, placement.turns);
    return [round(x - x0) + placement.x, round(y - y0) + placement.y];
  });
}
function originOf(house, placement) {
  if (!house.corner) {
    return void 0;
  }
  const [x, y] = turn([-house.corner[0], -house.corner[1]], placement.turns);
  const [x0, y0] = cornerOf(house, placement.turns);
  return [x - x0 + placement.x, y - y0 + placement.y];
}
function toHome3d(p, origin, turns) {
  const [x, y] = turn([p[0] - origin[0], p[1] - origin[1]], -turns);
  const round = (v) => Math.round(v * 100) / 100 || 0;
  return [round(x), round(-y)];
}
function roomAt(house, p, floor = house.base) {
  return house.rooms.find((r) => r.floor === floor && insidePolygon(p, r.points));
}
function clampIntoRoom(p, room) {
  if (insidePolygon(p, room.points)) {
    return p;
  }
  const { point: edge, distance } = nearestOnPolygon(p, room.points);
  for (const step of [0.2, 0.05]) {
    const k = distance > 0 ? step / distance : 0;
    const q = [edge[0] + (edge[0] - p[0]) * k, edge[1] + (edge[1] - p[1]) * k];
    if (insidePolygon(q, room.points)) {
      return q;
    }
  }
  return edge;
}
function pointsForArea(area) {
  return area < 5 ? 2 : area < 12 ? 3 : area < 20 ? 5 : Math.min(Math.max(Math.ceil(area / 5), 5), 8);
}
function suggestPlaces(room, count, existing = []) {
  const xs = room.points.map((p) => p[0]);
  const ys = room.points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const step = Math.max(0.1, Math.max(x1 - x0, y1 - y0) / 60);
  const grid = [];
  for (let x = x0 + step / 2; x < x1; x += step) {
    for (let y = y0 + step / 2; y < y1; y += step) {
      if (insidePolygon([x, y], room.points)) {
        grid.push({ p: [x, y], wall: nearestOnPolygon([x, y], room.points).distance });
      }
    }
  }
  const widest = Math.max(0, ...grid.map((g) => g.wall));
  const usable = grid.filter((g) => g.wall >= Math.min(0.7, widest * 0.5));
  const chosen = [];
  while (chosen.length < count && usable.length) {
    const taken = [...existing, ...chosen];
    const score = (g) => taken.length ? Math.min(...taken.map((t) => Math.hypot(t[0] - g.p[0], t[1] - g.p[1]))) + 0.3 * g.wall : g.wall;
    const best = usable.reduce((a, b) => score(b) > score(a) ? b : a);
    chosen.push([Math.round(best.p[0] * 100) / 100, Math.round(best.p[1] * 100) / 100]);
  }
  return chosen;
}
function middleOfWall(wall, rooms) {
  const { a, b, thickness, exterior } = wall;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!exterior || !(length > 0)) {
    return [a, b];
  }
  const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const at = (from, along, across) => [
    from[0] + ux * along - uy * across,
    from[1] + uy * along + ux * across
  ];
  const inRoom = (p) => rooms.some((r) => insidePolygon(p, r));
  const left = inRoom(at(a, length / 2, 0.05));
  if (left === inRoom(at(a, length / 2, -0.05))) {
    return [a, b];
  }
  const out = (left ? -1 : 1) * thickness / 2;
  const longer = (from, direction) => inRoom(at(from, direction * 0.05, out)) || inRoom(at(from, direction * 0.05, -Math.sign(out) * 0.05)) ? 0 : direction * thickness;
  return [at(a, longer(a, -1), out), at(b, longer(b, 1), out)];
}
function middleOfOpening(opening, walls, rooms) {
  const { a, b } = opening;
  const centre = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const wall = walls.find((w) => {
    const [x, y] = nearestOnLine(centre, w.a, w.b);
    return w.exterior && Math.hypot(x - centre[0], y - centre[1]) < 0.05;
  });
  if (!wall) {
    return [a, b];
  }
  const [start, end] = middleOfWall(wall, rooms);
  const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
  const [nx, ny] = [-(wall.b[1] - wall.a[1]) / length, (wall.b[0] - wall.a[0]) / length];
  const across = ((start[0] + end[0]) / 2 - wall.a[0]) * nx + ((start[1] + end[1]) / 2 - wall.a[1]) * ny;
  const move = (p) => [p[0] + nx * across, p[1] + ny * across];
  return [move(a), move(b)];
}
function roomCentre(points) {
  var _a;
  const n = points.length;
  const centre = [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
  return insidePolygon(centre, points) ? centre : (_a = suggestPlaces({ id: "", name: "", area: 0, points }, 1)[0]) != null ? _a : centre;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  clampIntoRoom,
  elevationOf,
  floorView,
  houseChoices,
  insidePolygon,
  middleOfOpening,
  middleOfWall,
  nearestOnLine,
  nearestOnPolygon,
  originOf,
  placeHouse,
  pointsForArea,
  polygonArea,
  readHouse,
  roomAt,
  roomCentre,
  suggestPlaces,
  toHome3d
});
//# sourceMappingURL=house-plan.js.map
