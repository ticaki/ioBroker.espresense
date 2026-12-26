import { expect } from 'chai';
import { GroupedRoomAssignment, RoomAssignment, type RoomReading } from './room-assignment';
import { RoomEnums, type Assignment } from './room-enums';

const LIVING = 'enum.rooms.Haus.second_floor.living_room';
const BATH = 'enum.rooms.bath';

describe('room-enums', () => {
    let enums: { id: string; name: any; members: string[] }[];
    let language: string;
    let plan: Record<string, string>;
    let states: Record<string, { value: string; chosen: boolean; states: Record<string, string> }>;
    let log: string[];
    let changes: number;
    const create = async (stored: Record<string, Assignment> = {}): Promise<RoomEnums> => {
        const e = new RoomEnums({
            log: { info: () => {}, warn: t => log.push(t) },
            read: () => Promise.resolve({ enums, language }),
            write: (receiver, a, s) => (states[receiver] = { ...a, states: s }),
            planEnum: r => plan[r],
            objectIds: r => [`espresense.0.rooms.${r}`],
            changed: () => changes++,
        });
        await e.load(stored);
        return e;
    };

    beforeEach(() => {
        language = 'de';
        plan = {};
        states = {};
        log = [];
        changes = 0;
        enums = [
            { id: 'enum.rooms', name: { en: 'Rooms' }, members: [] },
            { id: 'enum.rooms.Haus', name: 'Haus', members: [] },
            { id: 'enum.rooms.Haus.second_floor', name: { en: 'Second floor', de: '1. Etage' }, members: [] },
            { id: LIVING, name: { en: 'Living room', de: 'Wohnzimmer' }, members: [] },
            { id: BATH, name: { en: 'Bathroom' }, members: [] },
            { id: 'enum.rooms.garage', name: undefined, members: [] },
        ];
    });

    it('names: language of the system, English, id; nested rooms can be told apart', async () => {
        const e = await create();
        expect(e.nameOf(LIVING)).to.equal('Wohnzimmer');
        expect(e.nameOf(BATH)).to.equal('Bathroom');
        expect(e.nameOf('enum.rooms.garage')).to.equal('garage');
        expect(e.list.find(r => r.id === LIVING)?.label).to.equal('Wohnzimmer (Haus › 1. Etage)');
        expect(e.list.map(r => r.id)).to.not.include('enum.rooms');
        language = 'en';
        await e.refresh();
        expect(e.nameOf(LIVING)).to.equal('Living room');
    });

    it('filled automatically: member of the room first, then the floor plan; the choice of the user wins', async () => {
        plan = { node: BATH, test1: BATH };
        enums[3].members = ['espresense.0.rooms.node.status', 'other.0.x'];
        enums[2].members = ['espresense.0.rooms.node'];
        const e = await create();
        ['node', 'test1', 'none'].forEach(r => e.register(r));
        expect(e.enumOf('node')).to.equal(LIVING);
        expect(e.enumOf('test1')).to.equal(BATH);
        expect(e.enumOf('none')).to.equal(undefined);
        expect(e.key('none')).to.equal('none');
        expect(states.node).to.include({ value: LIVING, chosen: false });
        expect(states.node.states).to.include({ [BATH]: 'Bathroom', '': '-' });
        expect(e.choose('node', BATH)).to.equal(true);
        // also "no room" is a choice
        expect(e.choose('test1', '')).to.equal(true);
        await e.refresh();
        expect(e.enumOf('node')).to.equal(BATH);
        expect(e.enumOf('test1')).to.equal(undefined);
        const again = await create({ node: states.node, test1: states.test1 });
        expect(again.enumOf('node')).to.equal(BATH);
        expect(again.enumOf('test1')).to.equal(undefined);
    });

    it('similar ids do not belong to the receiver', async () => {
        enums[4].members = ['espresense.0.rooms.node10'];
        const e = await create();
        e.register('node1');
        expect(e.enumOf('node1')).to.equal(undefined);
    });

    it('refuses an unknown room and writes the old value back', async () => {
        const e = await create();
        e.choose('node', BATH);
        for (const wrong of ['enum.rooms.nowhere', 'bath', 5, 'enum.rooms']) {
            delete states.node;
            expect(e.choose('node', wrong)).to.equal(false);
            expect(states.node.value).to.equal(BATH);
        }
        expect(e.enumOf('node')).to.equal(BATH);
        expect(log).to.have.length(4);
    });

    it('rooms renamed, deleted, added while running', async () => {
        const e = await create();
        e.choose('node', BATH);
        enums[4].name = 'Bad';
        await e.refresh();
        expect(e.nameOf(BATH)).to.equal('Bad');
        const bath = enums.splice(4, 1);
        await e.refresh();
        await e.refresh();
        expect(e.enumOf('node')).to.equal(undefined);
        expect(e.all.node).to.deep.equal({ value: BATH, chosen: true, valid: false });
        expect(states.node.states[BATH]).to.equal(`? ${BATH}`);
        expect(log).to.have.length(1);
        enums.push(...bath, { id: 'enum.rooms.new', name: 'Neu', members: [] });
        await e.refresh();
        expect(e.enumOf('node')).to.equal(BATH);
        expect(states.node.states).to.include({ 'enum.rooms.new': 'Neu' });
    });

    it('a renamed receiver keeps the choice of the user', async () => {
        const e = await create();
        e.choose('old', BATH);
        e.rename('old', 'new');
        expect(e.enumOf('new')).to.equal(BATH);
        expect(e.all).to.not.have.property('old');
        expect(e.used).to.deep.equal([BATH]);
    });
});

