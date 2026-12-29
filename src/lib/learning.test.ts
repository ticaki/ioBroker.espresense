import { expect } from 'chai';
import { Learning, parseLearnData, RECORD_MS, summarize, type LearnData, type LearnRoom } from './learning';
import { insidePolygon, placeHouse, readHouse, roomAt, suggestPlaces, type House } from './house-plan';
import { testPlan } from './house-plan.test';
import type { HouseOptions } from './house-source';
import { roomId } from './panel-bridge';
import { SignalTracker } from './signal-tracker';
import { parseTestRecord } from './test-record';
import { TEST_LEAD_MS } from './room-test';
import { walkHead } from './walk-places';
import { parseWalk, WALK_MAX_MS, type Walk } from './walks';

/** Reception per place: receivers in kueche, flur, schlafen, wohnen; null = not heard */
const PLACES: Record<string, (number | null)[]> = {
    kueche: [-55, -70, -86, -70],
    kueche2: [-60, -73, -88, -66],
    flur: [-80, -71, -66, -80],
    flur2: [-76, -66, -70, -78],
    schlafen: [null, -81, -55, null],
    wohnen: [-74, -83, null, -52],
    bad: [-73, -62, -80, null],
    bad2: [-70, -60, -82, null],
    // in front of the door
    outside: [-88, -76, -92, -90],
};
const RECEIVERS = ['kueche', 'flur', 'schlafen', 'wohnen'];

/** Adapter around the learning: clock, storage and reception */
class World {
    time = 1.8e12;
    saved: string | undefined;
    log: string[] = [];
    removed: string[] = [];
    /** files of the walks */
    files: Record<string, string> = {};
    /** files of the final tests */
    tests: Record<string, string> = {};
    boosts: boolean[] = [];
    written: string[] = [];
    byDistance = 'schlafen';
    offline = new Set<string>();
    house: House | undefined;
    options: HouseOptions = {};
    enums: Record<string, string> = {};
    positions: Record<string, [number, number]> = {};
    floors: Record<string, string> = {};
    /** receivers that do not report the device below this level */
    limits: Record<string, number> = {};
    /** devices whose single measurements are needed */
    measured = new Set<string>();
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
            (_device, receiver) => this.limits[receiver],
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
                saveWalk: walk => (this.files[walk.id] = JSON.stringify(walk)),
                changeWalk: (id, change, done) => {
                    const walk = parseWalk(JSON.parse(this.files[id]))!;
                    change(walk);
                    this.files[id] = JSON.stringify(walk);
                    this.timers.push({ at: this.time, run: () => done(walk) });
                },
                deleteWalk: id => delete this.files[id],
                saveTest: record => (this.tests[record.id] = JSON.stringify(record)),
                deleteTest: id => delete this.tests[id],
                boost: on => this.boosts.push(on),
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
                measures: device => this.measured.has(device),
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
            this.learning.loadWalks(Object.values(this.files).map(f => walkHead(parseWalk(JSON.parse(f))!)));
            this.learning.loadTests(Object.values(this.tests).map(f => parseTestRecord(JSON.parse(f))!));
            this.learning.load(this.saved ? parseLearnData(JSON.parse(this.saved)) : undefined);
        }
        RECEIVERS.filter(r => !this.offline.has(r)).forEach(r => this.tracker.setOnline(r, true));
    }

    get data(): LearnData {
        return JSON.parse(this.saved ?? '{}');
    }

    /**
     * let the time pass without any message
     *
     * @param seconds how long
     */
    advance(seconds: number): void {
        this.time += seconds * 1000;
        RECEIVERS.filter(r => !this.offline.has(r)).forEach(r => this.tracker.seen(r));
        this.runTimers();
    }

    /**
     * let the time pass with the device at a place
     *
     * @param place name of the place with its signal levels
     * @param seconds how long
     * @param shift added to every signal level, in dB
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
            this.runTimers();
        }
    }

    private runTimers(): void {
        for (const timer of this.timers.splice(0)) {
            if (timer.at <= this.time) {
                timer.run();
            } else {
                this.timers.push(timer);
            }
        }
    }

    send(command: string, message: object = {}): any {
        return this.learning.command(command, { device: 'phone', ...message });
    }

    record(place: string, room: string, x: number, y: number): void {
        expect(this.send('learnStart', { room, x, y })).to.not.have.property('error');
        this.stay(place, RECORD_MS / 1000 + 2);
        // stored at once
        expect(this.send('learnGet').last.quality).to.equal('good');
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

/** seconds until a final test counts, and until it has ended for sure */
const LEAD_S = TEST_LEAD_MS / 1000;
const TEST_S = LEAD_S + 92;

