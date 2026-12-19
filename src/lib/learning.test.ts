import { expect } from 'chai';
import { Learning, parseLearnData, RECORD_MS, summarize, type LearnData, type LearnRoom } from './learning';
import { placeHouse, readHouse, roomAt, type House } from './house-plan';
import { testPlan } from './house-plan.test';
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
    enums: Record<string, string> = {};
    positions: Record<string, [number, number]> = {};
    private timers: { at: number; run: () => void }[] = [];
    tracker!: SignalTracker;
    learning!: Learning;

    constructor(data?: unknown) {
        this.saved = data ? JSON.stringify(data) : undefined;
        this.restart();
    }

    restart(): void {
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
                enumOf: id => this.enums[id],
                assign: (id, enumId) => !!(this.enums[id] = enumId),
                receivers: () => RECEIVERS.map(id => ({ id, name: id, position: this.positions[id] })),
                changed: () => {},
            },
            this.tracker,
            { relativeMargin: 0.2, minDwellMs: 5000 },
        );
        this.learning.load(this.saved ? parseLearnData(JSON.parse(this.saved)) : undefined);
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
     */
    stay(place: string, seconds: number, shift = 0): void {
        for (let i = 0; i < seconds; i++) {
            this.time += 1000;
            RECEIVERS.forEach((r, k) => {
                if (this.offline.has(r)) {
                    return;
                }
                this.tracker.seen(r);
                const value = PLACES[place][k];
                if (value !== null) {
                    this.learning.add('phone', r, { rssi: value + shift + (i % 3) - 1, n: 3, t: this.time }, false);
                }
            });
            this.room(); // evaluated all the time, like in the adapter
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

    room(): string | undefined {
        return this.learning.decide('phone', this.byDistance)?.room;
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
        expect(running.packets).to.include({ schlafen: 90, kueche: 0 });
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

    it('a learned point cannot be moved, only deleted or recorded again at the same place', () => {
        const w = new World();
        w.learnAll();
        const point = w.data.points[2];
        w.send('learnStart', { replaces: point.id, room: 'bad', x: 99, y: 99 });
        w.stay('flur2', 62);
        expect(w.data.points).to.deep.include(point);
        w.send('learnAccept');
        const again = w.data.points.find(p => p.id === point.id)!;
        expect(again).to.include({ room: point.room, x: point.x, y: point.y });
        expect(again.time).to.be.greaterThan(point.time);
        expect(w.data.points).to.have.length(7);
        w.send('learnPointDelete', { id: point.id });
        expect(w.data.points).to.have.length(6);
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

    it('check: typical error, rooms that are mixed up', () => {
        const w = new World();
        w.learnAll();
        const good = w.send('learnCheck').check;
        expect(good.single).to.deep.equal(['schlafen']);
        expect(good.points.filter((p: any) => p.found === p.room)).to.have.length(6);
        expect(good.error).to.be.within(0.5, 3);
        // a room that looks exactly like the bathroom
        w.send('learnRoomSave', { name: 'Ankleide', target: 2 });
        w.record('bad', 'Ankleide', 3, 6);
        w.record('bad2', 'Ankleide', 3, 7);
        const { confused } = w.send('learnCheck').check;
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
