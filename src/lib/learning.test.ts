import { expect } from 'chai';
import { CALIBRATION_STEP_MS } from './device-calibration';
import { Learning, parseLearnData, RECORD_MS, summarize, type LearnData, type LearnRoom } from './learning';
import { placeHouse, readHouse, roomAt, type House } from './house-plan';
import { testPlan } from './house-plan.test';
import type { HouseOptions } from './house-source';
import { roomId } from './panel-bridge';
import { SignalTracker } from './signal-tracker';

/** Reception per place: receivers in kueche, flur, schlafen, wohnen; null = not heard */
const PLACES: Record<string, (number | null)[]> = {
    kueche: [-55, -70, -86, -70],
    kueche2: [-60, -73, -88, -66],
    flur: [-80, -71, -66, -80],
    flur2: [-76, -66, -70, -78],
    schlafen: [null, -81, -55, null],
    bad: [-73, -62, -80, null],
    bad2: [-70, -60, -82, null],
};
const RECEIVERS = ['kueche', 'flur', 'schlafen', 'wohnen'];

/** Adapter around the learning: clock, storage and reception */
class World {
    time = 1.8e12;
    saved: string | undefined;
    log: string[] = [];
    removed: string[] = [];
    written: string[] = [];
    byDistance = 'schlafen';
    offline = new Set<string>();
    house: House | undefined;
    options: HouseOptions = {};
    enums: Record<string, string> = {};
    positions: Record<string, [number, number]> = {};
    floors: Record<string, string> = {};
    private timers: { at: number; run: () => void }[] = [];
    tracker!: SignalTracker;
    learning!: Learning;

    constructor(data?: unknown) {
        this.saved = data ? JSON.stringify(data) : undefined;
        this.restart();
    }

    /**
     * A new instance of the adapter.
     *
     * @param load false: the learned points are not loaded yet
     */
    restart(load = true): void {
        this.timers = [];
        this.tracker = new SignalTracker(
            30_000,
            15_000,
            () => true,
            () => this.time,
        );
        const add = (text: string): void => {
            this.log.push(text);
        };
        this.learning = new Learning(
            {
                log: { debug: add, info: add, warn: add },
                now: () => this.time,
                later: (run, ms) => this.timers.push({ at: this.time + ms, run }),
                save: data => (this.saved = JSON.stringify(data)),
                roomId,
                roomIds: () => RECEIVERS,
                writeRoom: (room: LearnRoom) => this.written.push(room.id),
                removeRoom: room => this.removed.push(room.id),
                roomByDistance: () => this.byDistance,
                house: () => this.house,
                houseOptions: () => this.options,
                placeOf: id => {
                    const p = this.positions[id];
                    return p && { x: p[0], y: p[1], floor: this.floors[id] ?? this.house?.base };
                },
                enumOf: id => this.enums[id],
                assign: (id, enumId) => !!(this.enums[id] = enumId),
                release: id => delete this.enums[id],
                floorOf: id => this.floors[id] ?? this.house?.base,
                receivers: () =>
                    RECEIVERS.map(id => ({
                        id,
                        name: id,
                        position: this.positions[id],
                        floor: this.floors[id] ?? this.house?.base,
                    })),
                changed: () => {},
            },
            this.tracker,
            { relativeMargin: 0.2, minDwellMs: 5000 },
        );
        if (load) {
            this.learning.load(this.saved ? parseLearnData(JSON.parse(this.saved)) : undefined);
        }
        RECEIVERS.filter(r => !this.offline.has(r)).forEach(r => this.tracker.setOnline(r, true));
    }

    get data(): LearnData {
        return JSON.parse(this.saved ?? '{}');
    }

    /**
     * let the time pass with the device at a place
     *
     * @param place
     * @param seconds
     * @param shift
     * @param device the device that is there
     */
    stay(place: string, seconds: number, shift = 0, device = 'phone'): void {
        for (let i = 0; i < seconds; i++) {
            this.time += 1000;
            RECEIVERS.forEach((r, k) => {
                if (this.offline.has(r)) {
                    return;
                }
                this.tracker.seen(r);
                const value = PLACES[place][k];
                if (value !== null) {
                    this.learning.add(device, r, { rssi: value + shift + (i % 3) - 1, n: 3, t: this.time }, false);
                }
            });
            this.room(device); // evaluated all the time, like in the adapter
            for (const timer of this.timers.splice(0)) {
                if (timer.at <= this.time) {
                    timer.run();
                } else {
                    this.timers.push(timer);
                }
            }
        }
    }

