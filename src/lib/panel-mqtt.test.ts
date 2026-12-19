import { expect } from 'chai';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';
import { DeviceDirectory } from './ble-identify';
import { defaultPanelOptions, PanelManager } from './panel-manager';
import { PanelConnection, type PanelConnectionOptions } from './panel-mqtt';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PanelSimulator } = require('../../test/panel-simulator.js');

const BEACON = 'c000000000011';
const IBEACON = `1aff4c000215${'00112233445566778899aabbccddeeff'}00010002c5`;
const IBEACON_ID = 'iBeacon:00112233-4455-6677-8899-aabbccddeeff-1-2';
const GUEST = { username: 'espresense.0', password: 'guest-password' };
const CLIENT_ID = 'espresense.0_panels';

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
async function until(check: () => boolean, what: string, ms = 8000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) {
            throw new Error(`timeout: ${what}`);
        }
        await sleep(20);
    }
}

/**
 * Self-signed certificate, made for every run.
 *
 * @returns key and certificate; undefined without openssl
 */
function certificate(): { key: Buffer; cert: Buffer } | undefined {
    const dir = mkdtempSync(join(tmpdir(), 'espresense-tls-'));
    try {
        const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
        const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test'];
        execFileSync('openssl', [...args, '-keyout', key, '-out', cert], { stdio: 'ignore' });
        return { key: readFileSync(key), cert: readFileSync(cert) };
    } catch {
        return undefined;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** Broker with the rules the NSPanel adapter has for a guest */
class TestBroker {
    aedes!: Aedes;
    server!: Server;
    port = 0;
    denied: string[] = [];
    guestSent: string[] = [];
    guestWill: boolean[] = [];
    clientIds: string[] = [];
    logins = 0;

    constructor(private readonly tls: { key: Buffer; cert: Buffer } | undefined) {}

    async start(): Promise<void> {
        this.aedes = await Aedes.createBroker();
        const isGuest = (client: any): boolean => !!client?.guest;
        this.aedes.preConnect = (_client, packet, done) => {
            if (packet.username === GUEST.username) {
                this.guestWill.push(!!packet.will);
            }
            done(null, true);
        };
        this.aedes.authenticate = (client: any, user, password, done) => {
            client.guest = user === GUEST.username;
            if (client.guest) {
                this.logins++;
            }
            const ok = user === 'panel' || (client.guest && password?.toString() === GUEST.password);
            done(null, ok);
        };
        this.aedes.authorizePublish = (client, packet, done) => {
            if (isGuest(client)) {
                this.guestSent.push(packet.topic);
            }
            done(isGuest(client) && !packet.topic.startsWith('nlui-ble/') ? new Error('denied') : null);
        };
        this.aedes.authorizeSubscribe = (client, sub, done) => {
            const allowed =
                sub.topic.startsWith('nlui-ble/') || (!/[+#]/.test(sub.topic) && sub.topic.endsWith('/tele/LWT'));
            if (isGuest(client) && !allowed) {
                this.denied.push(sub.topic);
                done(null, null);
                return;
            }
            done(null, sub);
        };
        this.aedes.on('client', client => this.clientIds.push(client.id));
        this.server = this.tls ? createTlsServer(this.tls, this.aedes.handle) : createTcpServer(this.aedes.handle);
        await new Promise<void>(r => {
            this.server.listen(this.port, '127.0.0.1', r);
        });
        this.port = (this.server.address() as AddressInfo).port;
    }
    async stop(): Promise<void> {
        await new Promise<void>(r => {
            this.aedes.close(() => r());
        });
        await new Promise<void>(r => {
            this.server.close(() => r());
        });
    }
}

const tls = certificate();

for (const secure of [false, true]) {
    describe(`panel connection over ${secure ? 'TLS with a self-signed certificate' : 'TCP'}`, function () {
        this.timeout(30000);
        let broker: TestBroker;
        let panelClient: mqtt.MqttClient;
        let panel: any;
        let connection: PanelConnection | undefined;
        let manager: PanelManager | undefined;
        let log: string[];
        let emitted: { topic: string; message: unknown }[];
        let states: Record<string, unknown>;
        let clock: NodeJS.Timeout;
        let epoch = 0;

        const gotDevice = (): boolean => emitted.some(e => e.topic === `espresense/devices/${IBEACON_ID}/Raum1`);

        const startAdapter = (over: Partial<PanelConnectionOptions> = {}): void => {
            const add =
                (level: string) =>
                (text: string): void => {
                    log.push(`${level}: ${text}`);
                };
            const logger = { debug: add('debug'), info: add('info'), warn: add('warn') };
            const created = new PanelManager(
                {
                    log: logger,
                    publish: (t, p, r) => connection?.publish(t, p, r),
                    requestInfo: mac => connection?.requestInfo(mac),
                    watchLwt: t => connection?.watchLwt(t),
                    emit: (topic, message) => emitted.push({ topic, message }),
                    calibrationValue: () => {},
                    prepareRoom: (_m, name) =>
                        Promise.resolve({ room: name, settings: { absorption: 2.7, rxOffset: 0, maxDistance: 0 } }),
                    setPanelState: (_mac, key, value) => {
                        states[key] = value;
                    },
                    saveEpoch: e => {
                        epoch = e;
                    },
                },
                { ...defaultPanelOptions, scanner: true, selected: new Set([IBEACON_ID]) },
                new DeviceDirectory(),
                epoch,
            );
            manager = created;
            connection = new PanelConnection(
                {
                    host: '127.0.0.1',
                    port: broker.port,
                    ...GUEST,
                    tls: secure,
                    rejectUnauthorized: false,
                    clientId: CLIENT_ID,
                    ...over,
                },
                {
                    log: logger,
                    onConnected: () => created.onConnected(),
                    onDisconnected: () => created.onDisconnected(),
                    onMessage: (t, p, r) => created.onMessage(t, p, r),
                },
            );
            created.start();
        };

        before(function () {
            if (secure && !tls) {
                this.skip();
            }
        });
        beforeEach(async () => {
            log = [];
            emitted = [];
            states = {};
            epoch = 0;
            manager = undefined;
            broker = new TestBroker(secure ? tls : undefined);
            await broker.start();
            panel = new PanelSimulator({
                mac: 'aa0000000001',
                name: 'Raum1',
                now: Date.now,
                send: (topic: string, payload: string, retain: boolean) => {
                    if (panelClient.connected) {
                        panelClient.publish(topic, payload, { retain });
                    }
                },
            });
            panelClient = mqtt.connect({
                protocol: secure ? 'mqtts' : 'mqtt',
                host: '127.0.0.1',
                port: broker.port,
                username: 'panel',
                password: 'x',
                rejectUnauthorized: false,
                reconnectPeriod: 300,
                will: { topic: panel.lwt, payload: Buffer.from('Offline'), qos: 0, retain: true },
            });
            panelClient.on('error', () => {});
            panelClient.on('connect', () => {
                panelClient.subscribe(['nlui-ble/aa0000000001/cfg', 'nlui-ble/aa0000000001/rule']);
                panel.online();
            });
            panelClient.on('message', (topic, payload) => panel.receive(topic.split('/')[2], payload.toString()));
            clock = setInterval(() => {
                panel.advertise(BEACON, -70, IBEACON);
                panel.step();
                manager?.tick();
            }, 200);
            await until(() => panelClient.connected, 'panel connected');
        });
        afterEach(async () => {
            clearInterval(clock);
            connection?.destroy();
            connection = undefined;
            panelClient.end(true);
            await broker.stop();
        });

        it('whole way: info, cfg, new, rule, rssi, device; only allowed topics, no last will', async () => {
            startAdapter();
            await until(gotDevice, 'device');
            await until(() => states.online === true && states.configConfirmed === true, 'panel online');
            expect(broker.denied).to.deep.equal([]);
            expect(broker.guestSent.length).to.be.greaterThan(0);
            expect(broker.guestSent.filter(t => !/^nlui-ble\/aa0000000001\/(cfg|rule)$/.test(t))).to.deep.equal([]);
            expect(broker.guestWill).to.not.include(true);
            expect(broker.clientIds).to.include(CLIENT_ID);
            expect(log.filter(l => l.startsWith('warn'))).to.deep.equal([]);
            expect(log.join('\n')).to.not.include(GUEST.password);
        });

        it('the last will marks the panel as offline, also after a reconnect of the adapter', async () => {
            startAdapter();
            await until(() => states.online === true, 'online');
            (connection as any).client.stream.destroy();
            await until(() => states.online === false, 'connection lost');
            await until(() => states.online === true, 'connection back');
            panelClient.stream.destroy();
            await until(() => states.online === false, 'offline');
            await until(() => states.online === true, 'online again');
        });

        it('a refused last will subscription does not disturb anything', async () => {
            panel.lwt = 'other/topic';
            panel.sendInfo();
            startAdapter();
            await until(gotDevice, 'device');
            expect(broker.denied).to.include('other/topic');
            expect(states.online).to.equal(true);
            expect(log.filter(l => l.includes('refused')).length).to.equal(1);
            await sleep(500);
            expect(broker.logins).to.equal(1);
        });

        it('restart of the adapter: new epoch, data goes on', async () => {
            startAdapter();
            await until(gotDevice, 'device');
            const before = epoch;
            connection?.destroy();
            await sleep(300);
            emitted = [];
            startAdapter();
            await until(gotDevice, 'device after restart');
            expect(epoch).to.be.greaterThan(before);
            await until(() => panel.cfg.e === epoch, 'new epoch');
        });

        it('outage of the broker, which also forgets its retained messages', async () => {
            startAdapter();
            await until(gotDevice, 'device');
            const reading = Date.now();
            await broker.stop();
            await until(() => states.online === false, 'offline');
            expect(manager?.holdBonus('Raum1', reading, 1000)).to.be.greaterThan(50000);
            await sleep(700);
            emitted = [];
            await broker.start();
            await until(gotDevice, 'device after outage', 15000);
            expect(states.online).to.equal(true);
            expect(panel.cfg.e).to.equal(epoch);
            expect(log.filter(l => l.startsWith('warn')).length).to.be.at.most(1);
        });

        it('wrong login: one warning with a hint, no repetition every few seconds', async () => {
            startAdapter({ password: 'wrong-password' });
            await sleep(5000);
            const warnings = log.filter(l => l.startsWith('warn'));
            expect(warnings).to.have.length(1);
            expect(warnings[0]).to.include('get a new access');
            expect(log.join('\n')).to.not.include('wrong-password');
            expect(broker.logins).to.equal(1);
        });

        if (secure) {
            it('certificate check switched on: refused with a hint', async () => {
                startAdapter({ rejectUnauthorized: true });
                await until(() => log.some(l => l.startsWith('warn')), 'warning');
                expect(log.find(l => l.startsWith('warn'))).to.include('certificate');
                expect(broker.logins).to.equal(0);
            });
        }
    });
}
