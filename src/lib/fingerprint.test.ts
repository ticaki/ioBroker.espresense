import { expect } from 'chai';
import {
    FingerprintModel,
    heightOf,
    trustOf,
    type LearnedPoint,
    type PointMatch,
    type Signals,
    type ExpectedPlace,
} from './fingerprint';
import { multilaterate, type Vec3 } from './positioning';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Radio, random, randomFlat } = require('../../test/radio-simulation.js');

const sig = (values: Record<string, number | null>): Signals =>
    Object.fromEntries(
        Object.entries(values).map(([r, v]) => [
            r,
            v === null ? { heard: false } : { heard: true, rssi: v, sd: 3, n: 60 },
        ]),
    );
const point = (
    id: string,
    room: string,
    x: number,
    y: number,
    values: Record<string, number | null>,
): LearnedPoint => ({
    id,
    room,
    x,
    y,
    signals: sig(values),
});

/** Levels measured in a real flat: the strongest receiver is the wrong one in the middle of the hallway */
const REAL = [
    point('wohnen', 'wohnen', 2, 10, { kueche: -78, flur: -65, schlafen: -84, wohnen: -48 }),
    point('kueche', 'kueche', 10, 10, { kueche: -55, flur: -70, schlafen: -86, wohnen: -70 }),
    point('flur', 'flur', 5, 6, { kueche: -80, flur: -71, schlafen: -66, wohnen: -80 }),
    point('schlafen', 'schlafen', 3, 2, { kueche: null, flur: -81, schlafen: -67, wohnen: -93 }),
];

