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
  const ms = measurements.filter(
    (m) => Number.isFinite(m.distance) && m.distance >= 0 && m.pos.every((v) => Number.isFinite(v))
  );
  if (ms.length < 3) {
    return null;
  }
  const planar = isPlanar(ms.map((m) => m.pos));
  const dims = planar ? 2 : 3;
  const zFixed = ms.reduce((s, m) => s + m.pos[2], 0) / ms.length;
  const weights = ms.map((m) => 1 / Math.max(m.distance, MIN_DISTANCE) ** 2);
  let x;
  if (initial && initial.every((v) => Number.isFinite(v))) {
    x = [...initial];
  } else {
    const ws = weights.reduce((a, b) => a + b, 0);
    x = [0, 0, 0];
    ms.forEach((m, i) => {
      for (let k = 0; k < 3; k++) {
        x[k] += m.pos[k] * weights[i] / ws;
      }
    });
  }
  if (planar) {
    x[2] = zFixed;
  }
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
    if (!step) {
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
  const rmse = Math.sqrt(
    ms.reduce((s, m) => {
      const r = norm([x[0] - m.pos[0], x[1] - m.pos[1], x[2] - m.pos[2]]) - m.distance;
      return s + r * r;
    }, 0) / ms.length
  );
  return { position: x, rmse, used: ms.length, planar };
}
class PositionFilter {
  /**
   * @param processNoise variance growth in m^2 per second (how fast a device may move)
   * @param minMeasurementNoise lower bound of the measurement variance in m^2
   */
  constructor(processNoise = 0.1, minMeasurementNoise = 1) {
    this.processNoise = processNoise;
    this.minMeasurementNoise = minMeasurementNoise;
  }
  x = null;
  p = [0, 0, 0];
  lastTs = 0;
  /**
   * Feed a new raw position.
   *
   * @param z raw position
   * @param rmse residual of the fit, used as measurement uncertainty
   * @param ts timestamp in ms
   * @returns the filtered position
   */
  update(z, rmse, ts = Date.now()) {
    const r = Math.max(rmse * rmse, this.minMeasurementNoise);
    if (this.x === null || ts - this.lastTs > 5 * 6e4) {
      this.x = [...z];
      this.p = [r, r, r];
      this.lastTs = ts;
      return [...this.x];
    }
    const dt = Math.max(0, (ts - this.lastTs) / 1e3);
    this.lastTs = ts;
    for (let k = 0; k < 3; k++) {
      const pPred = this.p[k] + this.processNoise * dt;
      const gain = pPred / (pPred + r);
      this.x[k] = this.x[k] + gain * (z[k] - this.x[k]);
      this.p[k] = (1 - gain) * pPred;
    }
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
