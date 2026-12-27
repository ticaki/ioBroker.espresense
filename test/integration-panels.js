/**
 * NSPanels as BLE receivers: the adapter in a real js-controller with two local brokers (the second one with TLS),
 * simulated panels and a simulated NSPanel adapter. No connection to anything real.
 *
 * Run: npm run build && npm run test:integration:panels
 */
const path = require('path');
const net = require('net');
const tlsModule = require('tls');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const { createCipheriv } = require('crypto');
const { expect } = require('chai');
const mqtt = require('mqtt');
const { tests } = require('@iobroker/testing');
const { PanelSimulator } = require('./panel-simulator.js');

const NS = 'espresense.0';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** made-up key and addresses */
const IRK = '101112131415161718191a1b1c1d1e1f';
const PANEL_PASSWORD = 'panel-password-of-the-test';
const TV = 'c000000000021';
const KITCHEN = 'aa0000000001';
const HALL = 'aa0000000002';

const ad = (type, data) =>
    (data.length / 2 + 1).toString(16).padStart(2, '0') + type.toString(16).padStart(2, '0') + data;
const NAME_TV = ad(0x09, Buffer.from('Test TV').toString('hex'));
const APPLE = ad(0xff, '4c0010050000000000');

/** resolvable address made with the test key */
function rpa(prand) {
    const cipher = createCipheriv('aes-128-ecb', Buffer.from(IRK, 'hex'), null);
    return `${prand}${cipher
        .update(Buffer.from('00'.repeat(13) + prand, 'hex'))
        .subarray(13)
        .toString('hex')}1`;
}

function certificate() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'espresense-tls-'));
    const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
    const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test'];
    execFileSync('openssl', [...args, '-keyout', key, '-out', cert], { stdio: 'ignore' });
    const result = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
    fs.rmSync(dir, { recursive: true, force: true });
    return result;
}

async function startBroker(tls, port = 0) {
    const { Aedes } = await import('aedes');
    const broker = { aedes: await Aedes.createBroker(), sent: [], clients: new Set() };
    broker.aedes.authenticate = (client, user, password, done) => {
        done(null, !tls || user !== 'espresense.0' || String(password) === PANEL_PASSWORD);
    };
    broker.aedes.on('client', c => broker.clients.add(c.id));
    broker.aedes.on('publish', (packet, client) => {
        if (client && client.id.startsWith('espresense.0_panels')) {
            broker.sent.push({ topic: packet.topic, payload: packet.payload.toString(), retain: packet.retain });
        }
    });
    broker.server = tls ? tlsModule.createServer(tls, broker.aedes.handle) : net.createServer(broker.aedes.handle);
    await new Promise(r => broker.server.listen(port, '127.0.0.1', r));
    broker.port = broker.server.address().port;
    broker.stop = async () => {
        await new Promise(r => broker.aedes.close(r));
        await new Promise(r => broker.server.close(() => r()));
    };
    return broker;
}

/**
 * Suite with both brokers and two simulated panels.
 */
