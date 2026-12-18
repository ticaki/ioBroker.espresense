/**
 * Adversarial (black-box) tests for positioning.ts.
 *
 * Expectations are derived from the spec / doc comments, not from the implementation.
 * A red test here documents a suspected spec violation; the comment explains why the
 * expected value is correct.
 */
import { expect } from 'chai';
import { multilaterate, PositionFilter, median, type Vec3, type Measurement } from './positioning';

function dist(a: Vec3, b: Vec3): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function exact(nodes: Vec3[], truth: Vec3): Measurement[] {
    return nodes.map(pos => ({ pos, distance: dist(pos, truth) }));
}

function expectFiniteResult(res: ReturnType<typeof multilaterate>): void {
    expect(res, 'result').to.not.equal(null);
    for (const v of res!.position) {
        expect(Number.isFinite(v), `position component ${v}`).to.equal(true);
    }
    expect(Number.isFinite(res!.rmse), `rmse ${res!.rmse}`).to.equal(true);
    expect(res!.rmse).to.be.at.least(0);
}

function expectFiniteVec(v: Vec3): void {
    for (const c of v) {
        expect(Number.isFinite(c), `component ${c}`).to.equal(true);
    }
}

const flat: Vec3[] = [
    [0, 0, 1],
    [5, 0, 1],
    [0, 5, 1],
    [5, 5, 1],
];
const cube: Vec3[] = [
    [0, 0, 0],
    [6, 0, 0.2],
    [0, 6, 2.5],
    [6, 6, 1.2],
    [3, 0, 2.8],
];

describe('ADVERSARIAL positioning => multilaterate input validation', () => {
    it('returns null for an empty array', () => {
        expect(multilaterate([])).to.equal(null);
    });

    it('returns null when only 2 of 4 measurements are usable (NaN/negative ignored)', () => {
        // spec: unusable measurements must be ignored -> only 2 remain -> null
        const ms: Measurement[] = [
            { pos: [0, 0, 1], distance: 1 },
            { pos: [5, 0, 1], distance: 2 },
            { pos: [0, 5, 1], distance: NaN },
            { pos: [5, 5, 1], distance: -1 },
        ];
        expect(multilaterate(ms)).to.equal(null);
    });

    it('returns null when node positions contain NaN/Infinity so that <3 remain', () => {
        const ms: Measurement[] = [
            { pos: [0, 0, 1], distance: 1 },
            { pos: [NaN, 0, 1], distance: 2 },
            { pos: [0, Infinity, 1], distance: 2 },
            { pos: [5, 5, 1], distance: 3 },
        ];
        expect(multilaterate(ms)).to.equal(null);
    });

    it('ignores Infinity distance and still solves exactly with the 3 good ones', () => {
        const truth: Vec3 = [2, 3, 1];
        const ms = exact(flat.slice(0, 3), truth);
        ms.push({ pos: flat[3], distance: Infinity });
        const res = multilaterate(ms);
        expectFiniteResult(res);
        expect(res!.used).to.equal(3);
        expect(res!.position[0]).to.be.closeTo(2, 0.02);
        expect(res!.position[1]).to.be.closeTo(3, 0.02);
    });

    it('ignores a garbage measurement and is not pulled by it (used count excludes it)', () => {
        const truth: Vec3 = [1, 1, 1];
        const ms = exact(flat, truth);
        ms.push({ pos: [2, 2, 1], distance: -5 });
        const res = multilaterate(ms);
        expectFiniteResult(res);
        expect(res!.used).to.equal(4);
    });

    it('does not crash on NaN initial guess and still finds the exact position', () => {
        // An initial value is only a hint; a NaN hint must not poison the result (spec: never NaN for finite measurements).
        const truth: Vec3 = [2, 3, 1];
        const res = multilaterate(exact(flat, truth), [NaN, NaN, NaN]);
        expectFiniteResult(res);
        expect(res!.position[0]).to.be.closeTo(2, 0.02);
        expect(res!.position[1]).to.be.closeTo(3, 0.02);
    });

    it('does not mutate the input measurements', () => {
        const ms = exact(flat, [1, 2, 1]);
        const copy = JSON.parse(JSON.stringify(ms));
        multilaterate(ms, [0, 0, 0]);
        expect(ms).to.deep.equal(copy);
    });
});

