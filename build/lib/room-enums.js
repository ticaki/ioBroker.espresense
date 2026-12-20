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
var room_enums_exports = {};
__export(room_enums_exports, {
  ENUM_ROOMS: () => ENUM_ROOMS,
  RoomEnums: () => RoomEnums
});
module.exports = __toCommonJS(room_enums_exports);
const ENUM_ROOMS = "enum.rooms";
const PREFIX = `${ENUM_ROOMS}.`;
class RoomEnums {
  constructor(host) {
    this.host = host;
  }
  rooms = /* @__PURE__ */ new Map();
  assignments = /* @__PURE__ */ new Map();
  /** what was written last per receiver */
  written = /* @__PURE__ */ new Map();
  warned = /* @__PURE__ */ new Set();
  ready = false;
  /**
   * Read the rooms and take over the stored assignments.
   *
   * @param stored assignments of earlier runs
   */
  async load(stored) {
    for (const [receiver, assignment] of Object.entries(stored)) {
      this.assignments.set(receiver, { ...assignment });
    }
    this.ready = true;
    await this.refresh();
  }
  /** The rooms of ioBroker changed: read them again. */
  async refresh() {
    const { enums, language } = await this.host.read();
    const names = new Map(enums.map((e) => [e.id, nameOf(e.name, language, e.id)]));
    this.rooms = new Map(
      enums.filter((e) => e.id.startsWith(PREFIX)).map((e) => {
        var _a;
        const name = names.get(e.id);
        const above = [];
        for (let id = parentOf(e.id); id.startsWith(PREFIX); id = parentOf(id)) {
          above.unshift((_a = names.get(id)) != null ? _a : id.slice(id.lastIndexOf(".") + 1));
        }
        const label = above.length ? `${name} (${above.join(" \u203A ")})` : name;
        return [e.id, { id: e.id, name, label, members: e.members }];
      })
    );
    this.update();
    this.host.changed();
  }
  /** Fill assignments the user did not choose, and write everything that changed. */
  update() {
    if (!this.ready) {
      return false;
    }
    let changed = false;
    const states = Object.fromEntries([["", "-"], ...this.list.map((r) => [r.id, r.label])]);
    for (const [receiver, assignment] of this.assignments) {
      if (!assignment.chosen) {
        const value2 = this.find(receiver);
        changed || (changed = value2 !== assignment.value);
        assignment.value = value2;
      }
      const { value } = assignment;
      if (value && !this.rooms.has(value)) {
        if (!this.warned.has(`${receiver} ${value}`)) {
          this.warned.add(`${receiver} ${value}`);
          this.host.log.warn(
            `The room ${value} of ${receiver} no longer exists in ioBroker. Please choose another one (rooms.${receiver}.roomEnum)`
          );
        }
      }
      const text = JSON.stringify([assignment, states]);
      if (this.written.get(receiver) !== text) {
        this.written.set(receiver, text);
        this.host.write(
          receiver,
          assignment,
          value && !this.rooms.has(value) ? { ...states, [value]: `? ${value}` } : states
        );
      }
    }
    return changed;
  }
  /**
   * Room the receiver belongs to without a choice of the user.
   *
   * @param receiver receiver
   * @returns enum id or ''
   */
  find(receiver) {
    var _a;
    const ids = this.host.objectIds(receiver);
    const member = [...this.rooms.values()].filter((r) => r.members.some((m) => ids.some((id) => m === id || m.startsWith(`${id}.`)))).sort((a, b) => b.id.split(".").length - a.id.split(".").length || a.id.localeCompare(b.id))[0];
    const plan = member ? void 0 : this.host.planEnum(receiver);
    return (_a = member == null ? void 0 : member.id) != null ? _a : plan !== void 0 && this.rooms.has(plan) ? plan : "";
  }
  /**
   * A receiver or a learned room exists.
   *
   * @param receiver its id below rooms.
   */
  register(receiver) {
    if (this.ready && !this.assignments.has(receiver)) {
      this.assignments.set(receiver, { value: "", chosen: false });
      if (this.update()) {
        this.host.changed();
      }
    }
  }
  /**
   * The receiver hangs somewhere else: the choice of the user is no longer valid, fill it automatically again.
   *
   * @param receiver its id below rooms.
   */
  release(receiver) {
    if (this.assignments.has(receiver)) {
      this.assignments.set(receiver, { value: "", chosen: false });
      this.update();
      this.host.changed();
    }
  }
  forget(receiver) {
    this.assignments.delete(receiver);
    this.written.delete(receiver);
  }
  /**
   * The receiver has a new id.
   *
   * @param from old id
   * @param to new id
   */
  rename(from, to) {
    var _a;
    const assignment = this.assignments.get(from);
    this.forget(from);
    if ((assignment == null ? void 0 : assignment.chosen) && !((_a = this.assignments.get(to)) == null ? void 0 : _a.chosen)) {
      this.assignments.set(to, assignment);
    }
    this.update();
  }
  /**
   * Choice of the user.
   *
   * @param receiver receiver
   * @param value enum id, empty = no room
   * @returns false if there is no such room; the old value is written back
   */
  choose(receiver, value) {
    const id = typeof value === "string" ? value.trim() : value === null || value === void 0 ? "" : "?";
    const valid = id === "" || this.rooms.has(id);
    if (valid) {
      this.assignments.set(receiver, { value: id, chosen: true });
    } else {
      this.host.log.warn(`rooms.${receiver}.roomEnum: "${id.slice(0, 100)}" is no room of ioBroker, ignored`);
    }
    this.written.delete(receiver);
    this.update();
    if (valid) {
      this.host.changed();
    }
    return valid;
  }
  /** Rooms that can be chosen, sorted by name. */
  get list() {
    return [...this.rooms.values()].map(({ id, name, label }) => ({ id, name, label })).sort((a, b) => a.label.localeCompare(b.label));
  }
  get all() {
    return Object.fromEntries(
      [...this.assignments].map(([r, a]) => [r, { ...a, valid: !a.value || this.rooms.has(a.value) }])
    );
  }
  has(id) {
    return this.rooms.has(id);
  }
  /**
   * Name of a room in the language of the system.
   *
   * @param id enum id
   * @returns the name
   */
  nameOf(id) {
    var _a, _b;
    return (_b = (_a = this.rooms.get(id)) == null ? void 0 : _a.name) != null ? _b : id;
  }
  /**
   * ioBroker room of a receiver or learned room.
   *
   * @param receiver its id below rooms.
   * @returns enum id, undefined without a valid assignment
   */
  enumOf(receiver) {
    var _a;
    const value = (_a = this.assignments.get(receiver)) == null ? void 0 : _a.value;
    return value && this.rooms.has(value) ? value : void 0;
  }
  /**
   * What identifies the room: receivers with the same key hang in the same room.
   *
   * @param receiver its id below rooms.
   * @returns enum id, without assignment the id itself
   */
  key(receiver) {
    var _a;
    return (_a = this.enumOf(receiver)) != null ? _a : receiver;
  }
  /** ioBroker rooms in use. */
  get used() {
    return [...new Set([...this.assignments.keys()].map((r) => this.enumOf(r)).filter((e) => e !== void 0))];
  }
}
function parentOf(id) {
  return id.slice(0, Math.max(id.lastIndexOf("."), 0));
}
function nameOf(name, language, id) {
  var _a;
  const text = typeof name === "object" && name ? (_a = name[language]) != null ? _a : name.en : name;
  return typeof text === "string" && text.trim() || id.slice(id.lastIndexOf(".") + 1);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ENUM_ROOMS,
  RoomEnums
});
//# sourceMappingURL=room-enums.js.map