function panelSuite(suite, name, native, defineTests, options = {}) {
    suite(name, getHarness => {
        const ctx = { air: () => {}, port: 0 };
        ctx.connectPanels = () => {
            ctx.panels = [
                { mac: KITCHEN, name: 'NSPanel Küche', adv: true },
                { mac: HALL, name: 'NSPanel Flur' },
            ].map(p => {
                // devices with their own firmware use the broker of the nodes
                const broker = options.shared
                    ? `mqtt://127.0.0.1:${ctx.first.port}`
                    : `mqtts://127.0.0.1:${ctx.second.port}`;
                const client = mqtt.connect(broker, {
                    rejectUnauthorized: false,
                    reconnectPeriod: 500,
                    username: 'panel',
                    will: { topic: `sim/${p.mac}/tele/LWT`, payload: Buffer.from('Offline'), qos: 0, retain: true },
                });
                const panel = new PanelSimulator({
                    ...p,
                    now: Date.now,
                    send: (topic, payload, retain) => client.connected && client.publish(topic, payload, { retain }),
                });
                client.on('error', () => {});
                client.on('connect', () => {
                    client.subscribe([`nlui-ble/${p.mac}/cfg`, `nlui-ble/${p.mac}/rule`]);
                    panel.online();
                });
                client.on('message', (topic, payload) => panel.receive(topic.split('/')[2], payload.toString()));
                panel.client = client;
                return panel;
            });
        };
        ctx.state = async id => (await ctx.harness.states.getStateAsync(`${NS}.${id}`))?.val;
        ctx.ids = async prefix => {
            const res = await ctx.harness.objects.getObjectViewAsync('system', 'state', {
                startkey: `${NS}.${prefix}`,
                endkey: `${NS}.${prefix}\u9999`,
            });
            return res.rows.map(r => r.id.slice(NS.length + 1));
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
        ctx.logs = () => ctx.harness.getLogs().map(l => `${l.level}: ${l.message ?? l}`);
        ctx.send = (command, message) =>
            new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`no answer to ${command}`)), 20000);
                ctx.harness.sendTo(NS, command, message, resp => {
                    clearTimeout(timer);
                    resolve(resp);
                });
            });

        before(async function () {
            this.timeout(120000);
            ctx.harness = getHarness();
            ctx.first = await startBroker();
            ctx.second = await startBroker(certificate());
            ctx.node = await mqtt.connectAsync(`mqtt://127.0.0.1:${ctx.first.port}`, { clientId: 'node' });
            await ctx.node.publishAsync(
                `espresense/settings/irk:${IRK}/config`,
                JSON.stringify({ id: 'phone:test', name: 'Test iPhone' }),
                { retain: true },
            );
            ctx.connectPanels();
            ctx.clock = setInterval(() => {
                ctx.air(ctx.panels);
                ctx.panels.forEach(p => p.step());
            }, 1000);
            await ctx.harness.enableSendTo();
            await options.prepare?.(ctx);
            await ctx.harness.changeAdapterConfig('espresense', {
                common: { loglevel: 'debug' },
                native: {
                    MQTTUseServer: false,
                    MQTTServerIp: '127.0.0.1',
                    MQTTServerPort: ctx.first.port,
                    MQTTUsername: '',
                    MQTTPassword: '',
                    nodeTuning: '',
                    // the tests read the single values per receiver
                    stateDetails: 'live',
                    MQTTHandleInterval: 1,
                    unseenTime: 10,
                    selectedDevices: [],
                    roomHysteresis: 20,
                    roomMinDwell: 0,
                    panelsEnabled: true,
                    panelsScanner: true,
                    panelsIp: '127.0.0.1',
                    panelsPort: ctx.second.port,
                    panelsUsername: 'espresense.0',
                    panelsPassword: PANEL_PASSWORD,
                    panelsTls: true,
                    panelsVerifyTls: false,
                    ...native,
                },
            });
            await ctx.harness.startAdapterAndWait();
        });
        after(async () => {
            clearInterval(ctx.clock);
            ctx.panels.forEach(p => p.client.end(true));
            await ctx.node.endAsync(true);
            await ctx.first.stop();
            await ctx.second.stop();
        });

        defineTests(ctx);
        it('neither keys nor passwords reached the log or the new states', async function () {
            this.timeout(20000);
            const text = ctx.logs().join('\n');
            expect(text.length).to.be.greaterThan(100);
            for (const secret of [IRK, PANEL_PASSWORD]) {
                expect(text.includes(secret), 'secret in the log').to.equal(false);
            }
            for (const prefix of ['scanners.', 'devices.', 'rooms.', 'deviceDB', 'info.']) {
                for (const id of await ctx.ids(prefix)) {
                    expect(`${id} ${await ctx.state(id)}`).to.not.include(IRK);
                }
            }
            expect(ctx.harness.didAdapterStop()).to.equal(false);
            expect(ctx.logs().filter(l => l.startsWith('error'))).to.deep.equal([]);
        });
    });
}

tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        panelSuite(
            suite,
            'panels: selected device',
            { selectedDevices: [{ id: 'phone:test', name: 'Mein iPhone' }], unseenTime: 10 },
            ctx => {
                it('device appears with distance and room, everything else is filtered on the panel', async function () {
                    this.timeout(60000);
                    ctx.air = ([kitchen, hall]) => {
                        kitchen.advertise(rpa('400001'), -60, APPLE);
                        hall.advertise(rpa('400001'), -85, APPLE);
                        kitchen.advertise(TV, -50, NAME_TV);
                    };
                    await ctx.until(
                        async () => (await ctx.state('devices.phone_test.room')) === 'NSPanel_Kueche',
                        'room of the phone',
                    );
                    expect(await ctx.state('info.scannerConnection')).to.equal(true);
                    expect(await ctx.state('devices.phone_test.NSPanel_Kueche.distance')).to.be.closeTo(0.65, 0.05);
                    expect(await ctx.state('devices.phone_test.NSPanel_Kueche.rssi')).to.equal(-60);
                    expect(await ctx.state('devices.phone_test.NSPanel_Kueche.friendlyRoomName')).to.equal(
                        'NSPanel Küche',
                    );
                    expect(ctx.panels[0].action(TV)).to.equal(0);
                    expect(await ctx.ids('devices.name')).to.deep.equal([]);
                    expect([...ctx.second.clients]).to.include('espresense.0_panels');
                });

                it('beacon of a panel: the other panel hears it like a node', async function () {
                    this.timeout(40000);
                    expect(ctx.panels[0].cfg.adv).to.equal(30);
                    expect(ctx.panels[1].cfg).to.not.have.property('adv');
                    const air = ctx.air;
                    const beacon = ad(0xff, `4c0002156e6c75692d626c652d70616e656c7631${KITCHEN.slice(4)}c5`);
                    ctx.air = panels => {
                        air(panels);
                        panels[1].advertise('c000000000031', -70, beacon);
                    };
                    await ctx.until(
                        async () => (await ctx.state('devices.node_NSPanel_Kueche.NSPanel_Flur.rawRssi')) === -70,
                        'beacon',
                    );
                    expect(await ctx.state('devices.node_NSPanel_Kueche.NSPanel_Flur.friendlyRoomName')).to.equal(
                        'NSPanel Flur',
                    );
                    expect(await ctx.state('devices.node_NSPanel_Kueche.room')).to.equal(undefined);
                    expect((await ctx.ids('devices.')).filter(id => id.includes('iBeacon'))).to.deep.equal([]);
                    ctx.air = air;
                });

                it('states of a panel room and of the panel', async function () {
                    this.timeout(20000);
                    await ctx.until(
                        async () => (await ctx.state('rooms.NSPanel_Kueche.status')) === 'online',
                        'status online',
                    );
                    await sleep(1500);
                    const ids = await ctx.ids('rooms.NSPanel_Kueche.');
                    const names = ids.map(i => i.split('.').slice(2).join('.'));
                    expect(names).to.include.members([
                        'status',
                        'unreach',
                        'absorption',
                        'rx_offset_rssi',
                        'max_distance',
                        'max_distance_ioBroker',
                        'positionsArray',
                        'telemetry.ip',
                        'occupancy',
                    ]);
                    for (const name of ['restart', 'update', 'enroll', 'telemetry.ver']) {
                        expect(names).to.not.include(name);
                    }
                    expect(await ctx.state(`scanners.${KITCHEN}.room`)).to.equal('NSPanel_Kueche');
                    expect(await ctx.state(`scanners.${KITCHEN}.scanning`)).to.equal(true);
                    expect(await ctx.state(`scanners.${KITCHEN}.configConfirmed`)).to.equal(true);
                    expect(await ctx.state('scanners.epoch')).to.equal(ctx.panels[0].cfg.e);
                });

                it('settings of the room take effect without MQTT', async function () {
                    this.timeout(30000);
                    await ctx.harness.states.setStateAsync(`${NS}.rooms.NSPanel_Kueche.rx_offset_rssi`, {
                        val: 5,
                        ack: false,
                    });
                    await ctx.until(
                        async () => (await ctx.state('devices.phone_test.NSPanel_Kueche.rssi')) === -55,
                        'offset',
                    );
                    expect(await ctx.state('devices.phone_test.NSPanel_Kueche.rawRssi')).to.equal(-60);
                    expect(
                        (await ctx.harness.states.getStateAsync(`${NS}.rooms.NSPanel_Kueche.rx_offset_rssi`)).ack,
                    ).to.equal(true);
                });

                it('device search: hits without objects, strongest first, ends', async function () {
                    this.timeout(60000);
                    const start = await ctx.send('panelSearchStart', { seconds: 12 });
                    expect(start.active).to.equal(true);
                    let result;
                    await ctx.until(async () => {
                        result = await ctx.send('panelSearchGet', {});
                        return result.hits.length >= 2 && ctx.panels[0].action(TV) === 1;
                    }, 'hits');
                    expect(result.hits[0]).to.include({ id: 'name:test-tv', name: 'Test TV', selected: false });
                    expect(result.hits[0].panel).to.equal('NSPanel Küche');
                    expect(result.hits[1]).to.include({ id: 'phone:test', kind: 'irk', selected: true });
                    expect(JSON.stringify(result)).to.not.include(IRK);
                    await ctx.until(() => ctx.panels[0].action(TV) === 0, 'end of the search');
                    expect((await ctx.send('panelSearchGet', {})).active).to.equal(false);
                    expect(await ctx.ids('devices.name')).to.deep.equal([]);
                    expect(String(await ctx.state('deviceDB'))).to.not.include('test-tv');
                });

                it('the selection for real nodes still works', async () => {
                    const devices = await ctx.send('getDevices', { id: '' });
                    const phone = devices.find(d => d.value === 'phone:test');
                    expect(phone).to.include({ label: 'Mein iPhone' });
                    expect(phone.received).to.be.a('boolean');
                    const rooms = await ctx.send('panelRooms', { load: true });
                    expect(rooms.native.panels.map(p => p.mac).sort()).to.deep.equal([KITCHEN, HALL]);
                });

                it('calibration uses the weighted medians of the panel', async function () {
                    this.timeout(70000);
                    let config;
                    ctx.node.on('message', (_t, p) => (config = JSON.parse(p.toString())));
                    await ctx.harness.states.setStateAsync(`${NS}.devices.phone_test.NSPanel_Kueche.calibrate2m`, {
                        val: true,
                        ack: false,
                    });
                    await sleep(1000);
                    await ctx.node.subscribeAsync('espresense/settings/+/config');
                    await ctx.until(() => config?.['rssi@1m'] !== undefined, 'rssi@1m', 60000);
                    // median -60 + offset 5, absorption 2.7, 2 m
                    expect(config).to.deep.equal({ id: 'phone:test', name: 'Test iPhone', 'rssi@1m': -47 });
                });

                it('outage of the broker: nobody becomes not_home', async function () {
                    this.timeout(90000);
                    const port = ctx.second.port;
                    const cert = certificate();
                    await ctx.second.stop();
                    const end = Date.now() + 40000;
                    let restarted = false;
                    while (Date.now() < end) {
                        // longer than unseenTime and the 30 s of the room assignment without new values
                        if (!restarted && Date.now() > end - 4000) {
                            restarted = true;
                            ctx.second = await startBroker(cert, port);
                        }
                        expect(await ctx.state('devices.phone_test.room')).to.equal('NSPanel_Kueche');
                        expect(await ctx.state('devices.phone_test.presense')).to.equal(true);
                        await sleep(500);
                    }
                    await ctx.until(
                        async () => (await ctx.state('rooms.NSPanel_Kueche.status')) === 'online',
                        'online again',
                    );
                    const before = (await ctx.harness.states.getStateAsync(`${NS}.devices.phone_test.roomDistance`))
                        .val;
                    expect(before).to.be.a('number');
                });

                it('device gone: not_home', async function () {
                    this.timeout(120000);
                    ctx.air = () => {};
                    await ctx.until(
                        async () => (await ctx.state('devices.phone_test.room')) === 'not_home',
                        'not_home',
                        110000,
                    );
                });
            },
        );

        panelSuite(suite, 'panels: scanner never switched on', { panelsScanner: false }, ctx => {
            it('fresh instance: never sends anything below nlui-ble/, refuses the search', async function () {
                this.timeout(120000);
                ctx.panels[0].receive('cfg', JSON.stringify({ v: 1, e: 5, on: 1 }));
                ctx.air = ([kitchen]) => kitchen.advertise(TV, -50, NAME_TV);
                await ctx.until(
                    async () => (await ctx.state('rooms.NSPanel_Kueche.status')) === 'online',
                    'panel online',
                );
                expect(await ctx.send('panelSearchStart', { seconds: 10 })).to.deep.equal({
                    error: 'panelError_scannerOff',
                });
                await sleep(10000);
                // occasions on which an active adapter sends cfg: changed devices, new connection
                await ctx.node.publishAsync('espresense/settings/name:test-tv/config', JSON.stringify({ id: 'tv' }));
                await sleep(12000);
                const sent = [...ctx.second.sent];
                const { port } = ctx.second;
                await ctx.second.stop();
                ctx.second = await startBroker(certificate(), port);
                await ctx.until(() => ctx.second.clients.has('espresense.0_panels'), 'connected again');
                await sleep(15000);
                sent.push(...ctx.second.sent);
                // the list contains everything this adapter published on the broker of the panels
                expect(sent).to.deep.equal([]);
                expect(await ctx.state('scanners.epoch')).to.equal(undefined);
                expect(ctx.panels[0].cfg.e).to.equal(5);
            });

            it('access from a simulated NSPanel adapter', async function () {
                this.timeout(60000);
                const source = 'nspanel-lovelace-ui.0';
                const from = `system.adapter.${source}`;
                expect(await ctx.send('panelAccess', { instance: source })).to.deep.equal({
                    error: 'panelAccess_notRunning',
                });
                await ctx.harness.objects.setObjectAsync(from, {
                    type: 'instance',
                    common: { name: 'nspanel-lovelace-ui', enabled: false },
                    native: {},
                });
                await ctx.harness.states.setStateAsync(`${from}.alive`, { val: true, ack: true });
                // an old version does not answer
                const started = Date.now();
                expect(await ctx.send('panelAccess', { instance: source })).to.deep.equal({
                    error: 'panelAccess_noAnswer',
                });
                expect(Date.now() - started).to.be.lessThan(15000);

                const requests = [];
                let answer = { error: 'locked', message: 'Not allowed' };
                await ctx.harness.states.subscribeMessage(from);
                ctx.harness.on('stateChange', (id, obj) => {
                    if (id === `messagebox.${from}` && obj?.command === 'getMqttAccess') {
                        requests.push(obj.message);
                        ctx.harness.states.pushMessage(obj.from, {
                            command: obj.command,
                            message: answer,
                            from,
                            callback: { ...obj.callback, ack: true },
                        });
                    }
                });
                expect(await ctx.send('panelAccess', { instance: source })).to.deep.equal({
                    error: 'panelAccess_locked',
                });
                answer = {
                    ok: true,
                    host: '127.0.0.1',
                    hosts: ['127.0.0.1'],
                    port: 8883,
                    tls: true,
                    rejectUnauthorized: false,
                    username: 'espresense.0',
                    password: PANEL_PASSWORD,
                    topics: ['nlui-ble/#'],
                };
                const result = await ctx.send('panelAccess', { instance: source });
                expect(result.result).to.equal('panelAccess_ok');
                expect(result.native).to.include({ panelsPassword: PANEL_PASSWORD, panelsVerifyTls: false });
                expect(requests.at(-1)).to.deep.equal({ iam: 'espresense.0' });
            });
        });

        panelSuite(
            suite,
            'scanners with their own firmware on the connection of the adapter',
            {
                selectedDevices: [{ id: 'phone:test', name: 'Mein iPhone' }],
                panelsEnabled: false,
                panelsOwnFirmware: true,
                panelsIp: '',
            },
            ctx => {
                it('device appears with its room, without a second connection', async function () {
                    this.timeout(60000);
                    ctx.air = ([kitchen, hall]) => {
                        kitchen.advertise(rpa('400001'), -60, APPLE);
                        hall.advertise(rpa('400001'), -85, APPLE);
                    };
                    // the room of the earlier run stays, it was stored below panels.* up to 2.1
                    await ctx.until(
                        async () => (await ctx.state('devices.phone_test.room')) === 'Kueche_alt',
                        'room of the phone',
                    );
                    expect(await ctx.state('info.scannerConnection')).to.equal(true);
                    expect(await ctx.state(`scanners.${KITCHEN}.room`)).to.equal('Kueche_alt');
                    expect(await ctx.state(`scanners.${HALL}.room`)).to.equal('NSPanel_Flur');
                    await ctx.until(
                        async () => (await ctx.state(`scanners.${KITCHEN}.configConfirmed`)) === true,
                        'configuration confirmed',
                    );
                    expect(await ctx.state('scanners.epoch')).to.equal(ctx.panels[0].cfg.e);
                    expect([...ctx.second.clients]).to.deep.equal([]);
                });

                it('the states from before 2.1 are gone', async function () {
                    this.timeout(20000);
                    expect(await ctx.ids('panels')).to.deep.equal([]);
                    expect(await ctx.ids('info.panelConnection')).to.deep.equal([]);
                    expect(await ctx.harness.objects.getObjectAsync(`${NS}.panels`)).to.be.not.ok;
                });

                it('offline by the last will on the connection of the adapter', async function () {
                    this.timeout(40000);
                    await ctx.until(async () => (await ctx.state(`scanners.${HALL}.online`)) === true, 'online');
                    // no reconnect: the broker publishes the last will, and it stays
                    ctx.panels[1].client.options.reconnectPeriod = 0;
                    ctx.panels[1].client.stream.destroy();
                    await ctx.until(async () => (await ctx.state(`scanners.${HALL}.online`)) === false, 'offline');
                });
            },
            {
                shared: true,
                prepare: async ctx => {
                    const old = {
                        type: 'state',
                        common: { name: 'x', type: 'string', role: 'text', read: true, write: false },
                        native: {},
                    };
                    await ctx.harness.objects.setObjectAsync(`${NS}.panels`, {
                        type: 'folder',
                        common: { name: 'x' },
                        native: {},
                    });
                    await ctx.harness.objects.setObjectAsync(`${NS}.panels.${KITCHEN}`, {
                        type: 'device',
                        common: { name: 'x' },
                        native: {},
                    });
                    await ctx.harness.objects.setObjectAsync(`${NS}.panels.${KITCHEN}.room`, old);
                    await ctx.harness.states.setStateAsync(`${NS}.panels.${KITCHEN}.room`, {
                        val: 'Kueche_alt',
                        ack: true,
                    });
                    await ctx.harness.objects.setObjectAsync(`${NS}.info.panelConnection`, {
                        ...old,
                        common: { ...old.common, type: 'boolean' },
                    });
                },
            },
        );

        suite('panels: connection disabled', getHarness => {
            it('nothing of the panels appears', async function () {
                this.timeout(90000);
                const harness = getHarness();
                const broker = await startBroker();
                try {
                    await harness.changeAdapterConfig('espresense', {
                        native: {
                            MQTTUseServer: false,
                            MQTTServerIp: '127.0.0.1',
                            MQTTServerPort: broker.port,
                            MQTTUsername: '',
                            MQTTPassword: '',
                            nodeTuning: '',
                            MQTTHandleInterval: 0,
                        },
                    });
                    await harness.startAdapterAndWait();
                    await sleep(8000);
                    const res = await harness.objects.getObjectViewAsync('system', 'state', {
                        startkey: `${NS}.`,
                        endkey: `${NS}.\u9999`,
                    });
                    expect(res.rows.map(r => r.id).filter(id => /panel|scanner/i.test(id))).to.deep.equal([]);
                    expect([...broker.clients].filter(c => c.includes('panels'))).to.deep.equal([]);
                    expect(harness.didAdapterStop()).to.equal(false);
                } finally {
                    await broker.stop();
                }
            });
        });
    },
});
