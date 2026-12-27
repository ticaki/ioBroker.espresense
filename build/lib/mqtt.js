"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var mqtt_exports = {};
__export(mqtt_exports, {
  MQTTClientClass: () => MQTTClientClass,
  MQTTServerClass: () => MQTTServerClass
});
module.exports = __toCommonJS(mqtt_exports);
var import_mqtt = __toESM(require("mqtt"));
var import_level = require("level");
var import_aedes_persistence_level = __toESM(require("aedes-persistence-level"));
var import_library = require("./library");
var import_retained_queue = require("./retained-queue");
var import_aedes = require("aedes");
var import_node_net = require("node:net");
class MQTTClientClass extends import_library.BaseClass {
  client;
  data = {};
  /** messages outside espresense/: the BLE scanners that use this connection */
  other;
  constructor(adapter, ip, port, username, password) {
    super(adapter, "mqttClient");
    this.client = import_mqtt.default.connect(`mqtt://${ip}:${port}`, {
      username,
      password,
      clientId: `${this.adapter.host}_${this.adapter.namespace}`
    });
    this.client.on("connect", () => {
      this.log.info(`Connection is active.`);
      this.adapter.setState("info.connection", true, true).catch(() => {
      });
      this.client.subscribe("espresense/#", (err) => {
        if (err) {
          this.log.error(`On subscribe: ${err}`);
        } else {
          this.log.info("Subscripe to topic espresense/#");
        }
      });
    });
    this.client.on("disconnect", () => {
      this.adapter.setState("info.connection", false, true).catch(() => {
      });
      this.log.debug(`disconnected`);
    });
    this.client.on("error", (err) => {
      this.log.error(`${err}`);
    });
    this.client.on("close", () => {
      this.adapter.setState("info.connection", false, true).catch(() => {
      });
      this.log.info(`Connection is closed.`);
    });
    this.client.on("message", (topic, message, packet) => {
      var _a;
      const raw = message.toString();
      if (!topic.startsWith("espresense/")) {
        (_a = this.other) == null ? void 0 : _a.call(this, topic, raw, packet.retain);
        return;
      }
      let value;
      try {
        value = JSON.parse(raw);
        if (typeof value === "string") {
          throw new Error("nope");
        }
      } catch {
        if (raw === "ON" || raw === "OFF") {
          value = raw === "ON";
        } else if (raw.trim() === "" || isNaN(Number(raw))) {
          value = raw;
        } else {
          value = parseFloat(raw);
        }
      }
      this.adapter.handleMessage(topic, value).catch((e) => this.log.error(`handleMessage: ${e}`));
    });
  }
  async publish(topic, message, opt) {
    this.log.debug(`Publishing topic: ${topic} with message: ${message}.`);
    await this.client.publishAsync(topic, message, opt);
  }
  destroy() {
    this.client.end();
  }
}
class MQTTServerClass extends import_library.BaseClass {
  aedes;
  server;
  port;
  constructor(adapter, port, username, password, path) {
    super(adapter, "mqttServer");
    this.port = port;
    const persistence = (0, import_aedes_persistence_level.default)(new import_level.Level(path));
    (0, import_retained_queue.storeRetainedInBackground)(
      persistence,
      (topic, e) => this.log.warn(`Cannot store retained message ${topic}: ${String(e)}`)
    );
    this.aedes = new import_aedes.Aedes({ persistence, maxSubscriptions: 100 });
    this.server = (0, import_node_net.createServer)(this.aedes.handle);
    this.aedes.authenticate = (client, un, pw, callback) => {
      const confirm = username === un && pw !== void 0 && password === pw.toString();
      if (!confirm) {
        this.log.warn(`Login denied client: ${client.id}. User name or password wrong!`);
      } else {
        this.log.info(`Client ${client.id} login successful.`);
      }
      callback(null, confirm);
    };
  }
  async start() {
    await this.aedes.listen();
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, () => {
        this.server.removeListener("error", reject);
        this.log.info(`Started and listening on port ${this.port}`);
        resolve();
      });
    });
  }
  destroy() {
    this.aedes.close();
    this.server.close();
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MQTTClientClass,
  MQTTServerClass
});
//# sourceMappingURL=mqtt.js.map
