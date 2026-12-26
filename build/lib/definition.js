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
var definition_exports = {};
__export(definition_exports, {
  Defaults: () => Defaults,
  defaultChannel: () => defaultChannel,
  genericStateObjects: () => genericStateObjects,
  panelStateObjects: () => panelStateObjects,
  statesObjects: () => statesObjects
});
module.exports = __toCommonJS(definition_exports);
const defaultChannel = {
  _id: "",
  type: "channel",
  common: {
    name: "Hey no description... "
  },
  native: {}
};
const genericStateObjects = {
  panels: {
    _id: "",
    type: "folder",
    common: {
      name: "panel.folder"
    },
    native: {}
  },
  default: {
    _id: "No_definition",
    type: "state",
    common: {
      name: "genericStateObjects.state",
      type: "string",
      role: "text",
      read: true,
      write: false
    },
    native: {}
  },
  deviceDB: {
    _id: "",
    type: "state",
    common: {
      name: "genericStateObjects.deviceDB",
      type: "string",
      role: "json",
      read: true,
      write: false
    },
    native: {}
  },
  nodeRangeDone: {
    _id: "",
    type: "state",
    common: {
      name: "Nodes whose max_distance was switched off once for learned rooms",
      type: "string",
      role: "json",
      read: true,
      write: false
    },
    native: {}
  },
  presense: {
    _id: "",
    type: "state",
    common: {
      name: "genericStateObjects.presense",
      type: "boolean",
      role: "indicator.reachable",
      def: false,
      read: true,
      write: false
    },
    native: {}
  },
  customString: {
    _id: "User_State",
    type: "state",
    common: {
      name: "genericStateObjects.customString",
      type: "string",
      role: "text",
      read: true,
      write: false
    },
    native: {}
  },
  position: {
    _id: "",
    type: "state",
    common: {
      name: "device.position",
      type: "array",
      role: "list",
      read: true,
      write: false
    },
    native: {}
  },
  positionHome3d: {
    _id: "",
    type: "state",
    common: {
      name: "device.positionHome3d",
      type: "string",
      role: "json",
      read: true,
      write: false
    },
    native: { noReset: true }
  },
  positionQuality: {
    _id: "",
    type: "state",
    common: {
      name: "device.positionQuality",
      type: "number",
      role: "value",
      def: -100,
      read: true,
      write: false
    },
    native: {}
  },
  room: {
    _id: "",
    type: "state",
    common: {
      name: "device.room",
      type: "string",
      role: "text",
      def: "not_home",
      read: true,
      write: false
    },
    native: { noReset: true }
  },
  roomId: {
    _id: "",
    type: "state",
    common: {
      name: "device.roomId",
      type: "string",
      role: "text",
      def: "not_home",
      read: true,
      write: false
    },
    native: { noReset: true }
  },
  roomName: {
    _id: "",
    type: "state",
    common: {
      name: "device.roomName",
      type: "string",
      role: "text",
      def: "",
      read: true,
      write: false
    },
    native: { noReset: true }
  },
  areas: {
    _id: "",
    type: "folder",
    common: {
      name: "areas.folder"
    },
    native: {}
  },
  roomDistance: {
    _id: "",
    type: "state",
    common: {
      name: "device.roomDistance",
      type: "number",
      role: "value.distance",
      unit: "m",
      read: true,
      write: false
    },
    native: { noReset: true }
  },
  roomDevices: {
    _id: "",
    type: "state",
    common: {
      name: "room.devices",
      type: "array",
      role: "list",
      def: "[]",
      read: true,
      write: false
    },
    native: {}
  },
  roomOccupancy: {
    _id: "",
    type: "state",
    common: {
      name: "room.occupancy",
      type: "number",
      role: "value",
      def: 0,
      read: true,
      write: false
    },
    native: {}
  },
  home: {
    _id: "",
    type: "state",
    common: {
      name: "device.home",
      type: "boolean",
      role: "indicator",
      read: true,
      write: false
    },
    native: { noReset: true }
  },
  setHome: {
    _id: "",
    type: "state",
    common: {
      name: "device.setHome",
      type: "boolean",
      role: "button",
      read: false,
      write: true
    },
    native: { noReset: true }
  },
  setAway: {
    _id: "",
    type: "state",
    common: {
      name: "device.setAway",
      type: "boolean",
      role: "button",
      read: false,
      write: true
    },
    native: { noReset: true }
  },
  presenceEvent: {
    _id: "",
    type: "state",
    common: {
      name: "device.presenceEvent",
      type: "string",
      role: "text",
      read: true,
      write: false
    },
    native: { noReset: true }
  },
  devices: {
    _id: "",
    type: "folder",
    common: {
      name: "devices.folder"
    },
    native: {}
  },
  rooms: {
    _id: "",
    type: "folder",
    common: {
      name: "rooms.folder"
    },
    native: {}
  },
  settings: {
    _id: "",
    type: "folder",
    common: {
      name: "settings.folder"
    },
    native: {}
  },
  global: {
    _id: "",
    type: "folder",
    common: {
      name: "settings.global"
    },
    native: {}
  }
};
const statesObjects = {
  state: {
    _id: "No_definition",
    type: "state",
    common: {
      name: "genericStateObjects.state",
      type: "string",
      role: "text",
      read: true,
      write: false
    },
    native: {}
  },
  rooms: {
    _channel: {
      _id: "",
      type: "device",
      common: {
        name: "room.channel"
      },
      native: {}
    },
    restart: {
      _id: "",
      type: "state",
      common: {
        name: "room.restart",
        type: "boolean",
        role: "button",
        read: false,
        write: true
      },
      native: {}
    },
    positionsArray: {
      _id: "",
      type: "state",
      common: {
        name: "room.positionsArray",
        type: "array",
        role: "list",
        read: true,
        write: true
      },
      native: {}
    },
    known_irks: {
      _id: "",
      type: "state",
      common: {
        name: "room.known_irks",
        type: "string",
        role: "text",
        read: true,
        write: true
      },
      native: {}
    },
    known_macs: {
      _id: "",
      type: "state",
      common: {
        name: "room.known_macs",
        type: "string",
        role: "text",
        read: true,
        write: true
      },
      native: {}
    },
    query: {
      _id: "",
      type: "state",
      common: {
        name: "room.query",
        type: "string",
        role: "text",
        read: true,
        write: true
      },
      native: {}
    },
    exclude: {
      _id: "",
      type: "state",
      common: {
        name: "room.exclude",
        type: "string",
        role: "text",
        read: true,
        write: true
      },
      native: {}
    },
    status: {
      _id: "",
      type: "state",
      common: {
        name: "room.status",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {}
    },
    unreach: {
      _id: "",
      type: "state",
      common: {
        name: "room.unreach",
        type: "boolean",
        role: "indicator.maintenance.unreach",
        read: true,
        write: false
      },
      native: {}
    },
    max_distance: {
      _id: "",
      type: "state",
      common: {
        name: "room.distance",
        type: "number",
        role: "level",
        unit: "m",
        read: true,
        write: true
      },
      native: {}
    },
    max_distance_ioBroker: {
      _id: "",
      type: "state",
      common: {
        name: "room.distanceIoBroker",
        type: "number",
        role: "level",
        unit: "m",
        read: true,
        write: true,
        def: -1
      },
      native: {
        noReset: true
      }
    },
    absorption: {
      _id: "",
      type: "state",
      common: {
        name: "room.absorption",
        type: "number",
        role: "level",
        read: true,
        write: true
      },
      native: {}
    },
    tx_ref_rssi: {
      _id: "",
      type: "state",
      common: {
        name: "room.tx_ref_rssi",
        type: "number",
        role: "value",
        unit: "dBm",
        read: true,
        write: true
      },
      native: {}
    },
    rx_adj_rssi: {
      _id: "",
      type: "state",
      common: {
        name: "room.rx_adj_rssi",
        desc: "ESPresense v4 only, v5 uses rx_offset_rssi",
        type: "number",
        role: "value",
        unit: "dB",
        read: true,
        write: false
      },
      native: {}
    },
    rx_offset_rssi: {
      _id: "",
      type: "state",
      common: {
        name: "room.rx_offset_rssi",
        type: "number",
        role: "level",
        unit: "dB",
        read: true,
        write: true,
        min: -100,
        max: 100
      },
      native: {}
    },
    ref_rssi: {
      _id: "",
      type: "state",
      common: {
        name: "room.ref_rssi",
        type: "number",
        role: "level",
        unit: "dBm",
        read: true,
        write: true,
        min: -100,
        max: 100
      },
      native: {}
    },
    update_error: {
      _id: "",
      type: "state",
      common: {
        name: "room.update_error",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {}
    },
    skip_distance: {
      _id: "",
      type: "state",
      common: {
        name: "room.skip_distance",
        type: "number",
        role: "level",
        unit: "m",
        read: true,
        write: true,
        min: 0,
        max: 10
      },
      native: {}
    },
    skip_ms: {
      _id: "",
      type: "state",
      common: {
        name: "room.skip_ms",
        type: "number",
        role: "level",
        unit: "ms",
        read: true,
        write: true,
        min: 0,
        max: 3e6
      },
      native: {}
    },
    max_divisor: {
      _id: "",
      type: "state",
      common: {
        name: "room.max_divisor",
        type: "number",
        role: "level",
        read: true,
        write: true,
        min: 2,
        max: 10
      },
      native: {}
    },
    rssi_window_ms: {
      _id: "",
      type: "state",
      common: {
        name: "room.rssi_window_ms",
        type: "number",
        role: "level",
        unit: "ms",
        read: true,
        write: true,
        min: 100,
        max: 6e4
      },
      native: {}
    },
    requery_ms: {
      _id: "",
      type: "state",
      common: {
        name: "room.requery_ms",
        type: "number",
        role: "level",
        unit: "ms",
        read: true,
        write: true,
        min: 3e4,
        max: 36e5
      },
      native: {}
    },
    count_enter: {
      _id: "",
      type: "state",
      common: {
        name: "room.count_enter",
        type: "number",
        role: "level",
        unit: "m",
        read: true,
        write: true,
        min: 0,
        max: 100
      },
      native: {}
    },
    count_exit: {
      _id: "",
      type: "state",
      common: {
        name: "room.count_exit",
        type: "number",
        role: "level",
        unit: "m",
        read: true,
        write: true,
        min: 0,
        max: 100
      },
      native: {}
    },
    count_ms: {
      _id: "",
      type: "state",
      common: {
        name: "room.count_ms",
        type: "number",
        role: "level",
        unit: "ms",
        read: true,
        write: true,
        min: 0,
        max: 3e6
      },
      native: {}
    },
    name: {
      _id: "",
      type: "state",
      common: {
        name: "room.name",
        type: "string",
        role: "text",
        read: true,
        write: true
      },
      native: {}
    },
    update: {
      _id: "",
      type: "state",
      common: {
        name: "room.update",
        type: "string",
        role: "text",
        read: false,
        write: true
      },
      native: {}
    },
    enroll: {
      _id: "",
      type: "state",
      common: {
        name: "room.enroll",
        type: "string",
        role: "text",
        read: false,
        write: true
      },
      native: {}
    },
    cancelEnroll: {
      _id: "",
      type: "state",
      common: {
        name: "room.cancelEnroll",
        type: "boolean",
        role: "button",
        read: false,
        write: true
      },
      native: {
        convert: '"PRESS"'
      }
    },
    input: {
      _id: "",
      type: "state",
      common: {
        name: "room.input",
        type: "boolean",
        role: "sensor",
        read: true,
        write: false
      },
      native: {}
    },
    output: {
      _id: "",
      type: "state",
      common: {
        name: "room.output",
        type: "boolean",
        role: "switch",
        read: true,
        write: true
      },
      native: {
        convert: 'val ? "ON" : "OFF"'
      }
    },
    power: {
      _id: "",
      type: "state",
      common: {
        name: "room.power",
        type: "number",
        role: "value.power",
        unit: "W",
        read: true,
        write: false
      },
      native: {}
    },
    energy: {
      _id: "",
      type: "state",
      common: {
        name: "room.energy",
        type: "number",
        role: "value.power.consumption",
        unit: "kWh",
        read: true,
        write: false
      },
      native: {}
    },
    voltage: {
      _id: "",
      type: "state",
      common: {
        name: "room.voltage",
        type: "number",
        role: "value.voltage",
        unit: "V",
        read: true,
        write: false
      },
      native: {}
    },
    current: {
      _id: "",
      type: "state",
      common: {
        name: "room.current",
        type: "number",
        role: "value.current",
        unit: "A",
        read: true,
        write: false
      },
      native: {}
    },
    temperature: {
      _id: "",
      type: "state",
      common: {
        name: "room.temperature",
        type: "number",
        role: "value.temperature",
        unit: "\xB0C",
        read: true,
        write: false
      },
      native: {}
    },
    humidity: {
      _id: "",
      type: "state",
      common: {
        name: "room.humidity",
        type: "number",
        role: "value.humidity",
        unit: "%",
        read: true,
        write: false
      },
      native: {}
    },
    co2: {
      _id: "",
      type: "state",
      common: {
        name: "room.co2",
        type: "number",
        role: "value.co2",
        unit: "ppm",
        read: true,
        write: false
      },
      native: {}
    },
    tvoc: {
      _id: "",
      type: "state",
      common: {
        name: "room.tvoc",
        type: "number",
        role: "value",
        unit: "ppb",
        read: true,
        write: false
      },
      native: {}
    },
    ahtx0_temperature: {
      _id: "",
      type: "state",
      common: {
        name: "room.ahtx0_temperature",
        type: "number",
        role: "value.temperature",
        unit: "\xB0C",
        read: true,
        write: false
      },
      native: {}
    },
    ahtx0_humidity: {
      _id: "",
      type: "state",
      common: {
        name: "room.ahtx0_humidity",
        type: "number",
        role: "value.humidity",
        unit: "%",
        read: true,
        write: false
      },
      native: {}
    },
    bme280_temperature: {
      _id: "",
      type: "state",
      common: {
        name: "room.bme280_temperature",
        type: "number",
        role: "value.temperature",
        unit: "\xB0C",
        read: true,
        write: false
      },
      native: {}
    },
    bme280_humidity: {
      _id: "",
      type: "state",
      common: {
        name: "room.bme280_humidity",
        type: "number",
        role: "value.humidity",
        unit: "%",
        read: true,
        write: false
      },
      native: {}
    },
    bme280_pressure: {
      _id: "",
      type: "state",
      common: {
        name: "room.bme280_pressure",
        type: "number",
        role: "value.pressure",
        unit: "hPa",
        read: true,
        write: false
      },
      native: {}
    },
    bmp180_temperature: {
      _id: "",
      type: "state",
      common: {
        name: "room.bmp180_temperature",
        type: "number",
        role: "value.temperature",
        unit: "\xB0C",
        read: true,
        write: false
      },
      native: {}
    },
    bmp180_pressure: {
      _id: "",
      type: "state",
      common: {
        name: "room.bmp180_pressure",
        type: "number",
        role: "value.pressure",
        unit: "hPa",
        read: true,
        write: false
      },
      native: {}
    },
    bmp280_temperature: {
      _id: "",
      type: "state",
      common: {
        name: "room.bmp280_temperature",
        type: "number",
        role: "value.temperature",
        unit: "\xB0C",
        read: true,
        write: false
      },
      native: {}
    },
    bmp280_pressure: {
      _id: "",
      type: "state",
      common: {
        name: "room.bmp280_pressure",
        type: "number",
        role: "value.pressure",
        unit: "hPa",
        read: true,
        write: false
      },
      native: {}
    },
    scd30_co2: {
      _id: "",
      type: "state",
      common: {
        name: "room.scd30_co2",
        type: "number",
        role: "value.co2",
        unit: "ppm",
        read: true,
        write: false
      },
      native: {}
    },
    scd30_temperature: {
      _id: "",
      type: "state",
      common: {
        name: "room.scd30_temperature",
        type: "number",
        role: "value.temperature",
        unit: "\xB0C",
        read: true,
        write: false
      },
      native: {}
    },
    scd30_humidity: {
      _id: "",
      type: "state",
      common: {
        name: "room.scd30_humidity",
        type: "number",
        role: "value.humidity",
        unit: "%",
        read: true,
        write: false
      },
      native: {}
    },
    bh1750_lux: {
      _id: "",
      type: "state",
      common: {
        name: "room.bh1750_lux",
        type: "number",
        role: "value.brightness",
        unit: "lux",
        read: true,
        write: false
      },
      native: {}
    },
    tsl2561_lux: {
      _id: "",
      type: "state",
      common: {
        name: "room.tsl2561_lux",
        type: "number",
        role: "value.brightness",
        unit: "lux",
        read: true,
        write: false
      },
      native: {}
    },
    ds18b20_temperature: {
      _id: "",
      type: "state",
      common: {
        name: "room.ds18b20_temperature",
        type: "number",
        role: "value.temperature",
        unit: "\xB0C",
        read: true,
        write: false
      },
      native: {}
    },
    raw_weight: {
      _id: "",
      type: "state",
      common: {
        name: "room.raw_weight",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    forget_ms: {
      _id: "",
      type: "state",
      common: {
        name: "room.forget_ms",
        type: "number",
        role: "level",
        unit: "ms",
        read: true,
        write: true,
        min: 0,
        max: 3e6
      },
      native: {}
    },
    include: {
      _id: "",
      type: "state",
      common: {
        name: "room.include",
        type: "string",
        role: "text",
        read: true,
        write: true
      },
      native: {}
    },
    count_ids: {
      _id: "",
      type: "state",
      common: {
        name: "room.count_ids",
        type: "string",
        role: "text",
        read: true,
        write: true
      },
      native: {}
    },
    arduino_ota: {
      _id: "",
      type: "state",
      common: {
        name: "room.arduino_ota",
        type: "boolean",
        role: "switch",
        read: true,
        write: true
      },
      native: {
        convert: 'val ? "ON" : "OFF"'
      }
    },
    auto_update: {
      _id: "",
      type: "state",
      common: {
        name: "room.auto_update",
        type: "boolean",
        role: "switch",
        read: true,
        write: true
      },
      native: {
        convert: 'val ? "ON" : "OFF"'
      }
    },
    prerelease: {
      _id: "",
      type: "state",
      common: {
        name: "room.prerelease",
        type: "boolean",
        role: "switch",
        read: true,
        write: true
      },
      native: {
        convert: 'val ? "ON" : "OFF"'
      }
    },
    motion: {
      _id: "",
      type: "state",
      common: {
        name: "room.motion",
        desc: "ESPresense v4 only",
        type: "boolean",
        role: "indicator",
        read: true,
        write: false
      },
      native: {}
    },
    switch: {
      _id: "",
      type: "state",
      common: {
        name: "room.switch",
        desc: "ESPresense v4 only",
        type: "boolean",
        role: "indicator",
        read: true,
        write: false
      },
      native: {}
    },
    button: {
      _id: "",
      type: "state",
      common: {
        name: "room.button",
        desc: "ESPresense v4 only",
        type: "boolean",
        role: "indicator",
        read: true,
        write: false
      },
      native: {}
    },
    pir_timeout: {
      _id: "",
      type: "state",
      common: {
        name: "room.pri_timeout",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    radar_timeout: {
      _id: "",
      type: "state",
      common: {
        name: "room.radar_timeout",
        desc: "ESPresense v4 only",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    switch_1_timeout: {
      _id: "",
      type: "state",
      common: {
        name: "room.switch_1_timeout",
        desc: "ESPresense v4 only",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    switch_2_timeout: {
      _id: "",
      type: "state",
      common: {
        name: "room.switch_2_timeout",
        desc: "ESPresense v4 only",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    button_1: {
      _id: "",
      type: "state",
      common: {
        name: "room.button_1",
        desc: "ESPresense v4 only",
        type: "boolean",
        role: "indicator",
        read: true,
        write: false
      },
      native: {}
    },
    button_1_timeout: {
      _id: "",
      type: "state",
      common: {
        name: "room.button_1_timeout",
        desc: "ESPresense v4 only",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    button_2_timeout: {
      _id: "",
      type: "state",
      common: {
        name: "room.button_2_timeout",
        desc: "ESPresense v4 only",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    led_1: {
      _channel: {
        _id: "",
        type: "channel",
        common: {
          name: "room.led_1.channel"
        },
        native: {}
      },
      state: {
        _id: "",
        type: "state",
        common: {
          name: "room.led_1.state",
          type: "boolean",
          role: "indicator",
          read: true,
          write: true
        },
        native: {}
      },
      brightness: {
        _id: "",
        type: "state",
        common: {
          name: "room.led_1.brightness",
          type: "number",
          role: "value",
          read: true,
          write: true
        },
        native: {}
      },
      color: {
        _channel: {
          _id: "",
          type: "channel",
          common: {
            name: "room.led_1.color.channel"
          },
          native: {}
        },
        r: {
          _id: "",
          type: "state",
          common: {
            name: "red",
            type: "number",
            role: "value",
            read: true,
            write: true
          },
          native: {}
        },
        g: {
          _id: "",
          type: "state",
          common: {
            name: "green",
            type: "number",
            role: "value",
            read: true,
            write: true
          },
          native: {}
        },
        b: {
          _id: "",
          type: "state",
          common: {
            name: "blue",
            type: "number",
            role: "value",
            read: true,
            write: true
          },
          native: {}
        }
      }
    },
    telemetry: {
      _channel: {
        _id: "",
        type: "channel",
        common: {
          name: "room.telemetry.channel"
        },
        native: {}
      },
      ip: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.ip",
          type: "string",
          role: "text",
          read: true,
          write: false
        },
        native: {}
      },
      uptime: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.uptime",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      firm: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.firm",
          type: "string",
          role: "text",
          read: true,
          write: false
        },
        native: {}
      },
      rssi: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.rssi",
          type: "number",
          role: "value",
          unit: "dBm",
          read: true,
          write: false
        },
        native: {}
      },
      ver: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.ver",
          type: "string",
          role: "text",
          read: true,
          write: false
        },
        native: {}
      },
      count: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.count",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      adverts: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.adverts",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      seen: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.seen",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      reported: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.reported",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      freeHeap: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.freeheap",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      maxHeap: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.maxHeap",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      scanStack: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.scanStack",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      loopStack: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.loopStack",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      },
      bleStack: {
        _id: "",
        type: "state",
        common: {
          name: "room.telemetry.bleStack",
          type: "number",
          role: "value",
          read: true,
          write: false
        },
        native: {}
      }
    }
  },
  devices: {
    _channel: {
      _id: "",
      type: "channel",
      common: {
        name: "devices.channel"
      },
      native: {}
    },
    mac: {
      _id: "",
      type: "state",
      common: {
        name: "devices.mac",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {}
    },
    id: {
      _id: "",
      type: "state",
      common: {
        name: "devices.id",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {}
    },
    name: {
      _id: "",
      type: "state",
      common: {
        name: "devices.name",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {}
    },
    convertFactor: {
      _id: "",
      type: "state",
      common: {
        def: 100,
        name: "devices.convertFactor",
        type: "number",
        role: "value",
        unit: "%",
        read: true,
        write: false
      },
      native: {
        noReset: true
      }
    },
    convert: {
      _id: "",
      type: "state",
      common: {
        def: 0,
        name: "devices.convert",
        desc: "",
        type: "number",
        role: "level",
        unit: "m",
        read: true,
        write: true
      },
      native: {}
    },
    disc: {
      _id: "",
      type: "state",
      common: {
        name: "devices.disc",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {}
    },
    idType: {
      _id: "",
      type: "state",
      common: {
        name: "devices.idType",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    "rssi@1m": {
      _id: "",
      type: "state",
      common: {
        name: "devices.rssi@1m",
        type: "number",
        role: "value",
        unit: "dBm",
        read: true,
        write: false
      },
      native: {}
    },
    rawRssi: {
      _id: "",
      type: "state",
      common: {
        name: "devices.rawRssi",
        type: "number",
        role: "value",
        unit: "dBm",
        read: true,
        write: false
      },
      native: {}
    },
    rssiHour: {
      _id: "",
      type: "state",
      common: {
        name: "devices.rssiHour",
        type: "number",
        role: "value",
        unit: "dBm",
        read: true,
        write: false
      },
      // written once per hour
      native: { noReset: true }
    },
    rssiHourCount: {
      _id: "",
      type: "state",
      common: {
        name: "devices.rssiHourCount",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      // written once per hour
      native: { noReset: true }
    },
    rssiVar: {
      _id: "",
      type: "state",
      common: {
        name: "devices.rssiVar",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    calibrate2m: {
      _id: "",
      type: "state",
      common: {
        name: "devices.calibrate2m",
        type: "boolean",
        role: "button",
        read: false,
        write: true
      },
      native: {}
    },
    rssi: {
      _id: "",
      type: "state",
      common: {
        name: "devices.rssi",
        type: "number",
        role: "value",
        unit: "dBm",
        read: true,
        write: false
      },
      native: {}
    },
    raw: {
      _id: "",
      type: "state",
      common: {
        name: "devices.raw",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    distance: {
      _id: "",
      type: "state",
      common: {
        name: "devices.distance",
        type: "number",
        role: "value",
        unit: "m",
        read: true,
        write: false
      },
      native: {}
    },
    var: {
      _id: "",
      type: "state",
      common: {
        name: "devices.var",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    distanceConverted: {
      _id: "",
      type: "state",
      common: {
        name: "devices.distanceConverted",
        type: "number",
        role: "value",
        unit: "m",
        read: true,
        write: false
      },
      native: {}
    },
    friendlyRoomName: {
      _id: "",
      type: "state",
      common: {
        name: "devices.devices.friendlyName",
        type: "string",
        role: "text",
        read: true,
        write: false
      },
      native: {
        noReset: true
      }
    },
    int: {
      _id: "",
      type: "state",
      common: {
        name: "devices.int",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    },
    close: {
      _id: "",
      type: "state",
      common: {
        name: "devices.close",
        type: "boolean",
        role: "indicator",
        read: true,
        write: false
      },
      native: {}
    }
  },
  settings: {
    _channel: {
      _id: "",
      type: "channel",
      common: {
        name: "settings.channel"
      },
      native: {}
    },
    config: {
      _channel: {
        _id: "",
        type: "channel",
        common: {
          name: "settings.config.channel"
        },
        native: {}
      },
      id: {
        _id: "",
        type: "state",
        common: {
          name: "settings.config.id",
          type: "string",
          role: "text",
          read: true,
          write: false
        },
        native: {}
      },
      name: {
        _id: "",
        type: "state",
        common: {
          name: "devices.name",
          type: "string",
          role: "text",
          read: true,
          write: false
        },
        native: {}
      },
      rssi_at_1m: {
        _id: "",
        type: "state",
        common: {
          name: "settings.config.rssi_at_1m",
          desc: "RSSI of this device at 1 m (rssi@1m). Empty/0 = use the node default",
          type: "number",
          role: "level",
          unit: "dBm",
          min: -100,
          max: 0,
          read: true,
          write: true
        },
        native: {}
      }
    }
  }
};
const Defaults = {
  state: {
    _id: "No_definition",
    type: "state",
    common: {
      name: "No definition",
      type: "string",
      role: "text",
      read: true,
      write: false
    },
    native: {}
  }
};
const panelStateObjects = {
  _channel: {
    _id: "",
    type: "device",
    common: {
      name: "panel.device"
    },
    native: {}
  },
  connection: {
    _id: "",
    type: "state",
    common: {
      name: "panel.connection",
      type: "boolean",
      role: "indicator.connected",
      read: true,
      write: false
    },
    native: {}
  },
  epoch: {
    _id: "",
    type: "state",
    common: {
      name: "panel.epoch",
      type: "number",
      role: "value",
      read: true,
      write: false
    },
    native: {}
  },
  name: {
    _id: "",
    type: "state",
    common: {
      name: "panel.name",
      type: "string",
      role: "info.name",
      read: true,
      write: false
    },
    native: {}
  },
  room: {
    _id: "",
    type: "state",
    common: {
      name: "panel.room",
      type: "string",
      role: "text",
      read: true,
      write: false
    },
    native: {}
  },
  ip: {
    _id: "",
    type: "state",
    common: {
      name: "room.telemetry.ip",
      type: "string",
      role: "info.ip",
      read: true,
      write: false
    },
    native: {}
  },
  firmware: {
    _id: "",
    type: "state",
    common: {
      name: "panel.firmware",
      type: "string",
      role: "info.firmware",
      read: true,
      write: false
    },
    native: {}
  },
  online: {
    _id: "",
    type: "state",
    common: {
      name: "panel.online",
      type: "boolean",
      role: "indicator.reachable",
      read: true,
      write: false
    },
    native: {}
  },
  scanning: {
    _id: "",
    type: "state",
    common: {
      name: "panel.scanning",
      type: "boolean",
      role: "indicator.working",
      read: true,
      write: false
    },
    native: {}
  },
  configConfirmed: {
    _id: "",
    type: "state",
    common: {
      name: "panel.configConfirmed",
      type: "boolean",
      role: "indicator",
      read: true,
      write: false
    },
    native: {}
  },
  scannerRequested: {
    _id: "",
    type: "state",
    common: {
      name: "panel.scannerRequested",
      type: "boolean",
      role: "indicator",
      read: true,
      write: false
    },
    native: {}
  },
  lost: {
    _id: "",
    type: "state",
    common: {
      name: "panel.lost",
      type: "number",
      role: "value",
      read: true,
      write: false
    },
    native: {}
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  Defaults,
  defaultChannel,
  genericStateObjects,
  panelStateObjects,
  statesObjects
});
//# sourceMappingURL=definition.js.map
