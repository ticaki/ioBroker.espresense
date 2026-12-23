import { expect } from 'chai';
import { basesOf, conversionOf, pointsFor, type DevicePoint } from './extrapolate';

let time = 0;
const point = (id: string, device: string, room: string, x: number, values: number[]): DevicePoint => ({
    id,
    device,
    room,
    x,
    y: 0,
    time: ++time,
    signals: Object.fromEntries(
        values.map((v, i) => [`r${i}`, Number.isNaN(v) ? { heard: false } : { heard: true, rssi: v, sd: 1, n: 20 }]),
    ),
});
const rssi = (p: DevicePoint | undefined): (number | undefined)[] =>
    Object.values(p?.signals ?? {}).map(s => (s.heard ? s.rssi : undefined));

describe('extrapolate', () => {
    it('a base converts the other points of the device, a real measurement wins', () => {
        const points = [
            point('a1', 'phone', 'living', 1, [-60, -70, -80]),
            point('a2', 'phone', 'living', 3, [-62, -72, NaN]),
            point('b1', 'phone', 'kitchen', 8, [-80, -60, -75]),
            // the tablet at exactly the place of a1: 5 dB quieter at r0, 2 at r1, 8 at r2
            point('t1', 'tab', 'living', 1, [-65, -72, -88]),
        ];
        expect(basesOf(points, 'phone', 'tab').map(b => b.diff)).to.deep.equal([{ r0: -5, r1: -2, r2: -8 }]);
        const { points: forTab, converted } = pointsFor(points, 'tab');
        expect(converted).to.equal(2);
        expect(forTab.find(p => p.id === 'a1~tab')).to.equal(undefined);
        // one value for all receivers: the mean difference of the base, -5 dB
        expect(rssi(forTab.find(p => p.id === 'a2~tab'))).to.deep.equal([-67, -77, undefined]);
        // no base in the kitchen: the first base of all
        expect(rssi(forTab.find(p => p.id === 'b1~tab'))).to.deep.equal([-85, -65, -80]);
        // the other way round: the tablet has no point of its own left for the phone
        expect(pointsFor(points, 'phone').converted).to.equal(0);
        // a moved point is no base any more
        expect(pointsFor([...points.slice(0, 3), { ...points[3], x: 1.3 }], 'tab').converted).to.equal(0);
        // a device without bases compares with the points as they are
        expect(pointsFor(points, 'watch')).to.deep.include({ converted: 0 });
    });

    it('the base of the own room, with three bases the median if it predicts better', () => {
        const rooms = ['living', 'kitchen', 'bath', 'hall'];
        const pairs = (diffs: number[][]): DevicePoint[] =>
            diffs.flatMap((d, i) => [
                point(`p${i}`, 'phone', rooms[i], i * 3, [-60, -70, -80]),
                point(`t${i}`, 'tab', rooms[i], i * 3, [-60 + d[0], -70 + d[1], -80 + d[2]]),
            ]);
        // one difference everywhere, with noise: one value for all receivers
        const noisy = pairs([
            [-4, -7, -5],
            [-7, -4, -6],
            [-5, -5, -3],
            [-6, -6, -7],
        ]);
        expect(['room', 'median']).to.include(conversionOf(noisy, 'phone', 'tab')?.method);
        // every room different, two bases per room: per room
        const roomwise = [
            ...pairs([
                [-1, -1, -1],
                [-12, -12, -12],
                [-1, -1, -1],
                [-12, -12, -12],
            ]).map(p => ({ ...p, room: p.id.endsWith('0') || p.id.endsWith('2') ? 'living' : 'kitchen' })),
            point('k2', 'phone', 'kitchen', 4, [-61, -71, -81]),
        ];
        expect(conversionOf(roomwise, 'phone', 'tab')?.method).to.equal('room');
        expect(rssi(pointsFor(roomwise, 'tab').points.find(p => p.id === 'k2~tab'))).to.deep.equal([-73, -83, -93]);
        // fewer than three bases: always per room
        expect(conversionOf(noisy.slice(0, 4), 'phone', 'tab')?.method).to.equal('room');
    });
});

describe('extrapolate: places of walks', () => {
    it('are no base, are converted and are not replaced by a measurement at the same place', () => {
        const walked = (id: string, device: string, x: number): DevicePoint => ({
            ...point(id, device, 'living', x, [-50, -60, -70]),
            walk: 'w1',
        });
        const points = [
            point('a1', 'phone', 'living', 1, [-60, -70, -80]),
            point('t1', 'tab', 'living', 1, [-65, -75, -85]),
            walked('w1:0', 'phone', 1),
            walked('w2:0', 'tab', 3),
        ];
        expect(basesOf(points, 'phone', 'tab')).to.have.length(1);
        expect(rssi(pointsFor(points, 'tab').points.find(p => p.id === 'w1:0~tab'))).to.deep.equal([-55, -65, -75]);
        expect(basesOf([points[0], points[3]], 'phone', 'tab')).to.deep.equal([]);
    });
});
