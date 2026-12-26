import { expect } from 'chai';
import { FingerprintModel, type LearnedPoint, type Signals } from './fingerprint';
import { insidePolygon, placeHouse, readHouse, type House, type Point } from './house-plan';
import { testPlan } from './house-plan.test';
import { defaultLevel, gridOf, planCache, WallModel, type ObstacleLevel, type ReceiverPlace } from './wall-model';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Radio, random, randomFlat, asPlan } = require('../../test/radio-simulation.js');

const fixed = (plan: unknown): House => placeHouse(readHouse(plan, 'main', 'eg'), { x: 0, y: 0, turns: 0 });
const at = (id: string, x: number, y: number): ReceiverPlace => ({ id, place: { x, y } });

describe('wall-model', () => {
    const house = fixed(testPlan());
    const level = (receivers: ReceiverPlace[], place: Point, h = house): number =>
        new WallModel(h, receivers, []).expected(place)[receivers[0].id].rssi;

    it('every obstacle weakens, a slanting way through a wall costs more, a door little', () => {
        const free = { ...house, walls: [], openings: [], obstacles: [] };
        // bathroom (y < 2.5) to hallway (y > 2.5); the door is at x = 2.55..3.45
        const loss = (from: Point, to: Point): number =>
            level([at('r', ...from)], to, free) - level([at('r', ...from)], to);
        expect(loss([5, 1.5], [5, 2])).to.equal(0);
        const straight = loss([5, 1.5], [5, 3.5]);
        expect(straight).to.be.within(2, 5);
        expect(loss([5, 1.5], [8, 3.5])).to.be.greaterThan(1.5 * straight);
        expect(loss([3, 1.5], [3, 3.5])).to.be.within(0.5, straight - 0.5);
        // through the wardrobe in the living room
        expect(loss([2, 5], [4, 5])).to.be.within(3, 8);
    });

    it('furniture: usual class and classified by the user', () => {
        expect(defaultLevel('wardrobe')).to.equal('normal');
        expect(defaultLevel('fridge_smart')).to.equal('full');
        const value = (levels: Record<string, ObstacleLevel>): number =>
            new WallModel(house, [at('r', 2, 5)], [], levels).expected([4, 5]).r.rssi;
        expect(value({ f1: 'empty' })).to.be.greaterThan(value({}));
        expect(value({ f1: 'full' })).to.be.lessThan(value({}) - 4);
    });

    it('is right at the learned points and uncertain far away', () => {
        const receivers = [at('a', 0.1, 5), at('b', 9.9, 5), { id: 'c' }];
        const point = (id: string, x: number, y: number, values: number[]): LearnedPoint => ({
            id,
            room: 'r1',
            x,
            y,
            signals: Object.fromEntries(
                values.map((rssi, i) => [receivers[i].id, { heard: true, rssi, sd: 2, n: 60 }]),
            ),
        });
        const model = new WallModel(house, receivers, [
            point('1', 1, 6, [-50, -78, -60]),
            point('2', 5, 6, [-64, -66, -75]),
        ]);
        const near = model.expected([1, 6]);
        expect(near.a.rssi).to.be.closeTo(-50, 2.5);
        expect(near.b.rssi).to.be.closeTo(-78, 2.5);
        // no position known: only what was learned
        expect(near.c.rssi).to.be.closeTo(-60, 2.5);
        const far = model.expected([9, 1]);
        expect(far.a.variance).to.be.greaterThan(4 * near.a.variance);
        expect(far.a.hidden).to.be.greaterThan(4 * near.a.hidden);
    });

    it('models of the same plan share what they calculated, a receiver that hangs elsewhere is calculated again', () => {
        const rooms = house.rooms.map(room => ({ id: room.id, room }));
        const cells = (x: number, cache = planCache()): unknown =>
            new WallModel(house, [at('a', x, 5), at('b', 9.9, 5)], [], {}, cache).cells(rooms);
        const shared = planCache();
        for (const x of [0.1, 0.1, 3, 0.1]) {
            expect(cells(x, shared)).to.deep.equal(cells(x));
        }
        expect(cells(3, shared)).to.not.deep.equal(cells(0.1, shared));
        for (const [room, sizes] of shared.grids) {
            // the second receiver never moved
            expect(sizes.get(0.5)?.features.size, room.id).to.equal(3);
        }
    });

    it('few or contradictory points do not produce nonsense', () => {
        const receivers = [at('a', 0.1, 5), at('b', 9.9, 5), at('c', 5, 1)];
        const points = [-30, -95, -30, -95].map((rssi, i): LearnedPoint => ({
            id: `${i}`,
            room: 'r1',
            x: 1 + i,
            y: 6,
            signals: Object.fromEntries(receivers.map(r => [r.id, { heard: true, rssi, sd: 2, n: 60 }])),
        }));
        const { properties } = new WallModel(house, receivers, points);
        expect(properties.N).to.be.within(1.5, 3.5);
        for (const [key, value] of Object.entries(properties)) {
            expect(Number.isFinite(value), key).to.equal(true);
            if (/^[WDGF]/.test(key)) {
                expect(value, key).to.be.within(0, 150);
            }
        }
    });

    it('places cover the whole room', () => {
        for (const room of house.rooms) {
            const grid = gridOf(room);
            expect(grid.length * 0.25, room.name).to.be.within(0.6 * room.area, 1.5 * room.area);
            expect(grid.every(p => insidePolygon(p, room.points))).to.equal(true);
        }
    });

    it('simulated flats: with a plan few points are enough, and it is usable without any', function () {
        this.timeout(120_000);
        const median = (v: number[]): number => v.sort((a, b) => a - b)[v.length >> 1];
        const collect = (radio: any, place: number[], seconds: number, options: (t: number) => object): Signals => {
            const values: Record<string, number[]> = {};
            for (let t = 0; t < seconds; t++) {
                for (const [r, v] of Object.entries<number[]>(radio.second(place, options(t)))) {
                    (values[r] ??= []).push(...v);
                }
            }
            return Object.fromEntries(
                Object.entries(values).map(([r, v]) => [
                    r,
                    v.length
                        ? { heard: true, rssi: v.reduce((a, b) => a + b, 0) / v.length, sd: 4, n: v.length }
                        : { heard: false },
                ]),
            );
        };
        const result: Record<string, { right: number; errors: number[] }> = {};
        let total = 0;
        for (let i = 0; i < 16; i++) {
            const flat = randomFlat(random(8000 + i), 5);
            const radio = new Radio(flat, i);
            const plan = fixed(asPlan(flat));
            const names = Object.keys(flat.rooms);
            // a single point per room, none at all in every third one
            const points = names
                .filter((_r, n) => n % 3 !== i % 3)
                .map((room): LearnedPoint => {
                    const [x, y] = radio.learnPlaces(room, 1)[0];
                    return { id: room, room, x, y, signals: collect(radio, [x, y], 60, t => ({ heading: t / 9.5 })) };
                });
            const receivers = Object.entries<Point>(flat.receivers).map(([id, [x, y]]) => at(id, x, y));
            const rooms = plan.rooms.map(room => ({ id: room.id, room }));
            const models: Record<string, FingerprintModel> = {
                points: new FingerprintModel(points),
                plan: new FingerprintModel(
                    points,
                    new WallModel({ ...plan, walls: [] }, receivers, points).cells(rooms),
                ),
                walls: new FingerprintModel(points, new WallModel(plan, receivers, points).cells(rooms)),
                withoutPoints: new FingerprintModel([], new WallModel(plan, receivers, []).cells(rooms), true),
            };
            radio.changeFurniture();
            for (let n = 0; n < 60; n++) {
                const room = names[n % names.length];
                const place = radio.placeIn(room);
                const options = { gain: -59 + radio.rnd.gauss(3), heading: radio.rnd.range(0, 6.28), body: 8 };
                const signals = collect(radio, place, 15, () => options);
                total++;
                for (const [name, model] of Object.entries(models)) {
                    const match = model.match(signals)!;
                    const best = match.rooms[0].room;
                    const { x, y } = match.estimate(best)!;
                    const entry = (result[name] ??= { right: 0, errors: [] });
                    entry.right += Number(best === room);
                    entry.errors.push(Math.hypot(x - place[0], y - place[1]));
                }
                const strongest = Object.entries(signals)
                    .flatMap(([r, s]) => (s.heard ? [[r, s.rssi] as const] : []))
                    .sort((a, b) => b[1] - a[1])[0][0];
                (result.strongest ??= { right: 0, errors: [] }).right += Number(strongest === room);
            }
        }
        const right = (name: string): number => result[name].right / total;
        expect(right('plan') - right('points'), 'rooms without points').to.be.greaterThan(0.1);
        expect(right('walls')).to.be.greaterThan(right('plan') - 0.01);
        expect(right('withoutPoints') - right('strongest')).to.be.greaterThan(0.05);
        expect(median(result.plan.errors)).to.be.lessThan(0.85 * median(result.points.errors));
    });
});
