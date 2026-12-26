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
var state_names_exports = {};
__export(state_names_exports, {
  isRenamed: () => isRenamed,
  newName: () => newName,
  newRole: () => newRole
});
module.exports = __toCommonJS(state_names_exports);
const FORMER_NAMES = {
  // was taken for "at home", but only tells that the device is received
  presense: [
    "genericStateObjects.presense",
    "Presense",
    "Anwesenheit",
    "\u041F\u0440\u0438\u0441\u0443\u0442\u0441\u0442\u0432\u0438\u0435",
    "Presen\xE7a",
    "Aanwezigheid",
    "Pr\xE9sence",
    "Presenza",
    "Presencia",
    "Obecno\u015B\u0107",
    "\u041F\u0440\u0438\u0441\u0443\u0442\u043D\u0456\u0441\u0442\u044C",
    "\u5728\u573A"
  ]
};
const FORMER_ROLES = {
  // deprecated, and an absent phone was reported as an unreachable device
  presense: "indicator.reachable"
};
const lastPart = (id) => id.slice(id.lastIndexOf(".") + 1);
const texts = (name) => typeof name === "string" ? [name] : Object.values(name);
const isRenamed = (id) => Object.hasOwn(FORMER_NAMES, lastPart(id));
function newName(id, name, current) {
  if (!isRenamed(id)) {
    return void 0;
  }
  const wanted = texts(current);
  const former = FORMER_NAMES[lastPart(id)];
  const has = texts(name != null ? name : "").filter((text) => !!text);
  if (has.some((text) => !former.includes(text) && !wanted.includes(text))) {
    return void 0;
  }
  return has.length === wanted.length && has.every((text) => wanted.includes(text)) ? void 0 : current;
}
function newRole(id, role, current) {
  const former = FORMER_ROLES[lastPart(id)];
  return former !== void 0 && role === former && current !== former ? current : void 0;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  isRenamed,
  newName,
  newRole
});
//# sourceMappingURL=state-names.js.map
