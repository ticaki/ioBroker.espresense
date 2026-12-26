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
  chooseWindows: () => chooseWindows,
  placesOf: () => placesOf,
  renameHead: () => renameHead,
  thinOut: () => thinOut,
  walkHead: () => walkHead,
  walkPlaces: () => walkPlaces,
  windowsOf: () => windowsOf
});
module.exports = __toCommonJS(walk_places_exports);
var import_walks = require("./walks");
const WALK_PLACE_MS = 5e3;
const WALK_MAX_PLACES = 360;
const MAX_COMPARED_PLACES = 5e3;
const SIMILAR_DB = 3;
const NOT_HEARD_DB = -98;
const SIMILAR_M = 0.5;
const SIMILAR_TO = 500;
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
const CELL = 3;
function firstOf(list, ms) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = low + high >> 1;
    if (list[mid][0] < ms) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}
function profileOf(walk, from, to) {
  const profile = {};
  for (const receiver of Object.keys(walk.samples)) {
    const list = walk.samples[receiver];
    const first = firstOf(list, from);
    const end = firstOf(list, to);
    if (end - first >= 2) {
      let sum = 0;
      for (let i = first; i < end; i++) {
        sum += list[i][1];
      }
      profile[receiver] = sum / (end - first);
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
      rounds.push({ from, to: now.from, back: rounds.length % 2 === 1 });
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
function heard(list, first, end, minSd) {
  let packets = 0;
  let sum = 0;
  for (let i = first; i < end; i++) {
    packets += list[i][2];
    sum += list[i][1] * list[i][2];
  }
  const mean = sum / packets;
  let squares = 0;
  for (let i = first; i < end; i++) {
    squares += list[i][2] * (list[i][1] - mean) ** 2;
  }
  return {
    heard: true,
    rssi: Math.round(mean * 10) / 10,
    sd: Math.round(Math.max(Math.sqrt(squares / packets), minSd) * 10) / 10,
    n: end - first
  };
}
function signalsOf(walk, receivers, from, to) {
  return receivers.map((receiver) => {
    var _a, _b, _c;
    const list = (_a = walk.samples[receiver]) != null ? _a : [];
    const within = (margin, minSd) => {
      const first = firstOf(list, from - margin);
      const end = firstOf(list, to + margin);
      return end > first ? heard(list, first, end, minSd) : void 0;
    };
    return (_c = (_b = within(0, MIN_SD)) != null ? _b : within(AROUND_MS, MIN_SD_AROUND)) != null ? _c : walk.working.includes(receiver) ? { heard: false } : void 0;
  });
}
const LARGEST = 32767;
const small = (v) => Math.min(Math.max(Math.round(v), -LARGEST), LARGEST);
function windowsOf(walk) {
  const duration = walk.end - walk.start;
  let width = WALK_PLACE_MS;
  let count = Math.floor(duration / width + 0.5);
  if (count > WALK_MAX_PLACES) {
    count = WALK_MAX_PLACES;
    width = duration / count;
  }
  const receivers = [.../* @__PURE__ */ new Set([...Object.keys(walk.samples), ...walk.working])];
  const windows = [];
  const levels = [];
  for (let index = 0; index < count; index++) {
    const from = index * width;
    const signals = signalsOf(walk, receivers, from, from + width);
    if (signals.filter((s) => s == null ? void 0 : s.heard).length < MIN_HEARD) {
      continue;
    }
    windows.push([index, (from + Math.min(from + width, duration)) / 2]);
    for (const s of signals) {
      levels.push(...(s == null ? void 0 : s.heard) ? [small(s.n), small(s.rssi * 10), small(s.sd * 10)] : [s ? 0 : -1, 0, 0]);
    }
  }
  return { windows, receivers, levels: Int16Array.from(levels), ...roundsOf(walk) };
}
function walkHead(walk) {
  const { samples, decisions = [], ...head } = walk;
  return {
    ...head,
    reports: (0, import_walks.countReports)(Object.entries(samples)),
    decided: [...new Set(decisions.map(([, room]) => room))],
    places: windowsOf(walk)
  };
}
function renameHead(head, from, to) {
  var _a, _b, _c;
  if (from === to) {
    return false;
  }
  const decided = head.decided.includes(from);
  head.decided = (0, import_walks.renameList)(head.decided, from, to);
  const { receivers, levels, windows } = head.places;
  if (!receivers.includes(from) && !head.smoothed.includes(from)) {
    return decided;
  }
  head.working = (0, import_walks.renameList)(head.working, from, to);
  head.smoothed = (0, import_walks.renameList)(head.smoothed, from, to);
  if (head.reports[from]) {
    head.reports[to] = ((_a = head.reports[to]) != null ? _a : 0) + head.reports[from];
    delete head.reports[from];
  }
  if (((_b = head.floors) == null ? void 0 : _b[from]) !== void 0) {
    head.floors[to] = Math.max((_c = head.floors[to]) != null ? _c : -Infinity, head.floors[from]);
    delete head.floors[from];
  }
  const merged = (0, import_walks.renameList)(receivers, from, to);
  const columns = merged.map((r) => receivers.flatMap((o, i) => (o === from ? to : o) === r ? [i] : []));
  const cell = (window, column) => {
    const start = (window * receivers.length + column) * CELL;
    return [...levels.subarray(start, start + CELL)];
  };
  const louder = (a, b) => a[0] < 0 || b[0] > 0 && !(a[0] > 0 && a[1] >= b[1]) ? b : a;
  head.places = {
    ...head.places,
    receivers: merged,
    levels: merged.length === receivers.length ? levels : Int16Array.from(
      windows.flatMap((_, w) => columns.flatMap((own) => own.map((c) => cell(w, c)).reduce(louder)))
    )
  };
  return true;
}
function spotOf(walk, middle) {
  var _a;
  const { anchor, marks = [] } = walk;
  const { rounds, lying } = walk.places;
  const floor = (anchor == null ? void 0 : anchor.floor) ? { floor: anchor.floor } : {};
  const round = rounds.find((r) => middle >= r.from && middle <= r.to);
  if (round && anchor) {
    const path = [[anchor.x, anchor.y], ...(_a = anchor.route) != null ? _a : [], [anchor.x, anchor.y]];
    const [x, y] = along(round.back ? path.reverse() : path, (middle - round.from) / (round.to - round.from));
    return { x, y, ...floor, ...anchor.height === void 0 ? {} : { z: anchor.height } };
  }
  if (anchor && lying.some((l) => middle >= l.from && middle <= l.to)) {
    return { x: anchor.x, y: anchor.y, ...floor };
  }
  const [mark] = marks.filter(([ms]) => Math.abs(ms - middle) <= MARK_MS).sort((a, b) => Math.abs(a[0] - middle) - Math.abs(b[0] - middle));
  return mark && { x: mark[1], y: mark[2] };
}
function signalsAt({ places, floors }, window) {
  const { receivers, levels } = places;
  const signals = {};
  receivers.forEach((receiver, i) => {
    const [n, rssi, sd] = levels.subarray((window * receivers.length + i) * CELL);
    if (n >= 0) {
      const floor = floors == null ? void 0 : floors[receiver];
      signals[receiver] = {
        ...n ? { heard: true, rssi: rssi / 10, sd: sd / 10, n } : { heard: false },
        ...floor === void 0 ? {} : { floor }
      };
    }
  });
  return signals;
}
function placesOf(walk, fallback, chosen) {
  const { windows } = walk.places;
  return (chosen != null ? chosen : [...windows.keys()]).map((w) => {
    const [index, middle] = windows[w];
    const signals = signalsAt(walk, w);
    const place = { id: `${walk.id}:${index}`, room: walk.room, walk: walk.id, at: middle, signals };
    const spot = spotOf(walk, middle);
    return spot ? { ...place, ...spot } : fallback ? { ...place, x: fallback.x, y: fallback.y, vague: true } : { ...place, x: 0, y: 0, vague: true, placeless: true };
  });
}
const walkPlaces = (walk, fallback) => placesOf(walkHead(walk), fallback);
function thinOut(places, max = MAX_COMPARED_PLACES) {
  return places.length <= max ? places : Array.from({ length: max }, (_, i) => places[Math.floor(i * places.length / max)]);
}
const UNKNOWN = LARGEST;
function differentWindows(walks) {
  const receivers = [...new Set(walks.flatMap((w) => w.places.receivers))];
  const size = receivers.length;
  const total = walks.reduce((sum, w) => sum + w.places.windows.length, 0);
  const kept = new Int16Array(total * size);
  const xs = new Float32Array(total);
  const ys = new Float32Array(total);
  let count = 0;
  return walks.map((walk) => {
    const { places } = walk;
    const columns = places.receivers.map((r) => receivers.indexOf(r));
    return [...places.windows.keys()].filter((w) => {
      var _a, _b;
      const own = count * size;
      kept.fill(UNKNOWN, own, own + size);
      let known = 0;
      columns.forEach((column, i) => {
        const [n, rssi] = places.levels.subarray((w * columns.length + i) * CELL);
        if (n >= 0) {
          kept[own + column] = n ? rssi : NOT_HEARD_DB * 10;
          known++;
        }
      });
      const spot = spotOf(walk, places.windows[w][1]);
      xs[count] = (_a = spot == null ? void 0 : spot.x) != null ? _a : NaN;
      ys[count] = (_b = spot == null ? void 0 : spot.y) != null ? _b : NaN;
      const limit = (SIMILAR_DB * 10) ** 2 * known;
      for (let k = count - 1; k >= Math.max(count - SIMILAR_TO, 0); k--) {
        if (spot && !(Math.hypot(xs[k] - xs[count], ys[k] - ys[count]) <= SIMILAR_M)) {
          continue;
        }
        let sum = 0;
        for (let c = 0; c < size && sum <= limit; c++) {
          const level = kept[own + c];
          if (level !== UNKNOWN) {
            const other = kept[k * size + c];
            sum += other === UNKNOWN ? Infinity : (level - other) ** 2;
          }
        }
        if (sum <= limit) {
          return false;
        }
      }
      count++;
      return true;
    });
  });
}
function chooseWindows(walks, groupOf, max = MAX_COMPARED_PLACES) {
  if (walks.reduce((sum, w) => sum + w.places.windows.length, 0) <= max) {
    return void 0;
  }
  const groups = /* @__PURE__ */ new Map();
  walks.forEach((walk, i) => {
    var _a;
    const group = groupOf(walk);
    groups.set(group, [...(_a = groups.get(group)) != null ? _a : [], i]);
  });
  const different = [];
  for (const group of groups.values()) {
    differentWindows(group.map((i) => walks[i])).forEach((windows, i) => different[group[i]] = windows);
  }
  const result = walks.map(() => []);
  for (const [i, window] of thinOut(
    different.flatMap((windows, i2) => windows.map((w) => [i2, w])),
    max
  )) {
    result[i].push(window);
  }
  return result;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MAX_COMPARED_PLACES,
  WALK_MAX_PLACES,
  WALK_PLACE_MS,
  chooseWindows,
  placesOf,
  renameHead,
  thinOut,
  walkHead,
  walkPlaces,
  windowsOf
});
//# sourceMappingURL=walk-places.js.map