describe('fingerprint', () => {
    const model = new FingerprintModel(REAL);

    it('recognises the hallway although the bedroom receiver is the strongest', () => {
        const result = model.match(sig({ kueche: -82, flur: -73, schlafen: -69, wohnen: -79 }))!;
        expect(result.rooms[0].room).to.equal('flur');
        expect(trustOf(result.rooms[0].deviation)).to.equal(1);
    });

    it('a device that is louder or quieter everywhere is still recognised, but not without limit', () => {
        for (const p of REAL) {
            for (const offset of [-8, 8]) {
                const shifted = Object.fromEntries(
                    Object.entries(p.signals).map(([r, s]) => [r, s.heard ? { ...s, rssi: s.rssi + offset } : s]),
                );
                expect(model.match(shifted)!.rooms[0].room, `${p.id} ${offset}`).to.equal(p.room);
            }
        }
        const far = model.match(sig({ kueche: -38, flur: -25, schlafen: -44, wohnen: -8 }))!;
        expect(trustOf(far.rooms[0].deviation)).to.equal(0);
    });

    it('points can be left out, one by its id or all for which a function says so', () => {
        const now = REAL[2].signals;
        const found = (exclude?: string | ((p: LearnedPoint) => boolean)): string[] =>
            model.match(now, exclude)!.rooms.map(r => r.room);
        expect(found()[0]).to.equal('flur');
        expect(found('flur')).to.not.include('flur');
        expect(found(p => p.room === 'flur' || p.room === 'wohnen')).to.have.members(['kueche', 'schlafen']);
    });

    it('a receiver that is offline is ignored, one that does not hear the device counts', () => {
        const { wohnen: _offline, ...rest } = sig({ kueche: -55, flur: -70, schlafen: -86, wohnen: -70 });
        const without = model.match(rest)!;
        expect(without.rooms[0].room).to.equal('kueche');
        expect(without.rooms[0].deviation).to.be.lessThan(0.6);
        expect(without.receivers).to.equal(3);
        const silent = model.match({ ...rest, wohnen: { heard: false } })!;
        expect(silent.rooms[0].deviation).to.be.greaterThan(without.rooms[0].deviation + 0.3);
    });

    it('a receiver added later does not change the result as long as no point knows it', () => {
        const now = sig({ kueche: -80, flur: -71, schlafen: -66, wohnen: -80 });
        const before = model.match(now)!;
        const after = model.match({ ...now, bad: { heard: true, rssi: -50, sd: 3, n: 10 } })!;
        expect(after.rooms).to.deep.equal(before.rooms);
    });

    it('points with and without the new receiver can be mixed', () => {
        const mixed = new FingerprintModel([
            ...REAL,
            point('bad', 'bad', 8, 6, { kueche: -72, flur: -75, schlafen: -80, wohnen: -84, bad: -50 }),
        ]);
        const at = (values: Record<string, number>): string => mixed.match(sig(values))!.rooms[0].room;
        expect(at({ kueche: -80, flur: -71, schlafen: -66, wohnen: -80, bad: -75 })).to.equal('flur');
        expect(at({ kueche: -73, flur: -74, schlafen: -81, wohnen: -83, bad: -52 })).to.equal('bad');
    });

    it('not enough points, rooms or receivers: no result', () => {
        const live = sig({ kueche: -80, flur: -71, schlafen: -66, wohnen: -80 });
        expect(new FingerprintModel([]).match(live)).to.equal(undefined);
        expect(new FingerprintModel(REAL.slice(0, 2)).match(live)).to.equal(undefined);
        const oneRoom = new FingerprintModel(REAL.map(p => ({ ...p, room: 'flur' })));
        expect(oneRoom.match(live)).to.equal(undefined);
        expect(model.match(sig({ kueche: -80, flur: -71 }))).to.equal(undefined);
        expect(model.match(sig({ kueche: -80, flur: null, schlafen: null, wohnen: null }))).to.equal(undefined);
    });

    it('a place that was never learned is not trusted', () => {
        const result = model.match(sig({ kueche: -50, flur: -85, schlafen: -50, wohnen: -85 }))!;
        expect(trustOf(result.rooms[0].deviation)).to.equal(0);
    });

    it('the position moves smoothly from one point to the next', () => {
        const a = { a: -50, b: -80, c: -65 };
        const b = { a: -75, b: -55, c: -65 };
        const line = new FingerprintModel([
            point('1', 'r', 0, 0, a),
            point('2', 'r', 4, 0, b),
            point('3', 'other', 9, 9, { a: -90, b: -90, c: -50 }),
        ]);
        let last = -Infinity;
        for (let share = 0; share <= 1.001; share += 0.05) {
            const now = { a: a.a + (b.a - a.a) * share, b: a.b + (b.b - a.b) * share, c: -65 };
            const { x, y } = line.match(sig(now))!.estimate('r')!;
            expect(y).to.be.closeTo(0, 1e-9);
            expect(x - last, 'monotonous').to.be.greaterThan(0);
            if (last > -Infinity) {
                expect(x - last, 'no jump').to.be.lessThan(0.5);
            }
            expect(x).to.be.closeTo(4 * share, 0.9);
            last = x;
        }
    });

    it('the position lies in the chosen room, its error grows if another place fits as well', () => {
        const twins = new FingerprintModel([
            point('1', 'a', 0, 0, { x: -60, y: -70, z: -80 }),
            point('2', 'b', 8, 0, { x: -61, y: -70, z: -80 }),
            point('3', 'c', 0, 9, { x: -80, y: -50, z: -60 }),
        ]);
        const result = twins.match(sig({ x: -60, y: -70, z: -80 }))!;
        expect(result.estimate('a')!.x).to.equal(0);
        expect(result.estimate('b')!.x).to.equal(8);
        expect(result.estimate('a')!.uncertainty).to.be.within(4, 7);
        expect(result.estimate('nowhere')).to.equal(undefined);
        const clear = twins.match(sig({ x: -80, y: -50, z: -60 }))!;
        expect(clear.estimate('c')!.uncertainty).to.be.lessThan(1.5);
    });

    it('simulated flats with walls: rooms and positions are better than by distance', function () {
        this.timeout(60_000);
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
        const median = (v: number[]): number => v.sort((a, b) => a - b)[v.length >> 1];
        let total = 0;
        const right = { learned: 0, distance: 0 };
        const errors: { learned: number[]; distance: number[] } = { learned: [], distance: [] };
        for (let i = 0; i < 12; i++) {
            const flat = randomFlat(random(4000 + i), 4);
            const radio = new Radio(flat, i);
            const points: LearnedPoint[] = [];
            for (const [room, [x0, y0, x1, y1]] of Object.entries<number[]>(flat.rooms)) {
                const area = (x1 - x0) * (y1 - y0);
                for (const [x, y] of radio.learnPlaces(room, area > 18 ? 5 : area > 11 ? 3 : 2)) {
                    const signals = collect(radio, [x, y], 60, t => ({ heading: (t / 60) * 2 * Math.PI }));
                    points.push({ id: `${points.length}`, room, x, y, signals });
                }
            }
            const learned = new FingerprintModel(points);
            radio.changeFurniture();
            const rooms = Object.keys(flat.rooms);
            for (let n = 0; n < 60; n++) {
                const room = rooms[n % rooms.length];
                const place = radio.placeIn(room);
                const options = { gain: -59 + radio.rnd.gauss(3), heading: radio.rnd.range(0, 6.28), body: 8 };
                const signals = collect(radio, place, 15, () => options);
                const result = learned.match(signals);
                // the calculation by distance gets a perfect calibration of device and receivers
                const distances = Object.entries(signals)
                    .flatMap(([r, s]) =>
                        s.heard
                            ? [
                                  {
                                      r,
                                      pos: [...flat.receivers[r], 0] as Vec3,
                                      distance: 10 ** ((options.gain - 4 + radio.offset[r] - s.rssi) / 35),
                                  },
                              ]
                            : [],
                    )
                    .sort((a, b) => a.distance - b.distance);
                const classic = multilaterate(distances);
                if (!result || !classic) {
                    continue;
                }
                total++;
                const estimate = result.estimate(result.rooms[0].room)!;
                right.learned += Number(result.rooms[0].room === room);
                right.distance += Number(distances[0].r === room);
                errors.learned.push(Math.hypot(estimate.x - place[0], estimate.y - place[1]));
                errors.distance.push(Math.hypot(classic.position[0] - place[0], classic.position[1] - place[1]));
            }
        }
        expect(total).to.be.greaterThan(600);
        expect(right.learned / total, 'rooms by learned points').to.be.greaterThan(0.75);
        expect(right.learned / total - right.distance / total, 'better than by distance').to.be.greaterThan(0.15);
        expect(median(errors.learned), 'position error').to.be.lessThan(0.85 * median(errors.distance));
    });

    it('a room that is only estimated roughly does not win against learned points that fit', () => {
        const heard = (a: number, b: number, c: number, d: number): Signals =>
            Object.fromEntries([a, b, c, d].map((rssi, i) => [`r${i}`, { heard: true, rssi, sd: 1, n: 20 }]));
        const learned = [
            { id: 'a', room: 'living', x: 1, y: 1, signals: heard(-58, -67, -74, -67) },
            { id: 'b', room: 'living', x: 3, y: 1, signals: heard(-61, -70, -82, -71) },
            { id: 'c', room: 'kitchen', x: 8, y: 1, signals: heard(-77, -73, -65, -65) },
        ];
        const place = (room: string, x: number, variance: number, rssi: number[]): ExpectedPlace => ({
            room,
            x,
            y: 1,
            expected: Object.fromEntries(rssi.map((v, i) => [`r${i}`, { rssi: v, variance, hidden: 0 }])),
        });
        const model = new FingerprintModel(learned, [
            place('living', 2, 20, [-60, -68, -78, -69]),
            place('store', 5, 120, [-66, -72, -80, -76]),
        ]);
        expect(model.match(heard(-62, -72, -80, -73))?.rooms[0].room).to.equal('living');
    });

    it('a device lying at a learned point is shown there, not in the middle of the places that fit too', () => {
        const heard = (values: (number | null)[]): Signals =>
            Object.fromEntries(
                values.map((rssi, i) => [
                    `r${i}`,
                    rssi === null ? { heard: false } : { heard: true, rssi, sd: 1, n: 20 },
                ]),
            );
        const learned = [
            { id: 'a', room: 'living', x: 9, y: 10, signals: heard([-86, -83, -84, -82, null]) },
            { id: 'b', room: 'living', x: 9, y: 6, signals: heard([-86, -60, -79, -72, -90]) },
            { id: 'c', room: 'kitchen', x: 12, y: 2, signals: heard([-60, -74, -72, -70, -90]) },
            { id: 'd', room: 'kitchen', x: 12, y: 3, signals: heard([-64, -77, -72, -65, -90]) },
        ];
        const places = [4, 5, 6, 7, 8].map((y): ExpectedPlace => ({
            room: 'living',
            x: 9,
            y,
            expected: Object.fromEntries(
                [-82, -80, -80, -80, -91].map((rssi, i) => [`r${i}`, { rssi, variance: 30, hidden: 0 }]),
            ),
        }));
        const model = new FingerprintModel(learned, places);
        const without = new FingerprintModel(learned.slice(1), places);
        const at = (signals: Signals, from = model): { y: number; uncertainty: number } =>
            from.match(signals)!.estimate('living')!;
        const lying = heard([-85.6, -81.8, -83.5, -80.2, null]);
        expect(model.match(lying)!.rooms[0].room).to.equal('living');
        expect(at(lying).y).to.be.greaterThan(9);
        // without the point only the estimated places remain
        expect(at(lying, without).y).to.be.lessThan(8);
        expect(at(lying).uncertainty).to.be.lessThan(at(lying, without).uncertainty);
        // at the point about half a metre, never below 0.3 m; the calibration scales it
        expect(at(lying).uncertainty).to.be.within(0.3, 0.8);
        model.uncertaintyScale = 0;
        expect(at(lying).uncertainty).to.be.closeTo(0.3, 0.001);
        model.uncertaintyScale = 1;
        // the outline follows as well, but keeps room for a point that only fits by chance
        const near = (from: FingerprintModel): number =>
            from
                .match(lying)!
                .likely(0.6)
                .reduce((sum, p) => sum + (Math.hypot(p.x - 9, p.y - 10) < 0.5 ? p.weight : 0), 0);
        expect(near(model)).to.be.within(0.6, 0.86);
        expect(near(without)).to.equal(0);
        expect(
            model
                .match(lying)!
                .likely()
                .reduce((sum, p) => sum + p.weight, 0),
        ).to.be.closeTo(1, 1e-6);
        // similar, but not this place
        expect(at(heard([-80, -78, -86, -77, null])).y).to.be.lessThan(8);
    });
});