describe('ADVERSARIAL positioning => multilaterate exact geometry', () => {
    it('2D: planar flag set and z = mean node height with heights differing < 0.5 m', () => {
        const nodes: Vec3[] = [
            [0, 0, 1.0],
            [5, 0, 1.4],
            [0, 5, 1.2],
            [5, 5, 1.0],
        ];
        // mean height 1.15; spec: z = mean node height in planar mode
        const truth: Vec3 = [2, 2, 1.15];
        const res = multilaterate(exact(nodes, truth));
        expectFiniteResult(res);
        expect(res!.planar).to.equal(true);
        expect(res!.position[2]).to.be.closeTo(1.15, 1e-6);
    });

    it('3 nodes at very different heights still planar (fewer than 4 nodes => 2D)', () => {
        const nodes: Vec3[] = [
            [0, 0, 0],
            [5, 0, 3],
            [0, 5, 1.5],
        ];
        const res = multilaterate(nodes.map(pos => ({ pos, distance: 3 })));
        expectFiniteResult(res);
        expect(res!.planar).to.equal(true);
        expect(res!.position[2]).to.be.closeTo(1.5, 1e-6);
    });

    it('3D: finds a point above the node plane-ish with 5 non-coplanar nodes', () => {
        const truth: Vec3 = [2.2, 3.7, 1.1];
        const res = multilaterate(exact(cube, truth));
        expectFiniteResult(res);
        expect(res!.planar).to.equal(false);
        expect(dist(res!.position, truth)).to.be.lessThan(0.02);
        expect(res!.rmse).to.be.lessThan(0.01);
    });

    it('3D: device outside the convex hull of the nodes', () => {
        const truth: Vec3 = [9, -3, 1.5];
        const res = multilaterate(exact(cube, truth));
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.05);
    });

    it('2D: device exactly on a node (distance 0) is located at that node', () => {
        // Spec: with exact distances the true position must be found with cm accuracy, also
        // "device exactly on a node". The ESPresense distance 0 is a legal finite value >= 0.
        const truth: Vec3 = [5, 0, 1];
        const res = multilaterate(exact(flat, truth));
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.02);
        expect(res!.rmse).to.be.lessThan(0.01);
    });

    it('3D: device exactly on a node (distance 0) is located at that node', () => {
        const truth: Vec3 = cube[3];
        const res = multilaterate(exact(cube, truth));
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.02);
    });

    it('2D: device 10 cm from a node with exact distances (cm accuracy)', () => {
        // Small but nonzero distances are exact here; any clamp of small distances would bias the result.
        const truth: Vec3 = [0.1, 0, 1];
        const res = multilaterate(exact(flat, truth));
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.02);
    });

    it('all distances zero (contradicting) gives finite output', () => {
        const res = multilaterate(flat.map(pos => ({ pos, distance: 0 })));
        expectFiniteResult(res);
    });

    it('nodes 100 m apart, exact distances', () => {
        const nodes: Vec3[] = [
            [0, 0, 1],
            [100, 0, 1],
            [0, 100, 1],
            [100, 100, 1],
        ];
        const truth: Vec3 = [37, 81, 1];
        const res = multilaterate(exact(nodes, truth));
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.05);
    });

    it('very small coordinates (mm-scale room), exact distances', () => {
        const nodes: Vec3[] = [
            [0, 0, 0],
            [0.01, 0, 0],
            [0, 0.01, 0],
        ];
        const truth: Vec3 = [0.004, 0.003, 0];
        const res = multilaterate(exact(nodes, truth));
        expectFiniteResult(res);
        // Accuracy requirement is in absolute cm: easy to meet, mainly checks for no NaN/no explosion.
        expect(dist(res!.position, truth)).to.be.lessThan(0.01);
    });

    it('large offset coordinates (nodes around x=10000)', () => {
        const nodes = flat.map(p => [p[0] + 10000, p[1] + 10000, p[2]] as Vec3);
        const truth: Vec3 = [10002, 10001, 1];
        const res = multilaterate(exact(nodes, truth));
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.05);
    });

    it('far away initial guess still converges', () => {
        const truth: Vec3 = [2, 3, 1];
        const res = multilaterate(exact(flat, truth), [1e6, -1e6, 50]);
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.05);
    });

    it('initial guess exactly on a node does not produce NaN (gradient singularity)', () => {
        const truth: Vec3 = [2, 3, 1];
        const res = multilaterate(exact(flat, truth), [0, 0, 1]);
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.05);
    });

    it('initial guess at the centroid (symmetric start) converges', () => {
        const truth: Vec3 = [1, 4, 1];
        const res = multilaterate(exact(flat, truth), [2.5, 2.5, 1]);
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.05);
    });
});

