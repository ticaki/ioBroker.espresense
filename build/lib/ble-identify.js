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
var ble_identify_exports = {};
__export(ble_identify_exports, {
  BleAddress: () => BleAddress,
  DeviceDirectory: () => DeviceDirectory,
  Rank: () => Rank,
  addressKind: () => addressKind,
  analysePacket: () => analysePacket,
  maskIrk: () => maskIrk,
  matchesIrk: () => matchesIrk,
  normalizeName: () => normalizeName,
  parseAdvertisement: () => parseAdvertisement
});
module.exports = __toCommonJS(ble_identify_exports);
var import_node_crypto = require("node:crypto");
const Rank = {
  known: 20,
  irk: 30,
  onekey: 40,
  iBeacon: 50,
  altBeacon: 60,
  eddy: 70,
  appleNearby: 80,
  dexa: 90,
  vanmoof: 91,
  tractive: 92,
  meater: 93,
  tile: 94,
  trackr: 95,
  flora: 96,
  nut: 97,
  iTrack: 98,
  itag: 99,
  smarttag: 100,
  exp: 101,
  mifit: 102,
  miTherm: 103,
  mikrotik: 104,
  garmin: 105,
  sonos: 106,
  publicMac: 110,
  msft: 120,
  name: 130,
  findmy: 140,
  samsung: 150,
  bthome: 160,
  md: 170,
  sd: 180,
  ad: 190,
  staticMac: 200
};
const AD = {
  uuid16: [2, 3],
  uuid32: [4, 5],
  uuid128: [6, 7],
  shortName: 8,
  completeName: 9,
  txPower: 10,
  serviceData16: 22,
  serviceData32: 32,
  serviceData128: 33,
  manufacturer: 255
};
const BASE_UUID_SUFFIX = "-0000-1000-8000-00805f9b34fb";
const ONEKEY_UUID = "a3e68a83-4c4d-4778-bd0a-829fb434a7a1";
const SERVICES = {
  "0xfeed": { prefix: "tile", rank: Rank.tile },
  "0xfe07": { prefix: "sonos", rank: Rank.sonos },
  [ONEKEY_UUID]: { prefix: "onekey", rank: Rank.onekey },
  "0xffe0": { prefix: "itag", rank: Rank.itag },
  "0x0f3e": { prefix: "trackr", rank: Rank.trackr },
  "20130001-0719-4b6e-be5d-158ab92fa5a4": { prefix: "tractive", rank: Rank.tractive },
  "6acc5540-e631-4069-944d-b8ca7598ad50": { prefix: "vanmoof", rank: Rank.vanmoof },
  "a75cc7fc-c956-488f-ac2a-2dbc08b63a04": { prefix: "meater", rank: Rank.meater },
  "0x1803": { prefix: "nut", rank: Rank.nut },
  "0xfe95": { prefix: "flora", rank: Rank.flora },
  "0xfebc": { prefix: "dexa", rank: Rank.dexa }
};
const MANUFACTURERS = {
  1447: { prefix: "sonos", rank: Rank.sonos },
  135: { prefix: "garmin", rank: Rank.garmin },
  2383: { prefix: "mikrotik", rank: Rank.mikrotik },
  19787: { prefix: "iTrack", rank: Rank.iTrack },
  343: { prefix: "mifit", rank: Rank.mifit },
  117: { prefix: "samsung", rank: Rank.samsung }
};
function parseAdvertisement(hex) {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
    return void 0;
  }
  const raw = Buffer.from(hex, "hex");
  const result = [];
  let pos = 0;
  while (pos < raw.length) {
    const length = raw[pos];
    if (length === 0 || pos + 1 + length > raw.length) {
      break;
    }
    result.push({ type: raw[pos + 1], data: raw.subarray(pos + 2, pos + 1 + length) });
    pos += 1 + length;
  }
  return result;
}
function formatUuid(bytes) {
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function uuidText(bytes) {
  const be = Buffer.from(bytes).reverse();
  return be.length === 16 ? formatUuid(be) : `0x${be.toString("hex")}`;
}
function shortUuid(uuid) {
  if (uuid.length === 36 && uuid.startsWith("0000") && uuid.endsWith(BASE_UUID_SUFFIX)) {
    return `0x${uuid.slice(4, 8)}`;
  }
  return uuid.length === 10 && uuid.startsWith("0x0000") ? `0x${uuid.slice(6)}` : uuid;
}
function normalizeName(name) {
  return name.toLowerCase().replace(/[^a-z0-9_]+/g, "-").replace(/^-+|-+$/g, "");
}
function analysePacket(mac, hex) {
  var _a;
  const ads = parseAdvertisement(hex);
  if (!ads) {
    return void 0;
  }
  const info = { candidates: [], apple: false, onekey: false };
  const add = (id, rank) => {
    info.candidates.push({ id, rank });
  };
  const tx = ads.find((a) => a.type === AD.txPower && a.data.length >= 1);
  if (tx) {
    info.txPower = tx.data.readInt8(0);
  }
  const txText = info.txPower === void 0 ? "" : String(0 - info.txPower);
  for (const type of [AD.completeName, AD.shortName]) {
    const name = (_a = ads.find((a) => a.type === type)) == null ? void 0 : _a.data.toString("utf8").replace(/\0+$/, "").trim();
    if (name) {
      info.name = name;
      const id = normalizeName(name);
      if (id) {
        add(`name:${id}`, Rank.name);
      }
      break;
    }
  }
  const uuids = [];
  for (const ad of ads) {
    const size = AD.uuid16.includes(ad.type) ? 2 : AD.uuid32.includes(ad.type) ? 4 : AD.uuid128.includes(ad.type) ? 16 : 0;
    for (let i = 0; size && i + size <= ad.data.length; i += size) {
      uuids.push(uuidText(ad.data.subarray(i, i + size)));
    }
  }
  let knownService = false;
  for (const uuid of uuids) {
    const service = SERVICES[shortUuid(uuid)];
    if (service) {
      knownService = true;
      info.onekey || (info.onekey = service.prefix === "onekey");
      add(`${service.prefix}:${mac}`, service.rank);
    }
  }
  if (uuids.length && !knownService) {
    add(`ad:${uuids.join("")}${txText}`, Rank.ad);
  }
  const otherServices = [];
  for (const ad of ads) {
    const size = ad.type === AD.serviceData16 ? 2 : ad.type === AD.serviceData32 ? 4 : ad.type === AD.serviceData128 ? 16 : 0;
    if (!size || ad.data.length < size) {
      continue;
    }
    const uuid = uuidText(ad.data.subarray(0, size));
    const data = ad.data.subarray(size);
    switch (shortUuid(uuid)) {
      case "0xfeaa": {
        const frame = data[0];
        if ((frame === 0 || frame === 16) && data.length >= 2) {
          info.beaconRssi1m = data.readInt8(1) - 41;
        }
        if (frame === 0 && data.length >= 18) {
          const namespace = data.subarray(2, 12).toString("hex");
          const instance = data.subarray(12, 18).toString("hex");
          add(
            `eddy:${namespace.slice(0, 10)}${namespace.slice(8, 10)}${namespace.slice(10)}-${instance}`,
            Rank.eddy
          );
        } else if (frame !== 16 && frame !== 32) {
          otherServices.push(uuid);
        }
        break;
      }
      case "0xfd6f":
        add(`exp:${data.length}`, Rank.exp);
        break;
      case "0xfd5a":
        add(`smarttag:${data.length}`, Rank.smarttag);
        break;
      case "0x181a":
        if (data.length === 13 || data.length === 15) {
          add(`miTherm:${mac}`, Rank.miTherm);
        } else {
          otherServices.push(uuid);
        }
        break;
      case "0xfcd2":
        if (data.length >= 1 && (data[0] & 1) === 0) {
          add(`bthome:${mac}`, Rank.bthome);
        } else {
          otherServices.push(uuid);
        }
        break;
      default:
        otherServices.push(uuid);
    }
  }
  if (otherServices.length) {
    add(`sd:${otherServices.join("")}${txText}`, Rank.sd);
  }
  for (const { data } of ads.filter((a) => a.type === AD.manufacturer && a.data.length >= 2)) {
    const company = data.readUInt16LE(0);
    const length = data.length;
    const hex2 = (i) => data.subarray(i, i + 1).toString("hex");
    const beacon = () => `${formatUuid(data.subarray(4, 20))}-${data.readUInt16BE(20)}-${data.readUInt16BE(22)}`;
    if (company === 76) {
      if (length === 25 && data[2] === 2 && data[3] === 21) {
        const rssi1m = data.readInt8(24);
        if (rssi1m !== 3) {
          add(`iBeacon:${beacon()}`, Rank.iBeacon);
          info.beaconRssi1m = rssi1m;
        }
        continue;
      }
      info.apple = true;
      if (data[2] === 16 && length >= 4) {
        add(`apple:10${hex2(3)}:${length}${txText}`, Rank.appleNearby);
      } else if (data[2] === 18 && length === 29) {
        add("apple:findmy", Rank.findmy);
      }
    } else if (company === 48812 && length === 26) {
      add(`altBeacon:${beacon()}`, Rank.altBeacon);
      info.beaconRssi1m = data.readInt8(24);
    } else if (company === 6 && length === 29) {
      add(`msft:cdp:${hex2(3)}${hex2(5)}`, Rank.msft);
    } else if (MANUFACTURERS[company]) {
      add(`${MANUFACTURERS[company].prefix}:${mac}`, MANUFACTURERS[company].rank);
    } else if (company !== 0) {
      add(`md:${company.toString(16).padStart(4, "0")}:${length}${txText}`, Rank.md);
    }
  }
  return info;
}
function addressKind(a) {
  if (a[12] === "0" || a[12] === "2") {
    return "public";
  }
  const top = parseInt(a.slice(0, 2), 16) >> 6;
  return top === 3 ? "static" : top === 1 ? "resolvable" : "nonResolvable";
}
function matchesIrk(mac, irk) {
  const block = Buffer.alloc(16);
  block.write(mac.slice(0, 6), 13, "hex");
  const cipher = (0, import_node_crypto.createCipheriv)("aes-128-ecb", irk, null);
  cipher.setAutoPadding(false);
  return cipher.update(block).subarray(13, 16).toString("hex") === mac.slice(6, 12);
}
function maskIrk(text) {
  return text.includes("known_irks") ? text.replace(/[0-9a-f]{32}/gi, "***") : text.replace(/irk(:|_)[0-9a-f]{32}/gi, "irk$1***");
}
class DeviceDirectory {
  /**
   * @param knownMacs addresses that get known:<mac>
   * @param irks additional keys from the adapter configuration
   */
  constructor(knownMacs = /* @__PURE__ */ new Set(), irks = []) {
    this.knownMacs = knownMacs;
    for (const { irk, id } of irks) {
      this.extra.set(`irk:${irk.toLowerCase()}`, { id });
    }
    this.collectIrks();
  }
  settings = /* @__PURE__ */ new Map();
  extra = /* @__PURE__ */ new Map();
  irks = [];
  /** increases with every change, cached results with another version are outdated */
  version = 1;
  /**
   * Take over an entry of espresense/settings/<key>/config.
   *
   * @param key the key
   * @param config the JSON, anything else removes the entry
   * @returns true if something changed
   */
  set(key, config) {
    key = key.toLowerCase();
    let entry;
    if (config && typeof config === "object" && !Array.isArray(config)) {
      const c = config;
      entry = {};
      if (typeof c.id === "string" && c.id.trim()) {
        entry.id = c.id.trim();
      }
      if (typeof c.name === "string" && c.name.trim()) {
        entry.name = c.name.trim();
      }
      const rssi = Number(c["rssi@1m"]);
      if (c["rssi@1m"] !== null && Number.isFinite(rssi) && rssi !== 0) {
        entry.rssi1m = rssi;
      }
    }
    if (JSON.stringify(this.settings.get(key)) === JSON.stringify(entry)) {
      return false;
    }
    if (entry) {
      this.settings.set(key, entry);
    } else {
      this.settings.delete(key);
    }
    this.collectIrks();
    this.version++;
    return true;
  }
  /**
   * Settings of an id; the adapter configuration supplies what ESPresense does not know.
   *
   * @param id id or settings key
   * @returns the settings
   */
  get(id) {
    const key = id.toLowerCase();
    const main = this.settings.get(key);
    const extra = this.extra.get(key);
    if (!main || !extra) {
      return main != null ? main : extra;
    }
    const alias = main.id && main.id.toLowerCase() !== key ? main.id : extra.id;
    return { ...main, id: alias };
  }
  isKnownMac(mac) {
    return this.knownMacs.has(mac);
  }
  /**
   * Find the key an address was made with.
   *
   * @param mac resolvable address
   * @returns irk:<key> or undefined
   */
  resolve(mac) {
    var _a;
    return (_a = this.irks.find((i) => matchesIrk(mac, i.key))) == null ? void 0 : _a.id;
  }
  collectIrks() {
    const ids = /* @__PURE__ */ new Set([...this.settings.keys(), ...this.extra.keys()]);
    this.irks = [...ids].filter((id) => /^irk:[0-9a-f]{32}$/.test(id)).map((id) => ({ id, key: Buffer.from(id.slice(4), "hex") }));
  }
}
const SHARED_PREFIX = /^(apple|md|ad|sd|msft|exp|smarttag):/;
const MAX_CANDIDATES = 24;
class BleAddress {
  /**
   * @param key address key (12 hex characters and type)
   * @param firstSeen time of the first packet in ms
   */
  constructor(key, firstSeen) {
    this.key = key;
    this.firstSeen = firstSeen;
    this.mac = key.slice(0, 12);
    this.kind = addressKind(key);
  }
  mac;
  kind;
  /** strongest first */
  candidates = [];
  name;
  txPower;
  beaconRssi1m;
  apple = false;
  onekey = false;
  cached;
  /**
   * Add a packet. It can only improve the id.
   *
   * @param hex the packet
   * @returns false if the packet is unusable
   */
  addPacket(hex) {
    var _a, _b, _c;
    const info = analysePacket(this.mac, hex);
    if (!info) {
      return false;
    }
    for (const c of info.candidates) {
      if (!this.candidates.some((k) => k.id === c.id)) {
        this.candidates.push(c);
      }
    }
    this.candidates.sort((a, b) => a.rank - b.rank);
    this.candidates.length = Math.min(this.candidates.length, MAX_CANDIDATES);
    this.name = (_a = info.name) != null ? _a : this.name;
    this.txPower = (_b = info.txPower) != null ? _b : this.txPower;
    this.beaconRssi1m = (_c = info.beaconRssi1m) != null ? _c : this.beaconRssi1m;
    this.apple || (this.apple = info.apple);
    this.onekey || (this.onekey = info.onekey);
    this.cached = void 0;
    return true;
  }
  /**
   * One of the ids found in the packets of this address.
   *
   * @param match the wanted id
   * @returns the id, undefined if none matches
   */
  candidateId(match) {
    var _a;
    return (_a = this.candidates.find((c) => match(c.id))) == null ? void 0 : _a.id;
  }
  /**
   * The device behind this address.
   *
   * @param directory known devices
   * @param refRssi RSSI in 1 m of a device with 0 dBm
   * @returns undefined if it cannot be recognised
   */
  identify(directory, refRssi) {
    var _a;
    if (((_a = this.cached) == null ? void 0 : _a.version) !== directory.version) {
      this.cached = { version: directory.version, identity: this.calculate(directory, refRssi) };
    }
    return this.cached.identity;
  }
  calculate(directory, refRssi) {
    var _a, _b, _c, _d;
    const all = this.candidates.filter((c) => !(this.onekey && c.rank === Rank.iBeacon));
    if (directory.isKnownMac(this.mac)) {
      all.push({ id: `known:${this.mac}`, rank: Rank.known });
    }
    const irk = this.kind === "resolvable" ? directory.resolve(this.mac) : void 0;
    if (irk) {
      all.push({ id: irk, rank: Rank.irk });
    }
    if (this.kind === "public") {
      all.push({ id: this.mac, rank: Rank.publicMac });
    } else if (this.kind === "static") {
      all.push({ id: this.mac, rank: Rank.staticMac });
    }
    all.sort((a, b) => a.rank - b.rank);
    if (!all.length) {
      return void 0;
    }
    const alias = all.find((c) => {
      var _a2;
      return (_a2 = directory.get(c.id)) == null ? void 0 : _a2.id;
    });
    const source = (alias != null ? alias : all[0]).id;
    const setting = directory.get(source);
    const id = (_a = setting == null ? void 0 : setting.id) != null ? _a : source;
    const aliased = id !== source;
    const ownRssi = (_c = setting == null ? void 0 : setting.rssi1m) != null ? _c : (_b = directory.get(id)) == null ? void 0 : _b.rssi1m;
    const [rssi1m, rssi1mSource] = ownRssi !== void 0 ? [ownRssi, "device settings"] : this.rssi1m(all, refRssi);
    const rotating = this.kind === "resolvable" || this.kind === "nonResolvable";
    return {
      id,
      name: (_d = setting == null ? void 0 : setting.name) != null ? _d : this.name,
      source,
      ambiguous: !aliased && (SHARED_PREFIX.test(source) || rotating && source.endsWith(`:${this.mac}`)),
      secret: /irk:[0-9a-f]{32}/i.test(id),
      rssi1m,
      rssi1mSource
    };
  }
  rssi1m(all, ref) {
    const has = (rank) => all.some((c) => c.rank === rank);
    const fallback = [ref - 6, "ref_rssi - 6"];
    if (this.onekey) {
      return fallback;
    }
    if (this.beaconRssi1m !== void 0) {
      return [this.beaconRssi1m, "beacon"];
    }
    if (this.apple) {
      return [ref, "ref_rssi (Apple)"];
    }
    if (has(Rank.tile)) {
      return [ref - 4, "ref_rssi - 4 (tile)"];
    }
    if (has(Rank.exp)) {
      return [ref - 12, "ref_rssi - 12 (exp)"];
    }
    if (this.txPower !== void 0) {
      return [ref + this.txPower, `ref_rssi + tx power ${this.txPower}`];
    }
    if (has(Rank.itag) || has(Rank.flora)) {
      return [ref - 10, "ref_rssi - 10 (itag/flora)"];
    }
    if (has(Rank.nut)) {
      return [ref - 12, "ref_rssi - 12 (nut)"];
    }
    return fallback;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BleAddress,
  DeviceDirectory,
  Rank,
  addressKind,
  analysePacket,
  maskIrk,
  matchesIrk,
  normalizeName,
  parseAdvertisement
});
//# sourceMappingURL=ble-identify.js.map
