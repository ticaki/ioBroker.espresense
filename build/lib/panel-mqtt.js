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
var panel_mqtt_exports = {};
__export(panel_mqtt_exports, {
  PanelConnection: () => PanelConnection,
  SharedPanelLink: () => SharedPanelLink
});
module.exports = __toCommonJS(panel_mqtt_exports);
var import_mqtt = __toESM(require("mqtt"));
const RECONNECT_MS = 2e3;
const REFUSED_RECONNECT_MS = 6e4;
class PanelConnection {
  /**
   * @param options address and login
   * @param events callbacks
   */
  constructor(options, events) {
    this.events = events;
    this.client = import_mqtt.default.connect({
      protocol: options.tls ? "mqtts" : "mqtt",
      host: options.host,
      port: options.port,
      username: options.username || void 0,
      password: options.password || void 0,
      clientId: options.clientId,
      rejectUnauthorized: options.rejectUnauthorized,
      keepalive: 20,
      reconnectPeriod: RECONNECT_MS,
      // subscribing again on every connection also brings the retained messages
      resubscribe: false,
      // messages of an old epoch must not be sent after a reconnect
      queueQoSZero: false
    });
    this.client.on("connect", () => {
      this.connected = true;
      this.errorLogged = false;
      events.log.info(`Connected to ${options.host}:${options.port}`);
      events.onConnected();
      this.subscribe("nlui-ble/+/+", true);
      for (const topic of this.lwtTopics) {
        this.subscribe(topic);
      }
    });
    this.client.on("close", () => {
      if (this.connected) {
        this.connected = false;
        events.log.info("Connection is closed");
        events.onDisconnected();
      }
    });
    this.client.on("error", (err) => {
      const text = `Connection to ${options.host}:${options.port} failed: ${err.message || err.code}`;
      const refused = err.code === 4 || err.code === 5;
      this.client.options.reconnectPeriod = refused ? REFUSED_RECONNECT_MS : RECONNECT_MS;
      if (this.errorLogged) {
        events.log.debug(text);
      } else {
        this.errorLogged = true;
        const hint = String(err.code).includes("CERT") ? ". The certificate is not trusted: switch off the certificate check if the broker uses a self-signed one" : refused ? ". User or password are wrong, or the access was deleted in the NSPanel adapter: get a new access in the settings" : "";
        events.log.warn(`${text}${hint}`);
      }
    });
    this.client.on(
      "message",
      (topic, payload, packet) => events.onMessage(topic, payload.toString("utf8"), packet.retain)
    );
  }
  client;
  lwtTopics = /* @__PURE__ */ new Set();
  connected = false;
  errorLogged = false;
  timers = /* @__PURE__ */ new Set();
  get isConnected() {
    return this.connected;
  }
  publish(topic, payload, retain) {
    if (!this.connected) {
      return;
    }
    this.client.publish(topic, payload, { qos: 0, retain }, (err) => {
      if (err) {
        this.events.log.debug(`Publishing ${topic} failed: ${err.message}`);
      }
    });
  }
  watchLwt(topic) {
    if (this.lwtTopics.size >= 100 || this.lwtTopics.has(topic)) {
      return;
    }
    this.lwtTopics.add(topic);
    this.subscribe(topic);
  }
  /**
   * Get the retained info of a panel again.
   *
   * @param mac the panel
   */
  requestInfo(mac) {
    const topic = `nlui-ble/${mac}/info`;
    this.subscribe(topic);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.connected) {
        this.client.unsubscribe(topic, () => {
        });
      }
    }, 5e3);
    this.timers.add(timer);
  }
  subscribe(topic, required = false) {
    if (!this.connected) {
      return;
    }
    this.client.subscribe(topic, { qos: 0 }, (err, granted) => {
      if (!err && !(granted == null ? void 0 : granted.some((g) => g.qos >= 128))) {
        return;
      }
      if (!this.connected) {
        return;
      }
      if (required) {
        this.events.log.warn(`The broker refused the subscription of ${topic}: no data from the panels`);
      } else {
        this.events.log.info(`The broker refused the subscription of ${topic}, going on without it`);
      }
    });
  }
  destroy() {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.client.end();
  }
}
class SharedPanelLink {
  /**
   * @param client the client of the first connection
   * @param events callbacks
   */
  constructor(client, events) {
    this.client = client;
    this.events = events;
    client.on("connect", this.onConnect);
    client.on("close", this.onClose);
    if (client.connected) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (client.connected && !this.connected) {
          this.onConnect();
        }
      }, 0);
      this.timers.add(timer);
    }
  }
  lwtTopics = /* @__PURE__ */ new Set();
  connected = false;
  timers = /* @__PURE__ */ new Set();
  onConnect = () => {
    this.connected = true;
    this.events.onConnected();
    this.subscribe("nlui-ble/+/+", true);
    for (const topic of this.lwtTopics) {
      this.subscribe(topic);
    }
  };
  onClose = () => {
    if (this.connected) {
      this.connected = false;
      this.events.onDisconnected();
    }
  };
  get isConnected() {
    return this.connected;
  }
  /**
   * Message of the client that is not one of the ESPresense nodes.
   *
   * @param topic the topic
   * @param payload the raw payload
   * @param retained delivered from the memory of the broker
   */
  receive(topic, payload, retained) {
    if (topic.startsWith("nlui-ble/") || this.lwtTopics.has(topic)) {
      this.events.onMessage(topic, payload, retained);
    }
  }
  publish(topic, payload, retain) {
    if (!this.connected) {
      return;
    }
    this.client.publish(topic, payload, { qos: 0, retain }, (err) => {
      if (err) {
        this.events.log.debug(`Publishing ${topic} failed: ${err.message}`);
      }
    });
  }
  watchLwt(topic) {
    if (this.lwtTopics.size >= 100 || this.lwtTopics.has(topic) || topic.startsWith("espresense/")) {
      return;
    }
    this.lwtTopics.add(topic);
    this.subscribe(topic);
  }
  requestInfo(mac) {
    const topic = `nlui-ble/${mac}/info`;
    this.subscribe(topic);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.connected) {
        this.client.unsubscribe(topic, () => {
        });
      }
    }, 5e3);
    this.timers.add(timer);
  }
  subscribe(topic, required = false) {
    if (!this.connected) {
      return;
    }
    this.client.subscribe(topic, { qos: 0 }, (err, granted) => {
      if (!err && !(granted == null ? void 0 : granted.some((g) => g.qos >= 128)) || !this.connected) {
        return;
      }
      if (required) {
        this.events.log.warn(`The broker refused the subscription of ${topic}: no data from the scanners`);
      } else {
        this.events.log.info(`The broker refused the subscription of ${topic}, going on without it`);
      }
    });
  }
  destroy() {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.client.off("connect", this.onConnect);
    this.client.off("close", this.onClose);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PanelConnection,
  SharedPanelLink
});
//# sourceMappingURL=panel-mqtt.js.map
