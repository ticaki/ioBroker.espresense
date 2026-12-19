import { expect } from 'chai';
import { RssiFilter, rssiToDistance, weightedMedian, weightedVariance } from './rssi-filter';
import { median } from './positioning';

/**
 * Deterministic random numbers.
 *
 * @param seed start value
 */
function random(seed: number): () => number {
    return () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    };
}

describe('rssi-filter', () => {
    it('distance: example of the specification', () => {
        expect(rssiToDistance(-65, -75, 2.7)).to.be.closeTo(2.35, 0.01);
        expect(rssiToDistance(-59, -59, 2.7)).to.equal(1);
    });

    it('weighted median equals the plain one for equal weights', () => {
        const rnd = random(1);
        for (let i = 1; i < 40; i++) {
            const values = Array.from({ length: i }, () => Math.round(rnd() * 20));
            expect(weightedMedian(values.map(value => ({ value, weight: 1 })))).to.equal(median(values));
        }
        expect(
            weightedMedian([
                { value: -50, weight: 1 },
                { value: -70, weight: 5 },
            ]),
        ).to.equal(-70);
        expect(weightedMedian([])).to.be.NaN;
    });

    it('variance', () => {
        expect(weightedVariance([{ value: 1, weight: 3 }])).to.equal(0);
        expect(
            weightedVariance([
                { value: 0, weight: 1 },
                { value: 2, weight: 1 },
            ]),
        ).to.equal(1);
    });

    it('lying device: within about 1 dB with noise and outliers of 12 dB', () => {
        const rnd = random(7);
        const gauss = (): number => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
        const filter = new RssiFilter(15000);
        const values: number[] = [];
        for (let i = 0; i < 1200; i++) {
            let rssi = -70 + gauss() * 2;
            if (rnd() < 0.1) {
                rssi += rnd() < 0.5 ? 12 : -12;
            }
            filter.add({ t: i * 1000, rssi: Math.round(rssi), n: 1 + Math.floor(rnd() * 5) });
            if (i > 30) {
                values.push(filter.value);
            }
        }
        const outside = values.filter(v => Math.abs(v + 70) > 1).length / values.length;
        expect(outside, `share outside of 1 dB: ${outside}`).to.be.lessThan(0.05);
        expect(Math.max(...values.map(v => Math.abs(v + 70)))).to.be.lessThan(2);
    });

    for (const step of [8, 12, -8, -20]) {
        it(`jump by ${step} dB is taken over in about half a window`, () => {
            const filter = new RssiFilter(15000);
            for (let t = 0; t < 30000; t += 1000) {
                filter.add({ t, rssi: -70, n: 4 });
            }
            let reached = 0;
            for (let t = 30000; t < 60000 && !reached; t += 1000) {
                filter.add({ t, rssi: -70 + step, n: 4 });
                if (Math.abs(filter.value - (-70 + step)) < 1.5) {
                    reached = t - 30000;
                }
            }
            expect(reached).to.be.within(4000, 9500);
        });
    }

    it('mean interval of the packets', () => {
        const filter = new RssiFilter(15000);
        filter.add({ t: 0, rssi: -70, n: 5 });
        expect(filter.interval(1000)).to.equal(200);
        filter.add({ t: 1000, rssi: -70, n: 4 });
        filter.add({ t: 3000, rssi: -70, n: 6 });
        expect(filter.interval(1000)).to.equal(300);
    });

    it('values that arrive late are sorted in, old ones leave the window', () => {
        const filter = new RssiFilter(10000);
        filter.add({ t: 20000, rssi: -60, n: 1 });
        filter.add({ t: 19000, rssi: -62, n: 1 });
        filter.add({ t: 1000, rssi: -99, n: 9 });
        expect(filter.median).to.equal(-61);
    });
});
