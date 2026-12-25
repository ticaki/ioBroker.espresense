import { expect } from 'chai';
import { thinOut, WALK_MAX_PLACES, WALK_PLACE_MS, walkPlaces } from './walk-places';
import { WALK_MAX_MS, type Walk, type WalkSample } from './walks';

const FALLBACK = { x: 7, y: 7 };

// a report per second
const steady = (seconds: number, rssi: number): WalkSample[] =>
    Array.from({ length: seconds }, (_, i): WalkSample => [i * 1000, rssi, 2]);

const walk = (seconds: number, change: Partial<Walk> = {}): Walk => ({
    version: 1,
    id: 'w1',
    room: 'kueche',
    device: 'phone',
    start: 1000,
    end: 1000 + seconds * 1000,
    working: ['k', 'f'],
    smoothed: [],
    samples: { k: steady(seconds, -60), f: steady(seconds, -70) },
    ...change,
});

/** square of 4 m, 16 m long */
const anchor = {
    point: 'p1',
    x: 0,
    y: 0,
    floor: 'eg',
    route: [
        [4, 0],
        [4, 4],
        [0, 4],
    ] as [number, number][],
    height: 1.2,
};

describe('walk places', () => {
    it('one place per window, a short last one is left out', () => {
        const places = walkPlaces(walk(22), FALLBACK);
        expect(places.map(p => p.id)).to.deep.equal(['w1:0', 'w1:1', 'w1:2', 'w1:3']);
        expect(places[0]).to.deep.include({ room: 'kueche', walk: 'w1', x: 7, y: 7, vague: true });
        expect(places[0].signals.k).to.deep.equal({ heard: true, rssi: -60, sd: 2, n: 5 });
        expect(walkPlaces(walk(23), FALLBACK)).to.have.length(5);
    });

    it('mean weighted by the packets, the deviation is kept if it is large', () => {
        const k: WalkSample[] = [
            [0, -50, 3],
            [1000, -70, 1],
        ];
        const [place] = walkPlaces(walk(5, { samples: { k, f: steady(5, -70) } }), FALLBACK);
        expect(place.signals.k).to.deep.equal({ heard: true, rssi: -55, sd: 8.7, n: 2 });
    });

    it('a silent window looks 10 s around, only working receivers are "not heard"; windows heard by one are left out', () => {
        const samples = { k: steady(40, -60), f: steady(40, -70), p: [[2000, -80, 1] as WalkSample] };
        const places = walkPlaces(walk(40, { samples, working: ['k', 'f', 'p', 'q'] }), FALLBACK);
        expect(places[1].signals.p).to.deep.equal({ heard: true, rssi: -80, sd: 4, n: 1 });
        expect(places[2].signals.p).to.deep.equal({ heard: true, rssi: -80, sd: 4, n: 1 });
        expect(places[3].signals.p).to.deep.equal({ heard: false });
        expect(places[3].signals.q).to.deep.equal({ heard: false });
        const unknown = walkPlaces(walk(40, { samples, working: ['k', 'f'] }), FALLBACK);
        expect(unknown[3].signals).to.not.have.property('p');
        expect(walkPlaces(walk(40, { samples: { k: steady(40, -60) }, working: ['k', 'f'] }), FALLBACK)).to.deep.equal(
            [],
        );
    });

    it('limits of the receivers, heard or not', () => {
        const [place] = walkPlaces(walk(5, { working: ['k', 'f', 'q'], floors: { k: -90, q: -85 } }), FALLBACK);
        expect(place.signals.k.floor).to.equal(-90);
        expect(place.signals.q).to.deep.equal({ heard: false, floor: -85 });
        expect(place.signals.f).to.not.have.property('floor');
    });

    it('rounds from marks at the anchor, in turns there and back', () => {
        const places = walkPlaces(
            walk(50, {
                anchor,
                marks: [
                    [20_000, 0.2, 0],
                    [40_000, 0, 0.2],
                ],
            }),
            FALLBACK,
        );
        // 2.5 s of 20 s: 2 m of the way
        expect(places[0]).to.deep.include({ x: 2, y: 0, z: 1.2, floor: 'eg' });
        expect(places[1]).to.deep.include({ x: 4, y: 2 });
        // the second round goes the other way
        expect(places[4]).to.deep.include({ x: 0, y: 2 });
        expect(places[5]).to.deep.include({ x: 2, y: 4 });
        expect(places[0]).to.not.have.property('vague');
        // after the last round
        expect(places[9]).to.deep.include({ x: 7, y: 7, vague: true });
    });

    it('rounds from steps: begun with "round", ended with "lying", none after "free"', () => {
        const places = walkPlaces(
            walk(75, {
                anchor,
                steps: [
                    [10_000, 'round'],
                    [30_000, 'lying'],
                    [50_000, 'free'],
                    [70_000, 'lying'],
                ],
            }),
            FALLBACK,
        );
        expect(places[1].vague).to.equal(true);
        expect(places[2]).to.deep.include({ x: 2, y: 0 });
        expect(places[5]).to.deep.include({ x: 0, y: 2 });
        expect(places.slice(6).every(p => p.vague)).to.equal(true);
    });

    it('the time the device lies at the anchor is no part of a round', () => {
        // put down 0-20 s, round 20-50 s, put down again 50-70 s with the tip at the computer at 65 s, then off again
        const way: [number, number][] = [[0, 0], ...anchor.route, [0, 0]];
        const where = (t: number): [number, number] => {
            const share = t < 20 ? 0 : t < 50 ? (t - 20) / 30 : t < 70 ? 1 : 1 - (t - 70) / 30;
            const at = Math.min(share * 4, 3.999);
            const [a, b] = [way[Math.floor(at)], way[Math.floor(at) + 1]];
            return [a[0] + (b[0] - a[0]) * (at % 1), a[1] + (b[1] - a[1]) * (at % 1)];
        };
        const receivers: Record<string, [number, number]> = { a: [0, 0], b: [4, 0], c: [4, 4], d: [0, 4] };
        const samples = Object.fromEntries(
            Object.entries(receivers).map(([id, [x, y]]) => [
                id,
                Array.from({ length: 100 }, (_, t): WalkSample => {
                    const [px, py] = where(t);
                    return [t * 1000, Math.round((-50 - 6 * Math.hypot(px - x, py - y)) * 10) / 10, 2];
                }),
            ]),
        );
        const places = walkPlaces(
            walk(100, { anchor, samples, working: Object.keys(receivers), marks: [[65_000, 0, 0]] }),
            FALLBACK,
        );
        // lying: at the anchor, not a guess
        expect(places[1]).to.deep.include({ x: 0, y: 0, floor: 'eg' });
        expect(places[1]).to.not.have.property('vague');
        expect(places[11]).to.deep.include({ x: 0, y: 0 });
        // 7.5 s after it was picked up a quarter of the way is done: the first corner, not 42 % of the way
        expect(Math.hypot(places[5].x - 4, places[5].y)).to.be.lessThan(1.6);
        expect(places[5].z).to.equal(1.2);
        // the second round has no end: only the room is known
        expect(places[17].vague).to.equal(true);
    });

    it('a short round does not count and does not turn the direction', () => {
        const places = walkPlaces(
            walk(40, {
                anchor,
                steps: [
                    [10_000, 'lying'],
                    [20_000, 'round'],
                    [40_000, 'lying'],
                ],
            }),
            FALLBACK,
        );
        expect(places[0].vague).to.equal(true);
        expect(places[4]).to.deep.include({ x: 2, y: 0 });
    });

    it('a mark away from the anchor tells the place of the windows close to it', () => {
        const places = walkPlaces(walk(30, { anchor, marks: [[12_000, 3, 3]] }), FALLBACK);
        expect(places[2]).to.deep.include({ x: 3, y: 3 });
        expect(places[2]).to.not.have.property('vague');
        expect(places[0].vague).to.equal(true);
        expect(places[4].vague).to.equal(true);
    });

    it('without anchor or with a short route there are no rounds', () => {
        const marks: [number, number, number][] = [[20_000, 0, 0]];
        for (const change of [{ marks }, { marks, anchor: { ...anchor, route: [[4, 0] as [number, number]] } }]) {
            const places = walkPlaces(walk(30, change), FALLBACK);
            expect(places[0].vague).to.equal(true);
            expect(places[3]).to.deep.include({ x: 0, y: 0 });
        }
    });

    it('at most so many places, then the windows get longer', () => {
        const places = walkPlaces(walk(3600), FALLBACK);
        expect(places).to.have.length(WALK_MAX_PLACES);
        expect(places[0].signals.k).to.include({ n: 10 });
    });

    it('the longest walk still has places of 5 s', () => {
        const places = walkPlaces(walk(WALK_MAX_MS / 1000), FALLBACK);
        expect(places).to.have.length(WALK_MAX_MS / WALK_PLACE_MS);
        expect(places.every(p => p.signals.k.heard && p.signals.k.n === 5)).to.equal(true);
    });

    it('too many places are thinned out evenly, fewer stay as they are', () => {
        const list = Array.from({ length: 10 }, (_, i) => i);
        expect(thinOut(list, 10)).to.equal(list);
        expect(thinOut(list, 5)).to.deep.equal([0, 2, 4, 6, 8]);
        expect(thinOut(list, 7)).to.have.length(7);
    });
});
