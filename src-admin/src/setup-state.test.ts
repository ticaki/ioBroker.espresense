import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeviceUse, LearnStatus, TestResult } from './learn';
import { deviceStand, fittingTests, onMap, spoiledRooms, stepStates, type SetupFacts } from './setup-state.ts';

type State = DeviceUse['rooms'][number]['state'];

const use = (device: string, states: State[], more: Partial<DeviceUse> = {}): DeviceUse => ({
    device,
    on: false,
    ready: false,
    offer: false,
    rooms: states.map((state, i) => ({ room: `r${i}`, state })),
    ...more,
});
const passed = (device: string, rooms: number): TestResult[] =>
    [...Array(rooms).keys()].map(i => ({ device, room: `r${i}`, verdict: 'pass', outdated: false }) as TestResult);
const learn = (devices: DeviceUse[], tests: TestResult[], enabled = false): LearnStatus =>
    ({
        enabled,
        devices,
        tests,
        testable: true,
        needed: { points: 1, rooms: 2, receivers: 2 },
        setup: { receivers: 3, online: 3, needed: 3, enough: true },
    }) as unknown as LearnStatus;
const step = (status: LearnStatus, devices: string[]): string => {
    const rooms = [0, 1].map(i => ({ key: `r${i}`, name: '', missing: false, walks: 1, seconds: 180, points: 0 }));
    const receivers = ['a', 'b', 'c'].map(id => ({ id, name: id, online: true, placed: false }));
    const facts: SetupFacts = {
        ...{ alive: true, connected: true, chosen: true, map: 'none', tests: [] },
        ...{ learn: status, rooms, receivers, devices },
    };
    return stepStates(facts).test;
};

const alex = use('alex', ['better', 'same'], { on: true, by: 'test' });

void describe('final test per device', () => {
    void it('tells how far each device is', () => {
        const status = learn(
            [
                alex,
                use('begun', ['better', 'test']),
                use('worse', ['worse', 'same']),
                use('off', ['test', 'test'], { by: 'user' }),
                use('old', ['test', 'test'], { on: true, by: 'all' }),
            ],
            [...passed('alex', 2), ...passed('begun', 1), ...passed('worse', 2)],
        );
        const stand = (id: string): string => deviceStand(status, id).stand;
        assert.deepEqual(['alex', 'begun', 'worse', 'off', 'old'].map(stand), [
            'good',
            'open',
            'failed',
            'off',
            'partly',
        ]);
        assert.deepEqual(deviceStand(status, 'begun'), { stand: 'open', open: 1, total: 2 });
        // the adapter says nothing about a device that was just chosen
        assert.deepEqual(deviceStand(status, 'kim'), { stand: 'untested', open: 2, total: 2 });
    });
    void it('is only finished when it is for every chosen device', () => {
        const tests = passed('alex', 2);
        assert.equal(step(learn([alex], tests), ['alex']), 'done');
        assert.equal(step(learn([alex], tests), ['alex', 'kim']), 'open');
        assert.equal(
            step(learn([alex, use('kim', ['better', 'same'], { on: true })], [...tests, ...passed('kim', 2)]), [
                'alex',
                'kim',
            ]),
            'done',
        );
        const unsure = use('kim', ['better', 'worse'], { on: true, by: 'user' });
        assert.equal(step(learn([alex, unsure], [...tests, ...passed('kim', 2)]), ['alex', 'kim']), 'partly');
    });
    void it('does not wait for a device the user does not want to learn', () => {
        const kim = use('kim', ['test', 'test'], { by: 'user' });
        assert.equal(step(learn([alex, kim], passed('alex', 2)), ['alex', 'kim']), 'done');
        assert.equal(step(learn([kim], []), ['kim']), 'open');
    });
});

void describe('tests a new recording spoils', () => {
    const tests = passed('alex', 2);
    const before = [
        { device: 'alex', room: 'r0' },
        { device: 'alex', room: 'r1' },
    ];
    void it('names what fitted before and does not any more', () => {
        assert.deepEqual(fittingTests(learn([alex], tests), ['alex', 'kim']), before);
        assert.deepEqual(spoiledRooms(learn([alex], tests), before), []);
        const worse = learn([use('alex', ['better', 'worse'], { on: true })], tests);
        assert.deepEqual(spoiledRooms(worse, before), ['r1']);
        // recognised less often, but still not worse than the nearest receiver
        const again = learn([alex], [tests[0], { ...tests[1], verdict: 'again' }]);
        assert.deepEqual(spoiledRooms(again, before), ['r1']);
    });
    void it('does not name a room that has to be tested again', () => {
        const outdated = learn([use('alex', ['better', 'retest'], { on: true })], tests);
        assert.deepEqual(spoiledRooms(outdated, before), []);
    });
});

void describe('room on the map', () => {
    const facts = (map: SetupFacts['map'], receivers: Partial<SetupFacts['receivers'][number]>[]): SetupFacts => {
        const status = {
            ...learn([], []),
            rooms: [{ id: 'attic' }, { id: 'kitchen' }, { id: 'study', enumId: 'enum.rooms.study' }],
            planRooms: map === 'house' ? [{ id: 'p1', room: 'kitchen' }] : undefined,
            receivers: [{ id: 'attic' }, { id: 'node2', enumId: 'enum.rooms.study' }],
        } as unknown as LearnStatus;
        const all = receivers.map(r => ({ id: '', name: '', online: true, placed: false, ...r }));
        return { alive: true, chosen: true, rooms: [], tests: [], devices: [], map, learn: status, receivers: all };
    };
    void it('is there with an outline or a placed receiver', () => {
        assert.equal(onMap(facts('house', []), 'kitchen'), 'yes');
        assert.equal(onMap(facts('image', [{ id: 'attic', placed: true }]), 'attic'), 'yes');
        assert.equal(onMap(facts('image', [{ id: 'node2', placed: true }]), 'study'), 'yes');
        assert.equal(onMap(facts('image', []), 'bath'), 'yes');
    });
    void it('is not there if its receiver has no place', () => {
        assert.equal(onMap(facts('house', [{ id: 'attic' }]), 'attic'), 'no');
        assert.equal(onMap(facts('image', [{ id: 'attic', offMap: true }]), 'attic'), 'no');
        assert.equal(onMap(facts('none', [{ id: 'attic', placed: true }]), 'attic'), 'no');
    });
    void it('may be there if nobody said anything', () => {
        assert.equal(onMap(facts('image', [{ id: 'attic' }]), 'attic'), 'unsure');
        assert.equal(onMap(facts('house', []), 'bath'), 'unsure');
    });
    void it('is finished without the receivers that have no place', () => {
        const three = [{ id: 'a', placed: true }, { id: 'b', placed: true }, { id: 'c' }];
        assert.equal(stepStates(facts('image', three)).map, 'open');
        const off = [...three.slice(0, 2), { id: 'c', offMap: true }];
        assert.equal(stepStates(facts('image', off)).map, 'done');
        assert.equal(stepStates(facts('image', [{ id: 'c', offMap: true }])).map, 'open');
    });
});