describe('several receivers in one room', () => {
    const options = { relativeMargin: 0.2, absoluteMargin: 0.3, minDwellMs: 5000, staleMs: 30_000 };
    const T = 1_000_000;
    const at = (t: number, distances: Record<string, number>): RoomReading[] =>
        Object.entries(distances).map(([room, distance]) => ({ room, distance, ts: T + t }));
    const group = (r: string): string => (r.startsWith('living') ? LIVING : r);

    it('without assignment exactly the same as before', () => {
        const old = new RoomAssignment(options);
        const grouped = new GroupedRoomAssignment(options);
        let seed = 1;
        const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
        for (let i = 0; i < 3000; i++) {
            const now = T + i * 1000;
            const readings = ['a', 'b', 'c']
                .filter(() => random() < 0.7)
                .map(room => ({
                    room,
                    distance: random() * 6,
                    ts: now - random() * 45_000,
                    maxDistance: room === 'c' ? 4 : undefined,
                }));
            expect(grouped.update(readings, r => r, now)).to.deep.equal(old.update(readings, now));
            expect(grouped.room).to.equal(old.room);
        }
    });

    it('another receiver in the same room neither changes the room nor restarts the dwell time', () => {
        const a = new GroupedRoomAssignment(options);
        a.update(at(0, { living1: 2, hall: 5 }), group, T);
        // the hall is closer now; the living room is heard by its other receiver
        for (let t = 1; t <= 4; t++) {
            const living = t % 2 ? { living1: 4, living2: 9 } : { living1: 9, living2: 4 };
            expect(group(a.update(at(t * 1000, { ...living, hall: 1 }), group, T + t * 1000).room)).to.equal(LIVING);
        }
        expect(a.update(at(6000, { living1: 4, living2: 4, hall: 1 }), group, T + 6000).room).to.equal('hall');
    });

    it('the nearest receiver of the room counts against the others', () => {
        const a = new GroupedRoomAssignment(options);
        a.update(at(0, { living1: 2, hall: 3 }), group, T);
        for (let t = 1; t < 20; t++) {
            // living1 alone would lose against the hall
            const { room } = a.update(at(t * 1000, { living1: 6, living2: 1, hall: 3 }), group, T + t * 1000);
            expect(group(room)).to.equal(LIVING);
        }
        expect(a.room).to.equal('living2');
        expect(a.update([], group, T + 60_000)).to.deep.equal({ room: 'not_home', distance: null, changed: true });
    });
});