describe('ADVERSARIAL positioning => multilaterate degenerate geometry', () => {
    it('collinear nodes: finite output, residual consistent', () => {
        const nodes: Vec3[] = [
            [0, 0, 1],
            [2, 0, 1],
            [4, 0, 1],
            [6, 0, 1],
        ];
        const truth: Vec3 = [3, 2, 1];
        // WHY: with exact distances there is a solution with residual 0 (y = +2 or -2). The default start point
        // (on the node line) is a saddle point of the cost function; staying there (y = 0, rmse ~ 1 m) is a wrong
        // result, not an ambiguity. Nodes along a hallway are a realistic layout.
        const res = multilaterate(exact(nodes, truth));
        expectFiniteResult(res);
        // Mirror ambiguity (y=+2 / -2) is fine; distance to the line must be right.
        expect(res!.position[0]).to.be.closeTo(3, 0.05);
        expect(Math.abs(res!.position[1])).to.be.closeTo(2, 0.05);
    });

    it('all nodes at the same position: finite output', () => {
        const p: Vec3 = [1, 1, 1];
        const res = multilaterate([
            { pos: p, distance: 2 },
            { pos: [1, 1, 1], distance: 2 },
            { pos: [1, 1, 1], distance: 2 },
            { pos: [1, 1, 1], distance: 2 },
        ]);
        expectFiniteResult(res);
    });

    it('duplicate node positions with conflicting distances: finite, rmse > 0', () => {
        const res = multilaterate([
            { pos: [0, 0, 1], distance: 1 },
            { pos: [0, 0, 1], distance: 3 },
            { pos: [5, 0, 1], distance: 4 },
            { pos: [0, 5, 1], distance: 4 },
        ]);
        expectFiniteResult(res);
        // A single point cannot be at 1 m and 3 m from the same node.
        expect(res!.rmse).to.be.greaterThan(0.1);
    });

    it('4 coplanar but tilted nodes (heights differ > 0.5 m): finite, consistent solution (mirror allowed)', () => {
        // Nodes lie in the plane z = 0.3 * x + 1. With exact distances any correct solver finds either the true
        // point or its mirror image across the plane; both have ~0 residual.
        const nodes: Vec3[] = [
            [0, 0, 1],
            [5, 0, 2.5],
            [0, 5, 1],
            [5, 5, 2.5],
        ];
        const truth: Vec3 = [2, 2, 0.5];
        const res = multilaterate(exact(nodes, truth));
        expectFiniteResult(res);
        expect(res!.rmse).to.be.lessThan(0.05);
    });

    it('heights differ by exactly 0.49 m with 4 nodes -> planar', () => {
        const nodes: Vec3[] = [
            [0, 0, 1],
            [5, 0, 1.49],
            [0, 5, 1],
            [5, 5, 1.2],
        ];
        const res = multilaterate(nodes.map(pos => ({ pos, distance: 3 })));
        expectFiniteResult(res);
        expect(res!.planar).to.equal(true);
    });

    it('huge distances (1e9 m) give finite output', () => {
        const res = multilaterate(flat.map(pos => ({ pos, distance: 1e9 })));
        expectFiniteResult(res);
    });

    it('mixed huge and tiny distances give finite output', () => {
        // WHY: spec "Output must never contain NaN/Infinity for any finite input"; Number.MAX_VALUE is finite.
        // Severity cosmetic: such distances do not occur in practice (squared residual overflows to Infinity).
        const res = multilaterate([
            { pos: flat[0], distance: 1e-12 },
            { pos: flat[1], distance: 1e12 },
            { pos: flat[2], distance: 1e-300 },
            { pos: flat[3], distance: Number.MAX_VALUE },
        ]);
        expectFiniteResult(res);
    });

    it('inconsistent distances (sum of two smaller than node separation) give finite output and rmse > 0', () => {
        const res = multilaterate([
            { pos: [0, 0, 1], distance: 0.5 },
            { pos: [10, 0, 1], distance: 0.5 },
            { pos: [5, 10, 1], distance: 0.5 },
        ]);
        expectFiniteResult(res);
        expect(res!.rmse).to.be.greaterThan(1);
    });

    it('rmse equals root mean square of distance residuals of the returned position', () => {
        // Spec: rmse = root mean square of distance residuals in metres. Check against the returned position.
        const ms: Measurement[] = [
            { pos: [0, 0, 1], distance: 3 },
            { pos: [5, 0, 1], distance: 2.5 },
            { pos: [0, 5, 1], distance: 4.1 },
            { pos: [5, 5, 1], distance: 3.3 },
        ];
        const res = multilaterate(ms)!;
        const resid = ms.map(m => dist(m.pos, res.position) - m.distance);
        const rms = Math.sqrt(resid.reduce((a, r) => a + r * r, 0) / resid.length);
        // Accept a weighted RMS too, but it must be in the same ballpark (not 0, not 10x off).
        expect(res.rmse).to.be.within(rms * 0.3, rms * 3 + 1e-9);
    });

    it('10000 measurements does not hang (< 2 s)', function () {
        this.timeout(5000);
        const truth: Vec3 = [3, 4, 1.2];
        const ms: Measurement[] = [];
        for (let i = 0; i < 10000; i++) {
            const pos: Vec3 = [Math.cos(i) * 10, Math.sin(i) * 10, (i % 3) * 1.1];
            ms.push({ pos, distance: dist(pos, truth) });
        }
        const t = Date.now();
        const res = multilaterate(ms);
        expect(Date.now() - t).to.be.lessThan(2000);
        expectFiniteResult(res);
        expect(dist(res!.position, truth)).to.be.lessThan(0.05);
    });
});