describe('fingerprint: receivers that do not report weak devices', () => {
    // receiver x reaches room a only weakly; c only shows that x reports down to -95 dBm
    const points = (limit?: number): LearnedPoint[] => {
        const a = point('a', 'a', 0, 0, { x: limit === undefined ? -90 : null, k: -60, l: -70, m: -75 });
        if (limit !== undefined) {
            a.signals.x.floor = limit;
        }
        return [
            a,
            point('b', 'b', 5, 0, { x: null, k: -64, l: -66, m: -79 }),
            point('c', 'c', 9, 9, { x: -96, k: -90, l: -90, m: -50 }),
        ];
    };
    const best = (model: FingerprintModel, signals: Signals): string | undefined => model.match(signals)?.rooms[0].room;

    it('silence below the limit of a receiver is no contradiction to a point learned without the limit', () => {
        const model = new FingerprintModel(points());
        const live = sig({ x: null, k: -61.5, l: -68.5, m: -77 });
        // x should hear the device in room a at -90 dBm: silence speaks for room b
        expect(best(model, live)).to.equal('b');
        // ... unless x does not report anything below -85.5 dBm
        live.x.floor = -85.5;
        expect(best(model, live)).to.equal('a');
        // a limit below the weakest level x ever reported changes nothing
        live.x.floor = -99;
        expect(best(model, live)).to.equal('b');
    });

    it('a weak signal is no contradiction to a point learned with a limit', () => {
        const live = sig({ x: -90, k: -61.5, l: -68.5, m: -77 });
        // learned as "not heard" in both rooms, the limit is not known: nothing speaks for one of them but the rest
        const unknown = new FingerprintModel(points(-200)).match(live)!;
        const known = new FingerprintModel(points(-85.5)).match(live)!;
        const deviation = (result: typeof known, room: string): number =>
            result.rooms.find(r => r.room === room)!.deviation;
        // room a was learned while x was silent below -85.5 dBm: -90 dBm now fits it
        expect(deviation(known, 'a')).to.be.lessThan(deviation(unknown, 'a'));
        expect(deviation(known, 'b')).to.equal(deviation(unknown, 'b'));
    });

    it('places between two points keep the higher limit', () => {
        const list = points(-85.5);
        list.push(point('a2', 'a', 2, 0, { x: -84, k: -62, l: -69, m: -76 }));
        const model = new FingerprintModel(list);
        // half way between a (silent below -85.5) and a2 (-84): -86 dBm would lie below the limit, so silence fits
        const between = sig({ x: null, k: -61, l: -69.5, m: -75.5 });
        expect(best(model, between)).to.equal('a');
        expect(model.match(between)!.rooms[0].deviation).to.be.lessThan(0.6);
    });
});

