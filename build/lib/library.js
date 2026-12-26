"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __typeError = (msg) => {
  throw TypeError(msg);
};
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var __accessCheck = (obj, member, msg) => member.has(obj) || __typeError("Cannot " + msg);
var __privateGet = (obj, member, getter) => (__accessCheck(obj, member, "read from private field"), getter ? getter.call(obj) : member.get(obj));
var __privateAdd = (obj, member, value) => member.has(obj) ? __typeError("Cannot add the same private member more than once") : member instanceof WeakSet ? member.add(obj) : member.set(obj, value);
var __privateSet = (obj, member, value, setter) => (__accessCheck(obj, member, "write to private field"), setter ? setter.call(obj, value) : member.set(obj, value), value);
var library_exports = {};
__export(library_exports, {
  BaseClass: () => BaseClass,
  Library: () => Library
});
module.exports = __toCommonJS(library_exports);
var import_node_fs = __toESM(require("node:fs"));
var import_definition = require("./definition");
var import_ble_identify = require("./ble-identify");
var import_state_names = require("./state-names");
var import_write_throttle = require("./write-throttle");
var _adapter, _prefix;
class BaseClass {
  unload = false;
  log;
  adapter;
  library;
  name = ``;
  constructor(adapter, name = "") {
    this.name = name;
    this.log = new CustomLog(adapter, this.name);
    this.adapter = adapter;
    this.library = adapter.library;
  }
  delete() {
    this.unload = true;
  }
}
class CustomLog {
  constructor(adapter, text = "") {
    __privateAdd(this, _adapter);
    __privateAdd(this, _prefix);
    __privateSet(this, _adapter, adapter);
    __privateSet(this, _prefix, text);
  }
  getName() {
    return __privateGet(this, _prefix);
  }
  debug(log, log2 = "") {
    __privateGet(this, _adapter).log.debug((0, import_ble_identify.maskIrk)(log2 ? `[${log}] ${log2}` : `[${__privateGet(this, _prefix)}] ${log}`));
  }
  info(log, log2 = "") {
    __privateGet(this, _adapter).log.info((0, import_ble_identify.maskIrk)(log2 ? `[${log}] ${log2}` : `[${__privateGet(this, _prefix)}] ${log}`));
  }
  warn(log, log2 = "") {
    __privateGet(this, _adapter).log.warn((0, import_ble_identify.maskIrk)(log2 ? `[${log}] ${log2}` : `[${__privateGet(this, _prefix)}] ${log}`));
  }
  error(log, log2 = "") {
    __privateGet(this, _adapter).log.error((0, import_ble_identify.maskIrk)(log2 ? `[${log}] ${log2}` : `[${__privateGet(this, _prefix)}] ${log}`));
  }
  setLogPrefix(text) {
    __privateSet(this, _prefix, text);
  }
}
_adapter = new WeakMap();
_prefix = new WeakMap();
class Library extends BaseClass {
  stateDataBase = {};
  language = "en";
  forbiddenDirs = [];
  translation = {};
  defaults = {
    updateStateOnChangeOnly: true
  };
  /** states that are written less often than they change; the memory always has the latest value */
  throttle = new import_write_throttle.WriteThrottle();
  writeRule = () => void 0;
  constructor(adapter, _options = null) {
    super(adapter, "library");
    this.stateDataBase = {};
  }
  async init() {
    const obj = await this.adapter.getForeignObjectAsync("system.config");
    if (obj) {
      await this.setLanguage(obj.common.language, true);
    } else {
      await this.setLanguage("en", true);
    }
  }
  /**
   * Write/create from a Json with defined keys, the associated states and channels
   *
   * @param prefix iobroker datapoint prefix where to write
   * @param objNode Entry point into the definition json.
   * @param def the definition json
   * @param data The Json to read
   * @param expandTree expand arrays up to 99
   * @returns  void
   */
  async writeFromJson(prefix, objNode, def, data, expandTree = false) {
    if (!def || typeof def !== "object") {
      return;
    }
    if (data === void 0 || ["string", "number", "boolean", "object"].indexOf(typeof data) == -1) {
      return;
    }
    const objectDefinition = objNode ? await this.getObjectDefFromJson(`${objNode}`, def, data) : null;
    if (objectDefinition) {
      objectDefinition.native = {
        ...objectDefinition.native || {},
        objectDefinitionReference: objNode
      };
    }
    if (typeof data === "object" && data !== null) {
      if (Array.isArray(data)) {
        if (!objectDefinition) {
          return;
        }
        if (objectDefinition.type !== "state" || expandTree) {
          let a = 0;
          for (const item of data) {
            const defChannel = this.getChannelObject(objectDefinition);
            const dp = `${prefix}${`00${a++}`.slice(-2)}`;
            await this.writedp(dp, null, defChannel);
            await this.writeFromJson(dp, `${objNode}`, def, item, expandTree);
          }
        } else {
          this.writeFromJson(prefix, objNode, def, JSON.stringify(data) || "[]", expandTree).catch(() => {
          });
        }
      } else {
        if (objectDefinition) {
          const defChannel = this.getChannelObject(objectDefinition);
          await this.writedp(prefix, null, defChannel);
        }
        if (data === null) {
          return;
        }
        for (const k in data) {
          await this.writeFromJson(`${prefix}.${k}`, `${objNode}.${k}`, def, data[k], expandTree);
        }
      }
    } else {
      if (!objectDefinition) {
        return;
      }
      await this.writedp(prefix, data, objectDefinition);
    }
  }
  /**
   * Get the ioBroker.Object out of stateDefinition
   *
   * @param key is the deep linking key to the definition
   * @param def the definition tree to look up the object in
   * @param data  is the definition dataset
   * @returns ioBroker.ChannelObject | ioBroker.DeviceObject | ioBroker.StateObject
   */
  // eslint-disable-next-line
  async getObjectDefFromJson(key, def, data) {
    let result = this.deepJsonValue(key, def);
    if (result === null || result === void 0 || !result.type) {
      const k = key.split(".");
      if (k && k[k.length - 1].startsWith("_")) {
        result = import_definition.genericStateObjects.customString;
        result = this.cloneObject(result);
      } else {
        this.log.debug(`No definition for ${key}!`);
        result = import_definition.genericStateObjects.default;
        result = this.cloneObject(result);
        switch (typeof data) {
          case "number":
          case "bigint":
            {
              result.common.type = "number";
              result.common.role = "value";
            }
            break;
          case "boolean":
            {
              result.common.type = "boolean";
              result.common.role = "indicator";
            }
            break;
          case "string":
          case "symbol":
          case "undefined":
          case "object":
          case "function":
            {
              result.common.type = "string";
              result.common.role = "text";
            }
            break;
        }
      }
    } else {
      result = this.cloneObject(result);
    }
    return result;
  }
  deepJsonValue(key, data) {
    if (!key || !data || typeof data !== "object" || typeof key !== "string") {
      throw new Error(`Error(222) data or key are missing/wrong type!`);
    }
    const k = key.split(`.`);
    let c = 0, s = data;
    while (c < k.length) {
      s = s[k[c++]];
      if (s === void 0) {
        return null;
      }
    }
    return s;
  }
  /**
   * Get a channel/device definition from property _channel out of a getObjectDefFromJson() result or a default definition.
   *
   * @param definition the data coming from getObjectDefFromJson()
   * @returns ioBroker.ChannelObject | ioBroker.DeviceObject or a default channel obj
   */
  getChannelObject(definition = null) {
    const def = definition && definition._channel || null;
    const result = {
      _id: def ? def._id : "",
      type: def && def.type != "device" ? "channel" : "device",
      common: {
        name: def && def.common && def.common.name || "no definition"
      },
      native: def && def.native || {}
    };
    return result;
  }
  /**
   * Write/Create the specified data point with value, will only be written if val != oldval and obj.type == state or the data point value in the DB is not undefined. Channel and Devices have an undefined value.
   *
   * @param dp Data point to be written. Library.clean() is called with it.
   * @param val Value for this data point. Channel vals (old and new) are undefined so they never will be written.
   * @param obj The object definition for this data point (ioBroker.ChannelObject | ioBroker.DeviceObject | ioBroker.StateObject)
   * @param ack set ack to false if needed - NEVER after u subscript to states)
   * @param options see WriteThrottle.offer(), only for states with a write rule
   * @param options.force write it in any case
   * @param options.reset the state is reset because nothing is known any more
   * @returns void
   */
  async writedp(dp, val, obj = null, ack = true, options = {}) {
    var _a, _b;
    dp = this.cleandp(dp);
    let node = this.readdb(dp);
    const del = !this.isDirAllowed(dp) || ((_a = this.writeRule(dp)) == null ? void 0 : _a.never) === true;
    if (node === void 0) {
      if (!obj || !obj.common || !obj.type) {
        this.log.warn(`writedp try to create a state without object informations, skipping ${dp}!`);
        return;
      }
      obj._id = `${this.adapter.name}.${this.adapter.instance}.${dp}`;
      if (typeof obj.common.name == "string") {
        obj.common.name = await this.getTranslationObj(obj.common.name);
      }
      if (typeof obj.common.desc == "string") {
        obj.common.desc = await this.getTranslationObj(obj.common.desc);
      }
      if (!del) {
        await this.adapter.extendObject(dp, obj);
      }
      const stateType = obj && obj.common && obj.common.type;
      node = this.setdb(dp, obj.type, void 0, stateType, true, Date.now(), obj);
    } else if (node.init && obj && obj.common) {
      if (typeof obj.common.name == "string") {
        obj.common.name = await this.getTranslationObj(obj.common.name);
      }
      if (typeof obj.common.desc == "string") {
        obj.common.desc = await this.getTranslationObj(obj.common.desc);
      }
      if (!del) {
        const { name: _name, ...common } = obj.common;
        const change = (0, import_state_names.isRenamed)(dp) ? { ...obj, common } : obj;
        await this.adapter.extendObject(dp, change);
      }
    }
    if (obj && obj.type !== "state") {
      return;
    }
    if (node) {
      this.setdb(dp, node.type, val, node.stateTyp, true);
    }
    if (!node) {
      return;
    }
    const rule = del || val === void 0 ? void 0 : this.writeRule(dp);
    if (rule || this.defaults.updateStateOnChangeOnly || node.val != val || !node.ack) {
      if (rule && !this.throttle.has(dp) && node.val === val && node.ack && !options.force) {
        this.throttle.seed(
          dp,
          this.convertToType(val, (_b = node.stateTyp) != null ? _b : typeof val),
          rule
        );
        return;
      }
      const typ = obj && obj.common && obj.common.type || node.stateTyp;
      if (typ && typ != typeof val && val !== void 0) {
        val = this.convertToType(val, typ);
      }
      if (rule) {
        const force = options.force || !node.ack;
        if (!this.throttle.offer(dp, val, Date.now(), rule, { ...options, force })) {
          return;
        }
      }
      if (!del) {
        await this.adapter.setState(dp, {
          val,
          ts: Date.now(),
          ack
        });
      }
    }
  }
  /**
   * Remove the states that are not written any more, see WriteRule.never. Their values stay in memory.
   *
   * @returns number of removed states
   */
  async removeUnwritten() {
    var _a;
    let removed = 0;
    for (const [id, node] of Object.entries(this.stateDataBase)) {
      if ((node == null ? void 0 : node.type) === "state" && ((_a = this.writeRule(id)) == null ? void 0 : _a.never)) {
        try {
          await this.adapter.delObjectAsync(id);
          removed++;
        } catch {
        }
        this.throttle.delete(id);
      }
    }
    return removed;
  }
  /** Write the throttled values that were held back long enough. */
  async writeDue() {
    const now = Date.now();
    await Promise.all(
      this.throttle.due(now).map(([id, val]) => this.adapter.setState(id, { val, ts: now, ack: true }))
    );
  }
  setForbiddenDirs(dirs) {
    this.forbiddenDirs = this.forbiddenDirs.concat(dirs);
  }
  isDirAllowed(dp) {
    if (dp && dp.split(".").length <= 2) {
      return true;
    }
    for (const pattern of this.forbiddenDirs) {
      if (dp.search(new RegExp(pattern, "g")) != -1) {
        return false;
      }
    }
    return true;
  }
  /**
   * Retrieves the states from the state database that match the given string pattern.
   *
   * @param str - The string pattern to search for within the state database keys.
   * @returns An object containing the matching states, where the keys are the state database keys
   *          and the values are the corresponding `LibraryStateVal` objects.
   */
  getStates(str) {
    const result = {};
    for (const dp in this.stateDataBase) {
      if (dp.search(new RegExp(str, "g")) != -1) {
        result[dp] = this.stateDataBase[dp];
      }
    }
    return result;
  }
  /**
   * Delete exactly one object tree (the object itself and everything below it).
   *
   * @param prefix datapoint id without namespace, e.g. settings.irk_123
   */
  async deleteTree(prefix) {
    prefix = this.cleandp(prefix);
    if (!prefix) {
      return;
    }
    for (const dp in this.stateDataBase) {
      if (dp === prefix || dp.startsWith(`${prefix}.`)) {
        delete this.stateDataBase[dp];
      }
    }
    this.throttle.forget(prefix);
    await this.adapter.delObjectAsync(prefix, { recursive: true });
    this.log.debug(`Delete tree: ${prefix}`);
  }
  async cleanUpTree(hold, filter, deep) {
    let del = [];
    for (const dp in this.stateDataBase) {
      if (filter && filter.filter((a) => dp.startsWith(a) || a.startsWith(dp)).length == 0) {
        continue;
      }
      if (hold.filter((a) => dp.startsWith(a) || a.startsWith(dp)).length > 0) {
        continue;
      }
      delete this.stateDataBase[dp];
      this.throttle.delete(dp);
      del.push(dp.split(".").slice(0, deep).join("."));
    }
    del = del.filter((item, pos, arr) => {
      return arr.indexOf(item) == pos;
    });
    for (const path of del) {
      await this.adapter.delObjectAsync(path, { recursive: true });
      this.log.debug(`Clean up tree delete: ${path}`);
    }
  }
  /**
   * Remove forbidden chars from datapoint string.
   *
   * @param string Datapoint string to clean
   * @param lowerCase lowerCase() first param.
   * @param removePoints remove . from dp
   * @returns void
   */
  cleandp(string, lowerCase = false, removePoints = false) {
    if (!string && typeof string != "string") {
      return string;
    }
    string = string.replace(this.adapter.FORBIDDEN_CHARS, "_");
    if (removePoints) {
      string = string.replace(/[^0-9A-Za-z_-]/gu, "_");
    } else {
      string = string.replace(/[^0-9A-Za-z._-]/gu, "_");
    }
    return lowerCase ? string.toLowerCase() : string;
  }
  /* Convert a value to the given type
   * @param {string|boolean|number} value 	then value to convert
   * @param {string}   type  					the target type
   * @returns
   */
  convertToType(value, type) {
    if (value === null) {
      return null;
    }
    if (type === void 0) {
      throw new Error("convertToType type undefined not allowed!");
    }
    if (value === void 0) {
      value = "";
    }
    const old_type = typeof value;
    let newValue = typeof value == "object" ? JSON.stringify(value) : value;
    if (type !== old_type) {
      switch (type) {
        case "string":
          newValue = value.toString() || "";
          break;
        case "number":
          newValue = value ? parseFloat(value) : 0;
          break;
        case "boolean":
          newValue = !!value;
          break;
        case "array":
        case "json":
          break;
      }
    }
    return newValue;
  }
  readdb(dp) {
    return this.stateDataBase[this.cleandp(dp)];
  }
  setdb(dp, type, val = void 0, stateType = void 0, ack = true, ts = Date.now(), obj = void 0, init = false) {
    if (typeof type == "object") {
      this.stateDataBase[dp] = type;
    } else {
      this.stateDataBase[dp] = {
        type,
        stateTyp: stateType !== void 0 ? stateType : this.stateDataBase[dp] !== void 0 && this.stateDataBase[dp].stateTyp !== void 0 ? this.stateDataBase[dp].stateTyp : void 0,
        val,
        ack,
        ts: ts ? ts : Date.now(),
        obj: obj !== void 0 ? obj : this.stateDataBase[dp] !== void 0 && this.stateDataBase[dp].obj !== void 0 ? this.stateDataBase[dp].obj : void 0,
        init
      };
    }
    return this.stateDataBase[dp];
  }
  async memberDeleteAsync(data) {
    for (const d of data) {
      await d.delete();
    }
  }
  cloneObject(obj) {
    if (typeof obj !== "object") {
      this.log.error(`Error clone object target is type: ${typeof obj}`);
      return obj;
    }
    return JSON.parse(JSON.stringify(obj));
  }
  cloneGenericObject(obj) {
    if (typeof obj !== "object") {
      this.log.error(`Error clone object target is type: ${typeof obj}`);
      return obj;
    }
    return JSON.parse(JSON.stringify(obj));
  }
  fileExistAsync(file) {
    if (import_node_fs.default.existsSync(`./admin/${file}`)) {
      return true;
    }
    return false;
  }
  /**
   * Initialise the database with the states to prevent unnecessary creation and writing. Called again it takes over the
   * new values, but does not read the objects a second time: with some thousand states that is what costs memory.
   *
   * @param states States that are to be read into the database during initialisation.
   * @returns void
   */
  async initStates(states) {
    var _a;
    if (!states) {
      return;
    }
    const loaded = this.stateDataBase;
    this.stateDataBase = {};
    this.throttle.clear();
    const removedChannels = [];
    for (const state in states) {
      const dp = state.replace(`${this.adapter.name}.${this.adapter.instance}.`, "");
      const del = !this.isDirAllowed(dp);
      if (!del) {
        let obj = ((_a = loaded[dp]) == null ? void 0 : _a.init) ? loaded[dp].obj : void 0;
        if (!obj) {
          obj = await this.adapter.getObjectAsync(dp);
          await this.renew(dp, obj);
        }
        this.setdb(
          dp,
          "state",
          states[state] && states[state].val ? states[state].val : void 0,
          obj && obj.common && obj.common.type ? obj.common.type : void 0,
          states[state] && states[state].ack,
          states[state] && states[state].ts ? states[state].ts : Date.now(),
          obj == null ? void 0 : obj,
          true
        );
      } else {
        if (!removedChannels.every((a) => !dp.startsWith(a))) {
          continue;
        }
        const channel = dp.split(".").slice(0, 4).join(".");
        removedChannels.push(channel);
        await this.adapter.delObjectAsync(channel, { recursive: true });
        this.log.debug(`Delete channel with dp:${channel}`);
      }
    }
  }
  /**
   * Give a state from an earlier version its new name, unless the user named it.
   *
   * @param dp id of the state
   * @param obj its object, is changed
   */
  async renew(dp, obj) {
    const definition = import_definition.genericStateObjects[dp.slice(dp.lastIndexOf(".") + 1)];
    if (!(obj == null ? void 0 : obj.common) || !definition || !(0, import_state_names.isRenamed)(dp)) {
      return;
    }
    const current = definition.common.name;
    const name = (0, import_state_names.newName)(
      dp,
      obj.common.name,
      typeof current === "string" ? await this.getTranslationObj(current) : current
    );
    if (name) {
      obj.common.name = name;
      await this.adapter.extendObject(dp, { common: { name } });
    }
  }
  /**
   * Resets states that have not been updated in the database in offset time.
   *
   * @param prefix String with which states begin that are reset.
   * @param offset Time in ms since last update.
   * @param del If true, stale states are deleted instead of reset to a default value.
   * @param bonus Optional extra time in ms a state may be old, per state id and last update.
   * @returns void
   */
  async garbageColleting(prefix, offset = 2e3, del = false, bonus) {
    if (!prefix) {
      return;
    }
    if (this.stateDataBase) {
      for (const id in this.stateDataBase) {
        if (id.startsWith(prefix)) {
          const state = this.stateDataBase[id];
          if (!state || state.val == void 0 || state.obj && state.obj.native && state.obj.native.noReset) {
            continue;
          }
          if (state.ts + (bonus ? bonus(id, state.ts) : 0) < Date.now() - offset) {
            if (del) {
              await this.cleanUpTree([], [id], -1);
              continue;
            }
            let value;
            if (state.obj && state.obj.common && state.obj.common.def !== void 0) {
              value = state.obj.common.def;
            } else {
              let newVal;
              switch (state.stateTyp) {
                case "string":
                  if (typeof state.val == "string") {
                    if (state.val.startsWith("{") && state.val.endsWith("}")) {
                      newVal = "{}";
                    } else if (state.val.startsWith("[") && state.val.endsWith("]")) {
                      newVal = "[]";
                    } else {
                      newVal = "";
                    }
                  } else {
                    newVal = "";
                  }
                  break;
                case "bigint":
                case "number":
                  newVal = -1;
                  break;
                case "boolean":
                  newVal = false;
                  break;
                case "symbol":
                case "object":
                case "function":
                  newVal = null;
                  break;
                case "undefined":
                  newVal = void 0;
                  break;
              }
              value = newVal;
            }
            await this.writedp(id, value, null, true, { reset: true });
          }
        }
      }
    }
  }
  getLocalLanguage() {
    if (this.language) {
      return this.language;
    }
    return "en-En";
  }
  getTranslation(key) {
    if (this.translation[key] !== void 0) {
      return this.translation[key];
    }
    return key;
  }
  existTranslation(key) {
    return this.translation[key] !== void 0;
  }
  async getTranslationObj(key) {
    const language = [
      "en",
      "de",
      "ru",
      "pt",
      "nl",
      "fr",
      "it",
      "es",
      "pl",
      "uk",
      "zh-cn"
    ];
    const result = {};
    for (const l of language) {
      try {
        const i = await Promise.resolve().then(() => __toESM(require(`../../admin/i18n/${l}.json`)));
        if (i[key] !== void 0) {
          result[l] = i[key];
        }
      } catch {
        return key;
      }
    }
    if (result.en == void 0) {
      return key;
    }
    return result;
  }
  async setLanguage(language, force = false) {
    if (!language) {
      language = "en";
    }
    if (force || this.language != language) {
      try {
        this.translation = await Promise.resolve().then(() => __toESM(require(`../../admin/i18n/${language}.json`)));
        this.language = language;
        return true;
      } catch {
        this.log.error(`Language ${language} not exist!`);
      }
    }
    return false;
  }
  sortText(text) {
    text.sort((a, b) => {
      const nameA = a.toUpperCase();
      const nameB = b.toUpperCase();
      if (nameA < nameB) {
        return -1;
      }
      if (nameA > nameB) {
        return 1;
      }
      return 0;
    });
    return text;
  }
  /**
   *
   * @param text string to replace a Date
   * @param noti appendix to translation key
   * @param day true = Mo, 12.05 - false = 12.05
   * @returns Monday first March
   */
  convertSpeakDate(text, noti = "", day = false) {
    if (!text || typeof text !== `string`) {
      return ``;
    }
    const b = text.split(`.`);
    if (day) {
      b[0] = b[0].split(" ")[2];
    }
    return ` ${`${(/* @__PURE__ */ new Date(`${b[1]}/${b[0]}/${(/* @__PURE__ */ new Date()).getFullYear()}`)).toLocaleString(this.language, {
      weekday: day ? "long" : void 0,
      day: "numeric",
      month: `long`
    })} `.replace(/([0-9]+\.)/gu, (x) => {
      const result = this.getTranslation(x + noti);
      if (result != x + noti) {
        return result;
      }
      return this.getTranslation(x);
    })}`;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BaseClass,
  Library
});
//# sourceMappingURL=library.js.map
