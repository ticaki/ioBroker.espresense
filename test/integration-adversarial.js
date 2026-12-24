/**
 * Adversarial black-box integration tests: start the adapter with its own MQTT broker,
 * feed it malformed / hostile ESPresense traffic and check it stays alive and writes sane states.
 *
 * Run: npm run build && npm run test:adversarial:integration
 * Tip: IOBROKER_TESTING_OBJECTS_PORT / IOBROKER_TESTING_STATES_PORT change the DB ports so this can run in
 *      parallel to other adapter tests (the harness directory /tmp/test-iobroker.espresense is still shared).
 */
const path = require('path');
const net = require('net');
const { expect } = require('chai');
const mqtt = require('mqtt');
const { tests } = require('@iobroker/testing');

const NS = 'espresense.0';
const USER = 'advuser';
const PASS = 'advpass';

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

/** Waits until something listens on the port: the adapter first asks js-controller whether the port is free. */
async function listening(port, timeout = 20_000) {
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(250)) {
        const open = await new Promise(resolve => {
            const s = net.connect(port, '127.0.0.1');
            s.once('connect', () => resolve(true)).once('error', () => resolve(false));
            s.once('connect', () => s.destroy());
        });
        if (open) {
            return;
        }
    }
    throw new Error(`nothing listens on port ${port}`);
}

/** handle interval is 1 s in this suite; wait 3 intervals */
const SETTLE = 3500;

/**
 * Device payloads that must not crash the adapter. NOTE: the adapter collects messages per interval, so several
 * payloads on the same topic within one interval are not all processed; therefore each one gets its own suite.
 */
const BAD_DEVICE_PAYLOADS = [
    '',
    'not json',
    '[]',
    'null',
    '42',
    '"string"',
    '{}',
    '{"distance":null}',
    '{"distance":"1.5"}',
    '{"distance":"abc"}',
    '{"distance":-3}',
    '{"distance":{}}',
    '{"id":{},"name":[],"distance":1}',
    '{"__proto__":{"polluted":1},"distance":1}',
];

const ODD_TOPICS = [
    'espresense',
    'espresense/',
    'espresense//',
    'espresense/devices',
    'espresense/devices/',
    'espresense/devices//',
    'espresense/devices/onlydevice',
    'espresense/devices/a/b/c/d/e',
    'espresense/devices//kitchen',
    'espresense/rooms',
    'espresense/rooms/',
    'espresense/rooms/nodeonly',
    'espresense/rooms/n/a/b/c/d',
    'espresense/rooms//status',
    'espresense/settings',
    'espresense/settings/',
    'espresense/settings/k',
    'espresense/settings/k/config/extra',
    'espresense/settings//config',
    'espresense/unknown',
    'espresense/unknown/x/y',
];

const HOSTILE_IDS = [
    'dev.with.dots',
    'dev with space',
    'ünïcödé-😀',
    '__proto__',
    'constructor',
    'toString',
    'hasOwnProperty',
    'a*b?c',
    '..',
    'x'.repeat(300),
    'quote\'and"double',
    'semi;colon,comma',
];

/**
 * Shared helpers bound to a harness getter and an MQTT client getter.
 */
function makeHelpers(h, c) {
    const H = {
        async pub(topic, payload, opts = {}) {
            await c().publishAsync(topic, payload, { qos: 1, retain: false, ...opts });
        },
        async state(id) {
            return h().states.getStateAsync(`${NS}.${id}`);
        },
        async objectIds(pattern) {
            const res = await h().objects.getObjectViewAsync('system', 'state', {
                startkey: `${NS}.${pattern}`,
                endkey: `${NS}.${pattern}\u9999`,
            });
            return res.rows.map(r => r.id);
        },
        alive() {
            return !h().didAdapterStop();
        },
        async expectAlive(what) {
            await sleep(SETTLE);
            const errs = h()
                .getLogs('error')
                .map(l => l.message ?? String(l))
                .filter(m => /uncaught|unhandled|TypeError|ReferenceError|RangeError|SyntaxError/i.test(m));
            expect(H.alive(), `adapter must still run after: ${what}\n${errs.join('\n')}`).to.equal(true);
            if (errs.length) {
                throw new Error(`adapter logged exceptions after ${what}:\n${errs.join('\n')}`);
            }
        },
    };
    return H;
}