    send(command: string, message: object = {}): any {
        return this.learning.command(command, { device: 'phone', ...message });
    }

    record(place: string, room: string, x: number, y: number): void {
        expect(this.send('learnStart', { room, x, y })).to.not.have.property('error');
        this.stay(place, RECORD_MS / 1000 + 2);
        expect(this.send('learnGet').pending.quality).to.equal('good');
        expect(this.send('learnAccept')).to.not.have.property('error');
    }

    /** all rooms with their points */
    learnAll(): void {
        this.send('learnSession', { step: 'rooms' });
        for (const id of ['kueche', 'flur', 'schlafen']) {
            this.send('learnRoomSave', { id, name: id, size: 'medium', target: 2 });
        }
        this.send('learnRoomSave', { name: 'Gäste Bad', size: 'small', target: 2 });
        this.record('kueche', 'kueche', 10, 10);
        this.record('kueche2', 'kueche', 8, 10);
        this.record('flur', 'flur', 5, 5);
        this.record('flur2', 'flur', 5, 7);
        this.record('schlafen', 'schlafen', 2, 2);
        this.record('bad', 'Gaeste_Bad', 8, 6);
        this.record('bad2', 'Gaeste_Bad', 9, 6);
    }

    room(device = 'phone'): string | undefined {
        return this.learning.decide(device, this.byDistance)?.room;
    }
}