describe('ADVERSARIAL positioning => PositionFilter', () => {
    it('position is null before first update and first update returns the measurement exactly', () => {
        const f = new PositionFilter();
        expect(f.position).to.equal(null);
        const out = f.update([1.5, -2, 0.7], 0.4, 1000);
        expect(out).to.deep.equal([1.5, -2, 0.7]);
        expect(f.position).to.deep.equal([1.5, -2, 0.7]);
    });

    it('returned array is not an alias of internal state (mutating it does not change the filter)', () => {
        const f = new PositionFilter();
        const out = f.update([1, 1, 1], 0.2, 1000);
        out[0] = 999;
        expect(f.position![0]).to.equal(1);
    });

    it('caller input array mutation after update does not change the filter', () => {
        const f = new PositionFilter();
        const z: Vec3 = [1, 1, 1];
        f.update(z, 0.2, 1000);
        z[0] = 999;
        expect(f.position![0]).to.equal(1);
    });

    it('rmse = 0 does not produce NaN', () => {
        const f = new PositionFilter();
        f.update([0, 0, 0], 0, 0);
        const out = f.update([1, 1, 1], 0, 1000);
        expectFiniteVec(out);
    });

    it('NaN rmse does not produce NaN', () => {
        // WHY: spec explicitly: "Must not produce NaN for ... NaN rmse". Once NaN the filter stays NaN forever.
        const f = new PositionFilter();
        f.update([0, 0, 0], NaN, 0);
        const out = f.update([1, 1, 1], NaN, 1000);
        expectFiniteVec(out);
        const out2 = f.update([1, 1, 1], 0.5, 2000);
        expectFiniteVec(out2);
    });

    it('Infinity / negative rmse do not produce NaN', () => {
        const f = new PositionFilter();
        f.update([0, 0, 0], 0.5, 0);
        expectFiniteVec(f.update([1, 1, 1], Infinity, 1000));
        expectFiniteVec(f.update([1, 1, 1], -3, 2000));
        expectFiniteVec(f.update([1, 1, 1], 0.5, 3000));
    });

    it('identical timestamps do not produce NaN', () => {
        const f = new PositionFilter();
        f.update([0, 0, 0], 0.5, 1000);
        const a = f.update([1, 0, 0], 0.5, 1000);
        const b = f.update([1, 0, 0], 0.5, 1000);
        expectFiniteVec(a);
        expectFiniteVec(b);
    });

    it('timestamps going backwards do not produce NaN or negative variance blow-up', () => {
        const f = new PositionFilter();
        f.update([0, 0, 0], 0.5, 100_000);
        for (let i = 0; i < 50; i++) {
            const out = f.update([1, 0, 0], 0.5, 100_000 - i * 10_000);
            expectFiniteVec(out);
            // The estimate must stay between old position and the measurement (convex combination).
            expect(out[0]).to.be.within(-1e-9, 1 + 1e-9);
        }
    });

    it('rmse=0 with zero minMeasurementNoise and zero process noise at same ts does not give NaN', () => {
        // Edge: all variances 0 -> 0/0 in Kalman gain. Output must still be finite (spec: never NaN).
        // Severity cosmetic: the noise parameters are not user-configurable at the moment.
        const f = new PositionFilter(0, 0);
        f.update([0, 0, 0], 0, 1000);
        const out = f.update([1, 1, 1], 0, 1000);
        expectFiniteVec(out);
    });

    it('single outlier is damped (moves less than half way)', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 20; i++) {
            f.update([0, 0, 0], 0.3, (t += 1000));
        }
        const out = f.update([10, 0, 0], 0.3, (t += 1000));
        expect(out[0]).to.be.lessThan(5);
    });

    it('outlier then back: returns close to original', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 20; i++) {
            f.update([0, 0, 0], 0.3, (t += 1000));
        }
        f.update([10, 0, 0], 0.3, (t += 1000));
        let out: Vec3 = [0, 0, 0];
        for (let i = 0; i < 10; i++) {
            out = f.update([0, 0, 0], 0.3, (t += 1000));
        }
        expect(Math.abs(out[0])).to.be.lessThan(1);
    });

    it('sustained move (1 Hz updates) is followed within ~20 s', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 60; i++) {
            f.update([0, 0, 0], 0.3, (t += 1000));
        }
        let out: Vec3 = [0, 0, 0];
        for (let i = 0; i < 20; i++) {
            out = f.update([5, 5, 0], 0.3, (t += 1000));
        }
        expect(out[0]).to.be.closeTo(5, 0.5);
        expect(out[1]).to.be.closeTo(5, 0.5);
    });

    it('sustained move is followed within ~20 s even after a very long stationary phase (1 h at 1 Hz)', () => {
        // Variance must not collapse so far that the filter becomes "stuck" after long rest.
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 3600; i++) {
            f.update([0, 0, 0], 0.1, (t += 1000));
        }
        let out: Vec3 = [0, 0, 0];
        for (let i = 0; i < 20; i++) {
            out = f.update([5, 0, 0], 0.1, (t += 1000));
        }
        expect(out[0]).to.be.closeTo(5, 0.5);
    });

    it('sustained move with sparse updates (every 5 s) is followed within ~20 s', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 20; i++) {
            f.update([0, 0, 0], 0.3, (t += 5000));
        }
        let out: Vec3 = [0, 0, 0];
        for (let i = 0; i < 5; i++) {
            out = f.update([4, 0, 0], 0.3, (t += 5000));
        }
        expect(out[0]).to.be.closeTo(4, 0.6);
    });

    it('sustained move with high rmse (2 m) still followed within ~20 s at 1 Hz', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 30; i++) {
            f.update([0, 0, 0], 2, (t += 1000));
        }
        let out: Vec3 = [0, 0, 0];
        for (let i = 0; i < 20; i++) {
            out = f.update([5, 0, 0], 2, (t += 1000));
        }
        // Spec: "sustained moves are followed within ~20 s"; allow 1 m slack.
        expect(out[0]).to.be.greaterThan(4);
    });

    it('gap > 5 min resets to the new measurement', () => {
        const f = new PositionFilter();
        f.update([0, 0, 0], 0.3, 0);
        f.update([0, 0, 0], 0.3, 1000);
        const out = f.update([7, 8, 9], 0.3, 1000 + 5 * 60_000 + 1);
        expect(out).to.deep.equal([7, 8, 9]);
    });

    it('gap of exactly 4 min does NOT reset (still filtered)', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 10; i++) {
            f.update([0, 0, 0], 0.3, (t += 1000));
        }
        const out = f.update([7, 0, 0], 0.3, t + 4 * 60_000);
        // After 4 min of process noise the filter may follow strongly, but not reset to exact value
        // is not mandated; only check it is finite and in range.
        expectFiniteVec(out);
        expect(out[0]).to.be.within(0, 7);
    });

    it('large backward time jump (> 5 min backwards) does not produce NaN', () => {
        const f = new PositionFilter();
        f.update([1, 1, 1], 0.3, 10_000_000);
        const out = f.update([2, 2, 2], 0.3, 0);
        expectFiniteVec(out);
    });

    it('NaN measurement does not poison the filter', () => {
        // Spec for filter does not explicitly cover NaN z, but "must not produce NaN" in general: a NaN
        // measurement may be ignored or rejected, but subsequent outputs must be finite.
        const f = new PositionFilter();
        f.update([1, 1, 1], 0.3, 1000);
        try {
            f.update([NaN, 1, 1], 0.3, 2000);
        } catch {
            // throwing is acceptable
        }
        const out = f.update([1, 1, 1], 0.3, 3000);
        expectFiniteVec(out);
        // UNSURE: spec does not explicitly define NaN measurements for the filter.
    });

    it('NaN timestamp does not produce NaN output', () => {
        const f = new PositionFilter();
        f.update([1, 1, 1], 0.3, 1000);
        const out = f.update([2, 2, 2], 0.3, NaN);
        expectFiniteVec(out);
        const out2 = f.update([2, 2, 2], 0.3, 3000);
        expectFiniteVec(out2);
        // UNSURE: NaN timestamps are not explicitly in the spec; included because Date.parse() of bad input yields NaN.
    });
});

