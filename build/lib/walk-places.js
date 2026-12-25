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
var walk_places_exports = {};
__export(walk_places_exports, {
  MAX_COMPARED_PLACES: () => MAX_COMPARED_PLACES,
  WALK_MAX_PLACES: () => WALK_MAX_PLACES,
  WALK_PLACE_MS: () => WALK_PLACE_MS,
  thinOut: () => thinOut,
  walkPlaces: () => walkPlaces
});
module.exports = __toCommonJS(walk_places_exports);
const WALK_PLACE_MS = 5e3;
const WALK_MAX_PLACES = 360;
const MAX_COMPARED_PLACES = 1e4;
const AROUND_MS = 1e4;
const MIN_SD = 2;
const MIN_SD_AROUND = 4;
const MIN_HEARD = 2;
const AT_ANCHOR = 0.3;
const MIN_ROUND_MS = 15e3;
const MARK_MS = 4e3;
const LYING_DB = 3;
const LYING_CLEAR_DB = 4.5;
const LYING_WINDOW_MS = 5e3;
const LYING_RECEIVERS = 3;
function between(list, from, to) {
  const first = (ms) => {
    let [low, high] = [0, list.length];
    while (low < high) {
      const mid = low + high >> 1;
      if (list[mid][0] < ms) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return low;
  };
  return list.slice(first(from), first(to));
}
function profileOf(walk, from, to) {
  const profile = {};
  for (const [receiver, list] of Object.entries(walk.samples)) {
    const own = between(list, from, to);
    if (own.length >= 2) {
      profile[receiver] = own.reduce((sum, [, rssi]) => sum + rssi, 0) / own.length;
    }
  }
  return profile;
}
function difference(a, b) {
  const both = Object.keys(a).filter((r) => b[r] !== void 0);
  return both.length < LYING_RECEIVERS ? NaN : Math.sqrt(both.reduce((sum, r) => sum + (a[r] - b[r]) ** 2, 0) / both.length);
}
function lyingAround(walk, at) {
  const duration = walk.end - walk.start;
  const half = LYING_WINDOW_MS / 2;
  const centre = Math.min(Math.max(at, half), Math.max(duration - half, half));
  const reference = profileOf(walk, centre - half - 500, centre + half + 500);
  const reach = (direction) => {
    let last = at;
    let above = 0;
    for (let t = at + direction * 1e3; t >= 0 && t <= duration; t += direction * 1e3) {
      const d = difference(profileOf(walk, t - half, t + half), reference);
      if (Number.isNaN(d) || d > LYING_CLEAR_DB || d > LYING_DB && ++above >= 2) {
        break;
      }
      if (d <= LYING_DB) {
        above = 0;
        last = t;
      }
    }
    return last;
  };
  return { from: reach(-1), to: reach(1) };
}
function roundsOf(walk) {
  var _a, _b;
  const { anchor, marks = [], steps = [] } = walk;
  if (!(anchor == null ? void 0 : anchor.route) || anchor.route.length < 2) {
    return { rounds: [], lying: [] };
  }
  const free = (_b = (_a = steps.find(([, kind]) => kind === "free")) == null ? void 0 : _a[0]) != null ? _b : Infinity;
  const atAnchor = [
    ...steps.filter(([, kind]) => kind === "lying").map(([ms]) => ms),
    ...marks.filter(([, x, y]) => Math.hypot(x - anchor.x, y - anchor.y) <= AT_ANCHOR).map(([ms]) => ms)
  ].filter((ms) => ms < free).sort((a, b) => a - b);
  const path = [[anchor.x, anchor.y], ...anchor.route, [anchor.x, anchor.y]];
  const back = [...path].reverse();
  const rounds = [];
  const lying = atAnchor.length ? [lyingAround(walk, 0)] : [];
  for (const at of atAnchor) {
    const previous = lying[lying.length - 1];
    const now = lyingAround(walk, at);
    if (now.from <= previous.to) {
      previous.to = Math.max(previous.to, now.to);
      continue;
    }
    const begun = steps.filter(([ms, kind]) => kind === "round" && ms >= previous.to && ms < now.from);
    const from = begun.length ? begun[begun.length - 1][0] : previous.to;
    if (now.from - from >= MIN_ROUND_MS) {
      rounds.push({ from, to: now.from, path: rounds.length % 2 ? back : path });
    }
    lying.push(now);
  }
  return { rounds, lying };
}
function along(path, share) {
  const lengths = path.slice(1).map((p, i2) => Math.hypot(p[0] - path[i2][0], p[1] - path[i2][1]));
  let rest = share * lengths.reduce((sum, l) => sum + l, 0);
  let i = 0;
  while (i < lengths.length - 1 && rest > lengths[i]) {
    rest -= lengths[i++];
  }
  const part = lengths[i] ? Math.min(rest / lengths[i], 1) : 0;
  const mix = (k) => Math.round((path[i][k] + (path[i + 1][k] - path[i][k]) * part) * 100) / 100;
  return [mix(0), mix(1)];
}
function heard(reports, minSd) {
  const packets = reports.reduce((sum, [, , n]) => sum + n, 0);
  const mean = reports.reduce((sum, [, rssi, n]) => sum + rssi * n, 0) / packets;
  const sd = Math.sqrt(reports.reduce((sum, [, rssi, n]) => sum + n * (rssi - mean) ** 2, 0) / packets);
  return {
    heard: true,
    rssi: Math.round(mean * 10) / 10,
    sd: Math.round(Math.max(sd, minSd) * 10) / 10,
    n: reports.length
  };
}
function signalsOf(walk, from, to) {
  var _a, _b;
  const signals = {};
  for (const receiver of /* @__PURE__ */ new Set([...Object.keys(walk.samples), ...walk.working])) {
    const list = (_a = walk.samples[receiver]) != null ? _a : [];
    const within = (margin) => between(list, from - margin, to + margin);
    const own = within(0);
    const around = own.length ? [] : within(AROUND_MS);
    if (own.length) {
      signals[receiver] = heard(own, MIN_SD);
    } else if (around.length) {
      signals[receiver] = heard(around, MIN_SD_AROUND);
    } else if (walk.working.includes(receiver)) {
      signals[receiver] = { heard: false };
    } else {
      continue;
    }
    const floor = (_b = walk.floors) == null ? void 0 : _b[receiver];
    if (floor !== void 0) {
      signals[receiver].floor = floor;
    }
  }
  return signals;
}
function walkPlaces(walk, fallback) {
  const duration = walk.end - walk.start;
  let width = WALK_PLACE_MS;
  let count = Math.floor(duration / width + 0.5);
  if (count > WALK_MAX_PLACES) {
    count = WALK_MAX_PLACES;
    width = duration / count;
  }
  const { rounds, lying } = roundsOf(walk);
  const { anchor, marks = [] } = walk;
  return Array.from({ length: count }, (_, index) => {
    const from = index * width;
    const signals = signalsOf(walk, from, from + width);
    if (Object.values(signals).filter((s) => s.heard).length < MIN_HEARD) {
      return void 0;
    }
    const middle = (from + Math.min(from + width, duration)) / 2;
    const place = { id: `${walk.id}:${index}`, room: walk.room, walk: walk.id, at: middle, signals };
    const round = rounds.find((r) => middle >= r.from && middle <= r.to);
    if (round && anchor) {
      const [x, y] = along(round.path, (middle - round.from) / (round.to - round.from));
      return {
        ...place,
        x,
        y,
        ...anchor.floor ? { floor: anchor.floor } : {},
        ...anchor.height === void 0 ? {} : { z: anchor.height }
      };
    }
    if (anchor && lying.some((l) => middle >= l.from && middle <= l.to)) {
      return { ...place, x: anchor.x, y: anchor.y, ...anchor.floor ? { floor: anchor.floor } : {} };
    }
    const [mark] = marks.filter(([ms]) => Math.abs(ms - middle) <= MARK_MS).sort((a, b) => Math.abs(a[0] - middle) - Math.abs(b[0] - middle));
    if (mark) {
      return { ...place, x: mark[1], y: mark[2] };
    }
    return fallback ? { ...place, x: fallback.x, y: fallback.y, vague: true } : { ...place, x: 0, y: 0, vague: true, placeless: true };
  }).filter((p) => p !== void 0);
}
function thinOut(places, max = MAX_COMPARED_PLACES) {
  return places.length <= max ? places : Array.from({ length: max }, (_, i) => places[Math.floor(i * places.length / max)]);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MAX_COMPARED_PLACES,
  WALK_MAX_PLACES,
  WALK_PLACE_MS,
  thinOut,
  walkPlaces
});
//# sourceMappingURL=walk-places.js.map
