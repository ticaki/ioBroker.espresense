import { expect } from 'chai';
import { insidePolygon, placeHouse, readHouse, type House, type Point } from './house-plan';
import { testPlan2 } from './house-plan.test';
import type { LearnData, StoredPoint } from './learning';
import { Learning } from './learning';
import { SignalTracker } from './signal-tracker';
import { trustOf, type Signals } from './fingerprint';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { random } = require('../../test/radio-simulation.js');

export type Spot = { x: number; y: number; z: number; floor: string };

/**
 * Radio waves in a house with several floors. Walls, ceilings, furniture and the body are drawn by lot for every house
 * and do not use any constant of the adapter.
 */
export class RadioHouse {
    readonly rnd: any;
    private readonly exponent: number;
    private readonly wall: number;
    private readonly ceiling: number;
    private readonly waves: Record<string, [number, number, number][]> = {};

    constructor(
        readonly house: House,
        readonly receivers: Record<string, Spot>,
        seed: number,
    ) {
        this.rnd = random(seed);
        this.exponent = this.rnd.range(1.8, 2.6);
        this.wall = this.rnd.range(2, 8);
        this.ceiling = this.rnd.range(9, 22);
        for (const id of Object.keys(receivers)) {
            for (const floor of house.floors!) {
                this.waves[`${id} ${floor.id}`] = Array.from({ length: 8 }, () => [
                    this.rnd.gauss(1.5),
                    this.rnd.gauss(1.5),
                    this.rnd.range(0, 6.28),
                ]);
            }
        }
    }

    /**
     * Mean signal strengths of 15 s.
     *
     * @param place where the device is
     * @param gain loudness of the device in 1 m
     * @param body additional loss in front of some receivers
     */
    signals(place: Spot, gain = -60, body = 0): Signals {
        const result: Signals = {};
        const heights = new Map(this.house.floors!.map((f, i) => [f.id, { i, z: f.elevation }]));
        const heading = this.rnd.range(0, 6.28);
        for (const [id, r] of Object.entries(this.receivers)) {
            const [from, to] = [heights.get(r.floor)!, heights.get(place.floor)!];
            const [dx, dy] = [place.x - r.x, place.y - r.y];
            const distance = Math.hypot(dx, dy, from.z + r.z - to.z - place.z);
            let rssi = gain - 10 * this.exponent * Math.log10(Math.max(distance, 0.3));
            rssi -= this.ceiling * Math.abs(from.i - to.i);
            const ccw = (p: Point, q: Point, s: Point): boolean =>
                (q[0] - p[0]) * (s[1] - p[1]) > (q[1] - p[1]) * (s[0] - p[0]);
            const [a, b]: Point[] = [
                [r.x, r.y],
                [place.x, place.y],
            ];
            const walls = this.house.walls.filter(
                w =>
                    w.floor === place.floor &&
                    ccw(a, w.a, w.b) !== ccw(b, w.a, w.b) &&
                    ccw(a, b, w.a) !== ccw(a, b, w.b),
            );
            rssi -= this.wall * walls.length * (from.i === to.i ? 1 : 0.5);
            const waves = this.waves[`${id} ${place.floor}`];
            rssi += waves.reduce((sum, [u, v, phase]) => sum + Math.cos(u * place.x + v * place.y + phase), 0) * 2;
            rssi -= body * (0.5 + 0.5 * Math.cos(Math.atan2(dy, dx) - heading));
            rssi += this.rnd.gauss(1.5);
            result[id] = rssi > -98 ? { heard: true, rssi, sd: 3, n: 15 } : { heard: false };
        }
        return result;
    }

    placeIn(floor: string, rooms = this.house.rooms.filter(r => r.floor === floor && r.area > 2)): Spot {
        const room = rooms[Math.floor(this.rnd() * rooms.length)];
        const [xs, ys] = [0, 1].map(k => room.points.map(p => p[k]));
        for (;;) {
            const x = this.rnd.range(Math.min(...xs), Math.max(...xs));
            const y = this.rnd.range(Math.min(...ys), Math.max(...ys));
            if (insidePolygon([x, y], room.points)) {
                return { x, y, z: this.rnd.range(0.4, 1.4), floor };
            }
        }
    }
}

/**
 * Adapter around the learning with fixed signals
 *
 * @param house the plan with its floors and rooms
 * @param receivers the receivers with their places
 * @param data what was learned
 * @param enums room of ioBroker per receiver
 */
