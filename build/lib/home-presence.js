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
var home_presence_exports = {};
__export(home_presence_exports, {
  BEFORE_DOOR_MS: () => BEFORE_DOOR_MS,
  DOOR_MS: () => DOOR_MS,
  HomePresence: () => HomePresence,
  IDLE_MS: () => IDLE_MS,
  INSIDE_MS: () => INSIDE_MS,
  MEASURE_MS: () => MEASURE_MS,
  POSITION_MS: () => POSITION_MS,
  RESTART_MS: () => RESTART_MS,
  SAVE_MS: () => SAVE_MS,
  homeButton: () => homeButton,
  insideMs: () => insideMs,
  isOn: () => isOn,
  parseEntrances: () => parseEntrances,
  parseHomeData: () => parseHomeData,
  parseHomeStates: () => parseHomeStates
});
module.exports = __toCommonJS(home_presence_exports);
var import_home_gps = require("./home-gps");
const DOOR_MS = 6e4;
const BEFORE_DOOR_MS = 1e4;
const SECTION_MS = 1e4;
const SECTIONS = 3;
const WINDOW = 5;
const MAJORITY = 3;
const INSIDE_MS = 3e4;
const RESTART_MS = 5 * 6e4;
const MEASURE_MS = 1e3;
const IDLE_MS = 5e3;
const SAVE_MS = 6e4;
const POSITION_MS = 2e3;
const texts = (v) => Array.isArray(v) ? [...new Set(v.map((t) => typeof t === "string" ? t.trim() : "").filter(Boolean))] : [];
function parseEntrances(raw) {
  return (Array.isArray(raw) ? raw : []).flatMap((e) => {
    const { name, rooms, sensors, invert } = e != null ? e : {};
    const usable = texts(rooms);
    return usable.length ? [
      {
        name: typeof name === "string" && name.trim() || usable[0],
        rooms: usable,
        sensors: texts(sensors),
        ...invert === true ? { invert } : {}
      }
    ] : [];
  });
}
function insideMs(raw) {
  const seconds = typeof raw === "number" || typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 10), 600) * 1e3 : INSIDE_MS;
}
function parseHomeStates(raw, clean = (id) => id) {
  var _a;
  const weight = (v, missing) => v === "take" || v === "require" || v === "off" ? v : missing;
  const states = /* @__PURE__ */ new Map();
  for (const e of Array.isArray(raw) ? raw : []) {
    const { device, state, away, present, gps } = e != null ? e : {};
    if (typeof device === "string" && device.trim() && typeof state === "string" && state.trim()) {
      const { longitude, accuracy, radius } = gps != null ? gps : {};
      const [east] = texts([longitude]);
      const [uncertain] = texts([accuracy]);
      const id = clean(device.trim());
      const own = {
        device: id,
        state: state.trim(),
        away: weight(away, "take"),
        present: weight(present, "off"),
        ...gps ? {
          gps: {
            ...east ? { longitude: east } : {},
            ...uncertain ? { accuracy: uncertain } : {},
            radius: (0, import_home_gps.radiusOf)(radius)
          }
        } : {}
      };
      states.set(id, (_a = states.get(id)) != null ? _a : own);
    }
  }
  return [...states.values()];
}
function parseHomeData(raw) {
  const { version, devices, positions } = raw != null ? raw : {};
  if (version !== 1 || typeof devices !== "object" || !devices) {
    return void 0;
  }
  const located = Object.entries(positions != null ? positions : {}).flatMap(
    ([key, p]) => typeof (p == null ? void 0 : p.home) === "boolean" && typeof p.at === "number" ? [[key, { home: p.home, at: p.at }]] : []
  );
  return {
    version,
    ...located.length ? { positions: Object.fromEntries(located) } : {},
    devices: Object.fromEntries(
      Object.entries(devices).flatMap(([id, d]) => {
        var _a, _b, _c;
        if (typeof (d == null ? void 0 : d.home) !== "boolean" || typeof d.at !== "number") {
          return [];
        }
        const { at, rooms, inside } = (_a = d.marker) != null ? _a : {};
        const marker = typeof at === "number" && { at, rooms: texts(rooms) };
        const { room, node } = (_b = d.shown) != null ? _b : {};
        const { at: pressedAt, value } = (_c = d.pressed) != null ? _c : {};
        const pressed = typeof pressedAt === "number" && {
          at: pressedAt,
          ...typeof value === "boolean" ? { value } : {}
        };
        return [
          [
            id,
            {
              home: d.home,
              at: d.at,
              ...marker ? { marker: { ...marker, ...typeof inside === "number" ? { inside } : {} } } : {},
              ...typeof room === "string" && typeof node === "string" ? { shown: { room, node } } : {},
              ...pressed ? { pressed } : {},
              ...d.untilGone === true ? { untilGone: true } : {}
            }
          ]
        ];
      })
    )
  };
}
function isOn(value) {
  return typeof value === "string" ? ["open", "true", "on"].includes(value.trim().toLowerCase()) || Number(value) > 0 : value === true || typeof value === "number" && value > 0;
}
function homeButton(id, state) {
  var _a;
  const [, device, button] = (_a = /^devices\.([^.]+)\.(setHome|setAway)$/.exec(id)) != null ? _a : [];
  return button ? { device, ...state.val === true && !state.ack ? { home: button === "setHome" } : {} } : void 0;
}
const keyOf = (s) => s.gps ? `${s.state} ${s.device}` : s.state;
const idsOf = (s) => {
  var _a, _b;
  return [
    s.state,
    ...[(_a = s.gps) == null ? void 0 : _a.longitude, (_b = s.gps) == null ? void 0 : _b.accuracy].filter((id) => id !== void 0)
  ];
};
class HomePresence {
  /**
   * @param host the adapter
   * @param entrances at least one
   * @param homeStates states of the user
   * @param insideMs inside for this long: the device did not leave
   */
  constructor(host, entrances, homeStates = [], insideMs2 = INSIDE_MS) {
    this.host = host;
    this.entrances = entrances;
    this.homeStates = homeStates;
    this.insideMs = insideMs2;
    this.started = host.now();
  }
  devices = /* @__PURE__ */ new Map();
  /** missing: there is no such state */
  sensors = /* @__PURE__ */ new Map();
  /** by keyOf */
  states = /* @__PURE__ */ new Map();
  /** parts of positions */
  parts = /* @__PURE__ */ new Map();
  /** positions that are written right now */
  moving = /* @__PURE__ */ new Set();
  located = /* @__PURE__ */ new Map();
  warned = /* @__PURE__ */ new Set();
  started;
  /** a door was opened or closed while the adapter was not running */
  doorMeanwhile = false;
  saved = "";
  savedAt = -Infinity;
  saveDue = false;
  /** All states of others that are needed */
  get stateIds() {
    return [.../* @__PURE__ */ new Set([...this.entrances.flatMap((e) => e.sensors), ...this.homeStates.flatMap(idsOf)])];
  }
  /** Devices that are at home for ioBroker or for the adapter itself */
  get present() {
    return [...this.devices].filter(([id, d]) => d.home || this.effective(id, d).home).map(([id]) => id);
  }
  /**
   * Go on where the adapter was stopped.
   *
   * @param data what was stored
   * @param values the states of others now with the time of their last change, undefined if there is none
   * @param stoppedAt until then the adapter was running
   */
  load(data, values, stoppedAt) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j;
    for (const [id, stored] of Object.entries((_a = data == null ? void 0 : data.devices) != null ? _a : {})) {
      const window = ((_b = stored.marker) == null ? void 0 : _b.inside) === void 0 ? [] : new Array(MAJORITY).fill("inside");
      const shown = stored.home ? (_c = stored.shown) != null ? _c : this.host.before(id).shown : void 0;
      this.devices.set(id, { ...stored, shown, reason: "as before the start", window, measured: 0 });
    }
    this.saved = data ? JSON.stringify(this.data) : "";
    const positions = this.homeStates.filter((s) => s.gps);
    for (const s of positions) {
      const key = keyOf(s);
      const before = (_d = data == null ? void 0 : data.positions) == null ? void 0 : _d[key];
      if (before) {
        this.states.set(key, before.home);
        this.located.set(key, before);
      }
      idsOf(s).forEach((id) => {
        var _a2;
        return this.parts.set(id, (_a2 = values[id]) == null ? void 0 : _a2.val);
      });
      const home = this.atHome(s);
      if (home !== void 0) {
        const at = Math.max((_f = (_e = values[s.state]) == null ? void 0 : _e.lc) != null ? _f : 0, (_j = (_i = values[(_h = (_g = s.gps) == null ? void 0 : _g.longitude) != null ? _h : ""]) == null ? void 0 : _i.lc) != null ? _j : 0);
        values = { ...values, [key]: { val: home, lc: (before == null ? void 0 : before.home) === home ? before.at : at } };
      } else if (before && this.states.has(key)) {
        values = { ...values, [key]: { val: before.home, lc: before.at } };
      }
    }
    const single = [...this.entrances.flatMap((e) => e.sensors), ...this.homeStates.map(keyOf)];
    for (const id of new Set(single)) {
      const value = values[id];
      if (!value && positions.some((s) => keyOf(s) === id)) {
        continue;
      }
      if (!value || value.val === null || value.val === void 0) {
        this.missing(id);
        continue;
      }
      const on = isOn(value.val);
      if (this.entrances.some((e) => e.sensors.includes(id))) {
        this.sensors.set(id, { on, onAt: value.lc, offAt: value.lc });
        this.doorMeanwhile || (this.doorMeanwhile = value.lc > stoppedAt && value.lc <= this.started);
      }
      this.states.set(id, on);
      if (positions.some((s) => keyOf(s) === id)) {
        this.located.set(id, { home: on, at: value.lc });
      }
      for (const { device } of this.homeStates.filter((s) => keyOf(s) === id)) {
        const d = this.devices.get(device);
        if ((d == null ? void 0 : d.pressed) && value.lc > d.pressed.at) {
          d.pressed = void 0;
        }
        this.follow(device, on, value.lc);
      }
    }
  }
  /**
   * A state of others changed.
   *
   * @param id its id
   * @param val new value, undefined if it was deleted
   * @returns true if it is one that is needed here
   */
  state(id, val) {
    if (!this.stateIds.includes(id)) {
      return false;
    }
    for (const s of this.homeStates.filter((s2) => s2.gps && idsOf(s2).includes(id))) {
      this.parts.set(id, val);
      const key = keyOf(s);
      if (!this.moving.has(key)) {
        this.moving.add(key);
        this.host.later(() => {
          this.moving.delete(key);
          const home = this.atHome(s);
          if (home !== void 0) {
            this.changed(key, home);
          }
        }, POSITION_MS);
      }
    }
    if (this.entrances.some((e) => e.sensors.includes(id)) || this.homeStates.some((s) => keyOf(s) === id)) {
      this.changed(id, val);
    }
    return true;
  }
  /**
   * Is a position at home?
   *
   * @param s a state of the user with a position
   * @returns undefined if it is not clear or there is no position
   */
  atHome(s) {
    var _a, _b;
    const { gps } = s;
    const home = this.host.position;
    const here = gps && (0, import_home_gps.positionOf)(gps, this.parts.get(s.state), this.parts.get((_a = gps.longitude) != null ? _a : ""));
    if (!home || !here) {
      this.missing(keyOf(s));
      return void 0;
    }
    return (0, import_home_gps.homeByDistance)((0, import_home_gps.distanceM)(home, here), gps.radius, this.parts.get((_b = gps.accuracy) != null ? _b : ""));
  }
  /**
   * What a door sensor or a state of the user says.
   *
   * @param id its id, or the key of a position
   * @param val new value
   */
  changed(id, val) {
    var _a;
    if (val === null || val === void 0) {
      this.missing(id);
      return;
    }
    const now = this.host.now();
    const on = isOn(val);
    const before = this.states.get(id);
    this.states.set(id, on);
    this.warned.delete(id);
    if (before === on) {
      return;
    }
    if (this.homeStates.some((s) => s.gps && keyOf(s) === id)) {
      this.located.set(id, { home: on, at: now });
      this.store(true);
    }
    const doors = this.entrances.filter((e) => e.sensors.includes(id));
    const wereOpen = doors.filter((e) => this.isOpen(e));
    if (doors.length) {
      const { onAt, offAt } = (_a = this.sensors.get(id)) != null ? _a : { onAt: 0, offAt: 0 };
      this.sensors.set(id, { on, onAt: on ? now : onAt, offAt: on ? offAt : now });
      if (doors.some((e) => this.isOpen(e))) {
        this.opened(now);
      } else if (before === void 0) {
        this.sensors.set(id, { on, onAt, offAt });
      }
      wereOpen.filter((e) => !this.isOpen(e)).forEach((e) => this.closed(e, now));
    }
    for (const { device } of this.homeStates.filter((s) => keyOf(s) === id)) {
      const pressed = this.devices.get(device);
      if ((pressed == null ? void 0 : pressed.pressed) && pressed.pressed.value !== on) {
        pressed.pressed = void 0;
        this.store(true);
      }
      this.follow(device, on, now);
      const d = this.devices.get(device);
      if ((d == null ? void 0 : d.heard) !== void 0 && now - d.heard <= BEFORE_DOOR_MS) {
        this.measure(device, d);
      }
      if (d) {
        this.host.changed(device);
      }
    }
  }
  missing(id) {
    this.sensors.delete(id);
    this.states.delete(id);
    if (!this.warned.has(id)) {
      this.warned.add(id);
      const state = this.homeStates.find((s) => keyOf(s) === id);
      this.host.log.warn(
        (state == null ? void 0 : state.gps) ? this.host.position ? `The position ${[state.state, state.gps.longitude].filter(Boolean).join(", ")} does not exist or has no value, it is ignored for the presence` : `The position ${state.state} is ignored for the presence: ioBroker does not know where home is, enter latitude and longitude in its system settings` : state ? `The state ${id} does not exist or has no value, it is ignored for the presence` : `The door sensor ${id} does not exist or has no value. Without any other sensor its entrance is treated like one without sensor`
      );
    }
  }
  // ---------------------------------------------------------------- doors
  hasSensor(e) {
    return e.sensors.some((s) => this.sensors.has(s));
  }
  isOpen(e) {
    return e.sensors.some((s) => {
      var _a;
      return this.sensors.has(s) && ((_a = this.sensors.get(s)) == null ? void 0 : _a.on) !== (e.invert === true);
    });
  }
  /**
   * @param e entrance
   * @returns when one of its doors was opened last, -Infinity if that is not known
   */
  openedAt(e) {
    return Math.max(
      ...e.sensors.map((s) => {
        var _a, _b, _c;
        return (_c = e.invert ? (_a = this.sensors.get(s)) == null ? void 0 : _a.offAt : (_b = this.sensors.get(s)) == null ? void 0 : _b.onAt) != null ? _c : -Infinity;
      })
    );
  }
  /**
   * Somebody may go out here now.
   *
   * @param e entrance
   * @param now current time
   * @returns true if the door is open or was a moment ago, and always without a sensor
   */
  passable(e, now) {
    return !this.hasSensor(e) || this.isOpen(e) || now - this.closedAt(e) <= DOOR_MS;
  }
  /**
   * @param e entrance
   * @returns when the last of its doors was closed, -Infinity if that is not known
   */
  closedAt(e) {
    return Math.max(
      ...e.sensors.map((s) => {
        var _a, _b, _c;
        return (_c = e.invert ? (_a = this.sensors.get(s)) == null ? void 0 : _a.onAt : (_b = this.sensors.get(s)) == null ? void 0 : _b.offAt) != null ? _c : -Infinity;
      })
    );
  }
  leadsFrom(e, room) {
    const key = this.host.key(room);
    return e.rooms.some((r) => this.host.key(r) === key);
  }
  keysOf(entrances) {
    return [...new Set(entrances.flatMap((e) => e.rooms.map((r) => this.host.key(r))))];
  }
  opened(now) {
    for (const [id, d] of this.devices) {
      if (d.heard === void 0 || now - d.heard > BEFORE_DOOR_MS) {
        continue;
      }
      const { last } = d;
      if (d.home && last && now - last.at <= BEFORE_DOOR_MS) {
        this.mark(id, d, last.place, now);
      }
      if (d.heard > d.measured) {
        this.measure(id, d);
      } else {
        d.timer = void 0;
      }
    }
  }
  /**
   * A door was closed: whoever was received regularly until it was opened may have gone out there. A door that was open
   * for long says nothing about a device that was silent long before it was closed.
   *
   * @param e entrance, all its doors are closed now
   * @param now current time
   */
  closed(e, now) {
    const since = Math.max(this.openedAt(e), now - DOOR_MS);
    for (const d of this.devices.values()) {
      if (d.home && since > d.at && this.regular(d, since)) {
        d.door = { name: e.name, since, closed: now };
      }
    }
  }
  /**
   * @param d the device
   * @param until time
   * @returns true if there was a report in each of the sections before
   */
  regular(d, until) {
    var _a, _b;
    const breaks = [...(_a = d.breaks) != null ? _a : [], { from: (_b = d.heard) != null ? _b : -Infinity, to: Infinity }];
    return Array.from({ length: SECTIONS }, (_, i) => until - (i + 1) * SECTION_MS).every(
      (start) => !breaks.some((b) => b.from < start && b.to >= start + SECTION_MS)
    );
  }
  /**
   * @param d the device
   * @returns the door through which it went if it is silent from now on, or is already
   */
  doorOf(d) {
    const { door, heard = Infinity } = d;
    return door && door.since > d.at && heard <= door.closed + DOOR_MS ? door : void 0;
  }
  // ---------------------------------------------------------------- measurements
  /**
   * The device was received.
   *
   * @param device cleaned device id
   */
  heard(device) {
    var _a;
    const now = this.host.now();
    let d = this.devices.get(device);
    if (!d) {
      const { home } = this.decided(device);
      d = { home, at: now, reason: "received for the first time", window: [], measured: 0, roomFollows: true };
      this.devices.set(device, d);
      this.store(true);
      this.host.changed(device);
    }
    this.noteGone(d, now);
    const { heard = -Infinity } = d;
    if (now - heard > SECTION_MS) {
      const old = now - DOOR_MS - SECTIONS * SECTION_MS;
      d.breaks = [...((_a = d.breaks) != null ? _a : []).filter((b) => b.to > old), { from: heard, to: now }];
    }
    d.heard = now;
    if (d.timer) {
      return;
    }
    const wait = d.measured + (this.matters(d, now) ? MEASURE_MS : IDLE_MS) - now;
    if (wait <= 0) {
      this.measure(device, d);
      return;
    }
    const timer = d.timer = {};
    this.host.later(() => {
      if (d.timer === timer) {
        this.measure(device, d);
      }
    }, wait);
  }
  /**
   * Could a measurement change anything now? A comparison takes some time, so it is done less often otherwise.
   *
   * @param d the device
   * @param now current time
   * @returns true if it could
   */
  matters(d, now) {
    return d.home ? !!d.marker || this.entrances.some((e) => this.passable(e, now)) : !d.untilGone && (this.entrances.some((e) => !this.hasSensor(e)) || this.openSince(d.at).length > 0);
  }
  /**
   * @param at time
   * @returns entrances with a door that is open or was opened since then
   */
  openSince(at) {
    return this.entrances.filter((e) => this.hasSensor(e) && (this.isOpen(e) || this.openedAt(e) > at));
  }
  measure(device, d) {
    const now = this.host.now();
    const place = this.host.place(device);
    d.timer = void 0;
    d.measured = now;
    d.last = { place, at: now };
    if (typeof place === "object") {
      d.room = { room: place.room, at: now };
    }
    if (!d.home) {
      this.arrive(device, d, place, now);
      return;
    }
    this.count(device, d, place, now);
    this.mark(device, d, place, now);
  }
  arrive(device, d, place, now) {
    if (place === "outside" || d.untilGone) {
      return;
    }
    const doors = this.openSince(d.at);
    const without = this.entrances.filter(
      (e) => !this.hasSensor(e) && typeof place === "object" && this.leadsFrom(e, place.room)
    );
    if (!doors.length && !without.length) {
      return;
    }
    if (this.waits(device, d, "arrived")) {
      return;
    }
    const last = Math.max(...doors.map((e) => this.openedAt(e)));
    const through = doors.length ? doors.filter((e) => this.openedAt(e) === last) : without;
    const room = typeof place === "object" ? ` in ${place.room}` : "";
    d.home = true;
    d.at = now;
    d.reason = doors.length ? `received${room}, the door ${through[0].name} was opened ${Math.round((now - last) / 1e3)} s ago` : `received${room} at the entrance ${through[0].name}`;
    d.roomFollows = true;
    this.setMarker(d, this.keysOf(through), now);
    this.store(true);
    this.host.changed(device);
  }
  /**
   * A room from which nobody can leave now: no entrance leads outside there, or its door is closed for a while. The
   * rooms of the entrance of the marker never count, the device may still be in front of the door.
   *
   * @param marker the marker
   * @param place measurement
   * @param now current time
   * @returns true if the device is inside
   */
  isInside(marker, place, now) {
    return typeof place === "object" && !marker.rooms.includes(this.host.key(place.room)) && !this.entrances.some((e) => this.leadsFrom(e, place.room) && this.passable(e, now));
  }
  /**
   * Is the device back inside? The majority counts, not every single measurement.
   *
   * @param device its id
   * @param d the device
   * @param place measurement
   * @param now current time
   */
  count(device, d, place, now) {
    var _a;
    const { marker } = d;
    if (!marker) {
      return;
    }
    const side = this.isInside(marker, place, now) ? "inside" : place === "outside" ? place : void 0;
    d.window = [...d.window, side].slice(-WINDOW);
    const most = (s) => d.window.filter((w) => w === s).length >= MAJORITY;
    const inside = most("inside");
    if (most("outside")) {
      d.outsideAt = now;
    }
    if (now >= this.staysAt(d, marker)) {
      d.marker = void 0;
      d.clearedAt = now;
      this.debug(
        device,
        `still here ${2 * this.insideMs / 1e3} s after the door was closed, it did not leave`
      );
    } else if (!inside && marker.inside !== void 0) {
      marker.inside = void 0;
      this.debug(device, "not inside any more, it may leave");
    } else if (inside && marker.inside === void 0) {
      marker.inside = now;
      this.debug(device, "inside again, silence means nothing for now");
    } else if (inside && now - ((_a = marker.inside) != null ? _a : now) >= this.insideMs) {
      d.marker = void 0;
      this.debug(device, `inside for ${this.insideMs / 1e3} s, it did not leave`);
    } else {
      return;
    }
    this.store();
  }
  /**
   * Whoever is still received this long after the door was closed did not go out, also in the room of the entrance. The
   * time starts again if the door was opened meanwhile, or the device was clearly outside.
   *
   * @param d the device
   * @param marker its marker
   * @returns when the marker ends in the room of the entrance, Infinity while a door is open or without sensor
   */
  staysAt(d, marker) {
    var _a;
    const entrances = this.entrances.filter((e) => marker.rooms.some((r) => this.leadsFrom(e, r)));
    return entrances.length && entrances.every((e) => this.hasSensor(e) && !this.isOpen(e)) ? (
      // nobody knows what was measured before the start
      Math.max(marker.at, (_a = d.outsideAt) != null ? _a : 0, this.started, ...entrances.map((e) => this.closedAt(e))) + 2 * this.insideMs
    ) : Infinity;
  }
  /**
   * A single measurement in a room with a door to the outside is enough. A marker that exists stays as it is, unless a
   * door was opened after it.
   *
   * @param device its id
   * @param d the device
   * @param place measurement
   * @param now current time
   */
  mark(device, d, place, now) {
    if (typeof place !== "object") {
      return;
    }
    const { marker, clearedAt = -Infinity } = d;
    const out = this.entrances.filter(
      (e) => this.leadsFrom(e, place.room) && this.passable(e, now) && (!this.hasSensor(e) || this.isOpen(e) || this.closedAt(e) > clearedAt)
    );
    if (!out.length || marker && !out.some((e) => this.openedAt(e) > marker.at)) {
      return;
    }
    this.setMarker(d, this.keysOf(out), now);
    this.debug(device, `in ${place.room}, it may leave (${out.map((e) => e.name).join(", ")})`);
    this.store();
  }
  setMarker(d, rooms, now) {
    d.marker = { at: now, rooms };
    d.window = [];
    d.outsideAt = void 0;
  }
  debug(device, text) {
    this.host.log.debug(`Presence ${device}: ${text}`);
  }
  // ---------------------------------------------------------------- home or away
  /**
   * What the states of the user say.
   *
   * @param device its id
   * @returns the state and its value, undefined without one
   */
  stateOf(device) {
    const state = this.homeStates.find((s) => s.device === device);
    const value = state && this.states.get(keyOf(state));
    return state && value !== void 0 ? { ...state, value } : void 0;
  }
  /**
   * @param device its id
   * @param d the device, undefined if it was received for the first time
   * @returns what counts, and the state if it decided
   */
  decided(device, d) {
    var _a;
    const state = this.stateOf(device);
    return state && !(d == null ? void 0 : d.pressed) && (state.value ? state.present : state.away) === "take" ? { home: state.value, by: state.state } : { home: (_a = d == null ? void 0 : d.home) != null ? _a : true };
  }
  effective(device, d) {
    const { home, by } = this.decided(device, d);
    return { home, reason: by ? `${by} says so` : d.reason };
  }
  /**
   * Does a change need a state that does not say so yet?
   *
   * @param device its id
   * @param d the device
   * @param event the change
   * @returns true if it has to wait
   */
  waits(device, d, event) {
    const state = this.stateOf(device);
    const weight = event === "left" ? state == null ? void 0 : state.away : state == null ? void 0 : state.present;
    const waits = weight === "require" && (state == null ? void 0 : state.value) !== (event === "arrived");
    if (waits && d.waiting !== event) {
      this.debug(device, `${event}, but ${state == null ? void 0 : state.state} does not say so yet`);
    }
    d.waiting = waits ? event : void 0;
    return waits;
  }
  /**
   * A state that decides alone changed: what the adapter found out itself starts again from there.
   *
   * @param device its id
   * @param value the state
   * @param at time of the change
   */
  follow(device, value, at) {
    const state = this.homeStates.find((s) => s.device === device);
    const d = this.devices.get(device);
    if (!state || (value ? state.present : state.away) !== "take" || d && (d.pressed || at <= d.at || value && d.home)) {
      return;
    }
    const next = d != null ? d : { home: value, at, reason: "", window: [], measured: 0 };
    next.home = value;
    next.at = at;
    next.reason = `${state.state} said so`;
    next.marker = value ? { at, rooms: [] } : void 0;
    next.window = [];
    next.waiting = void 0;
    next.roomFollows = void 0;
    if (value) {
      next.untilGone = void 0;
    }
    this.devices.set(device, next);
    this.store(true);
  }
  /**
   * The user knows better: this counts at once, whatever was found out and whatever a state says.
   *
   * @param device cleaned device id
   * @param home the device is at home, or not
   */
  press(device, home) {
    var _a;
    const now = this.host.now();
    const d = (_a = this.devices.get(device)) != null ? _a : { home, at: now, reason: "", window: [], measured: 0 };
    const state = this.homeStates.find((s) => s.device === device);
    d.home = home;
    d.at = now;
    d.reason = `button ${home ? "setHome" : "setAway"}`;
    d.timer = void 0;
    d.marker = void 0;
    d.window = [];
    d.waiting = void 0;
    d.roomFollows = void 0;
    d.pressed = state && { at: now, value: this.states.get(keyOf(state)) };
    d.untilGone = home ? void 0 : true;
    this.devices.set(device, d);
    this.store(true);
    this.host.changed(device);
  }
  /**
   * A device that was set away by button is silent for the first time: it left now, like any other one. The door through
   * which it went was opened before.
   *
   * @param d the device
   * @param now current time
   */
  noteGone(d, now) {
    var _a;
    const since = Math.max((_a = d.heard) != null ? _a : this.started, d.at) + this.host.staleMs();
    if (d.untilGone && now > since) {
      d.untilGone = void 0;
      d.at = since;
      this.store(true);
    }
  }
  /**
   * State of a device now, called for every new room and every few seconds.
   *
   * @param device cleaned device id
   * @param room its room by its signals, undefined if there is none
   * @returns home or not, the room to show and what changed since the last call, undefined if nothing is known yet
   */
  update(device, room) {
    var _a, _b;
    const d = this.devices.get(device);
    if (!d) {
      return void 0;
    }
    const now = this.host.now();
    const gone = !room && now - ((_a = d.heard) != null ? _a : this.started) > this.host.staleMs();
    this.noteGone(d, now);
    if (d.waiting === (gone ? "arrived" : "left")) {
      d.waiting = void 0;
    }
    if (gone && d.home) {
      this.leave(device, d, now);
    }
    const { home, reason } = this.effective(device, d);
    const before = (_b = d.reported) != null ? _b : d.reported = this.host.before(device).home;
    if (home && before !== home && !room && d.roomFollows && now - d.at <= this.host.roomDelayMs()) {
      return before === void 0 ? void 0 : { home: before };
    }
    d.reported = home;
    if (!home) {
      d.shown = void 0;
    } else if (room) {
      d.shown = room;
      d.silent = false;
    } else if (!d.silent) {
      d.silent = true;
      this.store();
    }
    const { shown } = d;
    return before === home || before === void 0 ? { home, shown } : { home, shown, event: home ? "arrived" : "left", reason };
  }
  /**
   * A receiver was removed: nobody is there any more.
   *
   * @param room its id
   */
  forgetRoom(room) {
    var _a, _b;
    for (const d of this.devices.values()) {
      if (((_a = d.shown) == null ? void 0 : _a.room) === room || ((_b = d.shown) == null ? void 0 : _b.node) === room) {
        d.shown = void 0;
      }
    }
  }
  leave(device, d, now) {
    var _a;
    const { marker } = d;
    const running = marker && marker.inside === void 0;
    const before = d.at <= this.started;
    const missed = before && d.heard === void 0 && this.doorMeanwhile && now - this.started >= RESTART_MS;
    const door = this.doorOf(d);
    if (!running && !door && !missed || this.waits(device, d, "left")) {
      return;
    }
    const ago = (at) => Math.round((now - at) / 1e3);
    d.home = false;
    d.at = now;
    d.reason = running ? `not received any more, ${ago(marker.at)} s ago at the entrance ${marker.rooms.join(", ")}`.trim() : door ? `not received for ${ago((_a = d.heard) != null ? _a : now)} s, the door ${door.name} was closed ${ago(door.closed)} s ago` : "not received since the start, a door was opened before it";
    d.marker = void 0;
    this.store(true);
  }
  // ---------------------------------------------------------------- storage and admin
  get data() {
    return {
      version: 1,
      ...this.located.size ? { positions: Object.fromEntries(this.located) } : {},
      devices: Object.fromEntries(
        [...this.devices].map(([id, { home, at, marker, shown, pressed, untilGone }]) => [
          id,
          { home, at, marker, shown, pressed, untilGone }
        ])
      )
    };
  }
  store(atOnce = false) {
    const wait = this.savedAt + SAVE_MS - this.host.now();
    if (atOnce || wait <= 0) {
      this.write();
    } else if (!this.saveDue) {
      this.saveDue = true;
      this.host.later(() => {
        this.saveDue = false;
        this.write();
      }, wait);
    }
  }
  write() {
    const { data } = this;
    const text = JSON.stringify(data);
    if (text !== this.saved) {
      this.saved = text;
      this.savedAt = this.host.now();
      this.host.save(data);
    }
  }
  /** The adapter stops: store what is not stored yet. */
  shutdown() {
    this.write();
  }
  /**
   * For the admin.
   *
   * @returns doors and devices as they are now
   */
  get status() {
    const now = this.host.now();
    const ago = (at) => Math.max(Math.round((now - at) / 1e3), 0);
    const left = (d, marker) => {
      var _a;
      return Math.min(this.staysAt(d, marker), ((_a = marker.inside) != null ? _a : Infinity) + this.insideMs) - now;
    };
    return {
      entrances: this.entrances.map((e) => ({
        name: e.name,
        sensor: this.hasSensor(e),
        open: this.isOpen(e),
        missing: e.sensors.filter((s) => !this.sensors.has(s))
      })),
      devices: [...this.devices].map(([device, d]) => {
        var _a;
        const state = this.homeStates.find((s) => s.device === device);
        return {
          device,
          ...this.effective(device, d),
          own: d.home,
          since: d.at,
          marker: d.marker ? d.marker.inside === void 0 ? "running" : "paused" : "none",
          ...d.marker ? { markerAge: ago(d.marker.at) } : {},
          ...d.marker && left(d, d.marker) < Infinity ? { markerLeft: Math.max(Math.ceil(left(d, d.marker) / 1e3), 0) } : {},
          ...d.waiting ? { waiting: d.waiting } : {},
          ...d.pressed ? { overridden: true } : {},
          ...d.untilGone ? { untilGone: true } : {},
          ...d.home && this.doorOf(d) ? { atDoor: true } : {},
          ...d.heard === void 0 ? {} : { heard: ago(d.heard) },
          ...d.last ? { place: typeof d.last.place === "object" ? "room" : d.last.place } : {},
          ...d.room ? { room: d.room.room, roomAge: ago(d.room.at) } : {},
          ...state ? { state: { id: state.state, value: (_a = this.states.get(keyOf(state))) != null ? _a : null } } : {}
        };
      })
    };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BEFORE_DOOR_MS,
  DOOR_MS,
  HomePresence,
  IDLE_MS,
  INSIDE_MS,
  MEASURE_MS,
  POSITION_MS,
  RESTART_MS,
  SAVE_MS,
  homeButton,
  insideMs,
  isOn,
  parseEntrances,
  parseHomeData,
  parseHomeStates
});
//# sourceMappingURL=home-presence.js.map