describe('ADVERSARIAL positioning => median', () => {
    it('empty -> NaN', () => {
        expect(Number.isNaN(median([]))).to.equal(true);
    });
    it('single value', () => {
        expect(median([42])).to.equal(42);
    });
    it('even count -> mean of the two middle values', () => {
        expect(median([1, 2, 3, 4])).to.equal(2.5);
    });
    it('unsorted input with negatives', () => {
        expect(median([5, -3, 0, 100, -50])).to.equal(0);
    });
    it('numeric (not lexicographic) sort', () => {
        // Default Array.prototype.sort is lexicographic: [10, 9, 1] -> [1, 10, 9] -> median 10 (wrong).
        expect(median([10, 9, 1])).to.equal(9);
        expect(median([-80, -9, -100, -10])).to.equal((-80 + -10) / 2);
    });
    it('does not mutate the input', () => {
        const a = [3, 1, 2];
        median(a);
        expect(a).to.deep.equal([3, 1, 2]);
    });
    it('duplicates', () => {
        expect(median([2, 2, 2, 1])).to.equal(2);
    });
    it('Infinity values', () => {
        expect(median([Infinity, 1, -Infinity])).to.equal(1);
    });
    it('large arrays', () => {
        const a = Array.from({ length: 100001 }, (_, i) => 100000 - i);
        expect(median(a)).to.equal(50000);
    });
});