describe('learning', () => {
    it('records raw values, also that a receiver does not hear the device, but not if it is offline', () => {
        const w = new World();
        w.offline.add('flur');
        w.tracker.setOnline('flur', false);
        w.send('learnRoomSave', { id: 'schlafen', name: 'Schlafzimmer' });
        w.send('learnStart', { room: 'schlafen', x: 1.234, y: 2 });
        w.stay('schlafen', 30);
        const running = w.send('learnGet').recording;
        expect(running).to.include({ room: 'schlafen', x: 1.23, y: 2, remaining: 30, total: 60 });
        expect(running.reports).to.include({ schlafen: 30, kueche: 0 });
        // the place is fixed from the start on
        expect(w.send('learnStart', { room: 'schlafen', x: 5, y: 5 }).error).to.equal('learnError_busy');
        w.stay('schlafen', 32);
        const { pending, recording } = w.send('learnGet');
        expect(recording).to.equal(undefined);
        expect(pending.signals).to.deep.equal({
            kueche: { heard: false },
            schlafen: { heard: true, rssi: -55, sd: 0.8, n: 180 },
            wohnen: { heard: false },
        });
        expect(pending.quality).to.equal('few');
    });

    it('a recording is finished by the adapter and survives a restart', () => {
        const w = new World();
        w.send('learnSession', { step: 'record' });
        w.send('learnRoomSave', { id: 'kueche', name: 'Küche' });
        w.send('learnStart', { room: 'kueche', x: 1, y: 2 });
        // nobody asks
        w.stay('kueche', 70);
        w.restart();
        const after = w.send('learnGet');
        expect(after.pending).to.include({ room: 'kueche', x: 1, y: 2, quality: 'good' });
        expect(after.session).to.deep.equal({ device: 'phone', step: 'record' });
        w.send('learnAccept');
        w.restart();
        expect(w.send('learnGet').points).to.have.length(1);
    });

    it('a restart during the recording: same place, progress is kept', () => {
        const w = new World();
        w.learnAll();
        w.send('learnStart', { room: 'flur', x: 4, y: 4 });
        w.stay('flur', 20);
        w.restart();
        const after = w.send('learnGet');
        expect(after.recording).to.equal(undefined);
        expect(after.interrupted).to.include({ room: 'flur', x: 4, y: 4 });
        expect(after.points).to.have.length(7);
        w.send('learnDiscard');
        expect(w.send('learnGet').interrupted).to.equal(undefined);
    });

    it('quality: notices a device that is moved, but not one that is turned', () => {
        const samples = (values: (t: number) => number[]): any[] =>
            Array.from({ length: 60 }, (_, t) =>
                values(t).map((rssi, r) => ({ receiver: `r${r}`, rssi, n: 2, t: t * 1000 })),
            ).flat();
        const quality = (values: (t: number) => number[]): string =>
            summarize(samples(values), 0, 60_000, ['r0', 'r1', 'r2', 'r3']).quality;
        const turn = (t: number): number => 4 * Math.sin((t / 60) * 2 * Math.PI);
        expect(quality(t => [-60 + turn(t), -70 - turn(t), -80 + turn(t)])).to.equal('good');
        expect(quality(t => (t < 30 ? [-55, -75, -80] : [-72, -60, -78]))).to.equal('moved');
        expect(quality(() => [-60])).to.equal('few');
    });

    it('without learned points or switched off nothing is decided and nothing is stored', () => {
        const w = new World();
        w.stay('kueche', 60);
        expect(w.learning.decide('phone', 'kueche')).to.equal(undefined);
        expect(w.saved).to.equal(undefined);
        expect(w.tracker.sizes.devices).to.equal(0);
        expect(w.send('learnEnable', { enabled: true }).error).to.equal('learnError_notEnough');
        w.learnAll();
        w.stay('bad', 40);
        expect(w.room()).to.equal(undefined);
        w.send('learnEnable', { enabled: true });
        expect(w.room()).to.equal('Gaeste_Bad');
        w.send('learnEnable', { enabled: false });
        expect(w.room()).to.equal(undefined);
        expect(w.send('learnGet').points).to.have.length(7);
    });

    it('room without receiver, failure of a receiver, device with another loudness', () => {
        const w = new World();
        w.learnAll();
        w.send('learnEnable', { enabled: true });
        expect(w.written).to.deep.equal(['Gaeste_Bad']);
        expect(w.learning.isStandalone('Gaeste_Bad')).to.equal(true);
        expect(w.learning.isStandalone('flur')).to.equal(false);
        w.restart();
        w.stay('bad', 40);
        expect(w.room()).to.equal('Gaeste_Bad');
        w.offline.add('kueche');
        w.tracker.setOnline('kueche', false);
        w.stay('bad', 60);
        expect(w.room()).to.equal('Gaeste_Bad');
        w.stay('flur', 60, 6);
        expect(w.room()).to.equal('flur');
        w.byDistance = 'not_home';
        expect(w.room()).to.equal('not_home');
        expect(w.learning.explain('phone', w.learning.decide('phone', 'flur')!)).to.match(
            /room flur.*flur -65.*points: p/,
        );
    });

    it('rooms: ids, duplicates, renaming keeps the points', () => {
        const w = new World();
        w.learnAll();
        expect(w.send('learnRoomSave', { name: 'gaeste bad' }).error).to.equal('learnError_roomExists');
        expect(w.send('learnRoomSave', { name: 'Flur' }).error).to.equal('learnError_roomExists');
        expect(w.send('learnRoomSave', { name: '???' }).error).to.equal('learnError_invalid');
        expect(w.send('learnRoomSave', { name: 'not_home' }).error).to.equal('learnError_invalid');
        expect(w.send('learnRoomSave', { id: 'unknown' }).error).to.equal('learnError_noRoom');
        const points = JSON.stringify(w.data.points);
        w.send('learnRoomSave', { id: 'Gaeste_Bad', name: 'WC' });
        expect(w.data.rooms.find(r => r.id === 'Gaeste_Bad')).to.include({ name: 'WC', target: 2 });
        expect(JSON.stringify(w.data.points)).to.equal(points);
    });

    it('a learned point is recorded again at the same or another place, or deleted', () => {
        const w = new World();
        w.learnAll();
        const point = w.data.points[2];
        w.send('learnStart', { replaces: point.id });
        w.stay('flur2', 62);
        expect(w.data.points).to.deep.include(point);
        w.send('learnAccept');
        const again = w.data.points.find(p => p.id === point.id)!;
        expect(again).to.include({ room: point.room, x: point.x, y: point.y });
        expect(again.time).to.be.greaterThan(point.time);
        expect(w.data.points).to.have.length(7);
        w.send('learnStart', { replaces: point.id, x: 7, y: 8 });
        w.stay('flur2', 62);
        w.send('learnAccept');
        expect(w.data.points.find(p => p.id === point.id)).to.include({ room: point.room, x: 7, y: 8 });
        expect(w.data.points).to.have.length(7);
        w.send('learnPointDelete', { id: point.id });
        expect(w.data.points).to.have.length(6);
    });

    it('a wrong place is corrected without a new recording, before and after taking the point over', () => {
        const w = new World();
        w.learnAll();
        const point = w.data.points[2];
        expect(w.send('learnPointMove', { id: point.id, x: 4.321, y: 5 }).error).to.equal(undefined);
        expect(w.data.points[2]).to.deep.equal({ ...point, x: 4.32, y: 5 });
        expect(w.send('learnPointMove', { id: 'unknown', x: 1, y: 1 }).error).to.equal('learnError_invalid');
        expect(w.send('learnPointMove', { id: point.id, x: 'a', y: 1 }).error).to.equal('learnError_invalid');
        expect(w.data.points[2]).to.include({ x: 4.32, y: 5 });
        w.send('learnStart', { room: 'flur', x: 1, y: 1 });
        w.stay('flur2', 62);
        w.send('learnAccept', { x: 2, y: 3 });
        expect(w.data.points.at(-1)).to.include({ room: 'flur', x: 2, y: 3 });
        expect(w.data.points).to.have.length(8);
    });

    it('skip reduces the planned points, reset deletes everything', () => {
        const w = new World();
        w.learnAll();
        w.send('learnRoomSave', { id: 'flur', target: 4 });
        w.send('learnSkip', { room: 'flur' });
        expect(w.data.rooms.find(r => r.id === 'flur')?.target).to.equal(3);
        w.send('learnReset');
        expect(w.data).to.deep.equal({ version: 1, enabled: false, rooms: [], points: [] });
        expect(w.removed).to.include('Gaeste_Bad');
    });

    it('a receiver appears in a learned room, a panel is renamed', () => {
        const w = new World();
        w.learnAll();
        expect(w.learning.receiverAppeared('Gaeste_Bad')).to.equal(true);
        expect(w.learning.receiverAppeared('Gaeste_Bad')).to.equal(false);
        expect(w.learning.isStandalone('Gaeste_Bad')).to.equal(false);
        w.learning.renameReceiver('flur', 'Diele');
        expect(w.data.rooms.map(r => r.id))
            .to.include('Diele')
            .and.not.include('flur');
        expect(w.data.points.filter(p => p.room === 'Diele')).to.have.length(2);
        expect(w.data.points.every(p => p.signals.Diele && !p.signals.flur)).to.equal(true);
    });

    it('check: typical error, rooms that are mixed up', async () => {
        const w = new World();
        w.learnAll();
        const { check: good } = (await w.learning.check()) as any;
        expect(good.single).to.deep.equal(['schlafen']);
        expect(good.points.filter((p: any) => p.found === p.room)).to.have.length(6);
        expect(good.error).to.be.within(0.5, 3);
        // a room that looks exactly like the bathroom
        w.send('learnRoomSave', { name: 'Ankleide', target: 2 });
        w.record('bad', 'Ankleide', 3, 6);
        w.record('bad2', 'Ankleide', 3, 7);
        const { confused } = ((await w.learning.check()) as any).check;
        expect(confused[0].rooms).to.deep.equal(['Ankleide', 'Gaeste_Bad']);
        expect(confused[0].count).to.be.greaterThan(0);
    });

    it('floor plan: rooms, number of points and places come from it', () => {
        const w = new World();
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        // hangs at the wall, a few centimetres inside the neighbouring room
        w.positions = { kueche: [5.95, 6], wohnen: [1, 7], flur: [1, 3] };
        w.learning.houseChanged();
        const room = (name: string): any => w.send('learnGet').planRooms.find((r: any) => r.name === name);
        expect(room('Küche')).to.include({ receiver: 'kueche', points: 5, area: 16, small: false });
        expect(room('Wohnzimmer')).to.include({ receiver: 'wohnen' });
        expect(room('Flur')).to.include({ receiver: 'flur' });
        expect(room('Bad').receiver).to.equal(undefined);
        expect(room('Schacht').small).to.equal(true);
        w.send('learnRoomSave', { id: 'kueche', name: 'Küche', planRoom: 'r2' });
        w.send('learnRoomSave', { name: 'Bad', planRoom: 'r4' });
        expect(w.send('learnRoomSave', { name: 'Zweites Bad', planRoom: 'r4' }).error).to.equal(
            'learnError_roomExists',
        );
        expect(w.data.rooms.map(r => [r.id, r.receiver, r.target, r.planRoom])).to.deep.equal([
            ['kueche', true, 5, 'r2'],
            ['Bad', false, 5, 'r4'],
        ]);
        expect(room('Bad').places).to.have.length(5);
        // the place decides, not the chosen room
        w.send('learnStart', { room: 'kueche', x: 6, y: 1 });
        expect(w.send('learnGet').recording.room).to.equal('Bad');
    });

    it('floor plan added later: learned rooms are connected by their points; the position stays in the room', () => {
        const w = new World();
        w.learnAll();
        w.send('learnEnable', { enabled: true });
        // the hallway is bent around the corner of the bathroom, the middle between its two points lies outside
        const bent = (id: string, name: string, points: [number, number][]): House['rooms'][number] => ({
            id,
            name,
            points,
            area: 10,
        });
        w.house = {
            walls: [],
            openings: [],
            obstacles: [],
            rooms: [
                bent('a', 'Diele', [
                    [4, 4],
                    [6, 4],
                    [6, 5.5],
                    [4.5, 5.5],
                    [4.5, 6.5],
                    [6, 6.5],
                    [6, 8],
                    [4, 8],
                ]),
                bent('b', 'Bad', [
                    [7, 5],
                    [10, 5],
                    [10, 7],
                    [7, 7],
                ]),
            ],
        };
        w.learning.houseChanged();
        expect(w.data.rooms.find(r => r.id === 'flur')?.planRoom).to.equal('a');
        expect(w.data.rooms.find(r => r.id === 'Gaeste_Bad')?.planRoom).to.equal('b');
        expect(w.data.rooms.find(r => r.id === 'kueche')?.planRoom).to.equal(undefined);
        w.stay('flur', 40);
        const between = { kueche: -78, flur: -68.5, schlafen: -68, wohnen: -79 };
        for (let i = 0; i < 30; i++) {
            w.time += 1000;
            for (const [r, rssi] of Object.entries(between)) {
                w.learning.add('phone', r, { rssi, n: 3, t: w.time }, false);
            }
            const { estimate } = w.learning.decide('phone', 'flur')!;
            expect(roomAt(w.house, [estimate!.x, estimate!.y])?.id).to.equal('a');
        }
    });

    it('a corrected plan: learned points follow the walls, a room with another id is found again by them', () => {
        const w = new World();
        w.learnAll();
        const hall: House['rooms'][number] = {
            id: 'a',
            name: 'Diele',
            points: [
                [4, 4],
                [6, 4],
                [6, 8],
                [4, 8],
            ],
            area: 8,
        };
        w.house = { walls: [], openings: [], obstacles: [], rooms: [hall] };
        w.learning.houseChanged();
        expect(w.data.rooms.find(r => r.id === 'flur')?.planRoom).to.equal('a');
        const before = w.data.points.map(p => [p.x, p.y]);
        // the plan moved by half a metre; the room has another id now
        w.learning.followPlan({ moved: true, follow: ([x, y], floor) => ({ point: [x + 0.5, y], floor }) });
        expect(w.data.points.map(p => [p.x, p.y])).to.deep.equal(before.map(([x, y]) => [x + 0.5, y]));
        w.house = { ...w.house, rooms: [{ ...hall, id: 'b', points: hall.points.map(([x, y]) => [x + 0.5, y]) }] };
        w.learning.houseChanged();
        expect(w.data.rooms.find(r => r.id === 'flur')?.planRoom).to.equal('b');
        // corrected while the adapter was not running: the plan is read before the learned points
        const ys = w.data.points.map(p => p.y + 1);
        w.restart(false);
        w.learning.followPlan({ moved: true, follow: ([x, y], floor) => ({ point: [x, y + 1], floor }) });
        w.learning.load(parseLearnData(JSON.parse(w.saved!)));
        expect(w.data.points.map(p => p.y)).to.deep.equal(ys);
    });

    it('the uncertainty is calibrated with the own points, after changes again', async () => {
        const w = new World();
        w.learnAll();
        const learning = w.learning as any;
        expect(learning.uncertaintyScale).to.equal(1);
        await learning.calibrate();
        const scale = learning.uncertaintyScale;
        expect(scale).to.be.within(0.3, 5);
        expect(scale).to.not.equal(1);
        // a new point: calibrated again later, not at once
        w.record('flur', 'flur', 4, 6);
        expect(learning.calibration).to.equal('due');
    });

    it('a base: the points of the other device are converted, a real measurement wins', () => {
        const w = new World();
        w.learnAll();
        w.send('learnEnable', { enabled: true });
        // the tablet at exactly the place of the phone's point in the hall, quieter and different per receiver
        const tab = (command: string, message: object = {}): any =>
            w.learning.command(command, { device: 'tab', ...message });
        expect(tab('learnStart', { room: 'flur', x: 5, y: 5 })).to.not.have.property('error');
        w.stay('flur', RECORD_MS / 1000 + 2, -6, 'tab');
        expect(tab('learnAccept')).to.not.have.property('error');
        const learning = w.learning as any;
        const ids: string[] = learning.modelFor('tab').points.map((p: { id: string }) => p.id);
        // 6 points of the phone converted, the one at the base is replaced by the real one
        expect(ids.filter(id => id.endsWith('~tab'))).to.have.length(6);
        expect(ids.filter(id => !id.includes('~'))).to.have.length(1);
        // the phone sees the tablet's point converted as well, but has its own at the same place
        expect(learning.modelFor('phone').points.some((p: { id: string }) => p.id.includes('~'))).to.equal(false);
        w.stay('kueche', 40, -6, 'tab');
        expect(w.room('tab')).to.equal('kueche');
        // changing the room takes a while
        w.stay('bad', 90, -6, 'tab');
        expect(w.room('tab')).to.equal('Gaeste_Bad');
    });

    it('devices calibrated at one spot: the difference is known, the comparison needs less offset', () => {
        const w = new World();
        w.learnAll();
        w.send('learnEnable', { enabled: true });
        const calibrate = (device: string, shift: number): void => {
            for (let step = 0; step < 8; step++) {
                expect(w.learning.command('learnCalibrate', { device, step })).to.not.have.property('error');
                // every position a little different
                w.stay('flur', CALIBRATION_STEP_MS / 1000 + 2, shift + (step % 4) - 1.5, device);
            }
        };
        // the tablet is 14 dB quieter: more than the 10 dB the comparison allows without calibration
        expect((w.learning as any).liveOf('tab').offsetMax).to.equal(10);
        calibrate('phone', 0);
        expect(w.learning.command('learnCalibrate', { device: 'tab', step: 8 })).to.have.property('error');
        calibrate('tab', -14);
        const status = w.send('learnGet').calibration;
        expect(status.reference).to.equal('phone');
        expect(status.devices.phone).to.deep.include({ offset: 0, failed: false });
        expect(status.devices.tab.offset).to.be.closeTo(-14, 0.6);
        expect(status.devices.tab.spread).to.be.within(0.5, 3);
        expect(status.devices.tab.done).to.have.length(8);
        w.stay('bad', 40, -14, 'tab');
        expect(w.room('tab')).to.equal('Gaeste_Bad');
        // all points come from a calibrated device: little offset left
        expect((w.learning as any).liveOf('tab').offsetMax).to.be.within(3, 8);
        // survives a restart, can be removed
        w.restart();
        expect(w.send('learnGet').calibration.devices.tab.offset).to.be.closeTo(-14, 0.6);
        w.learning.command('learnCalibrateReset', { device: 'tab' });
        expect(w.send('learnGet').calibration.devices.tab).to.equal(undefined);
    });

    it('points recorded with the version before the wall model are valid without any change', () => {
        // written by the version that introduced the floor plan, shortened to what is needed
        const signals = (values: (number | null)[]): object =>
            Object.fromEntries(
                RECEIVERS.map((r, i) => [
                    r,
                    values[i] === null ? { heard: false } : { heard: true, rssi: values[i], sd: 2.1, n: 88 },
                ]),
            );
        const point = (id: string, room: string, x: number, y: number, place: string): object => ({
            id,
            room,
            x,
            y,
            signals: signals(PLACES[place]),
            quality: 'good',
            time: 1797700000000,
            device: 'phone',
        });
        const stored = {
            version: 1,
            enabled: true,
            rooms: [
                { id: 'kueche', name: 'Küche', receiver: true, size: 'large', target: 5, planRoom: 'r2' },
                { id: 'flur', name: 'Flur', receiver: true, size: 'large', target: 5, planRoom: 'r3' },
                { id: 'Bad', name: 'Bad', receiver: false, size: 'large', target: 5, planRoom: 'r4' },
            ],
            points: [
                point('p1', 'kueche', 8, 6, 'kueche'),
                point('p2', 'flur', 1, 2, 'flur'),
                point('p3', 'Bad', 5, 1.2, 'bad'),
            ],
            session: { device: 'phone', step: 'check', room: 'flur' },
        };
        for (const options of [{}, { walls: true }] as HouseOptions[]) {
            for (const withPlan of [false, true]) {
                const w = new World(stored);
                w.positions = { kueche: [9.9, 6], flur: [0.1, 1], wohnen: [0.1, 6] };
                w.options = options;
                w.house = withPlan
                    ? placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 })
                    : undefined;
                w.learning.houseChanged();
                for (const [place, room] of [
                    ['bad', 'Bad'],
                    ['flur', 'flur'],
                    ['kueche', 'kueche'],
                ]) {
                    w.stay(place, 70);
                    const state = w.learning.decide('phone', 'flur')!;
                    expect(state.room, `${place} ${withPlan} ${JSON.stringify(options)}`).to.equal(room);
                    const { estimate } = state;
                    if (withPlan) {
                        expect(roomAt(w.house!, [estimate!.x, estimate!.y])?.name).to.equal(
                            stored.rooms.find(r => r.id === room)!.name,
                        );
                    }
                }
                w.send('learnSession', { step: 'record' });
                expect(w.data.points).to.deep.equal(stored.points);
                expect(w.data.rooms).to.deep.equal(stored.rooms);
            }
        }
    });

    it('places between the points: on as soon as the plan is fixed, can be switched off', async () => {
        const w = new World();
        for (const id of ['kueche', 'flur', 'schlafen', 'wohnen']) {
            w.send('learnRoomSave', { id, name: id });
        }
        w.record('kueche', 'kueche', 9, 6);
        w.record('flur', 'flur', 1, 2);
        w.record('bad', 'flur', 4, 3.2);
        w.send('learnEnable', { enabled: true });
        w.positions = { kueche: [9.9, 6], flur: [0.1, 1], wohnen: [0.1, 6], schlafen: [9.9, 1] };
        // next to the receiver of a room without any learned point
        w.stay('schlafen', 60);
        expect(w.room()).to.not.equal('schlafen');
        const plan = testPlan();
        plan.plans.main.building.floors[0].rooms[3].name = 'schlafen';
        w.house = placeHouse(readHouse(plan, 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        w.learning.houseChanged();
        w.stay('schlafen', 60);
        expect(w.room()).to.equal('schlafen');
        w.options = { onlyPoints: true, walls: true };
        w.learning.houseChanged();
        w.stay('schlafen', 60);
        expect(w.room()).to.not.equal('schlafen');
        expect(((await w.learning.check()) as any).check).to.not.have.property('plan');
    });

    it('check compares with and without walls', async () => {
        const w = new World();
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        w.positions = { kueche: [9.9, 6], flur: [0.1, 1], wohnen: [0.1, 6], schlafen: [9.9, 1] };
        w.learnAll();
        w.learning.houseChanged();
        const { check } = (await w.learning.check()) as any;
        expect(check.plan.walls.total).to.equal(check.plan.noWalls.total);
        expect(check.plan.noWalls.right).to.be.greaterThan(0);
    });

    it('floor plan without learned points: off by default, needs rooms, gives way to learned points', () => {
        const w = new World();
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        w.positions = { kueche: [9.9, 6], flur: [0.1, 1], wohnen: [0.1, 6], schlafen: [9.9, 1] };
        w.learning.houseChanged();
        w.stay('kueche', 40);
        expect(w.room()).to.equal(undefined);
        w.options = { withoutPoints: true };
        w.learning.houseChanged();
        // no rooms set up: nobody knows how they are called
        w.stay('kueche', 40);
        expect(w.room()).to.equal(undefined);
        for (const [id, planRoom] of Object.entries({ kueche: 'r2', wohnen: 'r1', flur: 'r3', schlafen: 'r4' })) {
            expect(w.send('learnRoomSave', { id, planRoom })).to.not.have.property('error');
        }
        w.stay('schlafen', 40);
        expect(w.room()).to.equal('schlafen');
        expect(w.send('learnGet').usable).to.equal(false);
        expect(w.send('learnEnable', { enabled: true }).error).to.equal('learnError_notEnough');
        w.house = undefined;
        w.learning.houseChanged();
        expect(w.room()).to.equal(undefined);
    });

    it('two receivers in one ioBroker room are learned as one room, stored points stay valid', () => {
        const w = new World();
        for (const id of ['kueche', 'flur', 'wohnen']) {
            w.send('learnRoomSave', { id, name: id, target: 2 });
        }
        w.record('kueche', 'kueche', 10, 10);
        w.record('flur', 'flur', 5, 5);
        w.record('flur2', 'wohnen', 5, 7);
        w.send('learnEnable', { enabled: true });
        const points = JSON.stringify(w.data.points);
        // the user says later that both receivers hang in the same room
        w.enums = { flur: 'enum.rooms.hall', wohnen: 'enum.rooms.hall', schlafen: 'enum.rooms.hall' };
        w.learning.houseChanged();
        w.stay('flur2', 40);
        expect(w.room()).to.equal('flur');
        w.stay('flur', 40);
        expect(w.room()).to.equal('flur');
        w.send('learnSession', { step: 'check' });
        expect(JSON.stringify(w.data.points)).to.equal(points);
        // the third receiver of the room cannot be learned again
        expect(w.send('learnRoomSave', { id: 'schlafen' }).error).to.equal('learnError_roomExists');
        expect(w.send('learnRoomSave', { name: 'Diele', enumId: 'enum.rooms.hall' }).error).to.equal(
            'learnError_roomExists',
        );
        w.send('learnRoomSave', { name: 'Bad', enumId: 'enum.rooms.bath' });
        expect(w.enums.Bad).to.equal('enum.rooms.bath');
    });

    it('home3d knows the ioBroker room: it connects learned rooms and receivers', () => {
        const w = new World();
        w.learnAll();
        const plan = testPlan();
        const rooms = plan.plans.main.building.floors[0].rooms;
        rooms[3].name = 'Raum 4';
        rooms[3].area_id = 'enum.rooms.Haus.bath';
        rooms[0].area_id = 'not an enum';
        w.house = placeHouse(readHouse(plan, 'main', 'eg'), { x: 100, y: 0, turns: 0 });
        expect(w.house.rooms.map(r => r.enumId)).to.deep.equal([
            undefined,
            undefined,
            undefined,
            'enum.rooms.Haus.bath',
            undefined,
        ]);
        w.positions = { wohnen: [105, 1] };
        expect(w.learning.planEnumOf('wohnen')).to.equal('enum.rooms.Haus.bath');
        expect(w.learning.planEnumOf('flur')).to.equal(undefined);
        w.enums = { Gaeste_Bad: 'enum.rooms.Haus.bath' };
        w.learning.houseChanged();
        expect(w.data.rooms.find(r => r.id === 'Gaeste_Bad')?.planRoom).to.equal('r4');
        expect(w.send('learnGet').planRooms[3].room).to.equal('Gaeste_Bad');
    });

    it('unusable stored data is dropped', () => {
        expect(parseLearnData({ version: 2 })).to.equal(undefined);
        expect(parseLearnData('x')).to.equal(undefined);
        const w = new World();
        w.learnAll();
        const data: any = w.data;
        data.points[0].x = 'abc';
        data.points[1].room = 'unknown';
        data.points[2].signals.flur = { heard: true, rssi: null };
        const parsed = parseLearnData(data)!;
        expect(parsed.points).to.have.length(5);
        expect(parsed.points[0].signals).to.not.have.property('flur');
    });
});