export function learningOf(
    house: House,
    receivers: Record<string, Spot>,
    data: LearnData,
    enums: Record<string, string> = {},
): { learning: Learning; match: (signals: Signals) => { room: string; floor?: string }; log: string[] } {
    const log: string[] = [];
    const tracker = new SignalTracker(
        30_000,
        15_000,
        () => true,
        () => 1e12,
    );
    const learning = new Learning(
        {
            log: { debug: () => {}, info: t => log.push(t), warn: t => log.push(t) },
            now: () => 1e12,
            later: () => {},
            save: () => {},
            saveWalk: () => {},
            changeWalk: () => {},
            deleteWalk: () => {},
            saveTest: () => {},
            deleteTest: () => {},
            boost: () => {},
            roomId: name => name,
            roomIds: () => Object.keys(receivers),
            writeRoom: () => {},
            removeRoom: () => {},
            roomByDistance: () => '',
            house: () => house,
            houseOptions: () => ({}),
            placeOf: id => receivers[id],
            floorOf: id => receivers[id]?.floor ?? house.base,
            enumOf: id => enums[id],
            assign: (id, enumId) => !!(enums[id] = enumId),
            release: id => delete enums[id],
            receivers: () =>
                Object.entries(receivers).map(([id, r]) => ({ id, name: id, position: [r.x, r.y], floor: r.floor })),
            changed: () => {},
        },
        tracker,
        { relativeMargin: 0.2, minDwellMs: 5000 },
    );
    Object.keys(receivers).forEach(r => tracker.setOnline(r, true));
    learning.load(data);
    return {
        learning,
        log,
        match: signals => {
            const best = (learning as any).chosen.model.match(signals)?.rooms[0];
            const byDistance = Object.entries(signals).reduce((a, b) =>
                (b[1].heard ? b[1].rssi : -200) > (a[1].heard ? a[1].rssi : -200) ? b : a,
            )[0];
            // like LearnedRoom
            const room = best && trustOf(best.deviation) > 0 ? best.room : byDistance;
            return { room, floor: learning.floorOf(room) };
        },
    };
}

/**
 * Share of the places on both floors at which the floor was found, and by the strongest receiver alone
 *
 * @param house the plan with its floors and rooms
 * @param receivers the receivers with their places
 * @param houses how many houses with different radio conditions are tried
 * @param perRoom learned points per room on a floor
 */
export function rightFloor(
    house: House,
    receivers: Record<string, Spot>,
    houses: number,
    perRoom: (floor: string) => number,
): { [floor: string]: { learned: number; strongest: number } } {
    const result: Record<string, { learned: number; strongest: number }> = {};
    for (const f of house.floors!) {
        result[f.id] = { learned: 0, strongest: 0 };
    }
    const samples = 60;
    for (let seed = 1; seed <= houses; seed++) {
        const radio = new RadioHouse(house, receivers, seed);
        const points: StoredPoint[] = [];
        const rooms = house.rooms.filter(r => r.area > 2 && perRoom(r.floor!) > 0);
        for (const room of rooms) {
            for (let i = 0; i < perRoom(room.floor!); i++) {
                const { x, y, z, floor } = radio.placeIn(room.floor!, [room]);
                points.push({
                    id: `${room.id}${i}`,
                    room: room.id,
                    x,
                    y,
                    // recorded before there was a receiver on the other floor
                    signals: Object.fromEntries(
                        Object.entries(radio.signals({ x, y, z, floor })).filter(
                            ([id]) => perRoom(receivers[id].floor) > 0,
                        ),
                    ),
                    time: 1,
                    device: 'phone',
                    quality: 'good',
                });
            }
        }
        const { match } = learningOf(house, receivers, {
            version: 1,
            enabled: true,
            rooms: rooms.map(r => ({
                id: r.id,
                name: r.name,
                receiver: false,
                size: 'medium',
                target: 3,
                planRoom: r.id,
            })),
            points,
        });
        for (const { id } of house.floors!) {
            for (let i = 0; i < samples; i++) {
                const signals = radio.signals(radio.placeIn(id), -60 + radio.rnd.gauss(4), 8);
                const strongest = Object.entries(signals).reduce((a, b) =>
                    (b[1].heard ? b[1].rssi : -200) > (a[1].heard ? a[1].rssi : -200) ? b : a,
                )[0];
                result[id].learned += Number(match(signals).floor === id) / samples / houses;
                result[id].strongest += Number(receivers[strongest].floor === id) / samples / houses;
            }
        }
    }
    return result;
}

const TEST_RECEIVERS: Record<string, Spot> = {
    living: { x: 5.8, y: 5, z: 1.1, floor: 'og' },
    office: { x: 8, y: 4.2, z: 1.1, floor: 'og' },
    bath: { x: 10.2, y: 1, z: 1.1, floor: 'og' },
    hall: { x: 2.2, y: 3, z: 1.1, floor: 'og' },
    below: { x: 6.2, y: 3.8, z: 1, floor: 'eg' },
};

