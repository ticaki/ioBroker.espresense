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
var device_looks_exports = {};
__export(device_looks_exports, {
  DEVICE_ICONS: () => DEVICE_ICONS,
  DeviceLooks: () => DeviceLooks,
  LOOK_COLORS: () => LOOK_COLORS,
  iconSvg: () => iconSvg,
  iconUri: () => iconUri,
  isQualityColor: () => isQualityColor,
  lookChange: () => lookChange,
  parseLooks: () => parseLooks,
  suggestIcon: () => suggestIcon
});
module.exports = __toCommonJS(device_looks_exports);
const DRAWINGS = {
  phone: '<rect x="8" y="4.5" width="8" height="15" rx="1.6"/><path d="M11.2 17h1.6"/>',
  tablet: '<rect x="6" y="5" width="12" height="14" rx="1.6"/><path d="M11 16.6h2"/>',
  watch: '<circle cx="12" cy="12" r="4.4"/><path d="M9.6 8.2l.6-3.7h3.6l.6 3.7M9.6 15.8l.6 3.7h3.6l.6-3.7M12 9.9V12l1.5 1"/>',
  key: '<circle cx="8.4" cy="12" r="3"/><path d="M11.4 12H19M15.8 12v2.6M18.6 12v2.2"/>',
  headphones: '<path d="M6.4 13.6v-1.8a5.6 5.6 0 0 1 11.2 0v1.8"/><rect x="5" y="13" width="3" height="5" rx="1.2"/><rect x="16" y="13" width="3" height="5" rx="1.2"/>',
  bag: '<path d="M6.4 9.4h11.2l.9 9H5.5z"/><path d="M9.2 11.4V8.2a2.8 2.8 0 0 1 5.6 0v3.2"/>',
  dog: '<path d="M8 7.2c2.5-.9 5.5-.9 8 0 .9 2.4 1.1 4.9.7 6.8-.6 2.8-2.5 4.6-4.7 4.6s-4.1-1.8-4.7-4.6c-.4-1.9-.2-4.4.7-6.8z"/><path d="M8 7.2c-2.2-.8-3.5.8-3.4 3.2.1 2 .9 3.2 2.5 3M16 7.2c2.2-.8 3.5.8 3.4 3.2-.1 2-.9 3.2-2.5 3M10 11v.1M14 11v.1M11.2 14.6h1.6"/>',
  cat: '<path d="M6.3 5.3l3.3 2.4c1.6-.4 3.2-.4 4.8 0l3.3-2.4.5 6.3c.1 4-2.6 6.9-6.2 6.9s-6.3-2.9-6.2-6.9z"/><path d="M9.7 11.8v.1M14.3 11.8v.1M11.3 14.5h1.4"/>',
  person: '<circle cx="12" cy="8.6" r="3.1"/><path d="M6 18.6c.4-3.3 2.9-5 6-5s5.6 1.7 6 5"/>',
  car: '<path d="M5 16.2v-3.3l1.7-1.2 1.4-3.3c.2-.5.7-.8 1.2-.8h5.4c.5 0 1 .3 1.2.8l1.4 3.3 1.7 1.2v3.3z"/><path d="M6.9 11.7h10.2M7.4 16.4v1.4M16.6 16.4v1.4M8 14h.8M15.2 14h.8"/>'
};
const DEVICE_ICONS = Object.keys(DRAWINGS);
const LOOK_COLORS = [
  "#1e88e5",
  "#8e24aa",
  "#00838f",
  "#6d4c41",
  "#f48fb1",
  "#546e7a",
  "#1a237e",
  "#4dd0e1",
  "#b39ddb",
  "#5c6bc0"
];
const QUALITY_COLORS = ["#2e7d32", "#43a047", "#ed9c00", "#fbc02d", "#d32f2f", "#e53935"];
const QUALITY_HUES = [12, 165];
const MIN_CHROMA = 0.07;
const MIN_COLOR_DISTANCE = 0.1;
function lab(color) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}
function isQualityColor(color) {
  const [l, a, b] = lab(color);
  const hue = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
  return Math.hypot(a, b) >= MIN_CHROMA && hue >= QUALITY_HUES[0] && hue <= QUALITY_HUES[1] || QUALITY_COLORS.some((q) => {
    const [ql, qa, qb] = lab(q);
    return Math.hypot(l - ql, a - qa, b - qb) < MIN_COLOR_DISTANCE;
  });
}
const isIcon = (v) => DEVICE_ICONS.includes(v);
const isColor = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const WORDS = [
  ["headphones", /air ?pod|headphone|headset|earphone|earbud|\bbuds|kopfhoe?rer/],
  ["watch", /watch|uhr\b|fitbit|garmin|amazfit|whoop/],
  ["tablet", /ipad|tablet|\btab\b|kindle/],
  ["key", /schlue?ssel|\bkey|\btile\b|air ?tag|smart ?tag|\bi ?tag\b|\bnut\b|chipolo/],
  ["bag", /tasche|\bbag\b|backpack|rucksack|koffer|suitcase|luggage|wallet|geldbeutel|portemonnaie/],
  ["phone", /phone|handy|telefon|pixel|galaxy|oneplus|redmi|xiaomi|huawei/],
  ["dog", /\bdog|\bhund/],
  ["cat", /\bcat\b|\bkatze|\bkater\b/],
  ["car", /\bcar\b|\bauto\b|\bkfz\b|tesla/],
  ["person", /\bperson|\bkind\b|\bchild\b/]
];
function suggestIcon(...texts) {
  for (const text of texts) {
    const words = (text != null ? text : "").replace(/([a-z])([A-Z])/g, "$1 $2").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ");
    const joined = words.replace(/ (?=(pod|phone|pad|tag)s?\b)/g, "");
    const found = WORDS.find(([, word]) => word.test(words) || word.test(joined));
    if (found) {
      return found[0];
    }
  }
  return "phone";
}
function iconSvg(icon, color) {
  const line = lab(color)[0] > 0.72 ? "#212121" : "#ffffff";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="${color}"/><g fill="none" stroke="${line}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" transform="translate(1.2 1.2) scale(.9)">${DRAWINGS[icon]}</g></svg>`;
}
const iconUri = (icon, color) => `data:image/svg+xml;base64,${btoa(iconSvg(icon, color))}`;
function lookChange(common, written, look, chosen) {
  const uri = iconUri(look.icon, look.color);
  const own = isIcon(written == null ? void 0 : written.icon) && isColor(written.color) ? iconUri(written.icon, written.color) : void 0;
  const icon = chosen || !common.icon || common.icon === own;
  const color = chosen || !common.color || common.color === (written == null ? void 0 : written.color);
  const change = {
    ...icon && common.icon !== uri ? { icon: uri } : {},
    ...color && common.color !== look.color ? { color: look.color } : {}
  };
  return Object.keys(change).length ? { common: change, native: { look: { icon: look.icon, color: look.color } } } : void 0;
}
class DeviceLooks {
  /** @param save store the looks */
  constructor(save) {
    this.save = save;
  }
  looks = [];
  get list() {
    return this.looks;
  }
  /** @param looks stored looks, see parseLooks */
  load(looks) {
    this.looks = looks;
  }
  get(device) {
    return this.looks.find((l) => l.device === device);
  }
  /**
   * Give a device its look, if it has none yet.
   *
   * @param device the device
   * @returns its look
   */
  ensure(device) {
    var _a;
    return (_a = this.get(device.device)) != null ? _a : this.put(this.propose([device])[0]);
  }
  /**
   * Looks as the devices would get them, nothing is stored.
   *
   * @param devices devices, those that have a look keep it
   * @returns one look each
   */
  propose(devices) {
    const looks = [...this.looks];
    return devices.map(({ device, id, name }) => {
      const known = looks.find((l) => l.device === device);
      if (known) {
        return known;
      }
      const used = (color2) => looks.filter((l) => l.color === color2).length;
      const least = Math.min(...LOOK_COLORS.map(used));
      const color = LOOK_COLORS.find((c) => used(c) === least);
      const look = { device, icon: suggestIcon(name, id != null ? id : device), color };
      looks.push(look);
      return look;
    });
  }
  /**
   * The user chose icon or colour, what is missing stays or is assigned.
   *
   * @param device the device
   * @param icon one of DEVICE_ICONS
   * @param color #rrggbb
   * @returns error
   */
  choose(device, icon, color) {
    var _a;
    if (icon !== void 0 && !isIcon(icon)) {
      return "icon";
    }
    if (color !== void 0 && (!isColor(color) || isQualityColor(color))) {
      return "color";
    }
    const [look] = this.propose([device]);
    this.put({ ...look, icon: icon != null ? icon : look.icon, color: (_a = color == null ? void 0 : color.toLowerCase()) != null ? _a : look.color });
    return void 0;
  }
  put(look) {
    const index = this.looks.findIndex((l) => l.device === look.device);
    this.looks = index < 0 ? [...this.looks, look] : this.looks.with(index, look);
    this.save(this.looks);
    return look;
  }
}
function parseLooks(raw) {
  if (!Array.isArray(raw)) {
    return void 0;
  }
  const looks = [];
  for (const entry of raw) {
    const { device, icon, color } = entry != null ? entry : {};
    if (typeof device === "string" && device && isColor(color) && !looks.some((l) => l.device === device)) {
      looks.push({ device, icon: isIcon(icon) ? icon : "phone", color: color.toLowerCase() });
    }
  }
  return looks;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEVICE_ICONS,
  DeviceLooks,
  LOOK_COLORS,
  iconSvg,
  iconUri,
  isQualityColor,
  lookChange,
  parseLooks,
  suggestIcon
});
//# sourceMappingURL=device-looks.js.map
