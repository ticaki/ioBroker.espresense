import { expect } from 'chai';
import { LinkStats } from './link-stats';

const HOUR = 3_600_000;
const T = 500_000 * HOUR;

function fill(stats: LinkStats, values: number[], t = T, sender = 'node_a', receiver = 'b'): void {
    values.forEach((v, i) => stats.add(sender, receiver, v, t + i * 1000));
}

describe('link-stats', () => {
    it('mean of the middle half: single strong dips have no effect', () => {
        const stats = new LinkStats(12);
        fill(stats, [-70, -70, -70, -71, -71, -71, -70, -70, -71, -71, -95, -99]);
        const calm = new LinkStats(12);
        fill(calm, [-70, -70, -70, -71, -71, -71, -70, -70, -71, -71, -71, -71]);
        const [disturbed] = stats.take(T + HOUR);
        // four readings of -71 and two of -70, the two dips do not shift it
        expect(disturbed).to.deep.equal({ sender: 'node_a', receiver: 'b', rssi: -70.7, n: 12 });
        expect(calm.take(T + HOUR)[0].rssi).to.equal(-70.7);
    });

    it('shares of a step at the borders of the quarters', () => {
        const stats = new LinkStats(12);
        // 14 readings: the middle half is from 3.5 to 10.5
        fill(stats, [...Array(7).fill(-60), ...Array(7).fill(-62)]);
        expect(stats.take(T + HOUR)[0].rssi).to.equal(-61);
        fill(stats, [...Array(5).fill(-60.4), ...Array(9).fill(-62)], T + HOUR);
        // 1.5 readings of -60.4 and 5.5 of -62
        expect(stats.take(T + 2 * HOUR)[0].rssi).to.equal(-61.7);
    });

    it('only hours that are over, each one once', () => {
        const stats = new LinkStats(12);
        fill(stats, Array(12).fill(-50));
        expect(stats.take(T + HOUR - 1)).to.deep.equal([]);
        fill(stats, Array(13).fill(-80), T + HOUR);
        expect(stats.take(T + HOUR + 60_000).map(h => [h.rssi, h.n])).to.deep.equal([[-50, 12]]);
        expect(stats.take(T + HOUR + 60_000)).to.deep.equal([]);
        expect(stats.take(T + 2 * HOUR).map(h => [h.rssi, h.n])).to.deep.equal([[-80, 13]]);
    });

    it('an hour with fewer than 40 readings is discarded', () => {
        const stats = new LinkStats();
        fill(stats, Array(39).fill(-50));
        expect(stats.take(T + HOUR)).to.deep.equal([]);
        fill(stats, [-50], T);
        expect(stats.take(T + HOUR)).to.deep.equal([]);
    });

    it('every direction is a link of its own, silent ones are removed', () => {
        const stats = new LinkStats(12);
        fill(stats, Array(12).fill(-50), T, 'node_a', 'b');
        fill(stats, Array(12).fill(-60), T, 'node_b', 'a');
        expect(stats.take(T + HOUR).map(h => h.rssi)).to.deep.equal([-50, -60]);
        expect(stats.size).to.equal(2);
        stats.take(T + 2 * HOUR);
        expect(stats.size).to.equal(0);
    });

    it('at most 500 links', () => {
        const stats = new LinkStats(12);
        for (let i = 0; i < 600; i++) {
            fill(stats, [-50], T, `node_${i}`);
        }
        expect(stats.size).to.equal(500);
    });

    it('values that are no signal level are ignored', () => {
        const stats = new LinkStats(12);
        fill(stats, [NaN, Infinity, -128, 20, 127]);
        expect(stats.size).to.equal(0);
        fill(stats, [...Array(11).fill(-127), 19.9, NaN]);
        expect(stats.take(T + HOUR)[0]).to.include({ rssi: -127, n: 12 });
    });
});
