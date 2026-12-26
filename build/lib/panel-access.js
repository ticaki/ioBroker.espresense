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
var panel_access_exports = {};
__export(panel_access_exports, {
  fetchPanelAccess: () => fetchPanelAccess
});
module.exports = __toCommonJS(panel_access_exports);
var import_node_net = require("node:net");
const COMMAND = "getMqttAccess";
const TIMEOUT_MS = 1e4;
const PROBE_MS = 2e3;
const KNOWN_ERRORS = ["noInternalBroker", "locked", "invalidName", "noAddress", "saveFailed"];
async function reachableHost(hosts, port) {
  for (const host of hosts.length > 1 ? hosts.slice(0, 5) : []) {
    const reachable = await new Promise((resolve) => {
      const socket = (0, import_node_net.connect)({ host, port, timeout: PROBE_MS });
      const done = (ok) => () => {
        socket.destroy();
        resolve(ok);
      };
      socket.once("connect", done(true));
      socket.once("timeout", done(false));
      socket.once("error", done(false));
    });
    if (reachable) {
      return host;
    }
  }
  return hosts[0];
}
const running = /* @__PURE__ */ new Map();
function fetchPanelAccess(adapter, instance, timeoutMs = TIMEOUT_MS) {
  const key = `${adapter.namespace} ${JSON.stringify(instance)}`;
  let request = running.get(key);
  if (!request) {
    request = requestAccess(adapter, instance, timeoutMs).finally(() => running.delete(key));
    running.set(key, request);
  }
  return request;
}
async function requestAccess(adapter, instance, timeoutMs) {
  const fail = (code) => {
    adapter.log.info(`MQTT access for the panels: ${code}`);
    return { error: `panelAccess_${code}` };
  };
  if (typeof instance !== "string" || !/^nspanel-lovelace-ui\.\d+$/.test(instance)) {
    return fail("noInstance");
  }
  const object = await adapter.getForeignObjectAsync(`system.adapter.${instance}`);
  const alive = await adapter.getForeignStateAsync(`system.adapter.${instance}.alive`);
  if (!object || (alive == null ? void 0 : alive.val) !== true) {
    return fail("notRunning");
  }
  let answer;
  let timer;
  try {
    answer = await Promise.race([
      adapter.sendToAsync(instance, COMMAND, { iam: adapter.namespace }),
      new Promise((_, reject) => {
        timer = adapter.setTimeout(() => reject(new Error("timeout")), timeoutMs);
      })
    ]);
  } catch {
    return fail("noAnswer");
  } finally {
    adapter.clearTimeout(timer);
  }
  const a = typeof answer === "object" && answer !== null ? answer : {};
  if (a.error !== void 0) {
    return fail(typeof a.error === "string" && KNOWN_ERRORS.includes(a.error) ? a.error : "unknownAnswer");
  }
  const port = Number(a.port);
  if (a.ok !== true || typeof a.host !== "string" || !a.host || !Number.isInteger(port) || port < 1 || port > 65535 || typeof a.username !== "string" || typeof a.password !== "string" || !a.password) {
    return fail("unknownAnswer");
  }
  const others = Array.isArray(a.hosts) ? a.hosts.filter((h) => typeof h === "string" && !!h) : [];
  const host = await reachableHost([.../* @__PURE__ */ new Set([a.host, ...others])], port);
  adapter.log.info(`MQTT access for the panels received from ${instance}`);
  return {
    native: {
      panelsIp: host,
      panelsPort: port,
      panelsUsername: a.username,
      panelsPassword: a.password,
      panelsTls: a.tls !== false,
      panelsVerifyTls: a.rejectUnauthorized !== false
    },
    result: "panelAccess_ok"
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  fetchPanelAccess
});
//# sourceMappingURL=panel-access.js.map
