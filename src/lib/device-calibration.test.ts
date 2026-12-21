import { expect } from 'chai';
import type { Signals } from './fingerprint';
import { offsetBetween, parseCalibrations, summary } from './device-calibration';

const at = (values: (number | null)[]): Signals =>
    Object.fromEntries(
        values.map((v, i) => [`r${i}`, v === null ? { heard: false } : { heard: true, rssi: v, sd: 1, n: 20 }]),
    );

describe('device-calibration', () => {
    it('mean and spread over the 8 positions, receivers that hear it in most of them', () => {
        const steps = [0, 1, 2, 3, 4, 5, 6, 7].map(i => at([-60 + (i % 2 ? 2 : -2), -70, i < 3 ? null : -80, -90]));
        expect(summary(steps.slice(0, 7))).to.deep.equal({});
        const { signature, spread } = summary(steps);
        expect(signature).to.deep.equal({ r0: -60, r1: -70, r3: -90 });
        expect(spread).to.be.closeTo(Math.sqrt(4 / 3), 0.1);
        // heard by too few receivers
        expect(summary(steps.map(() => at([-60, -70, null, null])))).to.deep.equal({});
    });

    it('offset between two devices, stored data is checked', () => {
        expect(offsetBetween({ a: -60, b: -70, c: -80 }, { a: -55, b: -66, c: -74, d: -90 })).to.equal(-5);
        expect(offsetBetween({ a: -60, b: -70 }, { a: -55, b: -66 })).to.equal(undefined);
        const steps = [0, 1, 2, 3, 4, 5, 6, 7].map(() => at([-60, -70, -80]));
        const parsed = parseCalibrations({
            phone: { steps, time: 5 },
            broken: { steps: 'x' },
            half: { steps: [steps[0]] },
        });
        expect(Object.keys(parsed)).to.deep.equal(['phone', 'half']);
        expect(parsed.phone.signature).to.deep.equal({ r0: -60, r1: -70, r2: -80 });
        expect(parsed.half.steps.filter(s => s)).to.have.length(1);
        expect(parsed.half.signature).to.equal(undefined);
    });
});