describe('learning', () => {
    it('records raw values, also that a receiver does not hear the device, but not if it is offline', () => {
        const w = new World();
        w.offline.add('flur');
        w.tracker.setOnline('flur', false);
        w.send('learnRoomSave', { id: 'schlafen', name: 'Schlafzimmer' });
        w.send('learnStart', { room: 'schlafen', x: 1.234, y: 2 });
        w.stay('schlafen', 15);
        const running = w.send('learnGet').recording;
        expect(running).to.include({ room: 'schlafen', x: 1.23, y: 2, remaining: 15, total: 30 });
        expect(running.reports).to.include({ schlafen: 15, kueche: 0 });
        // the place is fixed from the start on
        expect(w.send('learnStart', { room: 'schlafen', x: 5, y: 5 }).error).to.equal('learnError_busy');
        w.stay('schlafen', 17);
        const { pending, recording, last } = w.send('learnGet');
        expect(pending).to.equal(undefined);
        expect(recording).to.equal(undefined);
        expect(last.signals).to.deep.equal({
            kueche: { heard: false },
            schlafen: { heard: true, rssi: -55, sd: 0.8, n: 90 },
            wohnen: { heard: false },
        });
        expect(last.quality).to.equal('few');
        expect(w.data.points).to.have.length(1);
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
        expect(after.pending).to.equal(undefined);
        expect(after.points).to.have.length(1);
        expect(after.points[0]).to.include({ room: 'kueche', x: 1, y: 2, quality: 'good' });
        expect(after.session).to.deep.equal({ device: 'phone', step: 'record' });
        // waiting for a decision, stored by an earlier version: taken over at the start
        const data = w.data;
        const [point] = data.points;
        w.saved = JSON.stringify({ ...data, points: [], pending: { ...point, id: 'old' } });
        w.restart();
        expect(w.send('learnGet').points.map((p: { id: string }) => p.id)).to.deep.equal(['old']);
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

    it('tells whether there are enough receivers to learn rooms', () => {
        const w = new World();
        const setup = (): object => w.send('learnGet').setup;
        expect(setup()).to.deep.equal({ receivers: 4, online: 4, needed: 3, enough: true });
        // switched off for a moment
        w.tracker.setOnline('flur', false);
        w.tracker.setOnline('kueche', false);
        expect(setup()).to.deep.equal({ receivers: 4, online: 2, needed: 3, enough: true });
        w.offline = new Set(['flur', 'kueche']);
        w.restart();
        expect(setup()).to.deep.equal({ receivers: 2, online: 2, needed: 3, enough: false });
    });

    it('a new room called like a receiver is the room of this receiver', () => {
        const w = new World();
        // the receiver is called kueche
        const { rooms } = w.send('learnRoomSave', { name: 'Küche' });
        expect(rooms).to.have.length(1);
        expect(rooms[0]).to.include({ id: 'kueche', name: 'Küche', receiver: true });
        expect(w.written).to.deep.equal([]);
        expect(w.send('learnRoomSave', { name: 'FLUR' }).rooms[1]).to.include({ id: 'flur', name: 'FLUR' });
        // only once
        expect(w.send('learnRoomSave', { name: 'Küche' }).error).to.equal('learnError_roomExists');
        expect(w.send('learnRoomSave', { name: 'Diele' }).rooms[2]).to.include({ id: 'Diele', receiver: false });
    });

    it('a room of another floor is not the one of a receiver with the same name', () => {
        const w = new World();
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        const [room] = w.house.rooms;
        w.floors.flur = 'elsewhere';
        const other = w.send('learnRoomSave', { name: 'Flur', planRoom: room.id });
        expect(other.error).to.equal('learnError_roomExists');
        delete w.floors.flur;
        const { rooms } = w.send('learnRoomSave', { name: 'Flur', planRoom: room.id });
        expect(rooms[0]).to.include({ id: 'flur', receiver: true, planRoom: room.id });
    });

    it('the area of a device is only told while its position comes from the learned points', () => {
        const w = new World();
        w.learnAll();
        const area = (): any => (w.learning.command('learnArea', { device: 'phone' }) as any).area;
        w.send('learnEnable', { enabled: true });
        w.stay('flur2', 32);
        const { outlines } = area();
        const { x, y } = w.data.points[2];
        const xs = outlines.flat().map((p: number[]) => p[0]);
        const ys = outlines.flat().map((p: number[]) => p[1]);
        expect(x).to.be.within(Math.min(...xs), Math.max(...xs));
        expect(y).to.be.within(Math.min(...ys), Math.max(...ys));
        w.byDistance = 'not_home';
        expect(area()).to.equal(undefined);
        w.byDistance = 'flur';
        expect(area()).to.not.equal(undefined);
        w.send('learnEnable', { enabled: false });
        expect(area()).to.equal(undefined);
    });

    it('a learned point is recorded again at the same or another place, or deleted', () => {
        const w = new World();
        w.learnAll();
        const point = w.data.points[2];
        w.send('learnStart', { replaces: point.id });
        w.stay('flur2', 32);
        const again = w.data.points.find(p => p.id === point.id)!;
        expect(again).to.include({ room: point.room, x: point.x, y: point.y });
        expect(again.time).to.be.greaterThan(point.time);
        expect(w.data.points).to.have.length(7);
        w.send('learnStart', { replaces: point.id, x: 7, y: 8 });
        w.stay('flur2', 32);
        expect(w.data.points.find(p => p.id === point.id)).to.include({ room: point.room, x: 7, y: 8 });
        expect(w.data.points).to.have.length(7);
        w.send('learnPointDelete', { id: point.id });
        expect(w.data.points).to.have.length(6);
    });

    it('a wrong place is corrected without a new recording', () => {
        const w = new World();
        w.learnAll();
        const point = w.data.points[2];
        expect(w.send('learnPointMove', { id: point.id, x: 4.321, y: 5 }).error).to.equal(undefined);
        expect(w.data.points[2]).to.deep.equal({ ...point, x: 4.32, y: 5 });
        expect(w.send('learnPointMove', { id: 'unknown', x: 1, y: 1 }).error).to.equal('learnError_invalid');
        expect(w.send('learnPointMove', { id: point.id, x: 'a', y: 1 }).error).to.equal('learnError_invalid');
        expect(w.data.points[2]).to.include({ x: 4.32, y: 5 });
        w.send('learnStart', { room: 'flur', x: 1, y: 1 });
        w.stay('flur2', 32);
        const { last } = w.send('learnGet');
        w.send('learnPointMove', { id: last.id, x: 2, y: 3 });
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
        expect(w.data).to.deep.equal({ version: 1, enabled: false, auto: true, rooms: [], points: [] });
        expect(w.removed).to.include('Gaeste_Bad');
    });

    it('a removed receiver: a room with points goes on without it, one without points goes', () => {
        const w = new World();
        w.learnAll();
        w.send('learnRoomSave', { id: 'wohnen', name: 'wohnen' });
        const points = w.data.points.length;
        expect(w.learning.receiverRemoved('wohnen')).to.equal(undefined);
        expect(w.data.rooms.map(r => r.id)).to.not.include('wohnen');
        expect(w.learning.receiverRemoved('flur')).to.include({ id: 'flur', receiver: false });
        expect(w.learning.isStandalone('flur')).to.equal(true);
        expect(w.data.points).to.have.length(points);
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

    it('points recorded at the same place with several devices move together', () => {
        const w = new World();
        w.learnAll();
        const [first] = w.data.points.filter(p => p.room === 'kueche');
        // the same place again with another device
        w.learning.load(
            parseLearnData({
                ...JSON.parse(w.saved!),
                points: [...w.data.points, { ...first, id: 'tablet', device: 'tablet' }],
            }),
        );
        expect(w.send('learnPointMove', { id: 'tablet', x: first.x + 0.5, y: first.y }).error).to.equal(undefined);
        const moved = w.data.points.filter(p => p.id === 'tablet' || p.id === first.id);
        expect(moved.map(p => [p.x, p.y])).to.deep.equal([
            [first.x + 0.5, first.y],
            [first.x + 0.5, first.y],
        ]);
        // the other points of the room stay
        expect(w.data.points.filter(p => p.room === 'kueche' && p.x === first.x + 0.5)).to.have.length(2);
    });

    it('points up to 5 cm apart are one mark and move together, not farther ones or other floors', () => {
        const w = new World();
        w.learnAll();
        const [first] = w.data.points.filter(p => p.room === 'kueche');
        const at = (id: string, dx: number, more: object = {}): object => ({
            ...first,
            id,
            device: id,
            x: first.x + dx,
            ...more,
        });
        w.learning.load(
            parseLearnData({
                ...JSON.parse(w.saved!),
                // "chain" is only close to "near"
                points: [
                    ...w.data.points,
                    at('near', 0.04),
                    at('chain', 0.08),
                    at('far', 0.15),
                    at('floor', 0, { floor: 'up' }),
                    at('room', 0, { room: 'flur' }),
                ],
            }),
        );
        w.send('learnPointMove', { id: first.id, x: first.x + 0.5, y: first.y });
        const x = (id: string): number => w.data.points.find(p => p.id === id)!.x;
        expect([first.id, 'near', 'chain'].map(x)).to.deep.equal([first.x + 0.5, first.x + 0.5, first.x + 0.5]);
        expect(['far', 'floor', 'room'].map(x)).to.deep.equal([first.x + 0.15, first.x, first.x]);
    });

    it('a point is only recorded again with its own device', () => {
        const w = new World();
        w.learnAll();
        const point = w.data.points[2];
        const before = JSON.stringify(w.data.points);
        const answer = w.learning.command('learnStart', { device: 'tab', replaces: point.id }) as { error?: string };
        expect(answer.error).to.equal('learnError_otherDevice');
        expect(w.send('learnGet').recording).to.equal(undefined);
        expect(JSON.stringify(w.data.points)).to.equal(before);
    });

    it('a point remembers below which level a receiver did not report while it was recorded', () => {
        const w = new World();
        w.limits.schlafen = -85.5;
        w.learnAll();
        expect(w.data.points.length).to.be.greaterThan(0);
        for (const p of w.data.points) {
            expect(p.signals.schlafen.floor, p.id).to.equal(-85.5);
            expect(p.signals.kueche, p.id).to.not.have.property('floor');
        }
        // the limit of the node is switched off later: the points keep what was true when they were recorded
        w.limits = {};
        w.restart();
        expect(w.data.points.every(p => p.signals.schlafen.floor === -85.5)).to.equal(true);
        expect(parseLearnData(JSON.parse(w.saved!))?.points[0].signals.schlafen.floor).to.equal(-85.5);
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

    it('changes in a row, as at the start, make the model only once and only if it is needed', () => {
        const w = new World();
        w.learnAll();
        w.send('learnEnable', { enabled: true });
        const learning = w.learning as any;
        const create = learning.createModel.bind(learning);
        let made = 0;
        learning.createModel = (...args: unknown[]): unknown => {
            made++;
            return create(...args);
        };
        learning.load(learning.data);
        w.learning.houseChanged();
        w.learning.houseChanged();
        expect(made).to.equal(0);
        w.learning.logUse();
        expect(w.learning.active).to.equal(true);
        expect(made).to.equal(1);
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
        const learning = w.learning as any;
        const ids: string[] = learning.modelFor('tab', learning.chosen).points.map((p: { id: string }) => p.id);
        // 6 points of the phone converted, the one at the base is replaced by the real one
        expect(ids.filter(id => id.endsWith('~tab'))).to.have.length(6);
        expect(ids.filter(id => !id.includes('~'))).to.have.length(1);
        // the phone sees the tablet's point converted as well, but has its own at the same place
        const phone: { id: string }[] = learning.modelFor('phone', learning.chosen).points;
        expect(phone.some(p => p.id.includes('~'))).to.equal(false);
        w.stay('kueche', 40, -6, 'tab');
        expect(w.room('tab')).to.equal('kueche');
        // changing the room takes a while
        w.stay('bad', 90, -6, 'tab');
        expect(w.room('tab')).to.equal('Gaeste_Bad');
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

describe('walks', () => {
    const world = (): World => {
        const w = new World();
        w.send('learnRoomSave', { id: 'kueche', name: 'Küche' });
        w.send('learnRoomSave', { id: 'flur', name: 'Flur' });
        return w;
    };
    const stored = (w: World): Walk[] => Object.values(w.files).map(f => JSON.parse(f) as Walk);
    const walk = (w: World, room = 'kueche', seconds = 30): void => {
        expect(w.send('walkStart', { room })).to.not.have.property('error');
        w.stay(room, seconds);
        expect(w.send('walkStop')).to.not.have.property('error');
    };

    it('a walk remembers the limits of the receivers', () => {
        const w = world();
        w.limits.flur = -85.5;
        walk(w);
        expect(stored(w)[0].floors).to.deep.equal({ flur: -85.5 });
        expect(parseWalk(JSON.parse(Object.values(w.files)[0]))?.floors).to.deep.equal({ flur: -85.5 });
        w.limits = {};
        walk(w, 'flur');
        expect(stored(w)[1]).to.not.have.property('floors');
    });

    it('start and stop: the raw values are stored in an own file', () => {
        const w = world();
        w.offline.add('wohnen');
        w.tracker.setOnline('wohnen', false);
        const start = w.time;
        const before = w.send('learnGet').rev;
        expect(w.send('walkStart', { room: 'kueche', note: `  ${'n'.repeat(120)}` }).rev).to.be.greaterThan(before);
        expect(w.learning.wants('phone')).to.equal(true);
        w.stay('kueche', 10);
        w.learning.add('phone', 'flur', { rssi: -71.26, n: 2, t: w.time }, true);
        // older than the walk, and another device
        w.learning.add('phone', 'flur', { rssi: -50, n: 1, t: start - 1 }, true);
        w.learning.add('watch', 'flur', { rssi: -50, n: 1, t: w.time }, true);
        w.stay('kueche', 20);
        const running = w.send('learnGet');
        expect(running.walking).to.deep.equal({
            room: 'kueche',
            device: 'phone',
            phase: 'walk',
            delay: 0,
            elapsed: 30,
            remaining: 1770,
            max: 1800,
            reports: { kueche: 30, flur: 31, schlafen: 30 },
            marks: [],
            anchor: undefined,
            steps: [],
        });
        const done = w.send('walkStop', { rev: running.rev });
        expect(done.walking).to.equal(undefined);
        const [file] = stored(w);
        expect(file).to.include({ version: 1, id: `w${start.toString(36)}`, room: 'kueche', device: 'phone' });
        expect(file).to.include({ start, end: start + 30_000, note: 'n'.repeat(100) });
        expect(file.working).to.deep.equal(['kueche', 'flur', 'schlafen']);
        expect(file.smoothed).to.deep.equal(['flur']);
        expect(file.samples.kueche[0]).to.deep.equal([1000, -56, 3]);
        expect(file.samples.flur).to.deep.include([10_000, -71.3, 2]);
        expect(w.learning.walks).to.have.length(1);
        expect(done.walks).to.deep.equal([
            {
                id: file.id,
                room: 'kueche',
                device: 'phone',
                start,
                seconds: 30,
                note: 'n'.repeat(100),
                reports: { kueche: 30, flur: 31, schlafen: 30 },
                marks: 0,
                anchored: false,
                rounds: 0,
            },
        ]);
        // only if something changed, and no points are made
        expect(w.send('learnGet', { rev: done.rev })).to.not.have.property('walks');
        expect(w.data.points).to.have.length(0);
    });

    it('writes down what was decided during the walk, only the changes', () => {
        const w = world();
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', 10);
        // not used: the room by distance
        expect(w.learning.decide('phone', 'schlafen')).to.equal(undefined);
        w.byDistance = 'flur';
        w.stay('kueche', 10);
        w.learning.decide('watch', 'wohnen');
        w.stay('kueche', 10);
        w.send('walkStop');
        expect(stored(w)[0].decisions).to.deep.equal([
            [1000, 'schlafen', 0],
            [11_000, 'flur', 0],
        ]);
    });

    it('writes down the learned room if the points are used', () => {
        const w = new World();
        w.learnAll();
        w.send('learnEnable', { enabled: true });
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', 40);
        expect(w.room()).to.equal('kueche');
        w.send('walkStop');
        const { decisions } = stored(w)[0];
        expect(decisions?.[decisions.length - 1].slice(1)).to.deep.equal(['kueche', 1]);
    });

    it('too short or cancelled: nothing is stored', () => {
        const w = world();
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', 19);
        expect(w.send('walkStop').error).to.equal('learnError_tooShort');
        expect(w.send('learnGet').walking).to.equal(undefined);
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', 30);
        w.send('walkCancel');
        expect(w.send('walkStop')).to.not.have.property('error');
        expect(w.files).to.deep.equal({});
    });

    it('weak readings are needed from the first walk on, not because of recordings of an earlier version', () => {
        const w = world();
        expect(w.learning.needsWeak).to.equal(false);
        expect(w.send('walkStart', { room: 'nowhere' })).to.have.property('error');
        expect(w.learning.needsWeak).to.equal(false);
        walk(w);
        w.restart();
        expect(w.learning.needsWeak).to.equal(true);
        const { weak, ...before } = w.data;
        expect(weak).to.equal(true);
        w.saved = JSON.stringify(before);
        w.restart();
        expect(w.learning.walks).to.have.length(1);
        expect(w.learning.needsWeak).to.equal(false);
        w.saved = JSON.stringify({ ...before, enabled: true });
        w.restart();
        expect(w.learning.needsWeak).to.equal(true);
    });

    it('not at the same time as another walk or a point, only with device and known room', () => {
        const w = world();
        expect(w.send('walkStart', { room: 'kueche', device: '' }).error).to.equal('learnError_noDevice');
        expect(w.send('walkStart', { room: 'bad' }).error).to.equal('learnError_noRoom');
        w.send('walkStart', { room: 'kueche' });
        expect(w.send('walkStart', { room: 'flur' }).error).to.equal('learnError_busy');
        expect(w.send('learnStart', { room: 'flur', x: 1, y: 1 }).error).to.equal('learnError_busy');
        expect(w.send('learnRoomDelete', { id: 'kueche' }).error).to.equal('learnError_busy');
        w.send('walkCancel');
        w.send('learnStart', { room: 'flur', x: 1, y: 1 });
        expect(w.send('walkStart', { room: 'kueche' }).error).to.equal('learnError_busy');
    });

    it('ends by itself after the longest time, at most 200 walks', () => {
        const w = world();
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', WALK_MAX_MS / 1000 + 5);
        expect(w.send('learnGet').walking).to.equal(undefined);
        const [file] = stored(w);
        expect(file.end - file.start).to.equal(WALK_MAX_MS);
        // nothing of the 30 minutes is missing
        expect(file.samples.kueche).to.have.length(WALK_MAX_MS / 1000);
        w.learning.loadWalks(Array.from({ length: 200 }, (_v, i) => walkHead({ ...file, id: `w${i}` })));
        expect(w.send('walkStart', { room: 'kueche' }).error).to.equal('learnError_tooMany');
    });

    it('with a delay and a duration: what is heard on the way does not count, it ends without the admin', () => {
        const w = world();
        const start = w.time + 20_000;
        const started = w.send('walkStart', { room: 'kueche', delay: 20, duration: 180 });
        expect(started.walking).to.include({ phase: 'delay', delay: 20, elapsed: 0, remaining: 180, max: 180 });
        // the receivers report faster from now on
        expect(w.boosts).to.deep.equal([true]);
        w.stay('flur', 10);
        expect(w.send('learnGet').walking).to.include({ phase: 'delay', delay: 10, elapsed: 0, remaining: 180 });
        expect(w.send('walkMark', { x: 1, y: 1 }).error).to.equal('learnError_invalid');
        expect(w.send('walkStep', { kind: 'free' }).error).to.equal('learnError_invalid');
        w.stay('flur', 9);
        w.stay('kueche', 61);
        expect(w.send('learnGet').walking).to.include({ phase: 'walk', delay: 0, elapsed: 60, remaining: 120 });
        w.stay('kueche', 125);
        expect(w.send('learnGet').walking).to.equal(undefined);
        expect(w.boosts).to.deep.equal([true, false]);
        const [file] = stored(w);
        expect([file.start, file.end]).to.deep.equal([start, start + 180_000]);
        expect(file.samples.kueche).to.have.length(181);
        expect(Math.min(...file.samples.kueche.map(s => s[1]))).to.equal(-56);
        expect(file.decisions?.every(([ms]) => ms >= 0 && ms <= 180_000)).to.equal(true);
    });

    it('delay and duration: only usable values, stopped during the delay nothing is stored', () => {
        const w = world();
        for (const msg of [{ delay: 5 }, { delay: '20' }, { duration: 19 }, { duration: 1801 }, { duration: 'x' }]) {
            expect(w.send('walkStart', { room: 'kueche', ...msg }).error).to.equal('learnError_invalid');
        }
        expect(w.boosts).to.deep.equal([]);
        w.send('walkStart', { room: 'kueche', delay: 60 });
        w.stay('flur', 50);
        expect(w.send('walkStop').error).to.equal('learnError_tooShort');
        expect(w.send('learnGet').walking).to.equal(undefined);
        expect(w.files).to.deep.equal({});
        expect(w.data).to.not.have.property('walking');
    });

    it('a walk lost with a restart is reported until it is confirmed or repeated', () => {
        const w = world();
        const lost = { room: 'kueche', device: 'phone', start: w.time };
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', 30);
        expect(w.send('learnGet').walkInterrupted).to.equal(undefined);
        // stopped as usual or killed: the same
        w.learning.shutdown();
        w.restart();
        expect(w.log.some(l => /walk in kueche was interrupted/.test(l))).to.equal(true);
        expect(w.send('learnGet').walkInterrupted).to.deep.equal(lost);
        w.restart();
        expect(w.send('learnGet').walkInterrupted).to.deep.equal(lost);
        expect(w.send('learnDiscard').walkInterrupted).to.equal(undefined);
        w.send('walkStart', { room: 'kueche' });
        w.restart();
        walk(w);
        expect(w.send('learnGet').walkInterrupted).to.equal(undefined);
        w.restart();
        expect(w.send('learnGet').walkInterrupted).to.equal(undefined);
    });

    it('loaded after a restart, deleted alone, with their room or with everything', () => {
        const w = world();
        walk(w);
        walk(w, 'flur');
        w.send('walkStart', { room: 'flur' });
        w.restart();
        expect(w.send('learnGet').walking).to.equal(undefined);
        expect(w.learning.walks.map(x => x.room)).to.deep.equal(['kueche', 'flur']);
        expect(w.send('walkDelete', { id: 'nothing' }).error).to.equal('learnError_invalid');
        w.send('walkDelete', { id: w.learning.walks[0].id });
        expect(stored(w).map(x => x.room)).to.deep.equal(['flur']);
        walk(w);
        w.send('learnRoomDelete', { id: 'flur' });
        expect(stored(w).map(x => x.room)).to.deep.equal(['kueche']);
        w.send('learnReset');
        expect(w.files).to.deep.equal({});
        expect(w.learning.walks).to.deep.equal([]);
    });

    it('only the windows stay in memory, the files keep every report through all changes', () => {
        const w = world();
        walk(w);
        walk(w, 'flur');
        const reports = (): unknown[][] => stored(w).map(x => Object.values(x.samples));
        const before = reports();
        expect(before.flat(2).length).to.be.greaterThan(200);
        for (const head of w.learning.walks) {
            expect(head).to.not.have.any.keys('samples', 'decisions');
        }
        const places = (): unknown =>
            (w.learning as any).all.walkPoints.map((p: any) => [p.room, p.signals[p.room]?.rssi]);
        const compared = places();
        w.learning.renameReceiver('kueche', 'kitchen');
        w.learning.followPlan({
            follow: ([x, y]: [number, number], floor?: string) => ({ point: [x + 3, y], floor }),
        } as any);
        // at once, after the files were read, and after a restart
        const renamed = JSON.parse(JSON.stringify(compared).replace(/kueche/g, 'kitchen'));
        for (const later of [() => {}, () => w.stay('flur', 1), () => w.restart()]) {
            later();
            expect(places()).to.deep.equal(renamed);
            expect(w.send('learnGet').walks[0]).to.deep.include({ room: 'kitchen' });
            expect(w.send('learnGet').walks[0].reports).to.have.property('kitchen');
        }
        // the renamed receiver is the last one now
        expect(reports().map(list => new Set(list.map(l => JSON.stringify(l))))).to.deep.equal(
            before.map(list => new Set(list.map(l => JSON.stringify(l)))),
        );
    });

    it('two receivers become one: taken from the reports again', () => {
        const w = world();
        walk(w);
        const at = (): any => (w.learning as any).all.walkPoints[0].signals;
        const [before] = stored(w);
        w.learning.renameReceiver('wohnen', 'schlafen');
        expect(at()).to.not.have.property('wohnen');
        w.stay('flur', 1);
        const [merged] = stored(w);
        expect(merged.samples.schlafen).to.have.length(before.samples.schlafen.length + before.samples.wohnen.length);
        expect(at().schlafen.n).to.equal(at().kueche.n * 2);
        const read = JSON.stringify(at());
        w.restart();
        expect(JSON.stringify(at())).to.equal(read);
    });

    it('a renamed receiver: room, raw values, decisions and files follow, also during a walk', () => {
        const w = world();
        w.byDistance = 'kueche';
        walk(w);
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', 30);
        const before = w.send('learnGet').rev;
        w.learning.renameReceiver('kueche', 'kitchen');
        const after = w.send('walkStop', { rev: before });
        expect(after.walks.map((x: Walk) => x.room)).to.deep.equal(['kitchen', 'kitchen']);
        for (const file of stored(w)) {
            expect(file.room).to.equal('kitchen');
            expect(Object.keys(file.samples)).to.have.members(['kitchen', 'flur', 'schlafen', 'wohnen']);
            expect(file.decisions?.map(d => d[1])).to.deep.equal(['kitchen']);
        }
        expect(stored(w)[0].working).to.include('kitchen').and.not.include('kueche');
        // a receiver without a learned room
        w.learning.renameReceiver('wohnen', 'living');
        expect(stored(w)[0].samples).to.have.property('living');
    });
});

describe('walks: receiver rate and marks', () => {
    const world = (): World => {
        const w = new World();
        w.send('learnRoomSave', { id: 'kueche', name: 'Küche' });
        return w;
    };

    it('every end of a walk switches the rate back, one boost per start', () => {
        const w = world();
        const start = (): void => {
            w.boosts = [];
            expect(w.send('walkStart', { room: 'kueche' })).to.not.have.property('error');
            expect(w.send('walkStart', { room: 'kueche' }).error).to.equal('learnError_busy');
        };
        const ends: (() => void)[] = [
            () => {
                w.stay('kueche', 30);
                w.send('walkStop');
            },
            () => w.send('walkStop'),
            () => w.send('walkCancel'),
            () => w.stay('kueche', WALK_MAX_MS / 1000 + 5),
            () => w.learning.shutdown(),
            () => w.send('learnReset'),
        ];
        for (const end of ends) {
            start();
            end();
            // nothing left to switch off
            w.send('walkStop');
            w.send('walkCancel');
            expect(w.boosts, end.toString()).to.deep.equal([true, false]);
        }
    });

    it('marks: set, removed, stored with the walk', () => {
        const w = world();
        expect(w.send('walkMark', { x: 1, y: 2 }).error).to.equal('learnError_invalid');
        expect(w.send('walkUnmark').error).to.equal('learnError_invalid');
        w.send('walkStart', { room: 'kueche' });
        w.stay('kueche', 5);
        expect(w.send('walkMark', { x: 1.234, y: 2 }).walking.marks).to.deep.equal([[1.23, 2]]);
        w.stay('kueche', 5);
        w.send('walkMark', { x: 3, y: 4 });
        w.send('walkMark', { x: 5, y: 6 });
        expect(w.send('walkUnmark').walking.marks).to.deep.equal([
            [1.23, 2],
            [3, 4],
        ]);
        expect(w.send('walkMark', { x: 'a', y: 1 }).error).to.equal('learnError_invalid');
        w.stay('kueche', 20);
        expect(w.send('walkStop').walks[0].marks).to.equal(2);
        expect(w.learning.walks[0].marks).to.deep.equal([
            [5000, 1.23, 2],
            [10_000, 3, 4],
        ]);
    });

    it('marks: at most 500', () => {
        const w = world();
        w.send('walkStart', { room: 'kueche' });
        for (let i = 0; i < 500; i++) {
            expect(w.send('walkMark', { x: 1, y: 1 })).to.not.have.property('error');
        }
        expect(w.send('walkMark', { x: 1, y: 1 }).error).to.equal('learnError_tooMany');
    });

    it('marks: only inside the room of the walk, they follow a corrected plan', () => {
        const w = new World();
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        const [first, second, third] = w.house.rooms;
        const inside = (room: typeof first): { x: number; y: number } => {
            const [x, y] = suggestPlaces(room, 1)[0];
            return { x, y };
        };
        w.send('learnRoomSave', { name: 'Eins', planRoom: first.id });
        w.send('learnRoomSave', { name: 'Zwei', planRoom: second.id });
        w.send('walkStart', { room: 'Eins' });
        expect(w.send('walkMark', inside(second)).error).to.equal('learnError_otherRoom');
        // a room of the plan that is not learned
        expect(w.send('walkMark', inside(third)).error).to.equal('learnError_otherRoom');
        expect(w.send('walkMark', inside(first))).to.not.have.property('error');
        w.stay('kueche', 30);
        w.send('walkStop');
        const [before] = w.learning.walks[0].marks!;
        w.learning.followPlan({ moved: true, follow: ([x, y], floor) => ({ point: [x + 1, y], floor }) });
        expect(w.learning.walks[0].marks).to.deep.equal([[before[0], before[1] + 1, before[2]]]);
        expect((JSON.parse(Object.values(w.files)[0]) as Walk).marks).to.deep.equal(w.learning.walks[0].marks);
    });
});

describe('walks: guided from a learned point', () => {
    it('start at a point of the room, steps, stored with the walk', () => {
        const w = new World();
        w.learnAll();
        const points = w.data.points;
        const own = points.find(p => p.room === 'kueche')!;
        const other = points.find(p => p.room === 'flur')!;
        expect(w.send('walkStart', { room: 'kueche', point: 'nothing' }).error).to.equal('learnError_invalid');
        expect(w.send('walkStart', { room: 'kueche', point: other.id }).error).to.equal('learnError_invalid');
        expect(w.send('walkStep', { kind: 'round' }).error).to.equal('learnError_invalid');
        const route = [
            [own.x, own.y + 1],
            [own.x + 1, own.y + 1],
        ];
        expect(w.send('walkStart', { room: 'kueche', point: own.id, height: 1 }).error).to.equal('learnError_noRoute');
        w.send('routeSave', { room: 'kueche', anchor: own.id, points: route });
        for (const height of [undefined, 2.6, '1']) {
            const answer = w.send('walkStart', { room: 'kueche', point: own.id, height });
            expect(answer.error).to.equal('learnError_invalid');
        }
        const anchor = { point: own.id, x: own.x, y: own.y, route, height: 1.2 };
        const started = w.send('walkStart', { room: 'kueche', point: own.id, height: 1.23 });
        expect(started.walking.anchor).to.deep.equal(anchor);
        // the point may be deleted meanwhile
        w.send('learnPointDelete', { id: own.id });
        w.stay('kueche', 12);
        w.send('walkStep', { kind: 'round' });
        w.stay('kueche', 10);
        expect(w.send('walkStep', { kind: 'lying' }).walking.steps).to.deep.equal([
            [12_000, 'round'],
            [22_000, 'lying'],
        ]);
        expect(w.send('walkStep', { kind: 'dance' }).error).to.equal('learnError_invalid');
        expect(w.send('walkStop').walks[0]).to.include({ anchored: true, height: 1.2 });
        expect(w.learning.walks[0].anchor).to.deep.equal(anchor);
        expect(w.learning.walks[0].steps).to.have.length(2);
        w.learning.followPlan({ moved: true, follow: ([x, y], floor) => ({ point: [x + 1, y], floor }) });
        const moved = route.map(([x, y]) => [x + 1, y]);
        expect(w.learning.walks[0].anchor).to.deep.equal({ ...anchor, x: own.x + 1, route: moved });
        expect((JSON.parse(Object.values(w.files)[0]) as Walk).anchor?.x).to.equal(own.x + 1);
    });

    it('at most 50 steps', () => {
        const w = new World();
        w.send('learnRoomSave', { id: 'kueche', name: 'Küche' });
        w.send('walkStart', { room: 'kueche', point: '' });
        for (let i = 0; i < 50; i++) {
            expect(w.send('walkStep', { kind: 'free' })).to.not.have.property('error');
        }
        expect(w.send('walkStep', { kind: 'free' }).error).to.equal('learnError_tooMany');
    });
});

describe('learned points: height', () => {
    it('given at the recording, kept when recorded again, changed and removed later', () => {
        const w = new World();
        w.learnAll();
        const height = (id: string): number | undefined => w.data.points.find(p => p.id === id)?.z;
        const { id } = w.data.points[0];
        expect(height(id)).to.equal(undefined);
        expect(w.send('learnStart', { room: 'kueche', x: 1, y: 1, z: 3.5 }).error).to.equal('learnError_invalid');
        w.send('learnStart', { replaces: id, z: 0.77 });
        w.stay('kueche', RECORD_MS / 1000 + 2);
        expect(height(id)).to.equal(0.75);
        w.send('learnStart', { replaces: id, z: null });
        w.stay('kueche', RECORD_MS / 1000 + 2);
        expect(height(id)).to.equal(0.75);
        const rev = w.send('learnGet').rev;
        expect(w.send('learnPointHeight', { id, z: 0, rev }).points[0]).to.have.property('id');
        expect(height(id)).to.equal(0);
        expect(w.send('learnPointHeight', { id, z: -1 }).error).to.equal('learnError_invalid');
        expect(w.send('learnPointHeight', { id: 'nothing', z: 1 }).error).to.equal('learnError_invalid');
        w.send('learnPointHeight', { id, z: null });
        expect(w.data.points.find(p => p.id === id)).to.not.have.property('z');
    });

    it('stored data with and without heights', () => {
        const w = new World();
        w.learnAll();
        const data = w.data;
        data.points[0].z = 1.5;
        data.points[1].z = 7;
        const read = parseLearnData(data)!;
        expect(read.points[0].z).to.equal(1.5);
        expect(read.points[1]).to.not.have.property('z');
        expect(read).to.not.have.property('routes');
    });
});

describe('routes', () => {
    const line = (x: number, y: number): [number, number][] => [
        [x, y],
        [x + 1, y],
    ];
    const world = (): { w: World; kueche: string; other: string; flur: string } => {
        const w = new World();
        w.learnAll();
        const [kueche, other] = w.data.points.filter(p => p.room === 'kueche').map(p => p.id);
        const flur = w.data.points.find(p => p.room === 'flur')!.id;
        return { w, kueche, other, flur };
    };

    it('saved, replaced and deleted; one per room', () => {
        const { w, kueche, other, flur } = world();
        const save = (msg: object): any => w.send('routeSave', { room: 'kueche', anchor: kueche, ...msg });
        expect(save({ room: 'nowhere', points: line(1, 1) }).error).to.equal('learnError_noRoom');
        expect(save({ anchor: flur, points: line(1, 1) }).error).to.equal('learnError_invalid');
        for (const points of [
            undefined,
            [[1, 1]],
            [
                [1, 1],
                ['a', 1],
            ],
            Array(61).fill([1, 1]),
        ]) {
            expect(save({ points }).error).to.equal('learnError_invalid');
        }
        expect(save({ points: line(1, 1) }).routes).to.deep.equal([
            { room: 'kueche', anchor: kueche, points: line(1, 1) },
        ]);
        save({ anchor: other, points: line(2, 2) });
        expect(w.data.routes).to.deep.equal([{ room: 'kueche', anchor: other, points: line(2, 2) }]);
        expect(parseLearnData(w.data)!.routes).to.deep.equal(w.data.routes);
        w.send('routeDelete', { room: 'kueche' });
        expect(w.data.routes).to.deep.equal([]);
        expect(w.send('routeDelete', { room: 'kueche' }).error).to.equal('learnError_invalid');
    });

    it('gone with their anchor and their room, renamed with it', () => {
        const { w, kueche, flur } = world();
        w.send('routeSave', { room: 'kueche', anchor: kueche, points: line(1, 1) });
        w.send('routeSave', { room: 'flur', anchor: flur, points: line(2, 2) });
        w.learning.renameReceiver('kueche', 'kitchen');
        expect(w.data.routes?.map(r => r.room)).to.deep.equal(['kitchen', 'flur']);
        w.send('learnPointDelete', { id: kueche });
        expect(w.data.routes?.map(r => r.room)).to.deep.equal(['flur']);
        w.send('learnRoomDelete', { id: 'flur' });
        expect(w.data.routes).to.deep.equal([]);
    });

    it('proposal only with an outline, not into other rooms, follows a corrected plan', () => {
        const w = new World();
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        const [first, second] = w.house.rooms;
        const inside = (room: typeof first): [number, number] => suggestPlaces(room, 1)[0];
        w.send('learnRoomSave', { name: 'Eins', planRoom: first.id });
        const [x, y] = inside(first);
        w.send('learnStart', { room: 'Eins', x, y });
        w.stay('kueche', RECORD_MS / 1000 + 2);
        const [point] = w.data.points;
        const before = w.saved;
        const { suggestion } = w.send('routeSuggest', { room: 'Eins', anchor: point.id });
        expect(suggestion.points.length).to.be.at.least(2);
        expect(w.saved).to.equal(before);
        expect(w.send('routeSave', { ...suggestion })).to.not.have.property('error');
        const points = [suggestion.points[0], inside(second)];
        expect(w.send('routeSave', { room: 'Eins', anchor: point.id, points }).error).to.equal('learnError_otherRoom');
        w.learning.followPlan({ moved: true, follow: ([px, py], floor) => ({ point: [px + 1, py], floor }) });
        expect(w.data.routes![0].points[0]).to.deep.equal([suggestion.points[0][0] + 1, suggestion.points[0][1]]);
        const suggested = (): [number, number][] =>
            w.send('routeSuggest', { room: 'Eins', anchor: point.id }).suggestion.points;
        w.house.furniture = [];
        const free = suggested();
        // a large piece of furniture at the wall changes the way, one that fills the room is left out
        const { points: outline, floor } = w.house.rooms[0];
        const piece = { id: 'bed', type: 'bed', name: '', height: 0.6, floor };
        const [xs, ys] = [outline.map(p => p[0]), outline.map(p => p[1])];
        const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
        const square = (size: number): [number, number][] => [
            [x0, y0],
            [x0 + size, y0],
            [x0 + size, y0 + size],
            [x0, y0 + size],
        ];
        w.house.furniture = [{ ...piece, points: square(1.2) }];
        expect(suggested()).to.not.deep.equal(free);
        w.house.furniture = [{ ...piece, points: square(50) }];
        expect(suggested()).to.deep.equal(free);
        w.house = undefined;
        expect(suggested()).to.deep.equal([]);
    });
});

describe('routes: start at a place without a learned point', () => {
    const START = { x: 1, y: 1 };
    const POINTS: [number, number][] = [
        [2, 1],
        [2, 2],
    ];
    const world = (): World => {
        const w = new World();
        w.send('learnRoomSave', { id: 'kueche', name: 'Küche' });
        w.send('learnRoomSave', { id: 'flur', name: 'Flur' });
        return w;
    };

    it('stored in the route only: no learned point, kept over a restart, gone with its room', () => {
        const w = world();
        expect(w.send('routeSave', { room: 'kueche', points: POINTS }).error).to.equal('learnError_invalid');
        const route = { room: 'kueche', start: START, points: POINTS };
        expect(w.send('routeSave', { room: 'kueche', ...START, points: POINTS }).routes).to.deep.equal([route]);
        expect(w.data.points).to.deep.equal([]);
        w.restart();
        expect(w.send('learnGet').routes).to.deep.equal([route]);
        w.learning.renameReceiver('kueche', 'kitchen');
        expect(w.data.routes).to.deep.equal([{ ...route, room: 'kitchen' }]);
        w.send('learnRoomDelete', { id: 'kitchen' });
        expect(w.data.routes).to.deep.equal([]);
    });

    it('unusable ones are dropped when read, those with a learned point stay as they were', () => {
        const w = new World();
        w.learnAll();
        const [point] = w.data.points;
        const anchored = { room: 'kueche', anchor: point.id, points: POINTS };
        const placed = { room: 'flur', start: { ...START, floor: 'eg' }, points: POINTS };
        const read = (routes: unknown[]): unknown => parseLearnData({ ...w.data, routes })?.routes;
        expect(read([anchored, placed])).to.deep.equal([anchored, placed]);
        expect(
            read([
                { ...anchored, anchor: 'gone' },
                { ...placed, start: { x: 1 } },
                { ...placed, start: undefined },
                { ...placed, room: 'nowhere' },
            ]),
        ).to.equal(undefined);
    });

    it('a guided walk starts there, only on the stored route', () => {
        const w = world();
        const start = (msg: object): any => w.send('walkStart', { room: 'kueche', ...START, height: 1.2, ...msg });
        expect(start({}).error).to.equal('learnError_noRoute');
        w.send('routeSave', { room: 'kueche', ...START, points: POINTS });
        expect(start({ x: 5 }).error).to.equal('learnError_noRoute');
        expect(start({ y: undefined }).error).to.equal('learnError_invalid');
        expect(start({ height: undefined }).error).to.equal('learnError_invalid');
        const anchor = { ...START, route: POINTS, height: 1.2 };
        expect(start({}).walking.anchor).to.deep.equal(anchor);
        w.stay('kueche', 30);
        w.send('walkStep', { kind: 'lying' });
        expect(w.send('walkStop').walks[0]).to.include({ anchored: true, height: 1.2 });
        expect(parseWalk(JSON.parse(Object.values(w.files)[0]))?.anchor).to.deep.equal(anchor);
        // known places, but still no learned point
        w.send('learnUseWalks', { on: true });
        expect(w.data.points).to.deep.equal([]);
        const places = (w.learning as any).placesOfWalks();
        expect(places.some((p: any) => !p.vague && p.x === 1 && p.y === 1)).to.equal(true);
    });

    it('a route from a learned point can be started with its place too', () => {
        const w = new World();
        w.learnAll();
        const point = w.data.points.find(p => p.room === 'kueche')!;
        w.send('routeSave', { room: 'kueche', anchor: point.id, points: POINTS });
        const answer = w.send('walkStart', { room: 'kueche', x: point.x, y: point.y, height: 1 });
        expect(answer.walking.anchor).to.include({ point: point.id, x: point.x, y: point.y });
    });

    it('with a plan: inside the room, proposal from there, follows a corrected plan', () => {
        const w = new World();
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        const [first, second] = w.house.rooms;
        const inside = (room: typeof first): { x: number; y: number } => {
            const [x, y] = suggestPlaces(room, 1)[0];
            return { x, y };
        };
        w.send('learnRoomSave', { name: 'Eins', planRoom: first.id });
        const at = inside(first);
        expect(w.send('routeSuggest', { room: 'Eins', ...inside(second) }).error).to.equal('learnError_otherRoom');
        const { suggestion } = w.send('routeSuggest', { room: 'Eins', ...at });
        expect(suggestion).to.deep.include({ room: 'Eins', start: { ...at, floor: first.floor } });
        expect(suggestion.points.length).to.be.at.least(2);
        expect(w.data.routes).to.equal(undefined);
        expect(w.send('routeSave', { room: 'Eins', ...at, points: suggestion.points })).to.not.have.property('error');
        w.learning.followPlan({ moved: true, follow: ([x, y], floor) => ({ point: [x + 1, y], floor }) });
        const [route] = w.data.routes!;
        expect(route.start).to.deep.equal({ x: at.x + 1, y: at.y, floor: first.floor });
        expect(route.points[0]).to.deep.equal([suggestion.points[0][0] + 1, suggestion.points[0][1]]);
    });
});

describe('walks: used for recognising', () => {
    /** a walk in the kitchen with signals that fit none of the learned points */
    const world = (): World => {
        const w = new World();
        w.learnAll();
        expect(w.send('learnEnable', { enabled: true })).to.not.have.property('error');
        PLACES.kueche_ecke = [-78, -60, -84, -58];
        expect(w.send('walkStart', { room: 'kueche' })).to.not.have.property('error');
        w.stay('kueche_ecke', 40);
        expect(w.send('walkStop')).to.not.have.property('error');
        return w;
    };
    const there = (w: World): string | undefined => {
        w.stay('flur', 60);
        w.stay('kueche_ecke', 60);
        return w.room();
    };

    it('only with the switch, which is kept over a restart', () => {
        const w = world();
        expect(w.send('learnGet')).to.include({ useWalks: false, walkPlaces: 0 });
        expect(there(w)).to.not.equal('kueche');
        expect(w.send('learnUseWalks', { on: true })).to.include({ useWalks: true, walkPlaces: 8 });
        expect(there(w)).to.equal('kueche');
        w.restart();
        expect(w.send('learnGet')).to.include({ useWalks: true, walkPlaces: 8 });
        // the places are formed from the walks, never stored or listed as learned points
        expect(w.data.points).to.have.length(7);
        expect(w.send('learnGet').points).to.have.length(7);
        expect(w.send('learnUseWalks', { on: false })).to.include({ useWalks: false, walkPlaces: 0 });
        expect(there(w)).to.not.equal('kueche');
    });

    it('a new walk adds its places, a deleted one takes them away', () => {
        const w = world();
        w.send('learnUseWalks', { on: true });
        w.send('walkStart', { room: 'flur' });
        w.stay('flur', 30);
        expect(w.send('walkStop').walkPlaces).to.equal(14);
        expect(w.send('walkDelete', { id: w.learning.walks[1].id }).walkPlaces).to.equal(8);
        expect(w.send('walkDelete', { id: w.learning.walks[0].id }).walkPlaces).to.equal(0);
        expect(there(w)).to.not.equal('kueche');
    });

    it('a walk in a single room is nothing learned', () => {
        const w = world();
        w.send('learnUseWalks', { on: true });
        for (const point of w.data.points) {
            w.send('learnPointDelete', { id: point.id });
        }
        expect(w.learning.active).to.equal(false);
    });
});

describe('walks: learning without a floor plan', () => {
    const ROOMS = { kueche: 'kueche', flur: 'flur', schlafen: 'schlafen' };
    /** free walks only: no plan, no points, no place anywhere */
    const world = (): World => {
        const w = new World();
        for (const [room, place] of Object.entries(ROOMS)) {
            w.send('learnRoomSave', { id: room, name: room });
            expect(w.send('walkStart', { room })).to.not.have.property('error');
            w.stay(place, 40);
            expect(w.send('walkStop')).to.not.have.property('error');
        }
        return w;
    };

    it('walked rooms have an area without any plan, as soon as their receivers have a place', () => {
        const w = world();
        const area = (): any => (w.learning.command('learnArea', { device: 'phone' }) as any).area;
        w.send('learnUseWalks', { on: true });
        w.send('learnEnable', { enabled: true });
        w.stay('flur', 90);
        expect(area()).to.equal(undefined);
        w.positions = { kueche: [9, 6], flur: [1, 1], schlafen: [9, 1] };
        w.restart();
        w.stay('flur', 90);
        const [outline] = area().outlines;
        expect(insidePolygon([1, 1], outline)).to.equal(true);
        expect(insidePolygon([9, 6], outline)).to.equal(false);
    });

    it('the walks alone recognise the rooms once they are used and switched on', () => {
        const w = world();
        expect(w.send('learnGet').usable).to.equal(false);
        expect(w.send('learnEnable', { enabled: true }).error).to.equal('learnError_notEnough');
        expect(w.send('learnUseWalks', { on: true }).usable).to.equal(true);
        expect(w.learning.active).to.equal(false);
        expect(w.send('learnEnable', { enabled: true })).to.not.have.property('error');
        for (const [room, place] of Object.entries(ROOMS)) {
            w.stay(place, 90);
            expect(w.room()).to.equal(room);
        }
    });

    it('no position is made up', () => {
        const w = world();
        w.send('learnUseWalks', { on: true });
        w.send('learnEnable', { enabled: true });
        w.stay('flur', 90);
        const state = w.learning.decide('phone', w.byDistance);
        expect(state).to.include({ room: 'flur', learned: true, noPlace: true });
        expect(state).to.not.have.property('estimate');
        expect(w.send('learnGet', { live: true }).live).to.not.have.any.keys('position', 'uncertainty');
    });

    it('a room without place that is not on the map: the distances must not make up a position', () => {
        const w = world();
        w.send('learnUseWalks', { on: true });
        w.send('learnEnable', { enabled: true });
        w.stay('flur', 90);
        const placed = (): boolean => w.learning.hasPlace(w.learning.decide('phone', w.byDistance)!);
        // the map has no rooms: only the distances can tell the position, as ever
        expect(placed()).to.equal(true);
        const flagged = w.send('receiverOffMap', { id: 'flur', off: true });
        expect(flagged.receivers.filter((r: any) => 'offMap' in r)).to.have.length(1);
        expect(flagged.receivers.find((r: any) => r.id === 'flur').offMap).to.equal(true);
        expect(placed()).to.equal(false);
        // its receiver is on the map all the same
        w.positions = { flur: [1, 3] };
        expect(placed()).to.equal(true);
        w.positions = {};
        w.send('receiverOffMap', { id: 'flur', off: false });
        expect(w.data.offMap).to.equal(undefined);
        expect(placed()).to.equal(true);

        // a drawn flat with a kitchen, a living room and a hallway
        w.house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        w.learning.houseChanged();
        const state = { learned: true, noPlace: true, trust: 1 } as const;
        expect(w.send('learnGet').planRooms.find((r: any) => r.name === 'Flur').room).to.equal('flur');
        expect(w.learning.hasPlace({ ...state, room: 'flur' })).to.equal(true);
        expect(w.learning.hasPlace({ ...state, room: 'schlafen' })).to.equal(false);
        w.positions = { schlafen: [5, 5] };
        expect(w.learning.hasPlace({ ...state, room: 'schlafen' })).to.equal(true);
        // only held
        expect(w.learning.hasPlace({ room: 'schlafen', learned: true, trust: 0 })).to.equal(false);
    });

    it('"not on this map" is kept with the receiver', () => {
        const w = world();
        const off = (): string[] | undefined => parseLearnData(JSON.parse(JSON.stringify(w.data)))!.offMap;
        expect(w.send('receiverOffMap', { id: 'dach', off: true }).error).to.equal('learnError_invalid');
        expect(w.send('receiverOffMap', { off: true }).error).to.equal('learnError_invalid');
        expect(off()).to.equal(undefined);
        w.send('receiverOffMap', { id: 'flur', off: true });
        w.send('receiverOffMap', { id: 'flur', off: true });
        w.send('receiverOffMap', { id: 'kueche', off: true });
        expect(off()).to.deep.equal(['flur', 'kueche']);
        w.learning.renameReceiver('flur', 'dach');
        expect(off()).to.deep.equal(['dach', 'kueche']);
        w.send('learnReset');
        expect(off()).to.deep.equal(['dach', 'kueche']);
        w.learning.receiverRemoved('kueche');
        expect(off()).to.deep.equal(['dach']);
        expect(parseLearnData({ ...w.data, offMap: [1, '', 'a', 'a'] })!.offMap).to.deep.equal(['a']);
        expect(parseLearnData({ ...w.data, offMap: 'x' })).to.not.have.property('offMap');
    });

    it('a point in one room gives a position there and leaves the other rooms without', () => {
        const w = world();
        w.send('learnUseWalks', { on: true });
        w.record('kueche', 'kueche', 10, 10);
        w.send('learnEnable', { enabled: true });
        w.stay('kueche', 90);
        const { estimate } = w.learning.decide('phone', w.byDistance)!;
        // the walks at 0/0 must neither move the position nor make it uncertain
        expect(estimate).to.include({ x: 10, y: 10 });
        expect(estimate!.raw).to.be.below(0.5);
        w.stay('flur', 90);
        expect(w.learning.decide('phone', w.byDistance)).to.include({ room: 'flur', noPlace: true });
    });

    it('switching the walks off again ends it', () => {
        const w = world();
        w.send('learnUseWalks', { on: true });
        w.send('learnEnable', { enabled: true });
        expect(w.learning.active).to.equal(true);
        w.send('learnUseWalks', { on: false });
        expect(w.learning.active).to.equal(false);
    });
});

describe('final test', () => {
    const walkIn = (w: World, room: string, place: string, device = 'phone'): void => {
        expect(w.send('walkStart', { room, device })).to.not.have.property('error');
        w.stay(place, 40, 0, device);
        expect(w.send('walkStop')).to.not.have.property('error');
    };
    const walk = (w: World, room: string, device = 'phone'): void => walkIn(w, room, room, device);
    /** walks in three rooms, nothing is switched on */
    const world = (): World => {
        const w = new World();
        for (const room of ['kueche', 'flur', 'schlafen']) {
            w.send('learnRoomSave', { id: room, name: room });
            walk(w, room);
        }
        return w;
    };
    /**
     * @param w the world
     * @param room room that is tested
     * @param place where the device really is
     * @param device the device
     * @returns state afterwards
     */
    const test = (w: World, room: string, place = room, device = 'phone'): any => {
        expect(w.send('testStart', { room, device })).to.not.have.property('error');
        w.stay(place, TEST_S, 0, device);
        return w.send('learnGet', { device });
    };

    it('runs without the admin, the way to the room does not count, nothing is switched on', () => {
        const w = world();
        w.byDistance = 'flur';
        const start = w.time;
        const { testing } = w.send('testStart', { room: 'kueche' });
        expect(testing).to.deep.equal({
            room: 'kueche',
            device: 'phone',
            phase: 'lead',
            remaining: 80,
            total: 80,
            remainingAll: 170,
            heard: 0,
            learned: 0,
            nearest: 0,
        });
        w.stay('flur', 40);
        w.stay('kueche', 70);
        expect(w.send('learnGet').testing).to.deep.equal({
            room: 'kueche',
            device: 'phone',
            phase: 'still',
            remaining: 15,
            total: 45,
            remainingAll: 60,
            heard: 15,
            learned: 15,
            nearest: 0,
        });
        w.stay('kueche', 20);
        expect(w.send('learnGet').testing).to.deep.include({
            phase: 'carried',
            remaining: 40,
            total: 45,
            remainingAll: 40,
            heard: 25,
        });
        w.stay('kueche', 42);
        const after = w.send('learnGet');
        expect(after.testing).to.equal(undefined);
        const shares = { learned: 1, nearest: 0 };
        const result = { device: 'phone', room: 'kueche', time: start + 170_000, ...shares };
        Object.assign(result, { still: shares, carried: shares });
        expect(after.tests).to.deep.equal([{ ...result, verdict: 'pass', outdated: false }]);
        expect(after).to.include({ enabled: false, useWalks: false, usable: false, testable: true });
        expect(w.room()).to.equal(undefined);
        // kept over a restart
        w.restart();
        expect(w.send('learnGet').tests).to.deep.equal(after.tests);
    });

    it('nobody asks: the signals are collected for the test alone', () => {
        const w = world();
        w.byDistance = 'kueche';
        w.stay('flur', 300);
        expect(w.learning.wants('phone')).to.equal(false);
        const [result] = test(w, 'kueche').tests;
        expect(result).to.include({ learned: 1, nearest: 1, verdict: 'pass' });
    });

    it('another walk is asked for, until three walks were taken for the same other room', () => {
        const w = world();
        const verdict = (): object => {
            const [result] = test(w, 'kueche', 'flur').tests;
            expect(result).to.include({ learned: 0, confused: 'flur' });
            return result.verdict;
        };
        expect(verdict()).to.equal('again');
        walk(w, 'kueche');
        expect(verdict()).to.equal('again');
        // walks of other devices do not count
        walk(w, 'kueche', 'watch');
        expect(verdict()).to.equal('again');
        walk(w, 'kueche');
        expect(verdict()).to.equal('inseparable');
        expect(test(w, 'kueche').tests[0].verdict).to.equal('pass');
        // on its way to the room for too long: the carried part passes, that is not enough
        w.send('testStart', { room: 'kueche' });
        w.stay('flur', LEAD_S + 20);
        w.stay('kueche', TEST_S - LEAD_S - 20);
        const [late] = w.send('learnGet').tests.filter((t: any) => t.room === 'kueche');
        expect(late.still.learned).to.be.below(0.8);
        expect(late.carried).to.deep.equal({ learned: 1, nearest: 0 });
        expect(late.verdict).to.equal('again');
        // both parts follow a renamed receiver
        w.learning.renameReceiver('flur', 'hall');
        expect(w.data.tests![0]).to.include({ confused: 'hall' });
        expect(w.data.tests![0].still).to.include({ confused: 'hall' });
    });

    it('results without raw values: outdated by new recordings, without them valid again', () => {
        const w = world();
        test(w, 'kueche');
        const outdated = (): boolean[] => {
            // as if the files were lost
            w.tests = {};
            w.restart();
            return w.send('learnGet').tests.map((t: any) => t.outdated);
        };
        expect(test(w, 'flur').tests.map((t: any) => t.room)).to.deep.equal(['kueche', 'flur']);
        expect(outdated()).to.deep.equal([false, false]);
        walk(w, 'schlafen');
        expect(outdated()).to.deep.equal([true, true]);
        w.send('walkDelete', { id: w.learning.walks[3].id });
        expect(outdated()).to.deep.equal([false, false]);
        w.record('kueche', 'kueche', 1, 1);
        expect(outdated()).to.deep.equal([true, true]);
        w.send('learnPointDelete', { id: w.data.points[0].id });
        expect(outdated()).to.deep.equal([false, false]);
        // the test was made with this one
        w.send('walkDelete', { id: w.learning.walks.find(x => x.room === 'flur')!.id });
        expect(outdated()).to.deep.equal([false, true]);
        expect(outdated()).to.deep.equal([false, true]);
    });

    it('not without a device, a learned room, a second one or three receivers, nor beside a recording', () => {
        const w = new World();
        const start = (msg: object = {}): string => w.send('testStart', { room: 'kueche', ...msg }).error;
        expect(start({ device: '' })).to.equal('learnError_noDevice');
        expect(start()).to.equal('learnError_noRoom');
        w.send('learnRoomSave', { id: 'kueche', name: 'Küche' });
        w.send('learnRoomSave', { id: 'flur', name: 'Flur' });
        expect(start()).to.equal('learnError_roomNotLearned');
        walk(w, 'kueche');
        expect(start()).to.equal('learnError_notLearned');
        expect(w.send('learnGet').testable).to.equal(false);
        walk(w, 'flur');
        w.send('walkStart', { room: 'flur' });
        expect(start()).to.equal('learnError_busy');
        w.send('walkCancel');
        for (const r of ['flur', 'wohnen']) {
            w.tracker.setOnline(r, false);
        }
        expect(start()).to.equal('learnError_tooFewReceivers');
        w.tracker.setOnline('flur', true);
        expect(start()).to.equal(undefined);
        expect(start()).to.equal('learnError_testRunning');
        expect(w.send('walkStart', { room: 'flur' }).error).to.equal('learnError_testRunning');
        expect(w.send('learnStart', { room: 'flur', x: 1, y: 1 }).error).to.equal('learnError_testRunning');
        expect(w.send('learnRoomDelete', { id: 'kueche' }).error).to.equal('learnError_testRunning');
        expect(w.send('testStop').testing).to.equal(undefined);
        w.stay('kueche', TEST_S);
        expect(w.send('learnGet').tests).to.deep.equal([]);
    });

    it('no result if the device was hardly received', () => {
        const w = world();
        test(w, 'kueche');
        w.send('testStart', { room: 'kueche' });
        w.byDistance = 'not_home';
        w.stay('kueche', TEST_S);
        const after = w.send('learnGet');
        const failed = { device: 'phone', room: 'kueche', error: 'learnError_notHeard' };
        expect(after.testFailed).to.deep.equal({ ...failed, part: 'still' });
        // the last result stays
        expect(after.tests[0]).to.include({ learned: 1 });
        expect(w.send('testStop').testFailed).to.equal(undefined);
        // received while it lay only: the result would hide that nothing is known about the other part
        w.send('testStart', { room: 'kueche' });
        w.byDistance = 'kueche';
        w.stay('kueche', LEAD_S + 45);
        w.byDistance = 'not_home';
        w.stay('kueche', 47);
        expect(w.send('learnGet').testFailed).to.deep.equal({ ...failed, part: 'carried' });
    });

    /**
     * The device is taken for the hall where it lies, but recognised as soon as it is carried around.
     *
     * @param w the world
     * @returns result of the kitchen
     */
    const lyingWrong = (w: World): any => {
        w.send('testStart', { room: 'kueche' });
        w.stay('flur', LEAD_S + 45);
        w.stay('kueche', 47);
        return w.send('learnGet').tests.find((t: any) => t.room === 'kueche');
    };

    it('only carried around it is recognised, where it lies it is not: not passed', () => {
        const w = world();
        const failed = lyingWrong(w);
        expect(failed.still).to.deep.equal({ learned: 0, nearest: 0, confused: 'flur' });
        // the inertia of the time before: it takes a few seconds until the room changes
        expect(failed.carried.learned).to.be.within(0.6, 0.8);
        expect(failed.learned).to.be.within(0.3, 0.4);
        expect(failed).to.include({ confused: 'flur', verdict: 'again' });
        expect(w.data.tests![0]).to.deep.include({ still: failed.still, carried: failed.carried });
        // the same part with the same mistake again
        walk(w, 'kueche');
        walk(w, 'kueche');
        expect(lyingWrong(w).verdict).to.equal('inseparable');
        // kept over a restart
        const { tests } = w.send('learnGet');
        w.restart();
        expect(w.send('learnGet').tests).to.deep.equal(tests);
        expect(test(w, 'kueche').tests[0].verdict).to.equal('pass');
    });

    it('the results follow a renamed receiver and go with their room', () => {
        const w = world();
        test(w, 'kueche', 'flur');
        test(w, 'flur');
        w.learning.renameReceiver('flur', 'hall');
        const tests = (): string[][] => w.data.tests!.map(t => [t.room, t.confused ?? '']);
        expect(tests()).to.deep.equal([
            ['kueche', 'hall'],
            ['hall', ''],
        ]);
        w.send('learnRoomDelete', { id: 'hall' });
        expect(tests()).to.deep.equal([['kueche', 'hall']]);
        w.send('learnReset');
        expect(w.data.tests).to.deep.equal([]);
    });

    // the pause before the later evaluation, then everything that is due
    const settle = async (w: World): Promise<void> => {
        const learning = w.learning as any;
        w.advance(11);
        while (learning.recalculation === 'running' || learning.recalculation === 'again') {
            await new Promise(resolve => setImmediate(resolve));
            w.advance(11);
        }
    };
    const result = (w: World, room: string): any =>
        w.send('learnGet').tests.find((t: any) => t.room === room && t.device === 'phone');
    // state of the device as the admin gets it
    const use = (w: World, device = 'phone'): any =>
        w.send('learnGet', { device }).devices.find((d: any) => d.device === device);
    /**
     * Test every room with a receiver while the nearest receiver is always the one in the hall.
     *
     * @param w the world
     * @param device the device
     */
    const testAll = (w: World, device = 'phone'): void => {
        w.byDistance = 'flur';
        for (const room of ['kueche', 'flur', 'schlafen', 'wohnen']) {
            test(w, room, room, device);
        }
    };
    /** All rooms with a receiver are learned. */
    const complete = (): World => {
        const w = world();
        w.send('learnRoomSave', { id: 'wohnen', name: 'wohnen' });
        walk(w, 'wohnen');
        return w;
    };

    it('switched on by itself for the tested device, once every room with a receiver was tested', async () => {
        const w = world();
        w.byDistance = 'flur';
        test(w, 'kueche');
        test(w, 'flur');
        test(w, 'schlafen');
        // the living room has a receiver but was not learned: it would be taken for another room
        const states = (d: any): string[] => d.rooms.map((r: any) => `${r.room} ${r.state}`);
        expect(use(w)).to.include({ on: false, ready: false, offer: false, by: undefined });
        expect(states(use(w))).to.deep.equal(['kueche better', 'flur same', 'schlafen better', 'wohnen record']);
        w.send('learnRoomSave', { id: 'wohnen', name: 'wohnen' });
        walk(w, 'wohnen');
        // evaluated again by itself, only the new room has to be tested
        expect(states(use(w))).to.deep.equal(['kueche better', 'flur same', 'schlafen better', 'wohnen test']);
        testAll(w);
        await settle(w);
        expect(use(w)).to.include({ on: true, ready: true, offer: false, by: 'test' });
        // points and walks together, although the switches for all devices are off
        expect(w.send('learnGet')).to.include({ enabled: false, useWalks: false });
        w.stay('kueche', 60);
        expect(w.room()).to.equal('kueche');
        // others were not tested
        w.stay('kueche', 60, 0, 'watch');
        expect(w.room('watch')).to.equal(undefined);
        expect(use(w, 'watch')).to.include({ on: false, ready: false });
        w.restart();
        w.stay('kueche', 60);
        expect(w.room()).to.equal('kueche');
        expect(w.learning.needsWeak).to.equal(true);
    });

    it('not switched on if a room got worse or none better', () => {
        const w = complete();
        for (const room of ['kueche', 'flur', 'schlafen', 'wohnen']) {
            w.byDistance = room;
            test(w, room);
        }
        expect(use(w)).to.include({ on: false, ready: false });
        w.byDistance = 'kueche';
        test(w, 'schlafen');
        expect(use(w)).to.include({ on: true, ready: true });
        const other = complete();
        other.byDistance = 'kueche';
        test(other, 'kueche', 'flur');
        other.byDistance = 'flur';
        test(other, 'flur');
        test(other, 'schlafen');
        test(other, 'wohnen');
        expect(use(other).rooms[0].state).to.equal('worse');
        expect(use(other)).to.include({ on: false, ready: false });
    });

    it('switched off by hand stays off and is only offered', () => {
        const w = complete();
        testAll(w);
        expect(w.send('learnDeviceEnable', { device: 'phone', enabled: false })).to.not.have.property('error');
        expect(use(w)).to.include({ on: false, by: 'user', offer: true });
        testAll(w);
        w.restart();
        expect(use(w)).to.include({ on: false, by: 'user', offer: true });
        w.send('learnDeviceEnable', { device: 'phone', enabled: true });
        expect(use(w)).to.include({ on: true, by: 'user', offer: false });
        // the switch for all devices counts for this one too, and for those tested later
        w.send('learnEnable', { enabled: false });
        expect(use(w)).to.include({ on: false, by: 'user', offer: true });
        testAll(w, 'watch');
        expect(use(w, 'watch')).to.include({ on: false, by: undefined, offer: true });
        // everything deleted: starts from the beginning
        w.send('learnReset');
        expect(w.data.devices).to.equal(undefined);
        expect(w.data.auto).to.equal(true);
    });

    it('switching a device by hand needs a device, a value and learned rooms', () => {
        const w = new World();
        const enable = (msg: object): string => w.send('learnDeviceEnable', msg).error;
        expect(enable({ device: '', enabled: true })).to.equal('learnError_noDevice');
        expect(enable({ device: 'phone' })).to.equal('learnError_invalid');
        expect(enable({ device: 'phone', enabled: true })).to.equal('learnError_notLearned');
        expect(w.data.devices).to.equal(undefined);
    });

    it('a file of an earlier version: nothing changes until the device passed the tests', () => {
        const recorded = complete();
        recorded.record('kueche', 'kueche', 1, 1);
        recorded.record('kueche', 'kueche', 2, 1);
        recorded.record('flur', 'flur', 5, 5);
        recorded.record('flur', 'flur', 6, 5);
        const { version, rooms, points } = recorded.data;
        for (const enabled of [false, true]) {
            for (const useWalks of [undefined, true]) {
                const w = new World();
                w.files = { ...recorded.files };
                w.time = recorded.time;
                w.saved = JSON.stringify({ version, enabled, useWalks, rooms, points });
                w.restart();
                const what = `enabled ${enabled}, walks ${useWalks}`;
                const check = (): void => {
                    expect(w.send('learnGet'), what).to.include({ enabled, useWalks: !!useWalks, usable: true });
                    expect(w.send('learnGet').walkPlaces > 0, what).to.equal(!!useWalks);
                    w.stay('schlafen', 90);
                    if (enabled && !useWalks) {
                        // known from a walk only
                        expect(w.room(), what).to.not.equal('schlafen');
                    } else {
                        expect(w.room(), what).to.equal(enabled ? 'schlafen' : undefined);
                    }
                };
                check();
                w.byDistance = 'flur';
                test(w, 'kueche');
                expect(w.data.devices, what).to.equal(undefined);
                check();
                testAll(w);
                // it is not known whether it was switched off by hand
                expect(use(w), what).to.include(
                    enabled ? { on: true, by: 'test', offer: false } : { on: false, by: undefined, offer: true },
                );
            }
        }
    });

    describe('evaluated again with what was learned later', () => {
        // a test with many changes, so that the result is neither 0 nor 1
        const mixedTest = (w: World, room: string, seed: number): void => {
            expect(w.send('testStart', { room })).to.not.have.property('error');
            const places = ['kueche', 'flur', 'bad', 'schlafen', 'kueche2', 'flur2'];
            for (let t = 0, i = seed; t < TEST_S; i = (i * 7 + 3) % 101) {
                const seconds = Math.min(3 + (i % 17), TEST_S - t);
                w.byDistance = RECEIVERS[i % 4];
                w.stay(places[i % places.length], seconds, (i % 5) - 2);
                t += seconds;
            }
        };

        it('with the same learned rooms exactly the result of the test itself', async () => {
            const shares = new Set<number>();
            for (let seed = 1; seed <= 12; seed++) {
                const w = world();
                // the adapter knows the device already, or it does not
                if (seed % 2) {
                    w.send('learnGet', { device: 'phone' });
                    w.stay('flur', 50);
                }
                if (seed % 3 === 0) {
                    w.limits.wohnen = -84;
                }
                mixedTest(w, 'kueche', seed);
                const { recalculating, tests } = w.send('learnGet');
                expect(recalculating).to.equal(false);
                shares.add(tests[0].learned);
                const [stored] = w.data.tests!;
                // something else is there now, to see that it was calculated
                const wrong = { learned: 0.01, confused: 'x' };
                const still = { ...stored.still, ...wrong };
                w.saved = JSON.stringify({ ...w.data, tests: [{ ...stored, ...wrong, still }] });
                w.restart();
                expect(result(w, 'kueche').learned).to.equal(0.01);
                expect(result(w, 'kueche').still).to.deep.equal(still);
                await settle(w);
                expect(w.send('learnGet').tests, `seed ${seed}`).to.deep.equal(tests);
                expect(w.data.tests![0]).to.deep.equal(stored);
            }
            expect([...shares].filter(s => s > 0 && s < 1).length).to.be.greaterThan(5);
        });

        it('the same smoothing and inertia as in operation', () => {
            for (let seed = 1; seed <= 6; seed++) {
                const w = world();
                w.send('learnDeviceEnable', { device: 'phone', enabled: true });
                w.stay('flur', 40);
                const start = w.time;
                const inOperation: string[] = [];
                const { stay } = w;
                // looked at as often as in the test
                w.room = (): undefined => undefined;
                w.stay = (place, seconds, shift, device): void => {
                    for (let i = 0; i < seconds; i++) {
                        stay.call(w, place, 1, shift, device);
                        const ms = w.time - start;
                        if (ms % 2000 === 0) {
                            const { room } = w.learning.decide('phone', w.byDistance)!;
                            if (ms > TEST_LEAD_MS && ms <= TEST_LEAD_MS + 90_000) {
                                inOperation.push(room);
                            }
                        }
                    }
                };
                mixedTest(w, 'kueche', seed);
                expect(inOperation).to.have.length(45);
                const share = (rooms: string[]): number => rooms.filter(r => r === 'kueche').length / rooms.length;
                const { learned, still, carried } = result(w, 'kueche');
                expect(learned, `seed ${seed}`).to.be.closeTo(share(inOperation), 0.006);
                // evaluated 22 times while it lies and 23 times while it is carried
                expect(still.learned, `seed ${seed}`).to.be.closeTo(share(inOperation.slice(0, 22)), 0.006);
                expect(carried.learned, `seed ${seed}`).to.be.closeTo(share(inOperation.slice(22)), 0.006);
            }
        });

        it('a new walk changes all results without another test, the nearest receiver stays', async () => {
            const w = new World();
            for (const room of ['kueche', 'flur', 'bad']) {
                w.send('learnRoomSave', { name: room, id: RECEIVERS.includes(room) ? room : undefined });
            }
            walk(w, 'kueche');
            walk(w, 'flur');
            // the user was somewhere else
            walkIn(w, 'bad', 'schlafen');
            w.byDistance = 'flur';
            test(w, 'bad');
            test(w, 'kueche');
            expect(result(w, 'bad')).to.include({ learned: 0, nearest: 0, verdict: 'again', outdated: false });
            const { time } = result(w, 'bad');
            walk(w, 'bad');
            expect(w.send('learnGet').recalculating).to.equal(true);
            expect(result(w, 'bad').outdated).to.equal(false);
            await settle(w);
            expect(w.send('learnGet').recalculating).to.equal(false);
            const shares = { learned: 1, nearest: 0 };
            expect(result(w, 'bad')).to.deep.equal({
                device: 'phone',
                room: 'bad',
                time,
                ...shares,
                still: shares,
                carried: shares,
                verdict: 'pass',
                outdated: false,
            });
            // and back
            w.send('walkDelete', { id: w.learning.walks.at(-1)!.id });
            await settle(w);
            expect(result(w, 'bad')).to.include({ learned: 0, verdict: 'again', outdated: false });
            // the room in which the device is now does not matter
            expect(result(w, 'kueche')).to.include({ learned: 1, outdated: false });
        });

        it('switched on by itself when the last room gets good enough, never off', async () => {
            const w = complete();
            w.byDistance = 'flur';
            test(w, 'kueche');
            test(w, 'flur');
            test(w, 'schlafen');
            // as if the living room was recorded at the wrong place
            const wrong = w.learning.walks.find(x => x.room === 'wohnen')!.id;
            w.send('walkDelete', { id: wrong });
            walkIn(w, 'wohnen', 'bad');
            await settle(w);
            w.byDistance = 'wohnen';
            // the sofa sounds a little like the kitchen
            test(w, 'wohnen', 'kueche2');
            expect(use(w)).to.include({ on: false, ready: false });
            expect(use(w).rooms.find((r: any) => r.room === 'wohnen').state).to.equal('worse');
            walkIn(w, 'wohnen', 'kueche2');
            await settle(w);
            expect(use(w).rooms.find((r: any) => r.room === 'wohnen').state).to.equal('same');
            expect(use(w)).to.include({ on: true, by: 'test' });
            // worse again: stays on
            const walks = w.learning.walks.filter(x => x.room === 'wohnen');
            w.send('walkDelete', { id: walks[walks.length - 1].id });
            await settle(w);
            expect(use(w)).to.include({ on: true, by: 'test', ready: false });
            // by hand off: stays off
            w.send('learnDeviceEnable', { device: 'phone', enabled: false });
            walkIn(w, 'wohnen', 'kueche2');
            await settle(w);
            expect(use(w)).to.include({ on: false, by: 'user', offer: true });
        });

        it('not switched on right after a start, before the receivers are known', async () => {
            const w = complete();
            testAll(w);
            const { devices: _, ...before } = w.data;
            w.saved = JSON.stringify(before);
            w.offline = new Set(RECEIVERS);
            w.restart();
            await settle(w);
            expect(use(w)).to.include({ on: false, offer: true });
        });

        /**
         * As if the test was made before it had two parts: 60 s on the way, 60 s counted.
         *
         * @param w the world, only the test of the kitchen is known to it
         */
        const beforeParts = (w: World): void => {
            const [{ still: _still, carried: _carried, ...test }] = w.data.tests!;
            const { stillUntil: _until, ...record } = JSON.parse(w.tests[test.record!]);
            record.ticks = record.ticks.filter(([ms]: number[]) => ms <= 120_000);
            w.tests[test.record!] = JSON.stringify(record);
            w.saved = JSON.stringify({ ...w.data, tests: [test] });
            w.restart();
        };

        it('a result from before there were two parts stays valid and is evaluated again without them', async () => {
            const w = world();
            test(w, 'kueche');
            beforeParts(w);
            const { time } = result(w, 'kueche');
            const passed = { device: 'phone', room: 'kueche', time, learned: 1, nearest: 0 };
            const old = { ...passed, verdict: 'pass', outdated: false };
            expect(result(w, 'kueche')).to.deep.equal(old);
            await settle(w);
            expect(result(w, 'kueche')).to.deep.equal(old);
            // the kitchen is learned as hall
            const kitchen = w.learning.walks.find(x => x.room === 'kueche')!.id;
            walkIn(w, 'flur', 'kueche');
            walkIn(w, 'kueche', 'bad');
            w.send('walkDelete', { id: kitchen });
            await settle(w);
            const failed = { learned: 0, confused: 'flur', verdict: 'again' };
            expect(result(w, 'kueche')).to.deep.equal({ ...old, ...failed });
            // tested again: the same mistake as in the whole time of the old test
            walk(w, 'schlafen');
            walkIn(w, 'kueche', 'bad');
            walkIn(w, 'kueche', 'bad');
            await settle(w);
            const after = test(w, 'kueche').tests[0];
            expect(after).to.include({ ...failed, verdict: 'inseparable' });
            expect(after.still).to.include({ learned: 0, confused: 'flur' });
        });

        it('inseparable because of the lying part only: evaluated again with the same parts', async () => {
            const w = world();
            walk(w, 'kueche');
            walk(w, 'kueche');
            lyingWrong(w);
            expect(lyingWrong(w).verdict).to.equal('inseparable');
            const { carried, nearest } = result(w, 'kueche');
            walk(w, 'schlafen');
            await settle(w);
            expect(result(w, 'kueche')).to.deep.include({ verdict: 'inseparable', carried });
            // the place where it lies is learned as kitchen
            walkIn(w, 'kueche', 'flur');
            w.send('walkDelete', { id: w.learning.walks.find(x => x.room === 'flur')!.id });
            await settle(w);
            const good = { learned: 1, nearest: 0 };
            expect(result(w, 'kueche')).to.deep.include({ verdict: 'pass', nearest, still: good, carried: good });
        });

        it('inseparable comes from real tests only and goes when it is not true any more', async () => {
            const w = world();
            const verdict = (): string => result(w, 'kueche').verdict;
            test(w, 'kueche', 'flur');
            walk(w, 'kueche');
            walk(w, 'kueche');
            // three walks and always the same mistake, but the user was there only once
            for (let i = 0; i < 3; i++) {
                walk(w, 'schlafen');
                await settle(w);
                expect(verdict()).to.equal('again');
            }
            test(w, 'kueche', 'flur');
            expect(verdict()).to.equal('inseparable');
            walk(w, 'schlafen');
            await settle(w);
            expect(verdict()).to.equal('inseparable');
            // the hallway is learned as kitchen: right by now
            walkIn(w, 'kueche', 'flur');
            const flur = w.learning.walks.find(x => x.room === 'flur')!.id;
            w.send('walkDelete', { id: flur });
            await settle(w);
            expect(verdict()).to.equal('pass');
            walk(w, 'flur');
            w.send('walkDelete', { id: w.learning.walks.filter(x => x.room === 'kueche').at(-1)!.id });
            await settle(w);
            expect(result(w, 'kueche')).to.include({ learned: 0, confused: 'flur', verdict: 'again' });
        });

        it('outdated: a receiver was added, moved or removed; not renamed or in a corrected plan', async () => {
            const w = world();
            w.positions = { kueche: [1, 1], flur: [5, 5] };
            test(w, 'kueche');
            const outdated = (): boolean => result(w, 'kueche').outdated;
            const state = (): string => use(w).rooms.find((r: any) => r.room === 'kueche').state;
            expect(outdated()).to.equal(false);
            // added
            w.tracker.setOnline('keller', true);
            expect(outdated()).to.equal(true);
            expect(state()).to.equal('retest');
            w.tracker.removeReceiver('keller');
            expect(outdated()).to.equal(false);
            // a correction in the plan, a place entered only now, a real move and back
            w.positions.kueche = [1.5, 1];
            w.positions.wohnen = [9, 9];
            expect(outdated()).to.equal(false);
            w.positions.kueche = [2.5, 1];
            expect(outdated()).to.equal(true);
            w.positions.kueche = [1, 1];
            expect(outdated()).to.equal(false);
            // the plan was corrected by 3 m, the receivers follow
            w.learning.followPlan({
                follow: ([x, y]: [number, number], floor?: string) => ({ point: [x + 3, y], floor }),
            } as any);
            w.positions = { kueche: [4, 1], flur: [8, 5], wohnen: [12, 9] };
            expect(outdated()).to.equal(false);
            // renamed with its recordings
            w.learning.renameReceiver('schlafen', 'eltern');
            await settle(w);
            expect(result(w, 'kueche')).to.include({ learned: 1, outdated: false });
            expect(JSON.parse(Object.values(w.tests)[0]).receivers)
                .to.include('eltern')
                .and.not.include('schlafen');
            w.restart();
            w.tracker.removeReceiver('schlafen');
            expect(outdated()).to.equal(false);
            w.learning.receiverRemoved('flur');
            expect(outdated()).to.equal(true);
            w.restart();
            expect(outdated()).to.equal(true);
        });

        it('only the raw values of the last test are kept, and never used for learning', () => {
            const w = world();
            const places = w.send('learnGet').walkPlaces;
            const walks = w.learning.walks.length;
            test(w, 'kueche');
            test(w, 'flur');
            const first = Object.keys(w.tests);
            expect(first).to.have.length(2);
            test(w, 'kueche');
            expect(Object.keys(w.tests)).to.have.length(2).and.not.include(first[0]);
            expect(w.learning.walks).to.have.length(walks);
            expect(w.send('learnGet').walkPlaces).to.equal(places);
            // stopped: nothing is stored
            w.send('testStart', { room: 'kueche' });
            w.stay('kueche', 70);
            w.send('testStop');
            expect(Object.keys(w.tests)).to.have.length(2);
            // left behind by a crash
            w.tests.tx = w.tests[first[1]].replace(first[1], 'tx');
            w.restart();
            expect(Object.keys(w.tests)).to.have.length(2).and.not.include('tx');
            w.send('learnRoomDelete', { id: 'flur' });
            expect(Object.keys(w.tests)).to.have.length(1);
            w.send('learnReset');
            expect(w.tests).to.deep.equal({});
        });

        it('something learned is deleted while a test runs: evaluated again at its end', async () => {
            const w = world();
            walk(w, 'kueche');
            w.send('testStart', { room: 'kueche' });
            w.stay('kueche', 80);
            w.send('walkDelete', { id: w.learning.walks[0].id });
            w.stay('kueche', TEST_S - 80);
            expect(w.send('learnGet').recalculating).to.equal(true);
            await settle(w);
            expect(result(w, 'kueche')).to.include({ learned: 1, outdated: false });
        });
    });

    it('receivers in the same ioBroker room are the same room', () => {
        const w = world();
        w.enums = { kueche: 'enum.rooms.kitchen', wohnen: 'enum.rooms.kitchen' };
        w.byDistance = 'wohnen';
        expect(test(w, 'kueche').tests[0]).to.include({ learned: 1, nearest: 1 });
    });

    it('unusable stored results are dropped', () => {
        const w = world();
        test(w, 'kueche');
        const [good] = w.data.tests!;
        const read = (tests: unknown): unknown => parseLearnData({ ...w.data, tests })?.tests;
        expect(read([good])).to.deep.equal([good]);
        expect(read([null, { ...good, room: 'gone' }, { ...good, learned: 2 }, { ...good, device: '' }])).to.equal(
            undefined,
        );
        expect(read('x')).to.equal(undefined);
    });
});

describe('walks outside (not_home)', () => {
    const walk = (w: World, room: string, place = room): void => {
        expect(w.send('walkStart', { room })).to.not.have.property('error');
        w.stay(place, 60);
        expect(w.send('walkStop')).to.not.have.property('error');
    };
    /** Rooms are learned by points and walks, everything is switched on. */
    const world = (): World => {
        const w = new World();
        w.learnAll();
        for (const room of ['kueche', 'flur', 'schlafen']) {
            walk(w, room);
        }
        w.send('learnEnable', { enabled: true });
        w.send('learnUseWalks', { on: true });
        w.stay('kueche', 60);
        return w;
    };

    it('recorded, listed apart from the rooms, kept over a restart, deleted', () => {
        const w = world();
        const rooms = w.send('learnGet').rooms;
        const { walking } = w.send('walkStart', { room: 'not_home', delay: 20, duration: 60 });
        expect(walking).to.include({ room: 'not_home', phase: 'delay', max: 60 });
        expect(w.send('walkMark', { x: 1, y: 1 }).error).to.equal('learnError_invalid');
        const { rev } = w.send('learnGet');
        w.stay('outside', 50);
        expect(w.send('learnRoomDelete', { id: 'not_home' }).error).to.equal('learnError_busy');
        expect(w.send('walkMark', { x: 1, y: 1 }).error).to.equal('learnError_invalid');
        // ends by itself, the admin gets the new list
        w.stay('outside', 40);
        const after = w.send('learnGet', { rev });
        expect(after.walking).to.equal(undefined);
        expect(after.notHome).to.have.length(1);
        expect(after.notHome[0]).to.include({ room: 'not_home', device: 'phone', seconds: 60, anchored: false });
        expect(after.walks.map((x: any) => x.room)).to.deep.equal(['kueche', 'flur', 'schlafen']);
        expect(after.rooms).to.deep.equal(rooms);
        expect(w.written).to.not.include('not_home');
        w.restart();
        expect(w.send('learnGet').notHome).to.have.length(1);
        walk(w, 'not_home', 'outside');
        const [first] = w.send('learnGet').notHome;
        expect(w.send('walkDelete', { id: first.id }).notHome).to.have.length(1);
        expect(w.send('learnRoomDelete', { id: 'not_home' }).notHome).to.deep.equal([]);
        expect(w.removed).to.not.include('not_home');
        expect(Object.keys(w.files)).to.have.length(3);
    });

    it('a free walk only, no room, no point, no route, no test', () => {
        const w = world();
        const error = (command: string, msg: object = {}): string =>
            w.send(command, { room: 'not_home', ...msg }).error;
        expect(error('walkStart', { x: 5, y: 5 })).to.be.a('string');
        expect(error('walkStart', { point: w.data.points[0].id })).to.be.a('string');
        expect(w.learning.walks).to.have.length(3);
        expect(error('learnStart', { x: 5, y: 5 })).to.equal('learnError_noRoom');
        expect(error('testStart')).to.equal('learnError_noRoom');
        expect(error('routeSave', { x: 5, y: 5, points: [[6, 6]] })).to.be.a('string');
        expect(error('learnRoomSave', { id: 'not_home', name: 'x' })).to.equal('learnError_noRoom');
        expect(error('learnRoomSave', { name: 'not_home' })).to.equal('learnError_invalid');
    });

    it('interrupted by a restart: reported like every other walk', () => {
        const w = world();
        w.send('walkStart', { room: 'not_home' });
        w.stay('outside', 30);
        w.learning.shutdown();
        w.restart();
        expect(w.send('learnGet').walkInterrupted).to.include({ room: 'not_home' });
        expect(w.send('walkCancel').walkInterrupted).to.equal(undefined);
    });

    it('alone it is nothing learned and leaves the settings of the nodes alone', () => {
        const w = new World();
        walk(w, 'not_home', 'outside');
        const status = w.send('learnGet');
        expect(status).to.include({ usable: false, testable: false, walkPlaces: 0 });
        expect(w.learning.needsWeak).to.equal(false);
        expect(w.learning.fitsNotHome('phone')).to.equal(undefined);
        expect(w.learning.wants('other')).to.equal(false);
    });

    it('no decision, position, test, quality or confusion is different with it', async () => {
        /**
         * @param outside with the walk outside
         * @returns everything the user can see
         */
        const run = async (outside: boolean): Promise<object[]> => {
            const w = world();
            if (outside) {
                walk(w, 'not_home', 'outside');
            } else {
                w.stay('outside', 60);
            }
            const seen: object[] = [];
            for (const place of ['kueche', 'outside', 'flur', 'bad', 'outside', 'schlafen', 'flur2', 'kueche2']) {
                for (let i = 0; i < 20; i++) {
                    w.stay(place, 4);
                    seen.push({ ...w.learning.decide('phone', w.byDistance), estimate: undefined });
                    const { live } = w.send('learnGet', { live: true });
                    seen.push(live);
                }
            }
            w.send('testStart', { room: 'kueche' });
            w.stay('outside', TEST_S);
            const { tests, devices, rooms, points, walkPlaces } = w.send('learnGet');
            await (w.learning as any).calibrate();
            const { rooms: checked, calibration } = w.send('learnGet');
            seen.push({ tests, devices, rooms, points, walkPlaces, checked, calibration });
            return seen;
        };
        const without = await run(false);
        const recorded = await run(true);
        expect(without.length).to.be.greaterThan(300);
        expect(recorded).to.deep.equal(without);
    });

    it('a new walk outside does not reset the inertia of the rooms or make tests outdated', () => {
        const w = world();
        w.send('testStart', { room: 'kueche' });
        w.stay('kueche', TEST_S);
        const states = (w.learning as any).rooms;
        const before = states.get('phone');
        expect(before).to.not.equal(undefined);
        walk(w, 'not_home', 'outside');
        expect(states.get('phone')).to.equal(before);
        expect(w.send('learnGet').tests[0].outdated).to.equal(false);
        w.send('learnRoomDelete', { id: 'not_home' });
        expect(states.get('phone')).to.equal(before);
        expect(w.send('learnGet').tests[0].outdated).to.equal(false);
    });

    it('asked while a device leaves: the last reports count, without smoothing', () => {
        const w = world();
        expect(w.learning.fitsNotHome('phone')).to.equal(undefined);
        walk(w, 'not_home', 'outside');
        for (const place of ['kueche', 'flur', 'schlafen', 'bad']) {
            w.stay(place, 3);
            expect(w.learning.fitsNotHome('phone'), place).to.equal(false);
        }
        // the very first report from outside, the smoothed values are still those of the hall
        w.stay('flur', 60);
        w.stay('outside', 1);
        expect(w.learning.fitsNotHome('phone')).to.equal(true);
        const smoothed = w.tracker.signals('phone').kueche as { rssi: number };
        expect(smoothed.rssi).to.be.greaterThan(-84);
        w.stay('flur', 1);
        expect(w.learning.fitsNotHome('phone')).to.equal(false);
        // unknown device, and one that is not received any more
        expect(w.learning.fitsNotHome('other')).to.equal(undefined);
        w.time += 11_000;
        RECEIVERS.forEach(r => w.tracker.seen(r));
        expect(w.learning.fitsNotHome('phone')).to.equal(undefined);
    });

    it('shown after some seconds outside, not for a moment at the window; then there is no area', () => {
        const w = world();
        walk(w, 'not_home', 'outside');
        const stay = (place: string, seconds: number): void => {
            for (let i = 0; i < seconds; i++) {
                w.stay(place, 1);
                w.learning.decide('phone', w.byDistance);
            }
        };
        const area = (): unknown => (w.learning.command('learnArea', { device: 'phone' }) as { area?: object }).area;
        w.byDistance = 'flur';
        stay('flur', 30);
        expect(w.send('learnGet').outside).to.deep.equal([]);
        expect(area()).to.not.equal(undefined);
        stay('outside', 5);
        expect(w.send('learnGet').outside).to.deep.equal([]);
        stay('flur', 2);
        stay('outside', 8);
        expect(w.send('learnGet').outside).to.deep.equal([]);
        stay('outside', 5);
        expect(w.send('learnGet').outside).to.deep.equal(['phone']);
        expect(area()).to.equal(undefined);
        stay('flur', 2);
        expect(w.send('learnGet').outside).to.deep.equal([]);
        stay('outside', 15);
        w.byDistance = 'not_home';
        stay('outside', 1);
        expect(w.send('learnGet').outside).to.deep.equal([]);
    });

    it('asked although learned rooms are switched off: signals are collected for it', () => {
        const w = world();
        walk(w, 'not_home', 'outside');
        w.send('learnEnable', { enabled: false });
        w.send('learnUseWalks', { on: false });
        w.restart();
        expect(w.learning.wants('phone')).to.equal(true);
        w.stay('outside', 5);
        expect(w.learning.fitsNotHome('phone')).to.equal(true);
        expect(w.room()).to.equal(undefined);
        // after the rooms are gone there is nothing to compare with
        w.send('learnReset');
        expect(w.learning.walks).to.have.length(0);
        expect(w.learning.fitsNotHome('phone')).to.equal(undefined);
        expect(w.learning.wants('other')).to.equal(false);
    });
});

describe('single measurements for the presence', () => {
    const all = (): boolean => true;

    it('the last reports count, also if learned rooms are switched off', () => {
        const w = new World();
        w.learnAll();
        w.measured.add('phone');
        w.send('learnEnable', { enabled: false });
        w.restart();
        expect(w.learning.wants('phone')).to.equal(true);
        expect(w.learning.wants('other')).to.equal(false);
        expect(w.learning.measure('phone', all)).to.equal('unclear');
        w.stay('kueche', 60);
        w.stay('flur', 1);
        expect(w.learning.measure('phone', all)).to.deep.equal({ room: 'flur' });
        // nothing else changed
        expect(w.room()).to.equal(undefined);
        w.time += 11_000;
        RECEIVERS.forEach(r => w.tracker.seen(r));
        expect(w.learning.measure('phone', all)).to.equal('unclear');
    });

    it('outside: no room fits, or a walk recorded outside fits better', () => {
        const w = new World();
        w.learnAll();
        w.measured.add('phone');
        PLACES.nowhere = PLACES.kueche.map(v => (v === null ? -40 : v > -70 ? null : -45));
        w.stay('nowhere', 15);
        expect(w.learning.measure('phone', all)).to.equal('outside');
        delete PLACES.nowhere;
        w.stay('outside', 15);
        expect(w.learning.measure('phone', all)).to.have.property('room');
        w.send('walkStart', { room: 'not_home' });
        w.stay('outside', 60);
        w.send('walkStop');
        w.stay('outside', 1);
        expect(w.learning.measure('phone', all)).to.equal('outside');
        w.stay('flur', 1);
        expect(w.learning.measure('phone', all)).to.deep.equal({ room: 'flur' });
    });

    it('nothing to compare with: too little was learned, or not the rooms that are needed', () => {
        const w = new World();
        w.measured.add('phone');
        w.stay('flur', 5);
        expect(w.learning.measure('phone', all)).to.equal(undefined);
        w.learnAll();
        w.stay('flur', 5);
        expect(w.learning.measure('phone', rooms => rooms.has('flur'))).to.deep.equal({ room: 'flur' });
        expect(w.learning.measure('phone', rooms => rooms.has('wohnen'))).to.equal(undefined);
    });
});

describe('rooms: how well they are found again', () => {
    /** kitchen and hall sound nearly the same, the bedroom is clearly another place */
    const world = (): World => {
        const w = new World();
        PLACES.twin_a = [-70, -70, -80, -70];
        PLACES.twin_b = [-71, -69, -80, -71];
        for (const id of ['kueche', 'flur', 'schlafen']) {
            w.send('learnRoomSave', { id, name: id });
        }
        w.record('twin_a', 'kueche', 10, 10);
        w.record('twin_b', 'kueche', 8, 10);
        w.record('twin_b', 'flur', 5, 5);
        w.record('twin_a', 'flur', 5, 7);
        w.record('schlafen', 'schlafen', 2, 2);
        w.record('schlafen', 'schlafen', 2, 3);
        return w;
    };
    const check = (w: World): Promise<void> => (w.learning as any).calibrate();
    const quality = (w: World, room: string): any =>
        w.send('learnGet').rooms.find((r: { id: string }) => r.id === room).quality;

    it('rooms that sound alike are mixed up, the points concerned are marked', async () => {
        const w = world();
        expect(quality(w, 'kueche')).to.equal(undefined);
        const before = w.send('learnGet').rev;
        await check(w);
        expect(w.send('learnGet').rev).to.be.greaterThan(before);
        expect(quality(w, 'kueche')).to.include({ n: 2, confused: 'flur' });
        expect(quality(w, 'flur')).to.include({ n: 2, confused: 'kueche' });
        expect(quality(w, 'kueche').share).to.be.lessThan(0.6);
        expect(quality(w, 'flur').share).to.be.lessThan(0.6);
        expect(quality(w, 'schlafen')).to.deep.equal({ share: 1, n: 2, few: true });
        const points: { room: string; conflict?: string }[] = w.send('learnGet').points;
        expect(points.filter(p => p.room === 'kueche').map(p => p.conflict)).to.include('flur');
        expect(points.filter(p => p.room === 'schlafen').every(p => p.conflict === undefined)).to.equal(true);
        // nothing of this is stored
        expect(w.saved).to.not.include('conflict');
        expect(w.saved).to.not.include('quality":{');
    });

    it('a single point of a room says nothing without a plan', async () => {
        const w = world();
        const [, second] = w.data.points.filter(p => p.room === 'schlafen');
        w.send('learnPointDelete', { id: second.id });
        await check(w);
        expect(quality(w, 'schlafen')).to.equal(undefined);
        expect(w.send('learnGet').points.find((p: { room: string }) => p.room === 'schlafen').conflict).to.equal(
            undefined,
        );
    });

    it('checked again after a point was deleted or recorded', async () => {
        const w = world();
        await check(w);
        for (const point of w.data.points.filter(p => p.room === 'flur')) {
            w.send('learnPointDelete', { id: point.id });
        }
        // the last results stay until they are checked again: the colours do not vanish with every change
        expect(quality(w, 'kueche')).to.deep.equal({ share: 0, n: 2, confused: 'flur', few: true });
        await check(w);
        expect(quality(w, 'kueche')).to.deep.equal({ share: 1, n: 2, few: true });
        w.record('twin_a', 'flur', 5, 5);
        w.record('twin_b', 'flur', 5, 7);
        await check(w);
        expect(quality(w, 'kueche').confused).to.equal('flur');
    });

    it('the places of walks are checked too, without their neighbours', async () => {
        const w = world();
        w.send('walkStart', { room: 'schlafen' });
        w.stay('twin_a', 70);
        w.send('walkStop');
        await check(w);
        expect(quality(w, 'schlafen').n).to.equal(2);
        w.send('learnUseWalks', { on: true });
        await check(w);
        // 14 places: those further than 30 s apart find each other, but the kitchen and hall sound the same
        const result = quality(w, 'schlafen');
        expect(result.n).to.equal(16);
        expect(result.share).to.be.within(0.1, 1);
    });
});