/**
 * Defines a suite in which the adapter runs as MQTT client against an aedes broker started by the test.
 * Every suite starts with a fresh adapter, so a crash in one suite does not hide findings in the others
 * (the test harness cannot restart a crashed adapter).
 */
function clientSuite(suite, name, defineTests) {
    suite(name, getHarness => {
        const ctx = {
            /** @type {import('@iobroker/testing').TestHarness} */
            harness: undefined,
            broker: undefined,
            server: undefined,
            port: 0,
            /** @type {import('mqtt').MqttClient} */
            client: undefined,
            /** publishes coming from the adapter (not from the test client) */
            fromAdapter: [],
            /** everything the test client receives on espresense/# */
            received: [],
        };
        Object.assign(
            ctx,
            makeHelpers(
                () => ctx.harness,
                () => ctx.client,
            ),
        );
        ctx.startBroker = async () => {
            const { Aedes } = await import('aedes');
            ctx.broker = await Aedes.createBroker();
            ctx.broker.on('publish', (packet, c) => {
                if (c && !String(c.id).startsWith('advtest')) {
                    ctx.fromAdapter.push({
                        topic: packet.topic,
                        payload: packet.payload.toString(),
                        retain: packet.retain,
                    });
                }
            });
            ctx.server = net.createServer(ctx.broker.handle);
            await new Promise(r => ctx.server.listen(ctx.port, '127.0.0.1', r));
        };
        ctx.stopBroker = async () => {
            await new Promise(r => ctx.broker.close(r));
            await new Promise(r => ctx.server.close(() => r()));
        };
        /**
         * Publish messages one by one and fail with the exact message that killed the adapter.
         *
         * @param {Array<[string, string]>} list topic/payload pairs
         */
        ctx.scan = async list => {
            const killers = [];
            for (const [topic, payload] of list) {
                if (ctx.harness.didAdapterStop()) {
                    break;
                }
                await ctx.pub(topic, payload);
                await sleep(1300);
                if (ctx.harness.didAdapterStop()) {
                    const errs = ctx.harness
                        .getLogs('error')
                        .map(l => l.message ?? String(l))
                        .slice(-3);
                    killers.push(
                        `topic="${topic}" payload=${JSON.stringify(payload).slice(0, 80)}\n  ${errs.join('\n  ')}`,
                    );
                }
            }
            expect(killers, `adapter crashed on:\n${killers.join('\n')}`).to.deep.equal([]);
        };

        before(async function () {
            this.timeout(120_000);
            ctx.harness = getHarness();
            ctx.port = await freePort();
            await ctx.startBroker();
            await ctx.harness.changeAdapterConfig('espresense', {
                native: {
                    MQTTUseServer: false,
                    MQTTServerIp: '127.0.0.1',
                    MQTTServerPort: ctx.port,
                    MQTTUsername: '',
                    MQTTPassword: '',
                    nodeTuning: '',
                    MQTTHandleInterval: 1,
                    unseenTime: 30,
                    selectedDevices: [],
                    retainGlobal: false,
                    roomHysteresis: 20,
                    roomMinDwell: 0,
                },
            });
            await ctx.harness.startAdapterAndWait();
            await sleep(4000);
            ctx.client = await mqtt.connectAsync(`mqtt://127.0.0.1:${ctx.port}`, {
                clientId: `advtest_${process.pid}_${Math.random().toString(36).slice(2, 8)}`,
                reconnectPeriod: 500,
            });
            ctx.client.on('message', (topic, payload) => ctx.received.push({ topic, payload: payload.toString() }));
            await ctx.client.subscribeAsync('espresense/#');
        });

        after(async () => {
            try {
                await ctx.client?.endAsync(true);
                await ctx.stopBroker();
            } catch {
                // ignore
            }
        });

        beforeEach(function () {
            ctx.harness.clearLogs();
        });

        defineTests(ctx);
    });
}

