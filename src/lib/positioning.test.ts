import { expect } from 'chai';
import { multilaterate, PositionFilter, median, type Vec3 } from './positioning';

const nodes: Vec3[] = [
    [0, 0, 1],
    [4, 0, 1],
    [0.63, 4.96, 1],
];

function dist(a: Vec3, b: Vec3): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

describe('positioning => multilaterate', () => {
    it('returns null with fewer than 3 measurements', () => {
        expect(multilaterate([{ pos: nodes[0], distance: 1 }])).to.equal(null);
    });

    it('finds the exact position with 3 coplanar nodes (2D)', () => {
        const truth: Vec3 = [1.5, 2, 1];
        const res = multilaterate(nodes.map(pos => ({ pos, distance: dist(pos, truth) })))!;
        expect(res.planar).to.equal(true);
        expect(res.position[0]).to.be.closeTo(1.5, 0.01);
        expect(res.position[1]).to.be.closeTo(2, 0.01);
        expect(res.rmse).to.be.lessThan(0.01);
    });

    it('stays stable with noisy distances', () => {
        const truth: Vec3 = [2, 1, 1];
        const noisy = nodes.map((pos, i) => ({ pos, distance: dist(pos, truth) * [1.15, 0.9, 1.1][i] }));
        const res = multilaterate(noisy)!;
        expect(dist(res.position, truth)).to.be.lessThan(0.6);
        expect(res.rmse).to.be.greaterThan(0);
    });

    it('solves 3D with 4 non-coplanar nodes', () => {
        const n4: Vec3[] = [...nodes, [2, 2, 3]];
        const truth: Vec3 = [1, 1, 2];
        const res = multilaterate(n4.map(pos => ({ pos, distance: dist(pos, truth) })))!;
        expect(res.planar).to.equal(false);
        expect(dist(res.position, truth)).to.be.lessThan(0.05);
    });

    it('handles a device sitting on a node', () => {
        const res = multilaterate([
            { pos: nodes[0], distance: 0.06 },
            { pos: nodes[1], distance: 4 },
            { pos: nodes[2], distance: 5 },
        ])!;
        expect(dist(res.position, nodes[0])).to.be.lessThan(0.5);
    });
});

describe('positioning => PositionFilter', () => {
    it('damps a single outlier', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 10; i++) {
            f.update([1, 1, 1], 0.3, (t += 1000));
        }
        const out = f.update([5, 5, 1], 0.3, (t += 1000));
        expect(out[0]).to.be.lessThan(3);
    });

    it('follows a real move after a while', () => {
        const f = new PositionFilter();
        let t = 0;
        f.update([0, 0, 0], 0.3, t);
        let out: Vec3 = [0, 0, 0];
        for (let i = 0; i < 20; i++) {
            out = f.update([3, 0, 0], 0.3, (t += 1000));
        }
        expect(out[0]).to.be.closeTo(3, 0.2);
    });
});

describe('positioning => PositionFilter move detection', () => {
    it('jumps to a sustained move after two consistent readings', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 10; i++) {
            f.update([3.7, 0, 0], 2, (t += 5000)); // inconsistent fit (rmse 2 m) while lying on a node
        }
        const first = f.update([1.9, 0.8, 0], 0.1, (t += 5000));
        expect(first[0]).to.be.greaterThan(2.2); // first far reading is only partly trusted
        const second = f.update([2.0, 1.1, 0], 0.1, (t += 5000));
        expect(second[0]).to.be.closeTo(1.95, 0.05);
        expect(second[1]).to.be.closeTo(0.95, 0.05);
    });

    it('does not jump for two far readings in different places (noise)', () => {
        const f = new PositionFilter();
        let t = 0;
        for (let i = 0; i < 10; i++) {
            f.update([1, 1, 0], 0.5, (t += 1000));
        }
        f.update([4, 1, 0], 0.5, (t += 1000));
        const out = f.update([1, 4, 0], 0.5, (t += 1000));
        expect(Math.hypot(out[0] - 1, out[1] - 1)).to.be.lessThan(2);
    });

    it('caps the measurement noise so a bad fit does not freeze the filter', () => {
        const f = new PositionFilter();
        let t = 0;
        f.update([0, 0, 0], 10, t);
        const out = f.update([0.8, 0, 0], 10, (t += 5000)); // below move threshold, normal update
        expect(out[0]).to.be.greaterThan(0.3);
    });
});

describe('positioning => median', () => {
    it('works for odd and even counts', () => {
        expect(median([3, 1, 2])).to.equal(2);
        expect(median([4, 1, 3, 2])).to.equal(2.5);
        expect(Number.isNaN(median([]))).to.equal(true);
    });
});
