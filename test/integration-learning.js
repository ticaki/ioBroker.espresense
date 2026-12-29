/**
 * Learned rooms: the adapter in a real js-controller with a local broker and simulated nodes.
 * No connection to anything real.
 *
 * Run: npm run build && npm run test:integration:learning
 */
const path = require('path');
const net = require('net');
const { expect } = require('chai');
const mqtt = require('mqtt');
const { tests } = require('@iobroker/testing');

const NS = 'espresense.0';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const NODES = ['kueche', 'flur', 'schlafen', 'wohnen'];
/** raw signal strengths per place */
const PLACES = {
    kueche: [-55, -70, -86, -70],
    flur: [-80, -71, -66, -80],
    bad: [-73, -60, -84, -90],
};

/** Plan in the format of home3d: hallway and bathroom, made up for the test */
const plan = bathroom => ({
    version: 2,
    plans: {
        main: {
            id: 'main',
            name: null,
            building: {
                version: 1,
                settings: { wall_exterior: 0.3, wall_interior: 0.1 },
                floors: [
                    {
                        id: 'eg',
                        name: 'EG',
                        rooms: [
                            { id: 'f', name: 'Flur', points: [[0, 0], [4, 0], [4, 8], [0, 8]] },
                            { id: 'b', name: bathroom, points: [[4, 0], [8, 0], [8, 8], [4, 8]] },
                        ],
                        openings: [],
                        furniture: [],
                    },
                ],
            },
        },
    },
});

const LIVING = 'enum.rooms.Haus.second_floor.living_room';
const ENUMS = {
    [LIVING]: { en: 'Living room', de: 'Wohnzimmer' },
    'enum.rooms.hall': { en: 'Hallway', de: 'Flur' },
    'enum.rooms.bath': 'Bad',
    'enum.rooms.Haus': 'Haus',
    'enum.rooms.Haus.second_floor': { en: 'Second floor' },
};
const setEnum = (ctx, id, name, members = []) =>
    ctx.harness.objects.setObjectAsync(id, { type: 'enum', common: { name, members }, native: {} });

/** A recorded walk as it is stored: one report a second of two receivers */
const WALK = {
    version: 1,
    id: 'w1',
    room: 'flur',
    device: 'phone_tim',
    start: 1000,
    end: 61000,
    working: ['flur', 'kueche'],
    smoothed: [],
    samples: Object.fromEntries(
        ['flur', 'kueche'].map((r, k) => [r, Array.from({ length: 60 }, (_, i) => [i * 1000 + k, -60 - 9 * k - (i % 3) / 2, 2])]),
    ),
    decisions: [[0, 'flur', 0]],
    anchor: { x: 3.5, y: 4, floor: 'og' },
};

/**
 * Learned points as they are stored, without the one minute per point.
 *
 * @param {boolean} enabled switch
 */
function stored(enabled) {
    const point = (id, room, x, y, place) => ({
        id,
        room,
        x,
        y,
        time: 1,
        device: 'phone_tim',
        quality: 'good',
        signals: Object.fromEntries(NODES.map((n, i) => [n, { heard: true, rssi: PLACES[place][i], sd: 2, n: 60 }])),
    });
    return {
        version: 1,
        enabled,
        rooms: [
            { id: 'kueche', name: 'kueche', receiver: true, size: 'medium', target: 1 },
            { id: 'flur', name: 'flur', receiver: true, size: 'medium', target: 1 },
            { id: 'Gaeste_Bad', name: 'Gäste Bad', receiver: false, size: 'small', target: 1 },
        ],
        points: [point('1', 'kueche', 10, 10, 'kueche'), point('2', 'flur', 5, 6, 'flur'), point('3', 'Gaeste_Bad', 8, 5, 'bad')],
    };
}

/**
 * @param {Function} suite
 * @param {string} name
 * @param {{data?: object, native?: object, offset?: number}} options
 * @param {(ctx: any) => void} defineTests
 */
