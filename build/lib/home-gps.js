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
var home_gps_exports = {};
__export(home_gps_exports, {
  RADIUS_M: () => RADIUS_M,
  RADIUS_RANGE: () => RADIUS_RANGE,
  coordinates: () => coordinates,
  distanceM: () => distanceM,
  gpsStates: () => gpsStates,
  homeByDistance: () => homeByDistance,
  isCoordinate: () => isCoordinate,
  positionOf: () => positionOf,
  radiusOf: () => radiusOf
});
module.exports = __toCommonJS(home_gps_exports);
const RADIUS_M = 150;
const RADIUS_RANGE = [50, 1e4];
const ACCURACY_M = 100;
const number = (v) => typeof v === "number" || typeof v === "string" && v.trim() ? Number(v) : NaN;
function coordinates(latitude, longitude) {
  const c = { latitude: number(latitude), longitude: number(longitude) };
  return Math.abs(c.latitude) <= 90 && Math.abs(c.longitude) <= 180 && (c.latitude || c.longitude) ? c : void 0;
}
function positionOf(gps, value, longitude) {
  if (gps.longitude) {
    return coordinates(value, longitude);
  }
  const parts = typeof value === "string" ? value.trim().split(value.includes(";") ? ";" : /\s*,\s*|\s+/) : [];
  return parts.length === 2 ? coordinates(parts[0], parts[1]) : void 0;
}
function radiusOf(raw) {
  const radius = number(raw);
  return Number.isFinite(radius) ? Math.min(Math.max(radius, RADIUS_RANGE[0]), RADIUS_RANGE[1]) : RADIUS_M;
}
function distanceM(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * rad / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((b.longitude - a.longitude) * rad / 2) ** 2;
  return 2 * 6371e3 * Math.asin(Math.min(Math.sqrt(h), 1));
}
function homeByDistance(distance, radius, accuracy) {
  if (distance <= radius) {
    return true;
  }
  const uncertain = number(accuracy);
  return distance - (uncertain >= 0 ? uncertain : ACCURACY_M) > radius ? false : void 0;
}
const isCoordinate = (object) => {
  var _a, _b;
  return /^value\.gps(\.(latitude|longitude))?$/.test((_b = (_a = object.common) == null ? void 0 : _a.role) != null ? _b : "");
};
function gpsStates(id, objects) {
  const folder = id.slice(0, id.lastIndexOf(".") + 1);
  const near = objects.filter((o) => o._id.startsWith(folder) && !o._id.slice(folder.length).includes("."));
  const find = (part) => {
    const all = near.filter((o) => {
      var _a;
      return ((_a = o.common) == null ? void 0 : _a.role) === `value.gps.${part}`;
    }).map((o) => o._id);
    return all.includes(id) ? id : all[0];
  };
  const latitude = find("latitude");
  const longitude = find("longitude");
  const accuracy = find("accuracy");
  const uncertain = accuracy ? { accuracy } : {};
  if (near.some((o) => {
    var _a;
    return o._id === id && ((_a = o.common) == null ? void 0 : _a.role) === "value.gps";
  })) {
    return { state: id, ...uncertain };
  }
  return latitude && longitude ? { state: latitude, longitude, ...uncertain } : void 0;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  RADIUS_M,
  RADIUS_RANGE,
  coordinates,
  distanceM,
  gpsStates,
  homeByDistance,
  isCoordinate,
  positionOf,
  radiusOf
});
//# sourceMappingURL=home-gps.js.map
