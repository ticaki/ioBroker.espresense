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
var widget_map_exports = {};
__export(widget_map_exports, {
  WidgetMap: () => WidgetMap,
  parseSketch: () => parseSketch,
  widgetPlan: () => widgetPlan
});
module.exports = __toCommonJS(widget_map_exports);
var import_device_looks = require("./device-looks");
var import_house_plan = require("./house-plan");
const cm = (v) => Math.round(v * 100) / 100;
const point = ([x, y]) => [cm(x), cm(y)];
function parseSketch(raw) {
  const v = raw != null ? raw : {};
  const { file, x, y, width, rotation, opacity, aspect } = v;
  const numbers = [x, y, width, rotation, opacity, aspect];
  if (typeof file !== "string" || !/^floorplan\/[\w.-]+$/.test(file) || !numbers.every((n) => typeof n === "number" && Number.isFinite(n)) || !(width > 0) || !(aspect > 0)) {
    return void 0;
  }
  return { file, x, y, width, rotation, opacity, aspect };
}
function widgetPlan(house, sketch) {
  var _a, _b, _c;
  const plan = { floors: [], rooms: [], walls: [], openings: [], furniture: [] };
  if (sketch) {
    plan.sketch = sketch;
  }
  if (!house) {
    return plan;
  }
  const several = ((_b = (_a = house.floors) == null ? void 0 : _a.length) != null ? _b : 0) > 1;
  if (several) {
    plan.floors = house.floors.map(({ id, name }) => ({ id, name }));
    plan.base = house.base;
  }
  const floorOf = (o) => several && o.floor ? { floor: o.floor } : {};
  const same = (a, b) => !several || a.floor === b.floor;
  for (const r of house.rooms) {
    plan.rooms.push({
      name: r.name,
      points: r.points.map(point),
      label: point((0, import_house_plan.roomCentre)(r.points)),
      area: cm(r.area),
      ...floorOf(r)
    });
  }
  for (const w of house.walls) {
    const outlines = house.rooms.filter((r) => same(r, w)).map((r) => r.points);
    const [a, b] = (0, import_house_plan.middleOfWall)(w, outlines);
    plan.walls.push({ a: point(a), b: point(b), thickness: w.thickness, exterior: w.exterior, ...floorOf(w) });
  }
  for (const o of house.openings) {
    const outlines = house.rooms.filter((r) => same(r, o)).map((r) => r.points);
    const [a, b] = (0, import_house_plan.middleOfOpening)(
      o,
      house.walls.filter((w) => same(w, o)),
      outlines
    );
    plan.openings.push({ a: point(a), b: point(b), kind: o.kind, ...floorOf(o) });
  }
  for (const f of (_c = house.furniture) != null ? _c : []) {
    plan.furniture.push({ points: f.points.map(point), ...floorOf(f) });
  }
  return plan;
}
class WidgetMap {
  /** @param run differs between two runs of the adapter, so that a widget never keeps a plan of the last run */
  constructor(run) {
    this.run = run;
  }
  house;
  sketch = "";
  plan = widgetPlan(void 0);
  looks = "";
  count = 0;
  /**
   * Answer for a widget.
   *
   * @param asked revision the widget has
   * @param house plan in the coordinates of the nodes; a changed plan is another object
   * @param sketch background picture
   * @param looks icon and colour of the devices that are shown
   * @param names their names
   * @param devices where they are
   * @returns the places, plan and looks only if the widget does not have them
   */
  answer(asked, house, sketch, looks, names, devices) {
    const sketchText = JSON.stringify(sketch != null ? sketch : null);
    if (house !== this.house || sketchText !== this.sketch) {
      this.house = house;
      this.sketch = sketchText;
      this.plan = widgetPlan(house, sketch);
      this.count++;
    }
    const shown = looks.map((l) => ({ id: l.device, name: names(l.device), color: l.color, icon: l.icon }));
    const looksText = JSON.stringify(shown);
    if (looksText !== this.looks) {
      this.looks = looksText;
      this.count++;
    }
    const rev = `${this.run}-${this.count}`;
    return {
      rev,
      ...asked === rev ? {} : { plan: this.plan, looks: shown.map((l) => ({ ...l, icon: (0, import_device_looks.iconSvg)(l.icon, l.color) })) },
      devices
    };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  WidgetMap,
  parseSketch,
  widgetPlan
});
//# sourceMappingURL=widget-map.js.map
