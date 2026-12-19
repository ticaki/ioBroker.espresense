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
var json_file_exports = {};
__export(json_file_exports, {
  JsonFile: () => JsonFile
});
module.exports = __toCommonJS(json_file_exports);
var import_library = require("./library");
class JsonFile extends import_library.BaseClass {
  /**
   * @param adapter the adapter
   * @param path path without extension
   */
  constructor(adapter, path) {
    super(adapter, path);
    this.path = path;
  }
  next;
  last;
  busy = false;
  /**
   * Read the file, or its backup if it is unusable.
   *
   * @param parse turns the parsed JSON into data, undefined if it is unusable
   * @returns the data, undefined if there is none; throws if the storage cannot be read
   */
  async load(parse) {
    var _a, _b, _c;
    const { namespace } = this.adapter;
    let broken;
    let data;
    for (const file of [`${this.path}.json`, `${this.path}.bak.json`]) {
      if (!await this.adapter.fileExistsAsync(namespace, file)) {
        continue;
      }
      const text = (_c = (_b = (_a = await this.adapter.readFileAsync(namespace, file)) == null ? void 0 : _a.file) == null ? void 0 : _b.toString()) != null ? _c : "";
      try {
        data = parse(JSON.parse(text));
      } catch {
        data = void 0;
      }
      if (data !== void 0) {
        this.last = text;
        break;
      }
      broken != null ? broken : broken = text;
      this.log.warn(`${file} cannot be read`);
    }
    if (broken !== void 0) {
      await this.adapter.writeFileAsync(namespace, `${this.path}.broken.json`, broken);
    }
    return data;
  }
  /**
   * Store the data, one write after the other.
   *
   * @param data the data
   */
  save(data) {
    this.next = JSON.stringify(data);
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.write().catch((e) => this.log.error(`Storing ${this.path}.json failed: ${e}`)).finally(() => {
      this.busy = false;
    });
  }
  async write() {
    const { namespace } = this.adapter;
    while (this.next !== void 0) {
      const text = this.next;
      this.next = void 0;
      if (this.last !== void 0) {
        await this.adapter.writeFileAsync(namespace, `${this.path}.bak.json`, this.last);
      }
      await this.adapter.writeFileAsync(namespace, `${this.path}.json`, text);
      this.last = text;
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  JsonFile
});
//# sourceMappingURL=json-file.js.map