describe('fingerprint: places of a recorded walk', () => {
    const base = [
        point('a', 'a', 0, 0, { k: -60, l: -70, m: -75, x: -80 }),
        point('b', 'b', 8, 0, { k: -75, l: -60, m: -70, x: -85 }),
        point('c', 'c', 8, 8, { k: -85, l: -80, m: -55, x: -70 }),
    ];
    const walked = (
        id: string,
        x: number,
        y: number,
        values: Record<string, number | null>,
        vague = false,
    ): LearnedPoint => ({
        ...point(id, 'a', x, y, values),
        walk: 'w1',
        ...(vague ? { vague: true } : {}),
    });

    it('a place of a walk recognises the room where the single point does not fit', () => {
        // the other end of room a sounds more like room b
        const live = sig({ k: -70, l: -63, m: -72, x: -84 });
        expect(new FingerprintModel(base).match(live)?.rooms[0].room).to.equal('b');
        const model = new FingerprintModel([...base, walked('w1:0', 3, 0, { k: -69, l: -64, m: -72, x: -83 })]);
        const result = model.match(live)!;
        expect(result.rooms[0].room).to.equal('a');
        expect(result.estimate('a')!.x).to.be.greaterThan(2);
    });

    it('a place without a known position tells the room, the position comes from the others', () => {
        const live = sig({ k: -70, l: -63, m: -72, x: -84 });
        const model = new FingerprintModel([...base, walked('w1:0', 4, 4, { k: -69, l: -64, m: -72, x: -83 }, true)]);
        const result = model.match(live)!;
        expect(result.rooms[0].room).to.equal('a');
        const estimate = result.estimate('a')!;
        // the only place with a position in room a is the learned point
        expect([estimate.x, estimate.y]).to.deep.equal([0, 0]);
        expect(estimate.points.map(p => p.point.id)).to.deep.equal(['a']);
        // only places without a position: better than nothing
        const only = new FingerprintModel([
            ...base.slice(1),
            walked('w1:0', 4, 4, { k: -69, l: -64, m: -72, x: -83 }, true),
        ]);
        expect(only.match(live)!.estimate('a')!.x).to.equal(4);
    });

    it('a place of a walk allows less of a common offset than a learned point', () => {
        const values = { k: -60, l: -70, m: -75, x: -80 };
        const quieter = sig({ k: -68, l: -78, m: -83, x: -88 });
        const others = base.slice(1);
        const asPoint = new FingerprintModel([point('a', 'a', 0, 0, values), ...others]).match(quieter)!;
        const asPlace = new FingerprintModel([walked('w1:0', 0, 0, values), ...others]).match(quieter)!;
        const deviation = (result: typeof asPoint): number => result.rooms.find(r => r.room === 'a')!.deviation;
        // 8 dB quieter everywhere: a pocket for a point, rather another place for a walk
        expect(deviation(asPlace)).to.be.greaterThan(deviation(asPoint) * 1.5);
        // the same level fits both alike
        const same = sig(values);
        expect(deviation(new FingerprintModel([walked('w1:0', 0, 0, values), ...others]).match(same)!)).to.be.closeTo(
            deviation(new FingerprintModel([point('a', 'a', 0, 0, values), ...others]).match(same)!),
            0.05,
        );
    });

    it('the places of a walk are not interpolated with each other or with points', () => {
        const places = Array.from({ length: 40 }, (_, i) =>
            walked(`w1:${i}`, i / 10, 0, { k: -60 - i / 4, l: -70, m: -75, x: -80 }),
        );
        const started = Date.now();
        const model = new FingerprintModel([...base, ...places]);
        const result = model.match(sig({ k: -65, l: -70, m: -75, x: -80 }))!;
        expect(result.rooms[0].room).to.equal('a');
        expect(result.estimate('a')!.x).to.be.within(1.5, 2.5);
        // a device lying still is only compared with real points
        expect(result.estimate('a')!.points.every(p => p.point.walk === 'w1' || p.point.id === 'a')).to.equal(true);
        expect(Date.now() - started).to.be.lessThan(500);
    });
});

