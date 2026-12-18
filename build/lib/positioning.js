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
var positioning_exports = {};
__export(positioning_exports, {
  PositionFilter: () => PositionFilter,
  median: () => median,
  multilaterate: () => multilaterate
});
module.exports = __toCommonJS(positioning_exports);
const MIN_DISTANCE = 0.3;
const MAX_DISTANCE = 1e6;
function distance3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function norm(v) {
  return Math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
}
function isPlanar(points, tolerance = 0.5) {
  if (points.length < 4) {
    return true;
  }
  const zs = points.map((p) => p[2]);
  return Math.max(...zs) - Math.min(...zs) < tolerance;
}
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) {
        pivot = r;
      }
    }
    if (Math.abs(M[pivot][col]) < 1e-12) {
      return null;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let r = 0; r < n; r++) {
      if (r !== col) {
        const f = M[r][col] / M[col][col];
        for (let c = col; c <= n; c++) {
          M[r][c] -= f * M[col][c];
        }
      }
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}
function multilaterate(measurements, initial) {
  const ms = measurements.filter((m) => Number.isFinite(m.distance) && m.distance >= 0 && m.pos.every((v) => Number.isFinite(v))).map((m) => ({ pos: m.pos, distance: Math.min(m.distance, MAX_DISTANCE) }));
  if (ms.length < 3) {
    return null;
  }
  const planar = isPlanar(ms.map((m) => m.pos));
  const dims = planar ? 2 : 3;
  const zFixed = ms.reduce((s, m) => s + m.pos[2], 0) / ms.length;
  const weights = ms.map((m) => 1 / Math.max(m.distance, MIN_DISTANCE) ** 2);
  const ws = weights.reduce((a, b) => a + b, 0);
  const centroid = [0, 0, 0];
  ms.forEach((m, i) => {
    for (let k = 0; k < 3; k++) {
      centroid[k] += m.pos[k] * weights[i] / ws;
    }
  });
  const spread = Math.max(1, ms.reduce((s, m) => s + m.distance, 0) / ms.length);
  const starts = [];
  if (initial && initial.every((v) => Number.isFinite(v))) {
    starts.push([...initial]);
  }
  starts.push(centroid);
  for (const [dx, dy, dz] of [
    [0, 1, 0],
    [0, -1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    ...dims === 3 ? [[0, 0, 1], [0, 0, -1]] : []
  ]) {
    starts.push([centroid[0] + dx * spread, centroid[1] + dy * spread, centroid[2] + dz * spread]);
  }
  let best = null;
  for (const start of starts) {
    const x0 = [...start];
    if (planar) {
      x0[2] = zFixed;
    }
    const res = solveFrom(ms, weights, x0, dims);
    if (!best || res.cost < best.cost - 1e-12) {
      best = res;
    }
    if (best.cost < 1e-12) {
      break;
    }
  }
  const x = best.x;
  const rmse = Math.sqrt(
    ms.reduce((s, m) => {
      const r = norm([x[0] - m.pos[0], x[1] - m.pos[1], x[2] - m.pos[2]]) - m.distance;
      return s + r * r;
    }, 0) / ms.length
  );
  return { position: x, rmse, used: ms.length, planar };
}
function solveFrom(ms, weights, start, dims) {
  let x = [...start];
  const cost = (p) => ms.reduce((s, m, i) => {
    const r = norm([p[0] - m.pos[0], p[1] - m.pos[1], p[2] - m.pos[2]]) - m.distance;
    return s + weights[i] * r * r;
  }, 0);
  let lambda = 0.01;
  let current = cost(x);
  for (let iter = 0; iter < 100; iter++) {
    const JTJ = Array.from({ length: dims }, () => new Array(dims).fill(0));
    const JTr = new Array(dims).fill(0);
    ms.forEach((m, i) => {
      const diff = [x[0] - m.pos[0], x[1] - m.pos[1], x[2] - m.pos[2]];
      const dist = Math.max(norm(diff), 1e-6);
      const r = dist - m.distance;
      const J = diff.slice(0, dims).map((v) => v / dist);
      for (let a = 0; a < dims; a++) {
        JTr[a] += weights[i] * J[a] * r;
        for (let b = 0; b < dims; b++) {
          JTJ[a][b] += weights[i] * J[a] * J[b];
        }
      }
    });
    const A = JTJ.map((row, a) => row.map((v, b) => a === b ? v * (1 + lambda) + 1e-9 : v));
    const step = solveLinear(
      A,
      JTr.map((v) => -v)
    );
    if (!step || !step.every((v) => Number.isFinite(v))) {
      break;
    }
    const candidate = [x[0] + step[0], x[1] + step[1], dims === 3 ? x[2] + step[2] : x[2]];
    const c = cost(candidate);
    if (c < current) {
      x = candidate;
      const improvement = current - c;
      current = c;
      lambda = Math.max(lambda / 3, 1e-7);
      if (improvement < 1e-10 && Math.hypot(...step) < 1e-5) {
        break;
      }
    } else {
      lambda *= 4;
      if (lambda > 1e7) {
        break;
      }
    }
  }
  return { x, cost: current };
}
class PositionFilter {
  /**
   * @param processNoise variance growth in m^2 per second (how fast a device may move)
   * @param minMeasurementNoise lower bound of the measurement variance in m^2
   * @param maxMeasurementNoise upper bound of the measurement variance in m^2 (an inconsistent fit must not freeze the filter)
   * @param moveThreshold metres: two consecutive raw positions this far from the estimate and close to each other are a real move
   */
  constructor(processNoise = 0.1, minMeasurementNoise = 1, maxMeasurementNoise = 2.25, moveThreshold = 1) {
    this.processNoise = processNoise;
    this.minMeasurementNoise = minMeasurementNoise;
    this.maxMeasurementNoise = maxMeasurementNoise;
    this.moveThreshold = moveThreshold;
  }
  x = null;
  p = [0, 0, 0];
  lastTs = 0;
  /** Raw position of the previous update if it was far away from the estimate (possible move). */
  pendingMove = null;
  /**
   * Feed a new raw position.
   *
   * @param z raw position
   * @param rmse residual of the fit, used as measurement uncertainty
   * @param ts timestamp in ms
   * @returns the filtered position
   */
  update(z, rmse, ts = Date.now()) {
    if (!z.every((v) => Number.isFinite(v))) {
      return this.x ? [...this.x] : [...z];
    }
    if (!Number.isFinite(ts)) {
      ts = this.lastTs;
    }
    const r = Math.min(
      Math.max(Number.isFinite(rmse) ? rmse * rmse : this.maxMeasurementNoise, this.minMeasurementNoise),
      this.maxMeasurementNoise
    );
    if (this.x === null || ts - this.lastTs > 5 * 6e4) {
      return this.reset(z, r, ts);
    }
    const dt = Math.max(0, (ts - this.lastTs) / 1e3);
    this.lastTs = ts;
    const away = distance3(z, this.x);
    if (this.pendingMove && distance3(z, this.pendingMove.z) < Math.max(this.pendingMove.away / 2, 0.75)) {
      const p = this.pendingMove.z;
      return this.reset([(z[0] + p[0]) / 2, (z[1] + p[1]) / 2, (z[2] + p[2]) / 2], r, ts);
    }
    this.pendingMove = away > this.moveThreshold ? { z: [...z], away } : null;
    for (let k = 0; k < 3; k++) {
      const pPred = this.p[k] + this.processNoise * dt;
      const gain = pPred + r > 0 ? pPred / (pPred + r) : 1;
      this.x[k] = this.x[k] + gain * (z[k] - this.x[k]);
      this.p[k] = (1 - gain) * pPred;
    }
    return [...this.x];
  }
  reset(z, r, ts) {
    this.x = [...z];
    this.p = [r, r, r];
    this.lastTs = ts;
    this.pendingMove = null;
    return [...this.x];
  }
  /** Last filtered position or null. */
  get position() {
    return this.x ? [...this.x] : null;
  }
}
function median(values) {
  if (values.length === 0) {
    return NaN;
  }
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PositionFilter,
  median,
  multilaterate
});
//# sourceMappingURL=positioning.js.map
