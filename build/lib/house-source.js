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
var house_source_exports = {};
__export(house_source_exports, {
  HouseSource: () => HouseSource,
  parseHouseData: () => parseHouseData
});
module.exports = __toCommonJS(house_source_exports);
var import_house_plan = require("./house-plan");
const LEVELS = ["empty", "normal", "full"];
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isPoint = (v) => Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(n));
function parseHouseData(raw) {
  const data = { version: 1 };
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.source)) {
    return data;
  }
  const { instance, project, plan, floor } = raw.source;
  if (![instance, project, plan, floor].every((v) => typeof v === "string" && v)) {
    return data;
  }
  data.source = { instance, project, plan, floor };
  data.placement = parsePlacement(raw.placement);
  Object.assign(data, parseOptions(raw));
  const house = raw.house;
  if (isRecord(house) && [house.rooms, house.walls, house.openings, house.obstacles].every((l) => Array.isArray(l)) && house.rooms.every((r) => isRecord(r) && Array.isArray(r.points) && r.points.every(isPoint)) && [...house.walls, ...house.openings].every((w) => isRecord(w) && isPoint(w.a) && isPoint(w.b)) && house.obstacles.every((o) => isRecord(o) && Array.isArray(o.points) && o.points.every(isPoint))) {
    if (!isPoint(house.corner)) {
      delete house.corner;
    }
    if (!Number.isFinite(house.elevation)) {
      delete house.elevation;
    }
    data.house = house;
  }
  return data;
}
function parseOptions(raw) {
  const levels = isRecord(raw.levels) ? Object.entries(raw.levels).filter(([, level]) => LEVELS.includes(level)) : [];
  return {
    ...raw.onlyPoints === true ? { onlyPoints: true } : {},
    ...raw.walls === true ? { walls: true } : {},
    ...raw.withoutPoints === true ? { withoutPoints: true } : {},
    ...levels.length ? { levels: Object.fromEntries(levels.slice(0, 500)) } : {}
  };
}
function parsePlacement(v) {
  if (!isRecord(v) || ![v.x, v.y, v.turns].every((n) => typeof n === "number" && Number.isFinite(n))) {
    return void 0;
  }
  const round = (n) => Math.round(Math.min(Math.max(n, -1e3), 1e3) * 1e3) / 1e3;
  return { x: round(v.x), y: round(v.y), turns: (v.turns % 4 + 4) % 4 | 0 };
}
class HouseSource {
  constructor(host) {
    this.host = host;
  }
  data = { version: 1 };
  placedHouse;
  problem;
  revision = 1;
  ready = false;
  /**
   * Take over the stored data and read the current plan.
   *
   * @param data stored data
   */
  async load(data) {
    this.data = data;
    this.ready = true;
    this.place();
    if (data.source) {
      this.host.watch(data.source);
      await this.refresh();
    }
  }
  /** The plan in the coordinates of the nodes; undefined as long as there is none or it is not fixed. */
  get house() {
    return this.placedHouse;
  }
  /**
   * Position in the coordinates of home3d.
   *
   * @param p position in the coordinates of the nodes
   * @param height height above the floor (m)
   * @returns metres, y is the height; undefined as long as no plan is fixed
   */
  toHome3d(p, height = 0) {
    var _a;
    const { house, placement } = this.data;
    const origin = house && placement && (0, import_house_plan.originOf)(house, placement);
    if (!origin) {
      return void 0;
    }
    const [x, z] = (0, import_house_plan.toHome3d)(p, origin, placement.turns);
    return { x, y: Math.round((((_a = house.elevation) != null ? _a : 0) + height) * 100) / 100, z, reference: this.reference };
  }
  /** Coordinate system of toHome3d: instance, project and plan. All floors of a plan share it. */
  get reference() {
    const { source } = this.data;
    return source ? `${source.instance}/${source.project}/${source.plan}` : "";
  }
  get options() {
    const { onlyPoints, walls, withoutPoints, levels } = this.data;
    return { onlyPoints, walls, withoutPoints, levels };
  }
  place() {
    const { house, placement } = this.data;
    this.placedHouse = house && placement ? (0, import_house_plan.placeHouse)(house, placement) : void 0;
    this.revision++;
  }
  /** Read the plan again. An unusable one leaves the last valid plan in use. */
  async refresh() {
    var _a;
    const { source } = this.data;
    if (!source) {
      return;
    }
    let house;
    try {
      const text = await this.host.read(source.instance, source.project);
      if (text === void 0) {
        this.report("missing", `${source.instance}/${source.project} no longer exists`);
        return;
      }
      house = (0, import_house_plan.readHouse)(JSON.parse(text), source.plan, source.floor);
    } catch (e) {
      this.report("unreadable", (_a = e == null ? void 0 : e.message) != null ? _a : String(e));
      return;
    }
    if (this.data.source !== source) {
      return;
    }
    this.problem = void 0;
    if (JSON.stringify(house) === JSON.stringify(this.data.house)) {
      return;
    }
    this.host.log.info(
      `Floor plan ${source.plan}/${source.floor} read from ${source.instance}: ${house.rooms.length} rooms, ${house.walls.length} walls`
    );
    this.keepOrigin(this.data.house, house);
    this.data.house = house;
    this.host.save(this.data);
    this.place();
    this.host.changed();
  }
  /**
   * Something was added at the left or lower side: the rest of the plan has to stay where it is.
   *
   * @param before plan used until now
   * @param after changed plan
   */
  keepOrigin(before, after) {
    const { placement } = this.data;
    const from = before && placement && (0, import_house_plan.originOf)(before, placement);
    const to = placement && (0, import_house_plan.originOf)(after, placement);
    if (from && to) {
      const round = (v) => Math.round(v * 1e3) / 1e3;
      this.data.placement = {
        ...placement,
        x: round(placement.x + from[0] - to[0]),
        y: round(placement.y + from[1] - to[1])
      };
    }
  }
  report(problem, text) {
    if (this.problem !== problem) {
      this.problem = problem;
      this.revision++;
      this.host.log.warn(
        `The floor plan of home3d cannot be used: ${text}. ${this.data.house ? "The last valid plan stays in use" : "There is no plan"}`
      );
    }
  }
  async choices() {
    const result = [];
    for (const { instance, project } of await this.host.projects()) {
      try {
        const text = await this.host.read(instance, project);
        const found = text === void 0 ? [] : (0, import_house_plan.houseChoices)(JSON.parse(text));
        for (const { plan, floor, name } of found) {
          result.push({
            instance,
            project,
            plan,
            floor,
            name: project === "default" ? name : `${project}: ${name}`
          });
        }
      } catch (e) {
        this.host.log.warn(`The floor plans of ${instance}/${project} cannot be read: ${e.message}`);
      }
    }
    return result;
  }
  /**
   * Command of the admin.
   *
   * @param command name of the command
   * @param message its data
   * @returns the current state or an error
   */
  async command(command, message) {
    const msg = isRecord(message) ? message : {};
    if (!this.ready) {
      return { error: "learnError_notReady" };
    }
    if (command === "houseChoices") {
      return { choices: await this.choices() };
    }
    if (command === "houseSelect") {
      const choice = (await this.choices()).find(
        (c) => c.instance === msg.instance && c.project === msg.project && c.plan === msg.plan && c.floor === msg.floor
      );
      if (!choice) {
        return { error: "houseError_missing" };
      }
      const { instance, project, plan, floor } = choice;
      this.data = { version: 1, source: { instance, project, plan, floor } };
      this.problem = void 0;
      this.host.watch(this.data.source);
      this.host.save(this.data);
      this.place();
      await this.refresh();
      if (!this.data.house) {
        return { error: "houseError_unreadable" };
      }
    } else if (command === "housePlace") {
      const placement = parsePlacement(msg);
      if (!placement || !this.data.house) {
        return { error: "learnError_invalid" };
      }
      this.data.placement = placement;
      this.host.save(this.data);
      this.place();
      this.host.changed();
    } else if (command === "houseOptions") {
      const { version, source, placement, house } = this.data;
      this.data = { version, source, placement, house, ...parseOptions({ ...this.options, ...msg }) };
      this.host.save(this.data);
      this.revision++;
      this.host.changed();
    } else if (command === "houseRemove") {
      this.data = { version: 1 };
      this.problem = void 0;
      this.host.watch(void 0);
      this.host.save(this.data);
      this.place();
      this.host.changed();
    }
    return this.status(msg);
  }
  status(msg) {
    return {
      rev: this.revision,
      problem: this.problem,
      placement: this.data.placement,
      ...parseOptions(this.data),
      // only if something changed
      ...msg.rev === this.revision ? {} : { house: this.data.house }
    };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  HouseSource,
  parseHouseData
});
//# sourceMappingURL=house-source.js.map