describe('floors', () => {
    const house = placeHouse(readHouse(testPlan2(), 'main', 'og'), { x: 0, y: 0, turns: 0 });
    const room = (id: string, planRoom: string, receiver = true): LearnData['rooms'][number] => ({
        id,
        name: id,
        receiver,
        size: 'medium',
        target: 3,
        planRoom,
    });
    const point = (id: string, roomId: string, x: number, y: number, signals: Signals): StoredPoint => ({
        id,
        room: roomId,
        x,
        y,
        signals,
        time: 1,
        device: 'phone',
        quality: 'good',
    });

    it('one receiver is enough for a floor on which nothing was learned', function () {
        this.timeout(60_000);
        const found = rightFloor(house, TEST_RECEIVERS, 12, floor => (floor === 'og' ? 1 : 0));
        expect(found.og.learned).to.be.greaterThan(0.93);
        expect(found.eg.learned).to.be.greaterThan(0.8);
    });

    it('learned on both floors', function () {
        this.timeout(60_000);
        const found = rightFloor(house, TEST_RECEIVERS, 12, () => 1);
        expect(found.og.learned).to.be.greaterThan(0.93);
        expect(found.eg.learned).to.be.greaterThan(0.85);
    });

    it('a receiver is taken to another floor: its learned room stays where it is', () => {
        const heard = (rssi: number): Signals => ({ living: { heard: true, rssi, sd: 2, n: 9 } });
        const receivers: Record<string, Spot> = { ...TEST_RECEIVERS, spare: { ...TEST_RECEIVERS.living, x: 5 } };
        const enums: Record<string, string> = { spare: 'enum.rooms.living', living: 'enum.rooms.living' };
        const data: LearnData = {
            version: 1,
            enabled: true,
            rooms: [room('spare', 'r1'), room('office', 'r2'), room('bath', 'r4')],
            points: [point('a', 'spare', 4, 6, heard(-60)), point('b', 'office', 9, 6, heard(-70))],
        };
        const { learning } = learningOf(house, receivers, data, enums);
        receivers.spare = { ...receivers.spare, floor: 'eg' };
        learning.receiverMoved('spare');
        learning.houseChanged();
        // another receiver hangs in the same room
        expect(learning.learnRooms.map(r => [r.id, r.receiver, r.planRoom])).to.deep.equal([
            ['living', true, 'r1'],
            ['office', true, 'r2'],
            ['bath', true, 'r4'],
        ]);
        expect(data.points[0]).to.include({ room: 'living', x: 4, y: 6 });
        expect(enums.spare).to.equal(undefined);
        expect(learning.floorOf('spare')).to.equal('eg');
        expect(learning.floorOf('living')).to.equal('og');
        // no other one: the room goes on without receiver
        enums.office = 'enum.rooms.office';
        receivers.office = { ...receivers.office, floor: 'eg' };
        learning.receiverMoved('office');
        expect(learning.learnRooms.find(r => r.planRoom === 'r2')).to.include({ id: 'Büro', receiver: false });
        expect(data.points[1].room).to.equal('Büro');
        expect(enums).to.deep.equal({ living: 'enum.rooms.living', Büro: 'enum.rooms.office' });
        // on the same floor nothing happens
        learning.receiverMoved('bath');
        expect(learning.learnRooms.map(r => r.id)).to.deep.equal(['living', 'Büro', 'bath']);
    });

    it('a place is on the chosen floor, without a choice on the one of its room', () => {
        const data: LearnData = {
            version: 1,
            enabled: false,
            rooms: [room('office', 'r2'), room('kitchen', 'eg:r2', false), room('balcony', '', false)],
            points: [point('a', 'office', 9, 6, {})],
        };
        const { learning } = learningOf(house, TEST_RECEIVERS, data);
        const start = (msg: object): any => {
            const answer: any = learning.command('learnStart', { device: 'phone', ...msg });
            learning.command('learnCancel', {});
            return answer.error ?? [answer.recording.room, answer.recording.floor];
        };
        expect(start({ room: 'office', x: 10, y: 6 })).to.deep.equal(['office', 'og']);
        expect(start({ room: 'office', x: 10, y: 6, floor: 'eg' })).to.deep.equal(['kitchen', 'eg']);
        expect(start({ room: 'kitchen', x: 10, y: 6 })).to.deep.equal(['kitchen', 'eg']);
        // outside of the plan
        expect(start({ room: 'balcony', x: -5, y: 6, floor: 'eg' })).to.deep.equal(['balcony', 'eg']);
        expect(start({ room: 'office', x: -5, y: 6, floor: 'eg' })).to.equal('learnError_noRoom');
        expect(learning.command('learnPointMove', { id: 'a', x: 10, y: 5 })).to.not.have.property('error');
        expect(data.points[0]).to.include({ room: 'office', floor: 'og', x: 10 });
        const { points, planRooms }: any = learning.command('learnGet', {});
        expect(points[0].floor).to.equal('og');
        expect(planRooms.filter((r: any) => r.floor === 'eg')).to.have.length(5);
        expect(planRooms.find((r: any) => r.id === 'eg:r3').receivers).to.deep.equal(['below']);
    });
});
