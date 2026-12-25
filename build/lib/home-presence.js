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
  RESTART_MS: () => RESTART_MS,
  SAVE_MS: () => SAVE_MS,
  isOn: () => isOn,
  parseEntrances: () => parseEntrances,
  parseHomeData: () => parseHomeData,
  parseHomeStates: () => parseHomeStates
});
module.exports = __toCommonJS(home_presence_exports);
const DOOR_MS = 6e4;
const BEFORE_DOOR_MS = 1e4;
const WINDOW = 5;
const MAJORITY = 3;
const INSIDE_MS = 3e4;
const RESTART_MS = 5 * 6e4;
const MEASURE_MS = 1e3;
const IDLE_MS = 5e3;
const SAVE_MS = 6e4;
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
function parseHomeStates(raw, clean = (id) => id) {
  var _a;
  const weight = (v, missing) => v === "take" || v === "require" || v === "off" ? v : missing;
  const states = /* @__PURE__ */ new Map();
  for (const e of Array.isArray(raw) ? raw : []) {
    const { device, state, away, present } = e != null ? e : {};
    if (typeof device === "string" && device.trim() && typeof state === "string" && state.trim()) {
      const id = clean(device.trim());
      const own = {
        device: id,
        state: state.trim(),
        away: weight(away, "take"),
        present: weight(present, "off")
      };
      states.set(id, (_a = states.get(id)) != null ? _a : own);
    }
  }
  return [...states.values()];
}
function parseHomeData(raw) {
  const { version, devices } = raw != null ? raw : {};
  if (version !== 1 || typeof devices !== "object" || !devices) {
    return void 0;
  }
  return {
    version,
    devices: Object.fromEntries(
      Object.entries(devices).flatMap(([id, d]) => {
        var _a, _b;
        if (typeof (d == null ? void 0 : d.home) !== "boolean" || typeof d.at !== "number") {
          return [];
        }
        const { at, rooms, inside } = (_a = d.marker) != null ? _a : {};
        const marker = typeof at === "number" && { at, rooms: texts(rooms) };
        const { room, node } = (_b = d.shown) != null ? _b : {};
        return [
          [
            id,
            {
              home: d.home,
              at: d.at,
              ...marker ? { marker: { ...marker, ...typeof inside === "number" ? { inside } : {} } } : {},
              ...typeof room === "string" && typeof node === "string" ? { shown: { room, node } } : {}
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
class HomePresence {
  /**
   * @param host the adapter
   * @param entrances at least one
   * @param homeStates states of the user
   */
  constructor(host, entrances, homeStates = []) {
    this.host = host;
    this.entrances = entrances;
    this.homeStates = homeStates;
    this.started = host.now();
  }
  devices = /* @__PURE__ */ new Map();
  /** missing: there is no such state */
  sensors = /* @__PURE__ */ new Map();
  states = /* @__PURE__ */ new Map();
  warned = /* @__PURE__ */ new Set();
  started;
  /** a door was opened or closed while the adapter was not running */
  doorMeanwhile = false;
  saved = "";
  savedAt = -Infinity;
  saveDue = false;
  /** All states of others that are needed */
  get stateIds() {
    return [.../* @__PURE__ */ new Set([...this.entrances.flatMap((e) => e.sensors), ...this.homeStates.map((s) => s.state)])];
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
    var _a, _b, _c;
    for (const [id, stored] of Object.entries((_a = data == null ? void 0 : data.devices) != null ? _a : {})) {
      const window = ((_b = stored.marker) == null ? void 0 : _b.inside) === void 0 ? [] : new Array(MAJORITY).fill(true);
      const shown = stored.home ? (_c = stored.shown) != null ? _c : this.host.before(id).shown : void 0;
      this.devices.set(id, { ...stored, shown, reason: "as before the start", window, measured: 0 });
    }
    this.saved = data ? JSON.stringify(this.data) : "";
    for (const id of this.stateIds) {
      const value = values[id];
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
      for (const { device } of this.homeStates.filter((s) => s.state === id)) {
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
    var _a;
    if (!this.stateIds.includes(id)) {
      return false;
    }
    if (val === null || val === void 0) {
      this.missing(id);
      return true;
    }
    const now = this.host.now();
    const on = isOn(val);
    const before = this.states.get(id);
    this.states.set(id, on);
    this.warned.delete(id);
    if (before === on) {
      return true;
    }
    const doors = this.entrances.filter((e) => e.sensors.includes(id));
    if (doors.length) {
      const { onAt, offAt } = (_a = this.sensors.get(id)) != null ? _a : { onAt: 0, offAt: 0 };
      this.sensors.set(id, { on, onAt: on ? now : onAt, offAt: on ? offAt : now });
      if (doors.some((e) => this.isOpen(e))) {
        this.opened(now);
      } else if (before === void 0) {
        this.sensors.set(id, { on, onAt, offAt });
      }
    }
    for (const { device } of this.homeStates.filter((s) => s.state === id)) {
      this.follow(device, on, now);
      const d = this.devices.get(device);
      if ((d == null ? void 0 : d.heard) !== void 0 && now - d.heard <= BEFORE_DOOR_MS) {
        this.measure(device, d);
      }
      if (d) {
        this.host.changed(device);
      }
    }
    return true;
  }
  missing(id) {
    this.sensors.delete(id);
    this.states.delete(id);
    if (!this.warned.has(id)) {
      this.warned.add(id);
      this.host.log.warn(
        this.homeStates.some((s) => s.state === id) ? `The state ${id} does not exist or has no value, it is ignored for the presence` : `The door sensor ${id} does not exist or has no value. Without any other sensor its entrance is treated like one without sensor`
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
    const closed = e.sensors.map(
      (s) => {
        var _a, _b, _c;
        return (_c = e.invert ? (_a = this.sensors.get(s)) == null ? void 0 : _a.onAt : (_b = this.sensors.get(s)) == null ? void 0 : _b.offAt) != null ? _c : -Infinity;
      }
    );
    return !this.hasSensor(e) || this.isOpen(e) || now - Math.max(...closed) <= DOOR_MS;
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
  // ---------------------------------------------------------------- measurements
  /**
   * The device was received.
   *
   * @param device cleaned device id
   */
  heard(device) {
    const now = this.host.now();
    let d = this.devices.get(device);
    if (!d) {
      const { home } = this.decided(device, true);
      d = { home, at: now, reason: "received for the first time", window: [], measured: 0 };
      this.devices.set(device, d);
      this.store(true);
      this.host.changed(device);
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
    return d.home ? !!d.marker || this.entrances.some((e) => this.passable(e, now)) : this.entrances.some((e) => !this.hasSensor(e)) || this.openSince(d.at).length > 0;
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
    if (place === "outside") {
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
    d.window = [...d.window, this.isInside(marker, place, now)].slice(-WINDOW);
    const inside = d.window.filter(Boolean).length >= MAJORITY;
    if (!inside && marker.inside !== void 0) {
      marker.inside = void 0;
      this.debug(device, "not inside any more, it may leave");
    } else if (inside && marker.inside === void 0) {
      marker.inside = now;
      this.debug(device, "inside again, silence means nothing for now");
    } else if (inside && now - ((_a = marker.inside) != null ? _a : now) >= INSIDE_MS) {
      d.marker = void 0;
      this.debug(device, `inside for ${INSIDE_MS / 1e3} s, it did not leave`);
    } else {
      return;
    }
    this.store();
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
    const out = this.entrances.filter((e) => this.leadsFrom(e, place.room) && this.passable(e, now));
    const { marker } = d;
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
    const value = state && this.states.get(state.state);
    return state && value !== void 0 ? { ...state, value } : void 0;
  }
  /**
   * @param device its id
   * @param own what the adapter found out itself
   * @returns what counts, and the state if it decided
   */
  decided(device, own) {
    const state = this.stateOf(device);
    return state && (state.value ? state.present : state.away) === "take" ? { home: state.value, by: state.state } : { home: own };
  }
  effective(device, d) {
    const { home, by } = this.decided(device, d.home);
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
    if (!state || (value ? state.present : state.away) !== "take" || d && (at <= d.at || value && d.home)) {
      return;
    }
    const next = d != null ? d : { home: value, at, reason: "", window: [], measured: 0 };
    next.home = value;
    next.at = at;
    next.reason = `${state.state} said so`;
    next.marker = value ? { at, rooms: [] } : void 0;
    next.window = [];
    next.waiting = void 0;
    this.devices.set(device, next);
    this.store(true);
  }
  /**
   * State of a device now, called for every new room and every few seconds.
   *
   * @param device cleaned device id
   * @param room its room by its signals, undefined if there is none
   * @param staleMs without a report for this long the signal is gone
   * @returns home or not, the room to show and what changed since the last call, undefined if nothing is known yet
   */
  update(device, room, staleMs) {
    var _a, _b;
    const d = this.devices.get(device);
    if (!d) {
      return void 0;
    }
    const now = this.host.now();
    const gone = !room && now - ((_a = d.heard) != null ? _a : this.started) > staleMs;
    if (d.waiting === (gone ? "arrived" : "left")) {
      d.waiting = void 0;
    }
    if (gone && d.home) {
      this.leave(device, d, now);
    }
    const { home, reason } = this.effective(device, d);
    const before = (_b = d.reported) != null ? _b : d.reported = this.host.before(device).home;
    if (home && before !== home && !room && !gone && now - d.at <= this.host.roomDelayMs()) {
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
    const { marker } = d;
    const running = marker && marker.inside === void 0;
    const missed = d.heard === void 0 && this.doorMeanwhile && now - this.started >= RESTART_MS;
    if (!running && !missed || this.waits(device, d, "left")) {
      return;
    }
    d.home = false;
    d.at = now;
    d.reason = running ? `not received any more, ${Math.round((now - marker.at) / 1e3)} s ago at the entrance ${marker.rooms.join(", ")}`.trim() : "not received since the start, a door was opened before it";
    d.marker = void 0;
    this.store(true);
  }
  // ---------------------------------------------------------------- storage and admin
  get data() {
    return {
      version: 1,
      devices: Object.fromEntries(
        [...this.devices].map(([id, { home, at, marker, shown }]) => [id, { home, at, marker, shown }])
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
          ...d.waiting ? { waiting: d.waiting } : {},
          ...d.heard === void 0 ? {} : { heard: ago(d.heard) },
          ...d.last ? { place: typeof d.last.place === "object" ? "room" : d.last.place } : {},
          ...d.room ? { room: d.room.room, roomAge: ago(d.room.at) } : {},
          ...state ? { state: { id: state.state, value: (_a = this.states.get(state.state)) != null ? _a : null } } : {}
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
  RESTART_MS,
  SAVE_MS,
  isOn,
  parseEntrances,
  parseHomeData,
  parseHomeStates
});
//# sourceMappingURL=home-presence.js.map
