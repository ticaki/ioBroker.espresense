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
var presence_exports = {};
__export(presence_exports, {
  Presence: () => Presence,
  defaultPresenceOptions: () => defaultPresenceOptions
});
module.exports = __toCommonJS(presence_exports);
var import_room_assignment = require("./room-assignment");
const defaultPresenceOptions = {
  leaveTimeoutMs: 15 * 6e4,
  doorWindowMs: 2 * 6e4,
  fallbackHomeMs: 10 * 6e4
};
class Presence {
  /**
   * @param options presence options
   * @param initialHome restored state (e.g. from the ioBroker state after an adapter restart)
   */
  constructor(options, initialHome = false) {
    this.options = options;
    this.isHome = initialHome;
  }
  isHome;
  lastRoom = import_room_assignment.NOT_HOME;
  lastSeen = 0;
  seenSince = null;
  doorClosedAt = null;
  seenInsideAfterDoor = false;
  get entryRoom() {
    return this.options.entryRoom;
  }
  /** Current presence. */
  get home() {
    return this.isHome;
  }
  /**
   * Notify that the door contact reported "closed".
   *
   * @param now time in ms
   */
  doorClosed(now = Date.now()) {
    if (!this.isHome) {
      return;
    }
    this.doorClosedAt = now;
    this.seenInsideAfterDoor = false;
  }
  /**
   * Feed the current room of the device (from RoomAssignment, NOT_HOME if not seen).
   *
   * @param room current room or NOT_HOME
   * @param now time in ms
   * @returns presence and an event on change
   */
  update(room, now = Date.now()) {
    var _a;
    const seen = room !== import_room_assignment.NOT_HOME;
    if (seen) {
      (_a = this.seenSince) != null ? _a : this.seenSince = now;
    } else {
      this.seenSince = null;
    }
    if (!this.isHome) {
      if (seen && room === this.options.entryRoom) {
        return this.arrive(room, now, `seen in entry room ${room}`);
      }
      if (seen && this.seenSince !== null && now - this.seenSince >= this.options.fallbackHomeMs) {
        return this.arrive(room, now, `seen inside for ${Math.round((now - this.seenSince) / 6e4)} min`);
      }
      return { home: false };
    }
    if (seen) {
      if (this.doorClosedAt !== null && room !== this.options.entryRoom) {
        this.seenInsideAfterDoor = true;
      }
      this.lastRoom = room;
      this.lastSeen = now;
    }
    if (this.doorClosedAt !== null && now - this.doorClosedAt >= this.options.doorWindowMs) {
      const doorClosedAt = this.doorClosedAt;
      this.doorClosedAt = null;
      if (!this.seenInsideAfterDoor && (!seen || room === this.options.entryRoom)) {
        return this.leave(`door closed ${Math.round((now - doorClosedAt) / 1e3)} s ago, not seen inside`);
      }
    }
    if (!seen) {
      if (this.lastRoom === this.options.entryRoom) {
        return this.leave(`disappeared after entry room ${this.lastRoom}`);
      }
      if (now - this.lastSeen >= this.options.leaveTimeoutMs) {
        return this.leave(`not seen for ${Math.round((now - this.lastSeen) / 6e4)} min`);
      }
    }
    return { home: true };
  }
  arrive(room, now, reason) {
    this.isHome = true;
    this.lastRoom = room;
    this.lastSeen = now;
    this.doorClosedAt = null;
    return { home: true, event: "arrived", reason };
  }
  leave(reason) {
    this.isHome = false;
    this.lastRoom = import_room_assignment.NOT_HOME;
    this.doorClosedAt = null;
    this.seenSince = null;
    return { home: false, event: "left", reason };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  Presence,
  defaultPresenceOptions
});
//# sourceMappingURL=presence.js.map