tests.integration(path.join(__dirname, '..'), {
    allowedExitCodes: [11],
    defineAdditionalTests({ suite }) {
        suite('own MQTT broker (MQTTUseServer=true)', getHarness => {
            /** @type {import('@iobroker/testing').TestHarness} */
            let harness;
            let port;

            before(async function () {
                this.timeout(120_000);
                harness = getHarness();
                port = await freePort();
                await harness.changeAdapterConfig('espresense', {
                    native: {
                        MQTTUseServer: true,
                        MQTTServerIp: '',
                        MQTTServerPort: port,
                        MQTTUsername: USER,
                        MQTTPassword: PASS, // encrypted by the harness (encryptedNative)
                        nodeTuning: '',
                        MQTTHandleInterval: 1,
                        unseenTime: 30,
                        selectedDevices: [],
                        retainGlobal: false,
                        roomHysteresis: 20,
                        roomMinDwell: 0,
                    },
                });
                await harness.startAdapterAndWait();
                // a crash is reported by the first test
                await listening(port).catch(() => undefined);
            });

            beforeEach(function () {
                harness.clearLogs();
            });

            it('first start with own broker on a fresh data dir does not crash', function () {
                // A fresh installation with "Start own mqtt server" must start. Observed: unhandled promise
                // rejection LEVEL_NOT_FOUND (aedes-persistence-level) -> UNCAUGHT_EXCEPTION.
                // NOTE: the harness cannot restart a crashed adapter, so the following tests in this suite are
                // skipped when this one fails.
                expect(harness.didAdapterStop(), `adapter died on first start (exit ${harness.adapterExit})`).to.equal(
                    false,
                );
            });

            it('own broker accepts the configured credentials', async function () {
                this.timeout(15_000);
                if (harness.didAdapterStop()) {
                    this.skip();
                }
                const c = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`, {
                    username: USER,
                    password: PASS,
                    reconnectPeriod: 0,
                    connectTimeout: 3000,
                });
                await c.endAsync(true);
            });

            it('broker rejects wrong credentials', async function () {
                this.timeout(15_000);
                if (harness.didAdapterStop()) {
                    this.skip();
                }
                let connected = false;
                let reason;
                try {
                    const c = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`, {
                        username: USER,
                        password: 'wrong',
                        reconnectPeriod: 0,
                        connectTimeout: 3000,
                    });
                    connected = true;
                    await c.endAsync(true);
                } catch (e) {
                    reason = e;
                }
                expect(connected, 'login with wrong password must fail').to.equal(false);
                expect(reason?.code, 'refused by the broker, not by a closed port').to.not.equal('ECONNREFUSED');
                await sleep(1000);
                expect(!harness.didAdapterStop(), 'alive after wrong credentials').to.equal(true);
            });

            it('broker rejects anonymous clients', async function () {
                this.timeout(15_000);
                if (harness.didAdapterStop()) {
                    this.skip();
                }
                let connected = false;
                let reason;
                try {
                    const c = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`, {
                        reconnectPeriod: 0,
                        connectTimeout: 3000,
                    });
                    connected = true;
                    await c.endAsync(true);
                } catch (e) {
                    reason = e;
                }
                expect(connected, 'anonymous login must fail when username/password are configured').to.equal(false);
                expect(reason?.code, 'refused by the broker, not by a closed port').to.not.equal('ECONNREFUSED');
                await sleep(1000);
                expect(!harness.didAdapterStop(), 'alive after anonymous').to.equal(true);
            });

            it('garbage on the raw TCP port does not crash the broker', async function () {
                this.timeout(15_000);
                if (harness.didAdapterStop()) {
                    this.skip();
                }
                await new Promise(resolve => {
                    const s = net.connect(port, '127.0.0.1', () => {
                        s.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x00, 0x01, 0x02]));
                        s.write('GET / HTTP/1.1\r\n\r\n');
                        setTimeout(() => {
                            s.destroy();
                            resolve();
                        }, 500);
                    });
                    s.on('error', () => resolve());
                });
                await sleep(1000);
                expect(!harness.didAdapterStop(), 'alive after raw TCP garbage').to.equal(true);
            });
        });

        clientSuite(suite, 'client mode: startup behaviour and payload junk', ctx => {
            it('adapter is running in client mode', function () {
                expect(ctx.harness.didAdapterStop()).to.equal(false);
            });

            it('does not send a restart command to all nodes on startup', function () {
                // ESPresense: espresense/rooms/<room|*>/restart/set restarts the node(s). An adapter start must
                // never send a command to every node of the installation. UNSURE whether the firmware reboots for an
                // empty payload; sending "restart" to "*" unasked is wrong either way.
                const restarts = ctx.fromAdapter.filter(m => /^espresense\/rooms\/[^/]+\/restart\/set$/.test(m.topic));
                expect(restarts, JSON.stringify(restarts)).to.deep.equal([]);
            });

            it('does not publish "/set" commands with empty payload on startup', function () {
                // MQTT 3.1.1 §3.3.1.3: a zero-byte retained PUBLISH is still delivered to current subscribers, so
                // every node subscribed to espresense/rooms/*/+/set gets an empty "set" for every setting.
                const junk = ctx.fromAdapter.filter(
                    m => m.topic.endsWith('/set') && (m.payload === '' || m.payload === '.'),
                );
                expect(
                    junk.map(m => `${m.topic} <- "${m.payload}" retain=${m.retain}`),
                    'startup /set publishes with empty payload',
                ).to.deep.equal([]);
            });

            it('does not publish to internal pseudo topics like "_channel"', function () {
                const bad = ctx.fromAdapter.filter(m => m.topic.includes('/_channel'));
                expect(bad.map(m => m.topic)).to.deep.equal([]);
            });

            it('baseline: valid device message creates distance state (sanity, not a finding)', async function () {
                this.timeout(30_000);
                for (const node of ['kitchen', 'office', 'bath']) {
                    await ctx.pub(`espresense/rooms/${node}/status`, 'online');
                }
                await ctx.pub(
                    'espresense/devices/phone:iphone-tim/kitchen',
                    JSON.stringify({
                        mac: '448162cb876b',
                        id: 'phone:iphone-tim',
                        name: 'Iphone Tim',
                        'rssi@1m': -65,
                        rssi: -66.77,
                        rawRssi: -66.77,
                        rssiVar: 14.41,
                        distance: 1.16,
                        var: 0.13,
                        int: 550,
                    }),
                );
                await ctx.expectAlive('baseline');
                const ids = await ctx.objectIds('devices.');
                expect(
                    ids.some(id => id.endsWith('.kitchen.distance')),
                    ids.join('\n'),
                ).to.equal(true);
                // device id ':' must be cleaned to '_'
                expect(ids.some(id => id.includes(':'))).to.equal(false);
            });

            it('one huge device payload (2 MB) does not crash', async function () {
                this.timeout(60_000);
                const big = JSON.stringify({ id: 'x', name: 'A'.repeat(2_000_000), distance: 1 });
                await ctx.pub('espresense/devices/hugepayload/kitchen', big);
                await ctx.expectAlive('2 MB payload');
            });

            it('flood of 5000 messages within one interval does not crash', async function () {
                this.timeout(120_000);
                const ps = [];
                for (let i = 0; i < 5000; i++) {
                    ps.push(
                        ctx.pub(
                            `espresense/devices/flood${i % 50}/kitchen`,
                            JSON.stringify({ id: `flood${i % 50}`, distance: (i % 100) / 10, rssi: -60 }),
                            { qos: 0 },
                        ),
                    );
                }
                await Promise.all(ps);
                await ctx.expectAlive('flood');
            });
        });

        for (const payload of BAD_DEVICE_PAYLOADS) {
            clientSuite(suite, `client mode: device payload ${JSON.stringify(payload)}`, ctx => {
                it(`payload ${JSON.stringify(payload)} on a known device topic does not crash`, async function () {
                    // An empty payload is what MQTT tools send to delete a retained message, so it is realistic.
                    this.timeout(60_000);
                    const topic = 'espresense/devices/phone:junk/kitchen';
                    await ctx.scan([
                        [topic, JSON.stringify({ id: 'phone:junk', name: 'Junk', distance: 1.5, rssi: -60 })],
                        [topic, payload],
                        [topic, JSON.stringify({ id: 'phone:junk', name: 'Junk', distance: 1.6, rssi: -60 })],
                    ]);
                });

                it('distance state never holds a non-number / NaN afterwards', async function () {
                    if (ctx.harness.didAdapterStop()) {
                        this.skip();
                    }
                    const ids = (await ctx.objectIds('devices.')).filter(i => /junk\.kitchen\.distance$/.test(i));
                    for (const id of ids) {
                        const st = await ctx.harness.states.getStateAsync(id);
                        if (st && st.val !== null) {
                            expect(typeof st.val, id).to.equal('number');
                            expect(Number.isFinite(st.val), id).to.equal(true);
                        }
                    }
                });
            });
        }

        // One suite per topic / id: a crash ends a harness, so every candidate gets a fresh adapter.
        for (const t of ODD_TOPICS) {
            clientSuite(suite, `client mode: odd topic "${t}"`, ctx => {
                it(`topic "${t}" with JSON, empty and invalid payload does not crash`, async function () {
                    this.timeout(60_000);
                    await ctx.scan([
                        [t, JSON.stringify({ id: 'x', distance: 1 })],
                        [t, ''],
                        [t, 'garbage{'],
                    ]);
                });
            });
        }

        for (const id of HOSTILE_IDS) {
            clientSuite(suite, `client mode: hostile id ${JSON.stringify(id).slice(0, 40)}`, ctx => {
                it(`id ${JSON.stringify(id).slice(0, 40)} as device, node and settings key does not crash`, async function () {
                    this.timeout(60_000);
                    const payload = JSON.stringify({ id, name: id, distance: 1.2, rssi: -60 });
                    await ctx.scan([
                        [`espresense/devices/${id}/kitchen`, payload],
                        [`espresense/devices/okdev/${id}`, payload],
                        [`espresense/rooms/${id}/status`, 'online'],
                        [`espresense/settings/${id}/config`, JSON.stringify({ id, name: id, 'rssi@1m': -60 })],
                    ]);
                });

                it('creates no objects with forbidden characters / empty id segments', async function () {
                    if (ctx.harness.didAdapterStop()) {
                        this.skip();
                    }
                    const all = await ctx.objectIds('');
                    // ioBroker FORBIDDEN_CHARS and empty path segments must not end up in object ids
                    const bad = all.filter(i => /[*?"'\\\[\];,<>`]/.test(i) || i.includes('..') || i.endsWith('.'));
                    expect(bad, `objects with forbidden chars:\n${bad.join('\n')}`).to.deep.equal([]);
                });
            });
        }

        clientSuite(suite, 'client mode: garbage room settings', ctx => {
            it('room setting messages with garbage values do not crash (one message at a time)', async function () {
                this.timeout(300_000);
                const settings = {
                    status: ['', 'maybe', '{}', '1'],
                    absorption: ['abc', '', 'NaN', '-1', '1e999', '{}'],
                    max_distance: ['', 'x', '-5'],
                    rx_offset_rssi: ['x', ''],
                    telemetry: ['not json', '[]', 'null', '42', '{"ip":null}', ''],
                    query: ['{}'],
                    include: [''],
                    restart: ['x'],
                    unknown_new_setting: ['abc', '{"a":1}'],
                };
                const list = [];
                for (const [k, vals] of Object.entries(settings)) {
                    for (const v of vals) {
                        list.push([`espresense/rooms/garbagenode/${k}`, v]);
                    }
                }
                await ctx.scan(list);
            });
        });

        clientSuite(suite, 'client mode: device settings (aliases)', ctx => {
            it('settings payload garbage does not crash (one message at a time)', async function () {
                this.timeout(120_000);
                const list = ['null', '[]', '42', '"x"', '{', '{"rssi@1m":"abc"}', '{"rssi@1m":null}'].map(p => [
                    'espresense/settings/garbagekey/config',
                    p,
                ]);
                list.push(['espresense/settings/neverseen/config', '']);
                await ctx.scan(list);
            });

            it('settings with EMPTY payload removes settings.<key> and does not crash (#166)', async function () {
                this.timeout(30_000);
                await ctx.pub(
                    'espresense/settings/phone:delme/config',
                    JSON.stringify({ id: 'phone:delme', name: 'Del Me', 'rssi@1m': -58 }),
                );
                await sleep(SETTLE);
                const before = await ctx.objectIds('settings.');
                expect(
                    before.some(i => i.includes('delme')),
                    before.join('\n'),
                ).to.equal(true);
                await ctx.pub('espresense/settings/phone:delme/config', '');
                await ctx.expectAlive('empty settings payload');
                const after = await ctx.objectIds('settings.');
                expect(
                    after.filter(i => i.includes('delme')),
                    'settings.<key> must be removed',
                ).to.deep.equal([]);
            });

            it('empty settings payload twice in a row and re-adding works', async function () {
                this.timeout(30_000);
                const cfg = JSON.stringify({ id: 'phone:twice', name: 'Twice', 'rssi@1m': -61 });
                await ctx.pub('espresense/settings/phone:twice/config', cfg);
                await sleep(SETTLE);
                await ctx.pub('espresense/settings/phone:twice/config', '');
                await ctx.pub('espresense/settings/phone:twice/config', '');
                await sleep(SETTLE);
                await ctx.pub('espresense/settings/phone:twice/config', cfg);
                await ctx.expectAlive('empty settings twice');
                const ids = await ctx.objectIds('settings.');
                expect(
                    ids.some(i => i.includes('twice')),
                    're-added settings must exist again',
                ).to.equal(true);
            });

            it('writing rssi_at_1m publishes espresense/settings/<key>/config with "rssi@1m"', async function () {
                this.timeout(30_000);
                await ctx.pub(
                    'espresense/settings/phone:cal/config',
                    JSON.stringify({ id: 'phone:cal', name: 'Cal', 'rssi@1m': -58 }),
                );
                await sleep(SETTLE);
                const ids = (await ctx.objectIds('settings.')).filter(
                    i => i.endsWith('.rssi_at_1m') && i.includes('cal'),
                );
                expect(ids.length, 'rssi_at_1m state').to.equal(1);
                ctx.received.length = 0;
                await ctx.harness.states.setStateAsync(ids[0], { val: -63, ack: false });
                await sleep(SETTLE);
                const msg = ctx.received.find(m => m.topic === 'espresense/settings/phone:cal/config');
                expect(msg, `published: ${ctx.received.map(m => m.topic).join(', ')}`).to.not.equal(undefined);
                const json = JSON.parse(msg.payload);
                expect(json['rssi@1m']).to.equal(-63);
                // the alias id must survive the round trip (ESPresense needs it)
                expect(json.id).to.equal('phone:cal');
            });

            it('writing garbage to rssi_at_1m does not crash or publish NaN', async function () {
                this.timeout(30_000);
                const ids = (await ctx.objectIds('settings.')).filter(
                    i => i.endsWith('.rssi_at_1m') && i.includes('cal'),
                );
                if (!ids.length) {
                    this.skip();
                }
                ctx.received.length = 0;
                for (const v of ['abc', null, NaN, 1e309, '']) {
                    await ctx.harness.states.setStateAsync(ids[0], { val: v, ack: false });
                }
                await ctx.expectAlive('garbage rssi_at_1m');
                for (const m of ctx.received.filter(m => m.topic === 'espresense/settings/phone:cal/config')) {
                    expect(m.payload, 'published payload').to.not.match(/NaN|null|Infinity|"abc"/);
                }
            });
        });

        clientSuite(suite, 'client mode: position from 3 nodes', ctx => {
            it('3 nodes with exact distances -> devices.<dev>.position close to truth, room = nearest node', async function () {
                this.timeout(60_000);
                const nodes = { kitchen: [0, 0, 1], office: [4, 0, 1], bath: [0, 4, 1] };
                // rooms must exist before their positionsArray can be written
                for (const n of Object.keys(nodes)) {
                    await ctx.pub(`espresense/rooms/${n}/status`, 'online');
                }
                await sleep(SETTLE);
                for (const [n, p] of Object.entries(nodes)) {
                    await ctx.harness.states.setStateAsync(`${NS}.rooms.${n}.positionsArray`, {
                        val: JSON.stringify(p),
                        ack: false,
                    });
                }
                await sleep(SETTLE);
                const truth = [1, 1.5, 1];
                for (let round = 0; round < 3; round++) {
                    for (const [n, p] of Object.entries(nodes)) {
                        const d = Math.hypot(p[0] - truth[0], p[1] - truth[1], p[2] - truth[2]);
                        await ctx.pub(
                            `espresense/devices/phone:postest/${n}`,
                            JSON.stringify({
                                id: 'phone:postest',
                                name: 'Pos Test',
                                distance: d,
                                rssi: -60,
                                'rssi@1m': -59,
                            }),
                        );
                    }
                    await sleep(1500);
                }
                await sleep(10_000);
                await ctx.expectAlive('position');
                const devIds = (await ctx.objectIds('devices.')).filter(i => /postest/.test(i));
                const posIds = devIds.filter(i => /postest\.position$/.test(i));
                const roomPos = [];
                for (const n of Object.keys(nodes)) {
                    const st = await ctx.state(`rooms.${n}.positionsArray`);
                    roomPos.push(`${n}=${JSON.stringify(st && st.val)} ack=${st && st.ack}`);
                }
                expect(
                    posIds.length,
                    `position state exists. device states:\n${devIds.join('\n')}\nrooms: ${roomPos.join(' ')}`,
                ).to.equal(1);
                const pos = await ctx.harness.states.getStateAsync(posIds[0]);
                expect(pos && pos.val, `${posIds[0]} has a value`).to.be.ok;
                const v = typeof pos.val === 'string' ? JSON.parse(pos.val) : pos.val;
                // UNSURE: the adapter may convert "distance" (distanceConverted); with rssi@1m != device setting the
                // value could be scaled. Allow 0.5 m.
                expect(Math.hypot(v[0] - truth[0], v[1] - truth[1])).to.be.lessThan(0.5);
                const room = await ctx.state('devices.phone_postest.room');
                expect(room && room.val).to.equal('kitchen');
            });
        });

        clientSuite(suite, 'client mode: functional black box', ctx => {
            it('/set topics are commands and are not written as state values', async function () {
                this.timeout(30_000);
                await ctx.pub('espresense/rooms/kitchen/absorption', '2.70');
                await sleep(SETTLE);
                await ctx.pub('espresense/rooms/kitchen/absorption/set', '3.55');
                await ctx.expectAlive('/set topic');
                const st = await ctx.state('rooms.kitchen.absorption');
                expect(st, 'rooms.kitchen.absorption must exist').to.not.equal(null);
                expect(Number(st.val)).to.be.closeTo(2.7, 1e-6);
                // no ctx.state like rooms.kitchen.absorption.set or rooms.kitchen.set
                const ids = await ctx.objectIds('rooms.kitchen.');
                expect(ids.filter(i => /\.set$/.test(i))).to.deep.equal([]);
            });

            it('positionsArray garbage does not crash', async function () {
                this.timeout(30_000);
                for (const v of ['not json', '[1,2]', '["a","b","c"]', '{}', '[null,null,null]', '', '[1e999,0,0]']) {
                    await ctx.harness.states.setStateAsync(`${NS}.rooms.kitchen.positionsArray`, {
                        val: v,
                        ack: false,
                    });
                }
                // and a device seen by kitchen
                await ctx.pub(
                    'espresense/devices/posgarbage/kitchen',
                    JSON.stringify({ id: 'posgarbage', distance: 1 }),
                );
                await ctx.pub(
                    'espresense/devices/posgarbage/office',
                    JSON.stringify({ id: 'posgarbage', distance: 1 }),
                );
                await ctx.pub('espresense/devices/posgarbage/bath', JSON.stringify({ id: 'posgarbage', distance: 1 }));
                await sleep(SETTLE);
                // error logs for invalid user input are fine here, only liveness and output matter
                expect(ctx.harness.didAdapterStop(), 'adapter died').to.equal(false);
                const pos = await ctx.state('devices.posgarbage.position');
                if (pos && pos.val != null) {
                    expect(String(pos.val)).to.not.match(/NaN|null|Infinity/);
                }
            });

            it('device never seen again -> room eventually not_home (unseenTime 30 s)', async function () {
                this.timeout(90_000);
                await ctx.pub(
                    'espresense/devices/phone:leaver/kitchen',
                    JSON.stringify({ id: 'phone:leaver', distance: 1 }),
                );
                await sleep(SETTLE);
                const r1 = await ctx.state('devices.phone_leaver.room');
                expect(r1 && r1.val).to.equal('kitchen');
                await sleep(36_000);
                const r2 = await ctx.state('devices.phone_leaver.room');
                expect(r2 && r2.val).to.equal('not_home');
                const occ = await ctx.state('rooms.kitchen.devices');
                if (occ && occ.val != null) {
                    expect(String(occ.val)).to.not.include('leaver');
                }
            });

            it('node goes offline -> device seen only there is not kept in that room forever', async function () {
                this.timeout(90_000);
                // UNSURE: spec does not define offline handling explicitly; staleness alone must cover this.
                await ctx.pub('espresense/rooms/office/status', 'online');
                await ctx.pub(
                    'espresense/devices/phone:offl/office',
                    JSON.stringify({ id: 'phone:offl', distance: 1 }),
                );
                await sleep(SETTLE);
                await ctx.pub('espresense/rooms/office/status', 'offline');
                await sleep(36_000);
                const r = await ctx.state('devices.phone_offl.room');
                expect(r && r.val).to.equal('not_home');
            });

            it('broker goes away and comes back: adapter survives, reconnects and processes messages again', async function () {
                this.timeout(90_000);
                await ctx.stopBroker();
                await sleep(8000);
                expect(ctx.harness.didAdapterStop() === false, 'alive while broker down').to.equal(true);
                await ctx.startBroker();
                await sleep(15_000);
                const c = await mqtt.connectAsync(`mqtt://127.0.0.1:${ctx.port}`, { reconnectPeriod: 0 });
                await c.publishAsync(
                    'espresense/devices/phone:reconnect/kitchen',
                    JSON.stringify({ id: 'phone:reconnect', distance: 1.3, rssi: -60 }),
                );
                await c.endAsync();
                await sleep(SETTLE);
                expect(ctx.harness.didAdapterStop() === false, 'alive after reconnect').to.equal(true);
                const st = await ctx.harness.states.getStateAsync(`${NS}.devices.phone_reconnect.kitchen.distance`);
                expect(st && st.val, 'message after reconnect processed').to.be.ok;
            });
        });
    },
});