function learnSuite(suite, name, options, defineTests) {
    suite(name, getHarness => {
        const ctx = { place: undefined, offline: new Set(), offset: options.offset ?? 0 };
        ctx.state = async id => (await ctx.harness.states.getStateAsync(`${NS}.${id}`))?.val;
        ctx.ids = async prefix => {
            const res = await ctx.harness.objects.getObjectViewAsync('system', 'state', {
                startkey: `${NS}.${prefix}`,
                endkey: `${NS}.${prefix}\u9999`,
            });
            return res.rows.map(r => r.id.slice(NS.length + 1));
        };
        ctx.logs = () => ctx.harness.getLogs().map(l => `${l.level}: ${l.message ?? l}`);
        /** room of the device after the learned points: devices.<id>.room is only the nearest node */
        ctx.learned = async () => {
            for (const id of [...NODES, 'Gaeste_Bad']) {
                if (JSON.parse((await ctx.state(`rooms.${id}.devices`)) ?? '[]').includes('phone_tim')) {
                    return id;
                }
            }
            return undefined;
        };
        ctx.until = async (check, what, ms = 30000) => {
            const end = Date.now() + ms;
            while (!(await check())) {
                if (Date.now() > end) {
                    throw new Error(`timeout: ${what}\n${ctx.logs().slice(-25).join('\n')}`);
                }
                await sleep(200);
            }
        };
        ctx.send = (command, message = {}) =>
            new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`no answer to ${command}`)), 20000);
                ctx.harness.sendTo(NS, command, { device: 'phone_tim', ...message }, resp => {
                    clearTimeout(timer);
                    resolve(resp);
                });
            });
        /** nodes the adapter sent a `max_distance` to, with the value */
        ctx.ranges = [];
        ctx.file = async () => {
            try {
                const { file } = await ctx.harness.objects.readFile(NS, 'learning/points.json', null);
                return JSON.parse(file.toString());
            } catch {
                return undefined;
            }
        };
        const publish = () => {
            NODES.forEach((node, i) => {
                if (ctx.offline.has(node) || !ctx.place) {
                    return;
                }
                const rawRssi = PLACES[ctx.place][i] + Math.round(Math.random() * 2 - 1);
                const rssi = rawRssi + ctx.offset;
                ctx.node.publish(
                    `espresense/devices/phone:tim/${node}`,
                    JSON.stringify({
                        id: 'phone:tim',
                        name: 'Tim',
                        rssi,
                        rawRssi,
                        'rssi@1m': -59,
                        distance: Math.round(100 * 10 ** ((-59 - rssi) / 27)) / 100,
                    }),
                );
            });
        };

        before(async function () {
            this.timeout(120000);
            ctx.harness = getHarness();
            const { Aedes } = await import('aedes');
            ctx.aedes = await Aedes.createBroker();
            ctx.server = net.createServer(ctx.aedes.handle);
            await new Promise(r => ctx.server.listen(0, '127.0.0.1', r));
            const port = ctx.server.address().port;
            ctx.node = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`, { clientId: 'nodes' });
            ctx.node.on('message', (topic, payload) => ctx.ranges.push(`${topic.split('/')[2]}=${payload}`));
            await ctx.node.subscribeAsync('espresense/rooms/+/max_distance/set');
            for (const node of NODES) {
                await ctx.node.publishAsync(`espresense/rooms/${node}/status`, 'online', { retain: true });
            }
            ctx.clock = setInterval(publish, 1000);
            // the test directory is kept between two runs
            await ctx.harness.objects.unlinkAsync(NS, 'learning/points.json').catch(() => {});
            await ctx.harness.objects.unlinkAsync(NS, 'learning/points.bak.json').catch(() => {});
            await ctx.harness.objects.unlinkAsync(NS, 'learning/devices.json').catch(() => {});
            await ctx.harness.objects.unlinkAsync(NS, 'learning/devices.bak.json').catch(() => {});
            await ctx.harness.objects.delObjectAsync(`${NS}.devices.phone_tim`).catch(() => {});
            await ctx.harness.objects.unlinkAsync(NS, 'floorplan/house.json').catch(() => {});
            await ctx.harness.objects.unlinkAsync(NS, 'floorplan/house.bak.json').catch(() => {});
            await ctx.harness.objects.delObjectAsync('system.adapter.home3d.0').catch(() => {});
            await ctx.harness.states.setStateAsync(`${NS}.nodeRangeDone`, { val: '[]', ack: true });
            for (const id of Object.keys(ENUMS)) {
                await ctx.harness.objects.delObjectAsync(id).catch(() => {});
            }
            for (const { file } of await ctx.harness.objects.readDirAsync(NS, 'learning/walks').catch(() => [])) {
                await ctx.harness.objects.unlinkAsync(NS, `learning/walks/${file}`);
            }
            await options.prepare?.(ctx);
            if (options.data) {
                await ctx.harness.objects.setObjectAsync(NS, { type: 'meta', common: { name: '', type: 'meta.user' }, native: {} });
                await ctx.harness.objects.writeFileAsync(NS, 'learning/points.json', JSON.stringify(options.data));
            }
            await ctx.harness.enableSendTo();
            await ctx.harness.changeAdapterConfig('espresense', {
                common: { loglevel: 'debug' },
                native: {
                    MQTTUseServer: false,
                    MQTTServerIp: '127.0.0.1',
                    MQTTServerPort: port,
                    MQTTUsername: '',
                    MQTTPassword: '',
                    nodeTuning: '',
                    MQTTHandleInterval: 2,
                    unseenTime: 10,
                    selectedDevices: [{ id: 'phone:tim', name: 'Tim' }],
                    roomHysteresis: 20,
                    roomMinDwell: 1,
                    ...options.native,
                },
            });
            // the harness turns arrays inside of arrays into objects
            const instance = await ctx.harness.objects.getObjectAsync(`system.adapter.${NS}`);
            Object.assign(instance.native, options.native);
            await ctx.harness.objects.setObjectAsync(`system.adapter.${NS}`, instance);
            await ctx.harness.startAdapterAndWait();
        });
        after(async () => {
            clearInterval(ctx.clock);
            await ctx.node.endAsync(true);
            await new Promise(r => ctx.aedes.close(r));
            await new Promise(r => ctx.server.close(() => r()));
        });
        defineTests(ctx);
        it('no errors, adapter still running', () => {
            expect(ctx.harness.didAdapterStop()).to.equal(false);
            expect(ctx.logs().filter(l => l.startsWith('error'))).to.deep.equal([]);
        });
    });
}

tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        learnSuite(suite, 'learning: nothing learned', {}, ctx => {
            it('rooms by distance, no file, no additional states', async function () {
                this.timeout(60000);
                ctx.place = 'flur';
                // the strongest receiver is the wrong one: this is what learning is for
                await ctx.until(async () => (await ctx.state('devices.phone_tim.room')) === 'schlafen', 'room by distance');
                expect(await ctx.file()).to.equal(undefined);
                expect((await ctx.ids('')).filter(id => /learn/i.test(id))).to.deep.equal([]);
                expect(ctx.logs().filter(l => /learn/i.test(l))).to.deep.equal([]);
            });

            it('floor plan of home3d: choose, place, follow changes, keep the last one', async function () {
                this.timeout(60000);
                const db = ctx.harness.objects;
                const source = { instance: 'home3d.0', project: 'default', plan: 'main', floor: 'eg' };
                const write = text => db.writeFileAsync('home3d.0', 'default/data.json', text);
                expect(await ctx.send('houseChoices')).to.deep.equal({ choices: [] });
                await db.setObjectAsync('system.adapter.home3d.0', { type: 'instance', common: { name: 'home3d' }, native: {} });
                await db.setObjectAsync('home3d.0', { type: 'meta', common: { name: '', type: 'meta.user' }, native: {} });
                await write(JSON.stringify(plan('Bad')));
                expect((await ctx.send('houseChoices')).choices).to.deep.equal([
                    { ...source, name: 'main: EG', floors: [{ id: 'eg', name: 'EG' }] },
                ]);
                expect((await ctx.send('houseSelect', source)).house.rooms).to.have.length(2);
                // not used before it was placed
                expect(await ctx.send('learnGet')).to.not.have.property('planRooms');
                await ctx.send('housePlace', { x: 1, y: 2, turns: 0 });
                const names = async () => (await ctx.send('learnGet')).planRooms.map(r => r.name);
                expect(await names()).to.deep.equal(['Flur', 'Bad']);
                expect((await ctx.send('learnGet')).planRooms[0].receiver).to.equal('flur');
                await write(JSON.stringify(plan('Dusche')));
                await ctx.until(async () => (await names())[1] === 'Dusche', 'changed plan', 10000);
                // [x,z] of home3d: the same place as in the plan
                const converted = () => ctx.state('devices.phone_tim.positionHome3d');
                expect(await converted()).to.equal(undefined);
                for (const [i, p] of [[1, 2, 1], [9, 2, 1], [1, 9, 1], [9, 9, 1]].entries()) {
                    await ctx.harness.states.setStateAsync(`${NS}.rooms.${NODES[i]}.positionsArray`, {
                        val: JSON.stringify(p),
                        ack: false,
                    });
                }
                await ctx.until(async () => !!(await converted()), 'position for home3d');
                const [x, y] = JSON.parse(await ctx.state('devices.phone_tim.position'));
                const { x: hx, y: hy, z: hz, reference } = JSON.parse(await converted());
                expect(hy).to.be.closeTo(JSON.parse(await ctx.state('devices.phone_tim.position'))[2], 0.3);
                expect(reference).to.equal('home3d.0/default/main');
                const points = plan('Bad').plans.main.building.floors[0].rooms.flatMap(r => r.points);
                expect(hx).to.be.closeTo(x - 1 + Math.min(...points.map(p => p[0])), 0.6);
                expect(hz).to.be.closeTo(2 - y + Math.max(...points.map(p => p[1])), 0.6);
                await write('{"version": 3}');
                await ctx.until(async () => (await ctx.send('houseGet')).problem === 'unreadable', 'warning', 10000);
                expect(await names()).to.deep.equal(['Flur', 'Dusche']);
                // home3d is only read
                expect((await db.readFile('home3d.0', 'default/data.json', null)).file.toString()).to.equal('{"version": 3}');
                await ctx.send('houseRemove');
                await ctx.until(async () => !(await ctx.ids('devices.')).some(id => id.endsWith('positionHome3d')), 'removed');
                expect(await ctx.send('learnGet')).to.not.have.property('planRooms');
            });

            it('record a point without the admin page; every value counts', async function () {
                this.timeout(120000);
                await ctx.send('learnSession', { step: 'record' });
                expect((await ctx.send('learnRoomSave', { id: 'flur', name: 'Flur', target: 2 })).rooms).to.have.length(1);
                expect(await ctx.send('learnStart', { room: 'flur', x: 5, y: 6 })).to.not.have.property('error');
                // nobody asks for the result meanwhile
                await sleep(33000);
                // stored at once, without taking it over
                const { last, points } = await ctx.send('learnGet');
                expect(last).to.include({ room: 'flur', quality: 'good' });
                expect(points.find(p => p.id === last.id)).to.include({ room: 'flur', x: 5, y: 6 });
                // one value per second although the adapter handles messages only every 2 s (30 s recording)
                expect(last.signals.schlafen.n).to.be.within(25, 32);
                expect(last.signals.schlafen.rssi).to.be.closeTo(-66, 1);
                await ctx.until(async () => (await ctx.file())?.points.length === 1, 'stored');
                expect(await ctx.state('devices.phone_tim.room')).to.equal('schlafen');
                // a node without a name of its own
                expect(await ctx.state('devices.phone_tim.kueche.friendlyRoomName')).to.equal('kueche');
            });

            it('icon and colour of a device: at its object, chosen in the admin', async function () {
                this.timeout(30000);
                const object = async () =>
                    (await ctx.harness.objects.getObjectAsync(`${NS}.devices.phone_tim`))?.common ?? {};
                const svg = async () => Buffer.from(((await object()).icon ?? '').split(',')[1] ?? '', 'base64').toString();
                await ctx.until(async () => !!(await object()).icon, 'icon');
                const { looks, proposals, icons } = await ctx.send('lookGet', {
                    devices: [{ device: 'phone:tim' }, { device: 'watch:1', name: 'Uhr' }],
                });
                const [{ color }] = looks;
                expect(looks).to.deep.equal([{ device: 'phone_tim', icon: 'phone', color }]);
                expect(proposals[0]).to.deep.equal({ ...looks[0], asked: 'phone:tim', stored: true });
                expect(proposals[1]).to.include({ device: 'watch_1', asked: 'watch:1', icon: 'watch', stored: false });
                expect(icons).to.have.length(10);
                expect((await object()).color).to.equal(color);
                expect(await svg()).to.include(color);
                expect((await ctx.send('lookSave', { color: '#e53935' })).error).to.equal('lookError_color');
                const saved = await ctx.send('lookSave', { icon: 'dog', color: '#8e24aa' });
                expect(saved).to.not.have.property('error');
                expect(saved.looks).to.deep.equal([{ device: 'phone_tim', icon: 'dog', color: '#8e24aa' }]);
                expect((await object()).color).to.equal('#8e24aa');
                expect(await svg()).to.include('#8e24aa');
                // still the object of the device
                expect((await object()).name).to.include('Tim');
                const { file } = await ctx.harness.objects.readFile(NS, 'learning/devices.json', null);
                expect(JSON.parse(file.toString())).to.deep.equal(saved.looks);
            });

            it('the first walk switches max_distance off: weak readings belong to the recording', async function () {
                this.timeout(30000);
                await ctx.node.publishAsync('espresense/rooms/wohnen/max_distance', '16', { retain: true });
                await ctx.until(async () => (await ctx.state('rooms.wohnen.max_distance')) === 16, 'setting');
                await sleep(2000);
                expect(ctx.ranges).to.deep.equal([]);
                expect(await ctx.send('walkStart', { room: 'flur', delay: 20 })).to.not.have.property('error');
                await ctx.until(() => ctx.ranges.includes('wohnen=0'), 'max_distance/set');
                expect((await ctx.send('walkCancel')).walking).to.equal(undefined);
                expect((await ctx.send('learnGet')).enabled).to.equal(false);
            });
        });

        learnSuite(
            suite,
            'learning: points of an earlier run',
            { data: stored(true), offset: 12, native: { entryRoom: 'Gäste Bad' } },
            ctx => {
                it('room without receiver: room, occupancy, position and presence', async function () {
                    this.timeout(90000);
                    ctx.place = 'bad';
                    await ctx.until(async () => (await ctx.learned()) === 'Gaeste_Bad', 'bath');
                    expect(JSON.parse(await ctx.state('rooms.Gaeste_Bad.devices'))).to.deep.equal(['phone_tim']);
                    expect(await ctx.state('rooms.Gaeste_Bad.occupancy')).to.equal(1);
                    expect(await ctx.state('devices.phone_tim.roomName')).to.equal('Gäste Bad');
                    // as in 1.0: the nearest node and its distance
                    expect(NODES).to.include(await ctx.state('devices.phone_tim.room'));
                    expect(await ctx.state('devices.phone_tim.roomDistance')).to.be.a('number');
                    expect((await ctx.ids('devices.')).filter(id => /set(Home|Away)$/.test(id))).to.deep.equal([]);
                    // the entry room was given by its name
                    expect(await ctx.state('devices.phone_tim.home')).to.equal(true);
                    expect(await ctx.state('devices.phone_tim.presenceEvent')).to.equal('arrived');
                    await ctx.until(async () => !!(await ctx.state('devices.phone_tim.position')), 'position');
                    const [x, y] = JSON.parse(await ctx.state('devices.phone_tim.position'));
                    expect(Math.hypot(x - 8, y - 5)).to.be.lessThan(1);
                    // written right after the position
                    await ctx.until(
                        async () => typeof (await ctx.state('devices.phone_tim.positionQuality')) === 'number',
                        'quality',
                    );
                    expect(await ctx.state('devices.phone_tim.positionQuality')).to.be.within(0.3, 4);
                });

                it('the room is no node', async () => {
                    const ids = await ctx.ids('rooms.Gaeste_Bad.');
                    expect(ids.sort()).to.deep.equal(
                        ['devices', 'occupancy', 'roomEnum'].map(i => `rooms.Gaeste_Bad.${i}`),
                    );
                    const obj = await ctx.harness.objects.getObjectAsync(`${NS}.rooms.Gaeste_Bad`);
                    expect(obj.common.name).to.equal('Gäste Bad');
                    expect(obj.native.learnedRoom).to.equal(true);
                    expect((await ctx.send('learnGet')).receivers.map(r => r.id).sort()).to.deep.equal([...NODES].sort());
                });

                it('max_distance of a node is switched off once, a later limit stays', async function () {
                    this.timeout(30000);
                    await ctx.node.publishAsync('espresense/rooms/flur/max_distance', '16', { retain: true });
                    await ctx.until(() => ctx.ranges.includes('flur=0'), 'max_distance/set');
                    expect(ctx.logs().some(l => l.includes('Node flur: max_distance set from 16 to 0'))).to.equal(true);
                    await ctx.until(async () => (await ctx.state('nodeRangeDone')) === '["flur"]', 'remembered');
                    await ctx.node.publishAsync('espresense/rooms/flur/max_distance', '8', { retain: true });
                    await ctx.until(async () => (await ctx.state('rooms.flur.max_distance')) === 8, 'setting');
                    await sleep(3000);
                    expect(ctx.ranges.filter(r => r === 'flur=0')).to.have.length(1);
                });

                it('room with receiver, the log explains the decision', async function () {
                    this.timeout(60000);
                    ctx.place = 'flur';
                    await ctx.until(async () => (await ctx.learned()) === 'flur', 'hallway');
                    expect(await ctx.state('rooms.Gaeste_Bad.occupancy')).to.equal(0);
                    expect(await ctx.state('rooms.flur.occupancy')).to.equal(1);
                    expect(await ctx.state('devices.phone_tim.roomDistance')).to.be.a('number');
                    await ctx.until(
                        () => ctx.logs().some(l => /Learned points phone_tim: room flur.*points: 2 \[5,6\]/.test(l)),
                        'explanation',
                    );
                });

                it('final test without the admin page: learned room against the nearest receiver', async function () {
                    this.timeout(200000);
                    const before = await ctx.ids('');
                    expect((await ctx.send('testStart', { room: 'wohnen' })).error).to.equal('learnError_noRoom');
                    const { testing, setup, connected } = await ctx.send('testStart', { room: 'flur' });
                    expect(testing).to.include({ room: 'flur', device: 'phone_tim', phase: 'lead', total: 80 });
                    expect(testing.remainingAll).to.be.within(169, 170);
                    expect(setup).to.deep.equal({ receivers: 4, online: 4, needed: 3, enough: true });
                    expect(connected).to.equal(true);
                    expect((await ctx.send('walkStart', { room: 'flur' })).error).to.equal('learnError_testRunning');
                    await sleep(83000);
                    expect((await ctx.send('learnGet')).testing).to.include({ phase: 'still', total: 45 });
                    await sleep(45000);
                    expect((await ctx.send('learnGet')).testing).to.include({ phase: 'carried', total: 45 });
                    await sleep(45000);
                    const { tests: results, devices, enabled } = await ctx.send('learnGet');
                    expect(results).to.have.length(1);
                    // the nearest one is the bedroom
                    expect(results[0]).to.include({ room: 'flur', device: 'phone_tim', nearest: 0, verdict: 'pass' });
                    expect(results[0].learned).to.be.within(0.8, 1);
                    for (const part of ['still', 'carried']) {
                        expect(results[0][part].learned, part).to.be.within(0.8, 1);
                        expect(results[0][part].nearest, part).to.equal(0);
                    }
                    // one tested room changes nothing for an existing installation
                    expect(enabled).to.equal(true);
                    expect(devices.find(d => d.device === 'phone_tim')).to.include({ on: true, by: 'all', ready: false });
                    const { tests: stored, devices: switched } = await ctx.file();
                    expect(stored).to.have.length(1);
                    expect(switched).to.equal(undefined);
                    // its raw values, to evaluate it again
                    expect(results[0].outdated).to.equal(false);
                    const { file } = await ctx.harness.objects.readFile(NS, `learning/tests/${stored[0].record}.json`, null);
                    const { ticks, reports, receivers, stillUntil } = JSON.parse(file.toString());
                    expect(stillUntil).to.equal(125000);
                    expect(receivers).to.have.members(NODES);
                    expect(ticks.length).to.be.within(84, 86);
                    expect(reports.length / 5).to.be.within(425, 710);
                    expect(await ctx.ids('')).to.deep.equal(before);
                });

                it('walk outside: no object, no influence on the settings of the nodes', async function () {
                    this.timeout(60000);
                    ctx.ranges.length = 0;
                    const { walking } = await ctx.send('walkStart', { room: 'not_home', duration: 20 });
                    expect(walking).to.include({ room: 'not_home', phase: 'walk', max: 20 });
                    await ctx.until(async () => !(await ctx.send('learnGet')).walking, 'ends by itself');
                    const { notHome, walks, rooms } = await ctx.send('learnGet');
                    expect(notHome).to.have.length(1);
                    expect(walks).to.deep.equal([]);
                    expect(rooms.map(r => r.id)).to.not.include('not_home');
                    expect(await ctx.harness.objects.getObjectAsync(`${NS}.rooms.not_home`)).to.not.be.ok;
                    expect((await ctx.send('learnRoomDelete', { id: 'not_home' })).notHome).to.deep.equal([]);
                    expect(ctx.ranges).to.deep.equal([]);
                    expect(await ctx.learned()).to.equal('flur');
                });

                it('failure of a receiver does not change the room', async function () {
                    this.timeout(90000);
                    ctx.offline.add('kueche');
                    await ctx.node.publishAsync('espresense/rooms/kueche/status', 'offline', { retain: true });
                    for (let i = 0; i < 40; i++) {
                        await sleep(1000);
                        expect(await ctx.learned()).to.equal('flur');
                    }
                });

                it('switched off: room by distance, the points stay; room deleted: its objects too', async function () {
                    this.timeout(60000);
                    await ctx.send('learnEnable', { enabled: false });
                    await ctx.until(async () => (await ctx.state('devices.phone_tim.room')) === 'schlafen', 'distance');
                    expect((await ctx.send('learnGet')).points).to.have.length(3);
                    // max_distance is left alone while switched off and set when switched on again
                    await ctx.node.publishAsync('espresense/rooms/wohnen/max_distance', '16', { retain: true });
                    await ctx.until(async () => (await ctx.state('rooms.wohnen.max_distance')) === 16, 'setting');
                    await sleep(3000);
                    expect(ctx.ranges).to.not.include('wohnen=0');
                    await ctx.send('learnEnable', { enabled: true });
                    await ctx.until(() => ctx.ranges.includes('wohnen=0'), 'max_distance/set');
                    await ctx.send('learnEnable', { enabled: false });
                    await ctx.send('learnRoomDelete', { id: 'Gaeste_Bad' });
                    await ctx.until(async () => (await ctx.ids('rooms.Gaeste_Bad.')).length === 0, 'objects deleted');
                    await ctx.until(async () => (await ctx.file()).points.length === 2, 'stored');
                });

                it('device gone: not_home, leaves', async function () {
                    this.timeout(90000);
                    ctx.place = undefined;
                    await ctx.until(
                        async () => (await ctx.state('devices.phone_tim.room')) === 'not_home',
                        'not_home',
                        60000,
                    );
                });

                it('calibration: countdown and reason of the failure', async function () {
                    this.timeout(60000);
                    const started = await ctx.send('calibrateStart', { room: 'flur' });
                    expect(started.calibrations[0]).to.include({ status: 'running', readings: 0, total: 45 });
                    expect((await ctx.send('calibrateStart', { room: 'flur' })).error).to.equal('running');
                    await sleep(46000);
                    const { calibrations } = await ctx.send('calibrateGet');
                    expect(calibrations[0]).to.include({ status: 'failed', error: 'few' });
                });
            },
        );

        const floorsData = stored(true);
        // learned upstairs before one of the receivers was taken downstairs: the points do not know it
        floorsData.points = [
            ['1', 'kueche', 6, 4, [-55, -70, -86]],
            ['2', 'kueche', 7, 6, [-58, -74, -88]],
            ['3', 'flur', 2, 4, [-80, -56, -66]],
        ].map(([id, room, x, y, rssi]) => ({
            ...floorsData.points[0],
            id,
            room,
            x,
            y,
            signals: Object.fromEntries(rssi.map((v, i) => [NODES[i], { heard: true, rssi: v, sd: 2, n: 60 }])),
        }));
        floorsData.rooms = [
            { id: 'kueche', name: 'kueche', receiver: true, size: 'medium', target: 1, planRoom: 'b' },
            { id: 'flur', name: 'flur', receiver: true, size: 'medium', target: 1, planRoom: 'f' },
        ];
        learnSuite(
            suite,
            'several floors',
            {
                data: floorsData,
                prepare: async ctx => {
                    const db = ctx.harness.objects;
                    const two = plan('Bad');
                    const { floors } = two.plans.main.building;
                    floors[0] = { ...floors[0], elevation: 2.8, height: 2.5, id: 'og', name: 'OG' };
                    const rooms = floors[0].rooms.map(r => ({ ...r, id: `eg_${r.id}`, name: `EG ${r.name}` }));
                    floors.unshift({ ...floors[0], id: 'eg', name: 'EG', elevation: 0, rooms });
                    await db.setObjectAsync('system.adapter.home3d.0', { type: 'instance', common: { name: 'home3d' }, native: {} });
                    await db.setObjectAsync('home3d.0', { type: 'meta', common: { name: '', type: 'meta.user' }, native: {} });
                    await db.writeFileAsync('home3d.0', 'default/data.json', JSON.stringify(two));
                    await db.setObjectAsync(NS, { type: 'meta', common: { name: '', type: 'meta.user' }, native: {} });
                    await db.writeFileAsync(NS, 'learning/walks/w1.json', JSON.stringify(WALK));
                },
            },
            ctx => {
                const room = () => ctx.state('devices.phone_tim.room');
                const home3d = async () => JSON.parse((await ctx.state('devices.phone_tim.positionHome3d')) ?? '{}');

                it('a receiver downstairs is enough to tell the floors apart', async function () {
                    this.timeout(120000);
                    const source = { instance: 'home3d.0', project: 'default', plan: 'main', floor: 'og' };
                    await ctx.until(async () => !(await ctx.send('houseGet')).error, 'ready');
                    // positions of unknown receivers are ignored
                    await ctx.until(async () => (await ctx.ids('rooms.wohnen.')).some(id => id.endsWith('roomEnum')), 'nodes');
                    await sleep(2000);
                    expect((await ctx.send('houseSelect', source)).house.floors.map(f => f.id)).to.deep.equal(['eg', 'og']);
                    await ctx.send('housePlace', { x: 0, y: 0, turns: 0 });
                    for (const [i, p] of [[5, 3, 1.1], [1, 5, 1.1], [1, 1, 1.1], [4.5, 4, 1]].entries()) {
                        await ctx.harness.states.setStateAsync(`${NS}.rooms.${NODES[i]}.positionsArray`, {
                            val: JSON.stringify(p),
                            ack: false,
                        });
                    }
                    const { receivers } = await ctx.send('houseReceiver', { receiver: 'wohnen', floor: 'eg' });
                    expect(receivers).to.deep.equal({ wohnen: 'eg' });
                    PLACES.up = [-56, -71, -87, -84];
                    PLACES.down = [-80, -84, -93, -50];
                    ctx.place = 'up';
                    await ctx.until(async () => (await room()) === 'kueche', 'upstairs');
                    await ctx.until(async () => (await home3d()).y > 3.6, 'height upstairs');
                    ctx.place = 'down';
                    await ctx.until(async () => (await room()) === 'wohnen', 'downstairs');
                    await ctx.until(async () => (await home3d()).y < 2.5, 'height downstairs');
                    const [x, y, z] = JSON.parse(await ctx.state('devices.phone_tim.position'));
                    expect(x).to.be.within(4, 8);
                    expect(y).to.be.within(0, 8);
                    expect(z).to.be.within(0, 2.5);
                    expect((await ctx.send('learnGet')).points.map(p => p.floor)).to.deep.equal(['og', 'og', 'og']);
                    // the widget for vis: both floors, the device on its floor; the plan is only sent once
                    const map = await ctx.send('widgetMap', { rev: '' });
                    expect(map.plan.floors.map(f => f.id)).to.deep.equal(['eg', 'og']);
                    expect(map.plan.rooms.map(r => r.floor)).to.include.members(['eg', 'og']);
                    expect(map.looks.map(l => l.id)).to.deep.equal(['phone_tim']);
                    expect(map.looks[0].icon).to.include('<svg');
                    const [shown] = map.devices;
                    expect(shown).to.include({ id: 'phone_tim', floor: 'eg' });
                    expect(shown.x).to.be.within(4, 8);
                    expect(shown.y).to.be.within(0, 8);
                    const again = await ctx.send('widgetMap', { rev: map.rev });
                    expect(again.rev).to.equal(map.rev);
                    expect(again).to.not.have.property('plan');
                    expect(again).to.not.have.property('looks');
                    expect(again.devices).to.have.length(1);
                });

                it('away: the position stays on its floor, also if the plan changes', async function () {
                    this.timeout(90000);
                    const before = await home3d();
                    ctx.place = undefined;
                    await ctx.until(async () => (await room()) === 'not_home', 'not_home', 60000);
                    await ctx.send('housePlace', { x: 0, y: 0, turns: 0 });
                    await sleep(1500);
                    expect(await home3d()).to.deep.equal(before);
                });

                it('a stored walk: only its file has the reports, a corrected plan moves its places there', async function () {
                    this.timeout(60000);
                    const db = ctx.harness.objects;
                    const walks = async () => (await ctx.send('learnGet')).walks;
                    expect(await walks()).to.deep.equal([
                        {
                            id: 'w1',
                            room: 'flur',
                            device: 'phone_tim',
                            start: 1000,
                            seconds: 60,
                            reports: { flur: 60, kueche: 60 },
                            marks: 0,
                            anchored: true,
                            rounds: 0,
                        },
                    ]);
                    const stored = async () => JSON.parse((await db.readFile(NS, 'learning/walks/w1.json', null)).file.toString());
                    expect(await stored()).to.deep.equal(WALK);
                    // the wall next to it is 1 m further
                    const { file } = await db.readFile('home3d.0', 'default/data.json', null);
                    const corrected = JSON.parse(file.toString());
                    for (const { points } of corrected.plans.main.building.floors.flatMap(f => f.rooms)) {
                        points.forEach(p => (p[0] = p[0] === 4 ? 5 : p[0]));
                    }
                    await db.writeFileAsync('home3d.0', 'default/data.json', JSON.stringify(corrected));
                    await ctx.until(async () => (await stored()).anchor.x > 3.6, 'the walk follows', 20000);
                    const { anchor, ...rest } = await stored();
                    const { anchor: _, ...before } = WALK;
                    expect(rest).to.deep.equal(before);
                    expect(anchor.x).to.be.within(3.6, 4.6);
                    expect(await walks()).to.have.length(1);
                });
            },
        );

        const ATTIC = [-85, -88, -91, -50];
        const atticData = stored(true);
        atticData.useWalks = true;
        atticData.rooms.push({ id: 'wohnen', name: 'Dach', receiver: true, size: 'medium', target: 1 });
        learnSuite(
            suite,
            'a room that is not on the map',
            {
                data: atticData,
                prepare: async ctx => {
                    const db = ctx.harness.objects;
                    await db.setObjectAsync('system.adapter.home3d.0', { type: 'instance', common: { name: 'home3d' }, native: {} });
                    await db.setObjectAsync('home3d.0', { type: 'meta', common: { name: '', type: 'meta.user' }, native: {} });
                    await db.writeFileAsync('home3d.0', 'default/data.json', JSON.stringify(plan('Bad')));
                    await db.setObjectAsync(NS, { type: 'meta', common: { name: '', type: 'meta.user' }, native: {} });
                    // walked around freely: nothing tells a place
                    const { anchor: _, ...walk } = WALK;
                    const samples = Object.fromEntries(
                        NODES.map((r, k) => [r, Array.from({ length: 60 }, (_v, i) => [i * 1000 + k, ATTIC[k] - (i % 3) / 2, 2])]),
                    );
                    const attic = { ...walk, room: 'wohnen', working: NODES, samples, decisions: [[0, 'wohnen', 0]] };
                    await db.writeFileAsync(NS, 'learning/walks/w1.json', JSON.stringify(attic));
                },
            },
            ctx => {
                it('no position there, although three other receivers hear the device', async function () {
                    this.timeout(150000);
                    const position = async () => JSON.parse((await ctx.state('devices.phone_tim.position')) ?? '[]');
                    await ctx.until(async () => !(await ctx.send('houseGet')).error, 'ready');
                    // positions of unknown receivers are ignored, objects may be left from the test before
                    await ctx.until(async () => (await ctx.send('learnGet')).setup?.online === NODES.length, 'nodes');
                    await sleep(2000);
                    const source = { instance: 'home3d.0', project: 'default', plan: 'main', floor: 'eg' };
                    expect(await ctx.send('houseSelect', source)).to.not.have.property('error');
                    await ctx.send('housePlace', { x: 0, y: 0, turns: 0 });
                    for (const [i, p] of [[5, 3, 1.1], [1, 5, 1.1], [1, 1, 1.1]].entries()) {
                        await ctx.harness.states.setStateAsync(`${NS}.rooms.${NODES[i]}.positionsArray`, {
                            val: JSON.stringify(p),
                            ack: false,
                        });
                    }
                    PLACES.attic = ATTIC;
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await ctx.learned()) === 'kueche', 'kitchen');
                    const quality = () => ctx.state('devices.phone_tim.positionQuality');
                    await ctx.until(async () => (await quality()) >= 0, 'position in the kitchen');
                    ctx.place = 'attic';
                    await ctx.until(async () => (await ctx.learned()) === 'wohnen', 'attic');
                    // like that of a device that is gone: -100, the last position stays
                    await ctx.until(async () => (await quality()) === -100, 'no position');
                    const last = await position();
                    await sleep(10000);
                    expect(await quality()).to.equal(-100);
                    expect(await position()).to.deep.equal(last);
                    expect(await ctx.learned()).to.equal('wohnen');
                    // as soon as its receiver has a place on the map there is one again
                    await ctx.harness.states.setStateAsync(`${NS}.rooms.wohnen.positionsArray`, {
                        val: JSON.stringify([4.5, 4, 1]),
                        ack: false,
                    });
                    await ctx.until(async () => (await quality()) >= 0, 'position with a place');
                    expect(await position()).to.not.deep.equal(last);
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await ctx.learned()) === 'kueche', 'back in the kitchen');
                });

                it('"not on this map" is stored', async function () {
                    this.timeout(30000);
                    const { receivers } = await ctx.send('receiverOffMap', { id: 'wohnen', off: true });
                    expect(receivers.find(r => r.id === 'wohnen').offMap).to.equal(true);
                    await ctx.until(async () => (await ctx.file()).offMap?.[0] === 'wohnen', 'file');
                    expect((await ctx.send('receiverOffMap', { id: 'x', off: true })).error).to.equal('learnError_invalid');
                });
            },
        );

        learnSuite(suite, 'removing a receiver', {}, ctx => {
            it('refused while online; offline: stored messages and states are gone', async function () {
                this.timeout(90000);
                const stored = 'espresense/rooms/Old Node';
                const nodeTopics = [`${stored}/status`, `${stored}/telemetry`, `${stored}/max_distance`];
                await ctx.node.publishAsync(`${stored}/status`, 'online', { retain: true });
                await ctx.node.publishAsync(`${stored}/telemetry`, '{"ip":"127.0.0.1","ver":"v5.0.0"}', { retain: true });
                await ctx.node.publishAsync(`${stored}/max_distance`, '16', { retain: true });
                await ctx.node.publishAsync(
                    'espresense/settings/old-beacon/config',
                    '{"id":"node:Old Node","name":"Old Node"}',
                    { retain: true },
                );
                // the report is not retained: the adapter has to listen already
                await ctx.until(async () => (await ctx.state('rooms.Old_Node.status')) === 'online', 'online');
                await ctx.node.publishAsync('espresense/devices/phone:tim/Old Node', '{"id":"phone:tim","rssi":-60,"distance":1}');
                await ctx.until(async () => (await ctx.ids('devices.phone_tim.Old_Node.')).length > 0, 'reported');
                await ctx.until(async () => (await ctx.ids('settings.old-beacon.')).length > 0, 'settings');
                await ctx.until(async () => (await ctx.state('rooms.Old_Node.telemetry.ip')) === '127.0.0.1', 'telemetry');
                expect(await ctx.send('receiverRemove', { id: 'Old_Node' })).to.deep.equal({
                    error: 'receiverError_online',
                });
                expect(await ctx.send('receiverRemove', { id: 'nothing' })).to.deep.equal({
                    error: 'receiverError_unknown',
                });
                await ctx.until(async () => (await ctx.state('rooms.Old_Node.unreach')) === false, 'reachable');
                const object = await ctx.harness.objects.getObjectAsync(`${NS}.rooms.Old_Node`);
                expect(object.common.statusStates).to.deep.equal({ offlineId: 'unreach' });
                await ctx.node.publishAsync(`${stored}/status`, 'offline', { retain: true });
                await ctx.until(async () => (await ctx.state('rooms.Old_Node.status')) === 'offline', 'offline');
                await ctx.until(async () => (await ctx.state('rooms.Old_Node.unreach')) === true, 'not reachable');

                const cleared = [];
                const listener = (topic, payload) => !payload.length && cleared.push(topic);
                ctx.node.on('message', listener);
                await ctx.node.subscribeAsync([`${stored}/#`, 'espresense/settings/old-beacon/config']);
                expect(await ctx.send('receiverRemove', { id: 'Old_Node' })).to.deep.equal({});
                await ctx.until(
                    () =>
                        [...nodeTopics, 'espresense/settings/old-beacon/config'].every(t => cleared.includes(t)),
                    'empty messages',
                );
                // longer than the collecting interval: nothing comes back
                await sleep(5000);
                ctx.node.off('message', listener);
                expect(await ctx.ids('rooms.Old_Node.')).to.deep.equal([]);
                expect(await ctx.ids('devices.phone_tim.Old_Node.')).to.deep.equal([]);
                expect(await ctx.ids('settings.old-beacon.')).to.deep.equal([]);
                expect(await ctx.harness.objects.getObjectAsync(`${NS}.rooms.Old_Node`)).to.not.be.ok;
                expect(ctx.logs().some(l => l.includes('Receiver Old Node removed,'))).to.equal(true);
                // the broker stores nothing any more
                const left = [];
                const late = await mqtt.connectAsync(`mqtt://127.0.0.1:${ctx.server.address().port}`);
                late.on('message', topic => left.push(topic));
                await late.subscribeAsync([`${stored}/#`, 'espresense/settings/old-beacon/config']);
                await sleep(1000);
                await late.endAsync(true);
                expect(left).to.deep.equal([]);
            });
        });

        learnSuite(
            suite,
            'rooms of ioBroker',
            {
                native: { entryRoom: 'enum.rooms.hall', MQTTHandleInterval: 0, nodeTuning: '' },
                prepare: async ctx => {
                    for (const [id, name] of Object.entries(ENUMS)) {
                        // the receiver is already a member of this room
                        await setEnum(ctx, id, name, id === 'enum.rooms.hall' ? [`${NS}.rooms.flur`] : []);
                    }
                },
            },
            ctx => {
                const choose = (receiver, val) =>
                    ctx.harness.states.setStateAsync(`${NS}.rooms.${receiver}.roomEnum`, { val, ack: false });
                const value = receiver => ctx.state(`rooms.${receiver}.roomEnum`);
                const full = async id => ctx.harness.states.getStateAsync(`${NS}.${id}`);

                it('filled from the members, selection lists all rooms, no global state', async function () {
                    this.timeout(60000);
                    await ctx.until(async () => (await value('flur')) === 'enum.rooms.hall', 'member');
                    await ctx.until(async () => (await value('wohnen')) === '', 'nothing known');
                    const obj = await ctx.harness.objects.getObjectAsync(`${NS}.rooms.wohnen.roomEnum`);
                    expect(obj.common.write).to.equal(true);
                    expect(Object.keys(obj.common.states)).to.include.members([LIVING, 'enum.rooms.bath']);
                    expect(obj.common.states[LIVING]).to.match(/^Living room \(Haus › Second floor\)$/);
                    expect(await ctx.ids('global.roomEnum')).to.deep.equal([]);
                });

                it('choice works at once, an unknown room is refused', async function () {
                    this.timeout(60000);
                    await choose('wohnen', LIVING);
                    await choose('kueche', LIVING);
                    await ctx.until(async () => (await full('rooms.kueche.roomEnum')).ack, 'confirmed');
                    expect(await value('kueche')).to.equal(LIVING);
                    await choose('kueche', 'enum.rooms.nowhere');
                    await ctx.until(
                        async () => (await full('rooms.kueche.roomEnum')).ack && (await value('kueche')) === LIVING,
                        'old value written back',
                    );
                    const info = await ctx.send('roomEnums');
                    expect(info.receivers.kueche).to.deep.equal({ value: LIVING, chosen: true, valid: true });
                    expect(info.receivers.flur.chosen).to.equal(false);
                });

                it('room as id and name, two receivers are one room, presence with an ioBroker room', async function () {
                    this.timeout(90000);
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await ctx.state('devices.phone_tim.room')) !== undefined, 'seen');
                    await sleep(3000);
                    // away until seen in the hall
                    expect(await ctx.state('devices.phone_tim.roomId')).to.equal('not_home');
                    expect(await ctx.state('devices.phone_tim.roomName')).to.be.oneOf(['', undefined]);
                    PLACES.hall = [-85, -50, -80, -85];
                    ctx.place = 'hall';
                    await ctx.until(async () => (await ctx.state('devices.phone_tim.room')) === 'flur', 'hall');
                    expect(await ctx.state('devices.phone_tim.home')).to.equal(true);
                    expect(await ctx.state('devices.phone_tim.roomId')).to.equal('enum.rooms.hall');
                    expect(await ctx.state('devices.phone_tim.roomName')).to.equal('Hallway');
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await ctx.state('devices.phone_tim.room')) === 'kueche', 'living room');
                    expect(await ctx.state('devices.phone_tim.roomId')).to.equal(LIVING);
                    expect(await ctx.state('devices.phone_tim.roomName')).to.equal('Living room');
                    const area = 'areas.Haus-second_floor-living_room';
                    // the lists of the rooms are written right after the room of the device
                    await ctx.until(
                        async () =>
                            (await ctx.state(`${area}.devices`)) === '["phone_tim"]' &&
                            (await ctx.state(`${area}.occupancy`)) === 1 &&
                            (await ctx.state('areas.hall.occupancy')) === 0,
                        'lists of the rooms',
                    );
                    // the other receiver of the same room
                    const { lc } = await full('devices.phone_tim.roomId');
                    PLACES.other = [-75, -85, -88, -50];
                    ctx.place = 'other';
                    await ctx.until(async () => (await ctx.state('devices.phone_tim.room')) === 'wohnen', 'receiver');
                    expect((await full('devices.phone_tim.roomId')).lc).to.equal(lc);
                    expect((await full(`${area}.occupancy`)).val).to.equal(1);
                });

                it('rooms renamed, deleted and added while running', async function () {
                    this.timeout(60000);
                    await setEnum(ctx, LIVING, 'Salon');
                    await ctx.until(async () => (await ctx.state('devices.phone_tim.roomName')) === 'Salon', 'new name');
                    await ctx.harness.objects.delObjectAsync(LIVING);
                    await ctx.until(async () => (await ctx.state('devices.phone_tim.roomId')) === '', 'room deleted');
                    // without ioBroker room the name of the receiver
                    expect(await ctx.state('devices.phone_tim.roomName')).to.equal('wohnen');
                    expect(await value('wohnen')).to.equal(LIVING);
                    expect((await ctx.send('roomEnums')).receivers.wohnen.valid).to.equal(false);
                    expect(await ctx.ids('areas.Haus')).to.deep.equal([]);
                    expect(ctx.logs().filter(l => l.startsWith('warn') && l.includes('of wohnen no longer'))).to.have.length(1);
                    await setEnum(ctx, 'enum.rooms.new', 'Neu');
                    await ctx.until(
                        async () =>
                            (await ctx.harness.objects.getObjectAsync(`${NS}.rooms.wohnen.roomEnum`)).common.states[
                                'enum.rooms.new'
                            ] === 'Neu',
                        'new room',
                    );
                    await ctx.harness.objects.delObjectAsync('enum.rooms.new');
                });

                it('the rooms themselves were never changed', async () => {
                    const obj = await ctx.harness.objects.getObjectAsync('enum.rooms.hall');
                    expect(obj.common.members).to.deep.equal([`${NS}.rooms.flur`]);
                });
            },
        );

        const DOOR = '0_userdata.0.espresense_door';
        const OWN = '0_userdata.0.espresense_phone_home';
        const set = (ctx, id, val) => ctx.harness.states.setStateAsync(id, { val, ack: true });
        /** no history of an earlier run */
        const strangers = async ctx => {
            for (const file of ['presence/home.json', 'presence/home.bak.json']) {
                await ctx.harness.objects.unlinkAsync(NS, file).catch(() => {});
            }
            for (const id of ['home', 'presenceEvent', 'room', 'roomId', 'roomName']) {
                await Promise.resolve(ctx.harness.states.delState(`${NS}.devices.phone_tim.${id}`)).catch(() => {});
                await ctx.harness.objects.delObjectAsync(`${NS}.devices.phone_tim.${id}`).catch(() => {});
            }
            for (const id of [DOOR, OWN]) {
                const common = { name: id, type: 'boolean', role: 'state', read: true, write: true };
                await ctx.harness.objects.setObjectAsync(id, { type: 'state', common, native: {} });
            }
            await set(ctx, DOOR, false);
            await set(ctx, OWN, true);
        };
        const device = (ctx, id) => ctx.state(`devices.phone_tim.${id}`);
        const presence = ctx => ctx.logs().filter(l => l.startsWith('info: ') && l.includes('Presence phone_tim'));

        const LAT = '0_userdata.0.espresense_phone_latitude';
        const LON = '0_userdata.0.espresense_phone_longitude';
        const go = async (ctx, lat, lon) => {
            await set(ctx, LAT, lat);
            await set(ctx, LON, lon);
        };

        learnSuite(
            suite,
            'presence: the coordinates of the phone',
            {
                data: stored(true),
                native: {
                    entrances: [{ name: 'Haustür', rooms: ['flur'], sensors: [DOOR] }],
                    homeStates: [
                        {
                            device: 'phone:tim',
                            state: LAT,
                            away: 'take',
                            present: 'take',
                            gps: { longitude: LON, radius: 300 },
                        },
                    ],
                },
                prepare: async ctx => {
                    await strangers(ctx);
                    for (const id of [LAT, LON]) {
                        const common = { name: id, type: 'number', role: 'value.gps', read: true, write: true };
                        await ctx.harness.objects.setObjectAsync(id, { type: 'state', common, native: {} });
                    }
                    await go(ctx, 50.001, 7);
                    const system = await ctx.harness.objects.getObjectAsync('system.config');
                    Object.assign(system.common, { latitude: 50, longitude: 7 });
                    await ctx.harness.objects.setObjectAsync('system.config', system);
                },
            },
            ctx => {
                it('outside of the radius = away, inside = at home', async function () {
                    this.timeout(90000);
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await device(ctx, 'room')) === 'kueche', 'kitchen');
                    expect(await device(ctx, 'home')).to.equal(true);
                    await go(ctx, 50.1, 7.1);
                    await ctx.until(async () => (await device(ctx, 'home')) === false, 'away', 8000);
                    expect((await ctx.send('presenceGet')).devices[0].state).to.deep.equal({ id: LAT, value: false });
                    await go(ctx, 50.002, 7);
                    await ctx.until(async () => (await device(ctx, 'home')) === true, 'home', 8000);
                    expect(presence(ctx)).to.have.length(2);
                });
            },
        );

        learnSuite(
            suite,
            'presence: leaving and coming home through a door with a sensor',
            {
                data: stored(true),
                native: {
                    // ignored as soon as there are entrances
                    entryRoom: 'kueche',
                    entrances: [{ name: 'Haustür', rooms: ['flur'], sensors: [DOOR] }],
                    homeStates: [{ device: 'phone:tim', state: OWN, away: 'take', present: 'off' }],
                    insideSeconds: 10,
                },
                prepare: strangers,
            },
            ctx => {
                it('silent inside: stays at home in its room', async function () {
                    this.timeout(120000);
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await device(ctx, 'room')) === 'kueche', 'kitchen');
                    expect(await device(ctx, 'home')).to.equal(true);
                    ctx.place = undefined;
                    await sleep(45000);
                    expect(await device(ctx, 'home')).to.equal(true);
                    expect(await device(ctx, 'room')).to.equal('kueche');
                    expect(await device(ctx, 'roomName')).to.equal('kueche');
                    expect(await ctx.state('rooms.kueche.occupancy')).to.equal(1);
                    expect(presence(ctx)).to.deep.equal([]);
                    const { active, entrances, devices } = await ctx.send('presenceGet');
                    expect(active).to.equal(true);
                    expect(entrances).to.deep.equal([{ name: 'Haustür', sensor: true, open: false, missing: [] }]);
                    expect(devices[0]).to.include({ device: 'phone_tim', name: 'Tim', home: true, marker: 'none' });
                    expect(devices[0]).to.include({ place: 'room', room: 'kueche', roomName: 'kueche' });
                    expect(devices[0].heard).to.be.within(40, 60);
                });

                it('also after a restart of the adapter', async function () {
                    this.timeout(120000);
                    await ctx.harness.stopAdapter();
                    // the harness is made for one start only
                    ctx.harness._adapterExit = undefined;
                    // done by the controller otherwise
                    await set(ctx, `system.adapter.${NS}.alive`, false);
                    await ctx.harness.startAdapterAndWait();
                    await sleep(45000);
                    expect(await device(ctx, 'home')).to.equal(true);
                    expect(await device(ctx, 'room')).to.equal('kueche');
                    expect(await ctx.state('rooms.kueche.occupancy')).to.equal(1);
                    expect((await ctx.send('presenceGet')).devices[0]).to.not.have.property('heard');
                });

                it('leaves', async function () {
                    this.timeout(120000);
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await ctx.send('presenceGet')).devices[0].room === 'kueche', 'received');
                    ctx.place = 'flur';
                    await sleep(1500);
                    await set(ctx, DOOR, true);
                    await sleep(2500);
                    ctx.place = undefined;
                    await set(ctx, DOOR, false);
                    expect((await ctx.send('presenceGet')).devices[0].marker).to.equal('running');
                    await sleep(10000);
                    expect(await device(ctx, 'home')).to.equal(true);
                    await ctx.until(async () => (await device(ctx, 'home')) === false, 'away', 40000);
                    await ctx.until(async () => (await device(ctx, 'roomId')) === 'not_home', 'room');
                    await ctx.until(async () => (await device(ctx, 'room')) === 'not_home', 'node');
                    expect(await device(ctx, 'presenceEvent')).to.equal('left');
                    for (const id of ['kueche', 'flur']) {
                        await ctx.until(async () => (await ctx.state(`rooms.${id}.occupancy`)) === 0, `${id} empty`);
                    }
                    expect(presence(ctx)).to.have.length(1);
                });

                it('comes home: not before the door was opened', async function () {
                    this.timeout(120000);
                    ctx.place = 'kueche';
                    await sleep(12000);
                    expect(await device(ctx, 'home')).to.equal(false);
                    expect(await device(ctx, 'room')).to.equal('not_home');
                    ctx.place = 'flur';
                    await set(ctx, DOOR, true);
                    await ctx.until(async () => (await device(ctx, 'home')) === true, 'home', 8000);
                    expect(await device(ctx, 'presenceEvent')).to.equal('arrived');
                    await ctx.until(async () => (await ctx.learned()) === 'flur', 'hall', 8000);
                    await set(ctx, DOOR, false);
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await device(ctx, 'room')) === 'kueche', 'kitchen');
                    await ctx.until(async () => (await ctx.send('presenceGet')).devices[0].marker === 'none', 'inside', 45000);
                });

                it('the state of the user says away', async function () {
                    this.timeout(60000);
                    await set(ctx, OWN, false);
                    await ctx.until(async () => (await device(ctx, 'home')) === false, 'away', 5000);
                    await set(ctx, OWN, true);
                    await sleep(5000);
                    expect(await device(ctx, 'home')).to.equal(false);
                    await set(ctx, DOOR, true);
                    await ctx.until(async () => (await device(ctx, 'home')) === true, 'home', 8000);
                });

                it('buttons: away, out through the door and back', async function () {
                    this.timeout(150000);
                    await set(ctx, DOOR, false);
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await device(ctx, 'room')) === 'kueche', 'kitchen');
                    const press = async (button, ack = false, val = true) => {
                        await ctx.harness.states.setStateAsync(`${NS}.devices.phone_tim.${button}`, { val, ack });
                    };
                    const { common } = await ctx.harness.objects.getObjectAsync(`${NS}.devices.phone_tim.setAway`);
                    expect(common).to.include({ type: 'boolean', role: 'button', read: false, write: true });
                    const before = presence(ctx).length;
                    await press('setAway', true);
                    await press('setAway', false, false);
                    await sleep(1500);
                    expect(await device(ctx, 'home')).to.equal(true);

                    await press('setAway');
                    await ctx.until(async () => (await device(ctx, 'home')) === false, 'away', 3000);
                    await ctx.until(async () => (await device(ctx, 'room')) === 'not_home', 'no room', 3000);
                    await ctx.until(async () => (await device(ctx, 'setAway')) === false, 'no value', 3000);
                    expect(await device(ctx, 'presenceEvent')).to.equal('left');
                    // out through the door, still received
                    ctx.place = 'flur';
                    await set(ctx, DOOR, true);
                    await sleep(4000);
                    await set(ctx, DOOR, false);
                    expect(await device(ctx, 'home')).to.equal(false);
                    expect((await ctx.send('presenceGet')).devices[0].untilGone).to.equal(true);
                    ctx.place = undefined;
                    await sleep(38000);
                    // in the driveway
                    ctx.place = 'kueche';
                    await sleep(6000);
                    expect(await device(ctx, 'home')).to.equal(false);
                    await set(ctx, DOOR, true);
                    await ctx.until(async () => (await device(ctx, 'home')) === true, 'home', 8000);
                    const texts = presence(ctx).slice(before);
                    expect(texts).to.have.length(2);
                    expect(texts[0]).to.include('left (button setAway)');
                    // both at once
                    await press('setAway');
                    await press('setHome');
                    await ctx.until(async () => presence(ctx).length === before + 4, 'pressed twice', 5000);
                    expect(await device(ctx, 'home')).to.equal(true);
                });

                it('the phone stays in the room of the entrance: at home, also when it falls silent there', async function () {
                    this.timeout(120000);
                    await set(ctx, DOOR, true);
                    ctx.place = 'flur';
                    const status = async () => (await ctx.send('presenceGet')).devices[0];
                    await ctx.until(async () => (await status()).marker === 'running', 'marker', 8000);
                    await sleep(3000);
                    expect(await status()).to.not.have.property('markerLeft');
                    await set(ctx, DOOR, false);
                    await sleep(1000);
                    expect((await status()).markerLeft).to.be.within(17, 20);
                    await sleep(12000);
                    expect((await status()).marker).to.equal('running');
                    await ctx.until(async () => (await status()).marker === 'none', 'stays', 10000);
                    ctx.place = undefined;
                    await sleep(45000);
                    expect(await device(ctx, 'home')).to.equal(true);
                    expect(await device(ctx, 'roomName')).to.equal('flur');
                });
            },
        );

        learnSuite(
            suite,
            'presence: nothing learned and no sensor',
            {
                native: {
                    entrances: [{ name: 'Haustür', rooms: ['flur'], sensors: ['0_userdata.0.espresense_missing'] }],
                },
                prepare: strangers,
            },
            ctx => {
                it('the nearest receiver counts', async function () {
                    this.timeout(180000);
                    PLACES.hall = [-85, -50, -80, -85];
                    ctx.place = 'kueche';
                    await ctx.until(async () => (await device(ctx, 'room')) === 'kueche', 'kitchen');
                    expect(await device(ctx, 'home')).to.equal(true);
                    ctx.place = 'hall';
                    await sleep(2500);
                    ctx.place = undefined;
                    await ctx.until(async () => (await device(ctx, 'home')) === false, 'away', 50000);
                    ctx.place = 'kueche';
                    await sleep(8000);
                    expect(await device(ctx, 'home')).to.equal(false);
                    ctx.place = 'hall';
                    await ctx.until(async () => (await device(ctx, 'home')) === true, 'home', 8000);
                    expect(presence(ctx)).to.have.length(2);
                    expect(ctx.logs().filter(l => l.startsWith('warn') && l.includes('espresense_missing'))).to.have.length(1);
                });
            },
        );
    },
});
