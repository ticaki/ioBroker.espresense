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
var receiver_remove_exports = {};
__export(receiver_remove_exports, {
  nodeNames: () => nodeNames,
  receiverTopics: () => receiverTopics
});
module.exports = __toCommonJS(receiver_remove_exports);
const OWN_STATES = [
  "devices",
  "max_distance_ioBroker",
  "occupancy",
  "positionsArray",
  "restart",
  "roomEnum",
  "unreach"
];
function nodeNames(id, seen) {
  const names = new Set([...seen].map((topic) => topic.split("/")[2]));
  return names.size ? [...names] : [id];
}
function receiverTopics(id, stateIds, seen = []) {
  const topics = new Set(seen);
  const names = nodeNames(id, topics);
  const prefix = `rooms.${id}.`;
  for (const stateId of stateIds) {
    const key = stateId.startsWith(prefix) ? stateId.slice(prefix.length).split(".")[0] : "";
    if (key && !OWN_STATES.includes(key)) {
      names.forEach((name) => topics.add(`espresense/rooms/${name}/${key}`));
    }
  }
  return [...topics].sort();
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  nodeNames,
  receiverTopics
});
//# sourceMappingURL=receiver-remove.js.map