describe('fingerprint: height', () => {
    const values = { kueche: -55, flur: -70, schlafen: -86, wohnen: -70 };
    const share = (weight: number, z?: number): PointMatch => ({
        point: { ...point('p', 'kueche', 0, 0, values), ...(z === undefined ? {} : { z }) },
        deviation: 1,
        weight,
    });

    it('mean of the known heights by their share, unknown if they are the smaller part', () => {
        expect(heightOf([share(0.6, 0), share(0.2, 2), share(0.2)])).to.be.closeTo(0.5, 1e-9);
        expect(heightOf([share(0.5, 1), share(0.5)])).to.equal(1);
        expect(heightOf([share(0.4, 1), share(0.6)])).to.equal(undefined);
        expect(heightOf([])).to.equal(undefined);
    });

    it('the estimate has a height, the comparison does not change', () => {
        const flat = new FingerprintModel(REAL);
        const high = new FingerprintModel(REAL.map(p => ({ ...p, z: 0.75 })));
        const live = sig(values);
        const [a, b] = [flat.match(live)!, high.match(live)!];
        expect(b.rooms).to.deep.equal(a.rooms);
        const [before, after] = [a.estimate('kueche')!, b.estimate('kueche')!];
        expect(before).to.not.have.property('z');
        expect(after.z).to.be.closeTo(0.75, 1e-9);
        expect([after.x, after.y]).to.deep.equal([before.x, before.y]);
    });
});

describe('fingerprint: places of a walk beside expected places', () => {
    const cell = (room: string, x: number, k: number, l: number, m: number): ExpectedPlace => ({
        room,
        x,
        y: 0,
        expected: {
            k: { rssi: k, variance: 4, hidden: 0 },
            l: { rssi: l, variance: 4, hidden: 0 },
            m: { rssi: m, variance: 4, hidden: 0 },
        },
    });
    const places = [cell('a', 0, -55, -75, -80), cell('b', 8, -75, -55, -80)];
    const points = [point('p', 'a', 0, 0, { k: -55, l: -75, m: -80 })];

    it('they take part, although their room has expected places', () => {
        const live = sig({ k: -72, l: -58, m: -62 });
        expect(new FingerprintModel(points, places, true).match(live)?.rooms[0].room).to.equal('b');
        const walked: LearnedPoint = { ...point('w1:0', 'a', 3, 0, { k: -72, l: -58, m: -62 }), walk: 'w1' };
        const result = new FingerprintModel([...points, walked], places, true).match(live)!;
        expect(result.rooms[0].room).to.equal('a');
        expect(result.estimate('a')!.x).to.be.closeTo(3, 0.5);
    });
});
