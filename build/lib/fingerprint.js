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
var fingerprint_exports = {};
__export(fingerprint_exports, {
  FingerprintModel: () => FingerprintModel,
  MIN_POINTS: () => MIN_POINTS,
  MIN_RECEIVERS: () => MIN_RECEIVERS,
  MIN_ROOMS: () => MIN_ROOMS,
  MIN_UNCERTAINTY: () => MIN_UNCERTAINTY,
  heightOf: () => heightOf,
  trustOf: () => trustOf
});
module.exports = __toCommonJS(fingerprint_exports);
function heightOf(points) {
  let [all, known, sum] = [0, 0, 0];
  for (const { point, weight } of points) {
    all += weight;
    if (point.z !== void 0) {
      known += weight;
      sum += weight * point.z;
    }
  }
  return known > 0 && known * 2 >= all ? sum / known : void 0;
}
const MIN_UNCERTAINTY = 0.3;
const SIGMA_DB = 5;
const OFFSET_SIGMA_DB = 5;
const OFFSET_MAX_DB = 10;
const WALK_OFFSET_SIGMA_DB = 2;
const WALK_OFFSET_MAX_DB = 6;
const MAX_DEVIATION = 3;
const FLOOR_MIN = -95;
const FLOOR_MAX = -70;
const MIN_RECEIVERS = 3;
const MIN_HEARD = 2;
const MIN_POINTS = 3;
const MIN_ROOMS = 2;
const DEVIATION_GOOD = 1.1;
const DEVIATION_BAD = 1.7;
const SAME_SPOT_DB = 2.5;
const SAME_SPOT_OFFSET_DB = 4;
const SAME_SPOT_RECEIVERS = 4;
const SAME_SPOT_SHARE = 0.85;
const SAME_SPOT_RADIUS = 0.4;
const STEPS = [0.25, 0.5, 0.75];
const MAX_SPAN = 6;
const PRIOR = 1;
const SHARPNESS = 2;
const LOUDEST_DB = 8;
const walkReferences = /* @__PURE__ */ new WeakMap();
const both = {
  n: 0,
  diff: [],
  weight: [],
  /** weight if the signal is weaker than expected */
  weaker: [],
  vague: []
};
const oneSide = { n: 0, value: [], floor: [], sign: [] };
function costOf(offset, sigma) {
  let sum = 0;
  for (let i = 0; i < both.n; i++) {
    const error = both.diff[i] - offset;
    sum += Math.min(error ** 2 * (error < 0 ? both.weaker[i] : both.weight[i]), MAX_DEVIATION ** 2) + both.vague[i];
  }
  for (let i = 0; i < oneSide.n; i++) {
    const above = Math.max(oneSide.value[i] - oneSide.sign[i] * offset - oneSide.floor[i], 0);
    sum += Math.min((above / SIGMA_DB) ** 2, MAX_DEVIATION ** 2);
  }
  return sum + (offset / sigma) ** 2;
}
function trustOf(deviation) {
  return Math.min(Math.max((DEVIATION_BAD - deviation) / (DEVIATION_BAD - DEVIATION_GOOD), 0), 1);
}
class FingerprintModel {
  /**
   * @param points learned points
   * @param places expected signals, spread evenly over whole rooms. Rooms with such places do not need the points
   * @param withoutPoints the places alone are enough
   * @param floorOf floor of rooms and receivers, if the plan has several
   */
  constructor(points, places = [], withoutPoints = false, floorOf) {
    this.points = points;
    this.places = places;
    this.floorOf = floorOf;
    this.receivers = [
      .../* @__PURE__ */ new Set([
        ...points.flatMap((p) => Object.keys(p.signals)),
        ...places.slice(0, 1).flatMap((p) => Object.keys(p.expected))
      ])
    ].sort();
    this.usable = points.length >= MIN_POINTS && new Set(points.map((p) => p.room)).size >= MIN_ROOMS || withoutPoints && new Set(places.map((p) => p.room)).size >= MIN_ROOMS;
    const spread = new Set(places.map((p) => p.room));
    this.floors = this.receivers.map((r) => {
      const values = points.flatMap((p) => {
        var _a;
        return ((_a = p.signals[r]) == null ? void 0 : _a.heard) ? [p.signals[r].rssi] : [];
      });
      return Math.min(Math.max(values.length ? Math.min(...values) : FLOOR_MIN, FLOOR_MIN), FLOOR_MAX);
    });
    const names = this.receivers.join(" ");
    const single = points.filter((p) => p.walk || !spread.has(p.room)).map((p) => this.fromPoint(p, names));
    const inRoom = /* @__PURE__ */ new Map();
    for (const { room } of places) {
      if (!inRoom.has(room)) {
        inRoom.set(
          room,
          points.filter((p) => p.room === room && !p.walk)
        );
      }
    }
    this.references.push(...single, ...places.map((p) => {
      var _a;
      return this.fromPlace(p, (_a = inRoom.get(p.room)) != null ? _a : []);
    }));
    this.rooms = new Set(this.references.map((r) => r.room));
    const apart = single.filter((r) => !r.dense);
    for (let i = 0; i < apart.length; i++) {
      for (let j = i + 1; j < apart.length; j++) {
        const [a, b] = [apart[i], apart[j]];
        if (a.room === b.room && Math.hypot(a.x - b.x, a.y - b.y) <= MAX_SPAN) {
          this.references.push(...STEPS.map((share) => this.between(a, b, share)));
        }
      }
    }
  }
  receivers;
  floors;
  references = [];
  /** enough points and rooms */
  usable;
  /** rooms that can be the result */
  rooms;
  /** factor of the uncertainty, found by leaving out each learned point once (see Learning) */
  uncertaintyScale = 1;
  /**
   * @param p learned point or place of a walk
   * @param names all receivers of this model
   * @returns the point for comparing
   */
  fromPoint(p, names) {
    const before = p.walk ? walkReferences.get(p) : void 0;
    if ((before == null ? void 0 : before.names) === names) {
      return before.reference;
    }
    const reference = {
      room: p.room,
      x: p.x,
      y: p.y,
      rssi: this.receivers.map((r) => {
        const s = p.signals[r];
        return s === void 0 ? void 0 : s.heard ? s.rssi : NaN;
      }),
      variance: this.receivers.map((r) => {
        const s = p.signals[r];
        return (s == null ? void 0 : s.heard) ? s.sd ** 2 / Math.max(s.n, 1) : 0;
      }),
      ...Object.values(p.signals).some((v) => v.floor !== void 0) ? { floor: this.receivers.map((r) => {
        var _a;
        return (_a = p.signals[r]) == null ? void 0 : _a.floor;
      }) } : {},
      ...p.walk ? { dense: true } : {},
      ...p.vague ? { vague: true } : {},
      ...p.placeless ? { placeless: true } : {},
      parts: [[p, 1]]
    };
    if (p.walk) {
      walkReferences.set(p, { names, reference });
    }
    return reference;
  }
  /**
   * @param place expected signals at a place
   * @param points learned points of its room, without those of walks
   * @returns the place for comparing
   */
  fromPlace(place, points) {
    const expected = this.receivers.map((r) => place.expected[r]);
    const near = points.map((p) => [p, 1 / (0.25 + (p.x - place.x) ** 2 + (p.y - place.y) ** 2)]).sort((a, b) => b[1] - a[1]).slice(0, 2);
    const total = near.reduce((sum, [, w]) => sum + w, 0);
    return {
      room: place.room,
      x: place.x,
      y: place.y,
      rssi: expected.map((e, r) => !e ? void 0 : e.rssi <= this.floors[r] ? NaN : e.rssi),
      variance: expected.map((e) => {
        var _a;
        return (_a = e == null ? void 0 : e.variance) != null ? _a : 0;
      }),
      hidden: expected.map((e) => {
        var _a;
        return (_a = e == null ? void 0 : e.hidden) != null ? _a : 0;
      }),
      parts: near.map(([p, w]) => [p, w / total])
    };
  }
  /**
   * Below this a receiver is silent: the weakest value ever learned, or a higher limit of the receiver itself at
   * the time of one of the compared signals.
   *
   * @param r index of the receiver
   * @param limits limits of the receiver itself, see ReceiverSignal
   * @returns dBm
   */
  floorAt(r, ...limits) {
    let floor = this.floors[r];
    for (const limit of limits) {
      if (limit !== void 0 && limit > floor) {
        floor = limit;
      }
    }
    return floor;
  }
  between(a, b, share) {
    const mix = (u, v) => u + (v - u) * share;
    return {
      room: a.room,
      x: mix(a.x, b.x),
      y: mix(a.y, b.y),
      rssi: a.rssi.map((u, r) => {
        var _a, _b;
        const v = b.rssi[r];
        if (u === void 0 || v === void 0) {
          return void 0;
        }
        if (Number.isNaN(u) && Number.isNaN(v)) {
          return NaN;
        }
        const [fa, fb] = [this.floorAt(r, (_a = a.floor) == null ? void 0 : _a[r]), this.floorAt(r, (_b = b.floor) == null ? void 0 : _b[r])];
        const value = mix(Number.isNaN(u) ? fa - 1 : u, Number.isNaN(v) ? fb - 1 : v);
        return value <= Math.max(fa, fb) ? NaN : value;
      }),
      variance: a.variance.map((u, r) => mix(u, b.variance[r])),
      ...a.floor || b.floor ? {
        floor: this.receivers.map((_, r) => {
          var _a, _b;
          const limits = [(_a = a.floor) == null ? void 0 : _a[r], (_b = b.floor) == null ? void 0 : _b[r]].filter((v) => v !== void 0);
          return limits.length ? Math.max(...limits) : void 0;
        })
      } : {},
      parts: [
        [a.parts[0][0], 1 - share],
        [b.parts[0][0], share]
      ]
    };
  }
  /**
   * Deviation of the current signals from a reference, with the common offset that fits best.
   *
   * @param reference the place
   * @param live current signals per receiver index, as in Reference
   * @param limits current limits of the receivers themselves per receiver index, see ReceiverSignal
   * @returns deviation and number of compared receivers
   */
  compare(reference, live, limits) {
    var _a, _b, _c;
    both.n = 0;
    oneSide.n = 0;
    let used = 0;
    for (let r = 0; r < live.length; r++) {
      const now = live[r];
      const then = reference.rssi[r];
      if (now === void 0 || then === void 0) {
        continue;
      }
      used++;
      const silent = Number.isNaN(then);
      if (!Number.isNaN(now) && !silent) {
        const variance = SIGMA_DB ** 2 + reference.variance[r];
        const hidden = (_b = (_a = reference.hidden) == null ? void 0 : _a[r]) != null ? _b : 0;
        const i = both.n++;
        both.diff[i] = now - then;
        both.weight[i] = 1 / variance;
        both.weaker[i] = 1 / (variance + hidden);
        both.vague[i] = 2 * Math.log((Math.sqrt(variance) + Math.sqrt(variance + hidden)) / 2 / SIGMA_DB);
      } else if (!Number.isNaN(now) || !silent) {
        const i = oneSide.n++;
        oneSide.value[i] = silent ? now : then;
        oneSide.floor[i] = this.floorAt(r, limits[r], (_c = reference.floor) == null ? void 0 : _c[r]);
        oneSide.sign[i] = silent ? 1 : -1;
      }
    }
    const sigma = reference.dense ? WALK_OFFSET_SIGMA_DB : OFFSET_SIGMA_DB;
    const max = reference.dense ? WALK_OFFSET_MAX_DB : OFFSET_MAX_DB;
    let best = costOf(0, sigma);
    for (let offset = 1; offset <= max; offset++) {
      best = Math.min(best, costOf(offset, sigma), costOf(-offset, sigma));
    }
    return { deviation: Math.sqrt((best + PRIOR) / (used + PRIOR)), used };
  }
  /**
   * Compare the current signals with all learned points.
   *
   * @param signals current signals; receivers that are offline must be missing
   * @param exclude leave out this point, or those for which this is true, and what is interpolated from them
   * @returns undefined if there is not enough to compare
   */
  match(signals, exclude) {
    const excluded = typeof exclude === "function" ? exclude : (p) => p.id === exclude;
    const live = this.receivers.map((r) => {
      const s = signals[r];
      return s === void 0 ? void 0 : s.heard ? s.rssi : NaN;
    });
    const limits = this.receivers.map((r) => {
      var _a;
      return (_a = signals[r]) == null ? void 0 : _a.floor;
    });
    const known = live.filter((v) => v !== void 0);
    if (!this.usable || known.length < MIN_RECEIVERS || known.filter((v) => !Number.isNaN(v)).length < MIN_HEARD) {
      return void 0;
    }
    const all = [];
    let receivers = 0;
    for (const reference of this.references) {
      if (exclude !== void 0 && reference.parts.some(([p]) => excluded(p))) {
        continue;
      }
      const { deviation, used } = this.compare(reference, live, limits);
      if (used >= MIN_RECEIVERS) {
        receivers = Math.max(receivers, used);
        all.push({ reference, deviation });
      }
    }
    if (!all.length) {
      return void 0;
    }
    all.sort((a, b) => a.deviation - b.deviation);
    const rooms = [];
    for (const { reference, deviation } of all) {
      if (!rooms.some((r) => r.room === reference.room)) {
        rooms.push({ room: reference.room, deviation });
      }
    }
    if (!this.places.length) {
      this.floorFirst(rooms, receivers, live, limits);
      return {
        rooms,
        receivers,
        estimate: (room) => this.finish(this.estimate(all, room, receivers)),
        likely: (sharpness) => this.likely(all, rooms, receivers, sharpness)
      };
    }
    this.addUp(all, rooms, receivers);
    const spots = this.points.filter((p) => !excluded(p) && !p.walk).map((point) => ({ point, match: this.sameSpot(point, live, limits) })).filter((s) => s.match > 0.05);
    const best = spots.reduce(
      (a, b) => a && a.match >= b.match ? a : b,
      void 0
    );
    if (best) {
      for (const entry of rooms) {
        if (entry.room !== best.point.room) {
          entry.deviation *= 1 + best.match / 2;
        }
      }
      rooms.sort((a, b) => a.deviation - b.deviation);
    }
    this.floorFirst(rooms, receivers, live, limits);
    return {
      rooms,
      receivers,
      estimate: (room) => {
        const estimate = this.estimate(all, room, receivers);
        const own = spots.filter((s) => s.point.room === room);
        return this.finish(estimate && own.length ? this.follow(estimate, own) : estimate);
      },
      likely: (sharpness) => {
        var _a;
        const places = this.likely(all, rooms, receivers, sharpness);
        const share = SAME_SPOT_SHARE * Math.min((_a = best == null ? void 0 : best.match) != null ? _a : 0, 1);
        const total = spots.reduce((sum, s) => sum + s.match ** 2, 0);
        return [
          ...places.map((p) => ({ ...p, weight: p.weight * (1 - share) })),
          ...spots.map(({ point: { room, x, y }, match }) => ({
            room,
            x,
            y,
            weight: share * match ** 2 / total
          }))
        ];
      }
    };
  }
  /**
   * First the floor, then the room: all rooms of a floor decide together, so that a single room on another floor that
   * fits by chance does not win. No room of another floor may fit better than the best one on the likeliest floor.
   *
   * A ceiling weakens all signals alike, as a pocket does, and such a common offset is allowed above. It also counts
   * therefore on which floor the device is heard best: there the offset makes no difference.
   *
   * @param rooms rooms, best first, are changed
   * @param receivers number of compared receivers
   * @param live current signals per receiver index
   * @param limits current limits of the receivers themselves per receiver index, see ReceiverSignal
   */
  floorFirst(rooms, receivers, live, limits) {
    var _a, _b, _c;
    const { floorOf } = this;
    if (!floorOf || rooms.length < 2) {
      return;
    }
    const best = rooms[0].deviation ** 2;
    const evidence = receivers / 2;
    const floors = /* @__PURE__ */ new Map();
    for (const { room, deviation } of rooms) {
      const floor2 = floorOf.room(room);
      floors.set(floor2, ((_a = floors.get(floor2)) != null ? _a : 0) + Math.exp(-evidence * (deviation ** 2 - best)));
    }
    if (floors.size < 2) {
      return;
    }
    const loudest = /* @__PURE__ */ new Map();
    this.receivers.forEach((receiver, r) => {
      var _a2, _b2;
      const value = live[r];
      if (value !== void 0) {
        const floor2 = floorOf.receiver(receiver);
        const silent = Math.max(((_a2 = limits[r]) != null ? _a2 : FLOOR_MIN) - SIGMA_DB, FLOOR_MIN);
        const heard = Number.isNaN(value) ? silent : Math.max(value, FLOOR_MIN);
        loudest.set(floor2, Math.max((_b2 = loudest.get(floor2)) != null ? _b2 : FLOOR_MIN, heard));
      }
    });
    if ([...floors.keys()].every((floor2) => loudest.has(floor2))) {
      for (const [floor2, share] of floors) {
        floors.set(floor2, share * Math.exp(loudest.get(floor2) / LOUDEST_DB));
      }
    }
    const [floor] = [...floors].reduce((a, b) => b[1] > a[1] ? b : a);
    const own = (r) => floorOf.room(r.room) === floor;
    const limit = (_c = (_b = rooms.find(own)) == null ? void 0 : _b.deviation) != null ? _c : 0;
    for (const entry of rooms) {
      if (!own(entry)) {
        entry.deviation = Math.max(entry.deviation, limit);
      }
    }
    rooms.sort((a, b) => a.deviation - b.deviation || Number(own(b)) - Number(own(a)));
  }
  /**
   * Does the device lie exactly where this point was recorded?
   *
   * @param point learned point
   * @param live current signals per receiver index
   * @param limits current limits of the receivers themselves per receiver index, see ReceiverSignal
   * @returns 0..1
   */
  sameSpot(point, live, limits) {
    const differences = [];
    for (let r = 0; r < live.length; r++) {
      const now = live[r];
      const then = point.signals[this.receivers[r]];
      if (now === void 0 || !then) {
        continue;
      }
      if (then.heard && !Number.isNaN(now)) {
        differences.push(now - then.rssi);
      } else if (then.heard !== !Number.isNaN(now)) {
        const value = then.heard ? then.rssi : now;
        if (value > this.floorAt(r, limits[r], then.floor) + 2 * SAME_SPOT_DB) {
          return 0;
        }
      }
    }
    const n = differences.length;
    if (n < SAME_SPOT_RECEIVERS) {
      return 0;
    }
    const mean = differences.reduce((sum, d) => sum + d, 0) / n;
    const offset = Math.min(Math.max(mean, -SAME_SPOT_OFFSET_DB), SAME_SPOT_OFFSET_DB);
    const variance = differences.reduce((sum, d) => sum + (d - offset) ** 2, 0) / n;
    const expected = SAME_SPOT_DB * Math.min(0.6 + 0.2 * (n - SAME_SPOT_RECEIVERS), 1);
    return Math.exp(-Math.max(variance / expected ** 2 - 1, 0) * n / 2);
  }
  /**
   * Calibrated uncertainty, never below the lower limit.
   *
   * @param estimate estimate with the raw uncertainty
   * @returns the estimate as it is used
   */
  finish(estimate) {
    if (!estimate) {
      return void 0;
    }
    const z = heightOf(estimate.points);
    return {
      ...estimate,
      ...z === void 0 ? {} : { z },
      uncertainty: Math.hypot(estimate.raw * this.uncertaintyScale, MIN_UNCERTAINTY)
    };
  }
  /**
   * Move an estimate towards the points at which the device seems to lie.
   *
   * @param estimate position from all places
   * @param spots points with their match
   * @returns the new position
   */
  follow(estimate, spots) {
    var _a;
    const best = Math.min(Math.max(...spots.map((s) => s.match)), 1);
    const share = SAME_SPOT_SHARE * best;
    const total = spots.reduce((sum, s) => sum + s.match ** 2, 0);
    const mean = (value) => spots.reduce((sum, s) => sum + s.match ** 2 * value(s.point), 0) / total;
    const [x, y] = [mean((p) => p.x), mean((p) => p.y)];
    const spread = mean((p) => (p.x - x) ** 2 + (p.y - y) ** 2);
    const shares = new Map(estimate.points.map((p) => [p.point, { ...p, weight: p.weight * (1 - share) }]));
    for (const { point, match } of spots) {
      const entry = (_a = shares.get(point)) != null ? _a : { point, deviation: estimate.deviation, weight: 0 };
      shares.set(point, { ...entry, weight: entry.weight + share * match ** 2 / total });
    }
    return {
      ...estimate,
      x: estimate.x + share * (x - estimate.x),
      y: estimate.y + share * (y - estimate.y),
      // at the point with the probability of its match, else anywhere the places allow
      raw: Math.sqrt(
        (1 - best) * estimate.raw ** 2 + best * (spread + ((1 - share) * Math.hypot(x - estimate.x, y - estimate.y)) ** 2 + SAME_SPOT_RADIUS ** 2)
      ),
      points: [...shares.values()].sort((a, b) => b.weight - a.weight)
    };
  }
  /**
   * With places spread evenly, a room is as likely as its places together: a single one that fits by chance must not
   * decide. The mean is used, large rooms are not more likely than small ones. The result is a deviation again.
   *
   * @param all references with their deviation, best first
   * @param rooms rooms with the deviation of their best place, are changed
   * @param receivers number of compared receivers
   */
  addUp(all, rooms, receivers) {
    var _a, _b;
    const best = all[0].deviation ** 2;
    const evidence = receivers / 2;
    for (const entry of rooms) {
      const own = all.filter((a) => a.reference.room === entry.room);
      const likelihood = (walked) => {
        const list = own.filter((a) => !!a.reference.dense === walked);
        const sum = list.reduce((s, a) => s + Math.exp(-evidence * (a.deviation ** 2 - best)), 0);
        return list.length ? sum / list.length : 0;
      };
      const mean = Math.max(likelihood(false), likelihood(true));
      entry.deviation = Math.sqrt(best - Math.log(Math.max(mean, 1e-300)) / evidence);
    }
    rooms.sort((a, b) => a.deviation - b.deviation);
    const shift = rooms[0].deviation ** 2 - ((_b = (_a = all.find((a) => a.reference.room === rooms[0].room)) == null ? void 0 : _a.deviation) != null ? _b : 0) ** 2;
    for (const entry of rooms) {
      entry.deviation = Math.sqrt(Math.max(entry.deviation ** 2 - shift, 0));
    }
  }
  /**
   * Share of every place: first of its room, then inside the room.
   *
   * @param all references with their deviation, best first
   * @param rooms rooms, best first
   * @param receivers number of compared receivers
   * @param sharpness how much a better fit counts
   * @returns the places with their share
   */
  likely(all, rooms, receivers, sharpness = 1) {
    var _a;
    const evidence = receivers * SHARPNESS * sharpness / 2;
    const result = [];
    for (const { room, deviation } of rooms) {
      const share = Math.exp(-evidence * (deviation ** 2 - rooms[0].deviation ** 2));
      const known = all.filter((a) => a.reference.room === room);
      const own = known.filter((a) => !a.reference.vague && !a.reference.placeless);
      const even = own.filter((a) => !a.reference.dense);
      const places = even.length ? even : own;
      if (!places.length) {
        const near = (_a = known.find((a) => !a.reference.placeless)) == null ? void 0 : _a.reference;
        const { x, y } = near != null ? near : { x: 0, y: 0 };
        result.push({ room, x, y, weight: share, rough: near ? "near" : "unknown" });
        continue;
      }
      const best = places[0].deviation ** 2;
      const weights = places.map((p) => Math.exp(-evidence * (p.deviation ** 2 - best)));
      const total2 = weights.reduce((sum, w) => sum + w, 0);
      places.forEach(
        ({ reference: { x, y } }, i) => result.push({ room, x, y, weight: share * weights[i] / total2 })
      );
    }
    const total = result.reduce((sum, p) => sum + p.weight, 0);
    return result.map((p) => ({ ...p, weight: p.weight / total }));
  }
  /**
   * Position inside a room: mean of its learned and interpolated points, weighted by how well they fit.
   *
   * @param all references with their deviation, best first
   * @param room the room
   * @param receivers number of compared receivers
   * @returns position and expected deviation
   */
  estimate(all, room, receivers) {
    const candidates = all.filter((a) => a.reference.room === room && !a.reference.placeless);
    if (!candidates.length) {
      return void 0;
    }
    const best = candidates[0].deviation;
    const evidence = receivers * SHARPNESS;
    const placed = candidates.some((c) => !c.reference.vague) ? candidates.filter((c) => !c.reference.vague) : candidates;
    const weights = placed.map((c) => Math.exp(-evidence * (c.deviation ** 2 - best ** 2) / 2));
    const total = weights.reduce((sum2, w) => sum2 + w, 0);
    const mean = (value) => placed.reduce((sum2, c, i) => sum2 + weights[i] * value(c.reference), 0) / total;
    const x = mean((r) => r.x);
    const y = mean((r) => r.y);
    let spread = 0;
    let sum = 0;
    for (const { reference, deviation } of all) {
      if (reference.placeless) {
        continue;
      }
      const weight = Math.exp(-evidence * (deviation ** 2 - best ** 2) / 2);
      spread += weight * ((reference.x - x) ** 2 + (reference.y - y) ** 2);
      sum += weight;
    }
    const shares = /* @__PURE__ */ new Map();
    placed.forEach(({ reference, deviation }, i) => {
      var _a;
      for (const [point, share] of reference.parts) {
        const entry = (_a = shares.get(point)) != null ? _a : { point, deviation, weight: 0 };
        if (reference.parts.length === 1) {
          entry.deviation = deviation;
        }
        entry.weight += share * weights[i] / total;
        shares.set(point, entry);
      }
    });
    return {
      x,
      y,
      raw: Math.sqrt(spread / sum),
      deviation: best,
      points: [...shares.values()].sort((a, b) => b.weight - a.weight)
    };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  FingerprintModel,
  MIN_POINTS,
  MIN_RECEIVERS,
  MIN_ROOMS,
  MIN_UNCERTAINTY,
  heightOf,
  trustOf
});
//# sourceMappingURL=fingerprint.js.map
