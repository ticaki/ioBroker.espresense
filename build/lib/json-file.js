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
  JsonFile: () => JsonFile,
  WalkFiles: () => WalkFiles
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
class WalkFiles extends import_library.BaseClass {
  /**
   * @param adapter the adapter
   * @param path folder
   */
  constructor(adapter, path) {
    super(adapter, path);
    this.path = path;
  }
  /** one change after the other: a file must not come back after it was deleted */
  queue = Promise.resolve();
  /**
   * Read all files, unusable ones are skipped.
   *
   * @param parse turns the parsed JSON into data, undefined if it is unusable
   * @returns the data of all usable files
   */
  async load(parse) {
    var _a, _b;
    const { namespace } = this.adapter;
    let files = [];
    try {
      files = (await this.adapter.readDirAsync(namespace, this.path)).filter((e) => !e.isDir && e.file.endsWith(".json")).map((e) => e.file);
    } catch (e) {
      if (!String((e == null ? void 0 : e.message) || e).includes("Not exists")) {
        this.log.warn(`${this.path} cannot be read: ${(e == null ? void 0 : e.message) || e}`);
      }
    }
    const result = [];
    for (const file of files) {
      try {
        const content = await this.adapter.readFileAsync(namespace, `${this.path}/${file}`);
        const data = parse(JSON.parse((_b = (_a = content == null ? void 0 : content.file) == null ? void 0 : _a.toString()) != null ? _b : ""));
        if (data && `${data.id}.json` === file) {
          result.push(data);
          continue;
        }
        this.log.warn(`${this.path}/${file} cannot be used`);
      } catch (e) {
        this.log.warn(`${this.path}/${file} cannot be read: ${(e == null ? void 0 : e.message) || e}`);
      }
    }
    return result;
  }
  /**
   * Store an entry.
   *
   * @param data the entry, taken as it is now
   */
  save(data) {
    const file = `${this.path}/${data.id}.json`;
    const content = JSON.stringify(data);
    this.enqueue(`Storing ${file}`, () => this.adapter.writeFileAsync(this.adapter.namespace, file, content));
  }
  /**
   * Delete an entry.
   *
   * @param id its id
   */
  remove(id) {
    const file = `${this.path}/${id}.json`;
    this.enqueue(`Deleting ${file}`, () => this.adapter.delFileAsync(this.adapter.namespace, file));
  }
  enqueue(what, change) {
    this.queue = this.queue.then(change).catch((e) => this.log.error(`${what} failed: ${e}`));
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  JsonFile,
  WalkFiles
});
//# sourceMappingURL=json-file.js.map
