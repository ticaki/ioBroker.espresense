import { expect } from 'chai';
import { createCipheriv } from 'node:crypto';
import { DeviceDirectory } from './ble-identify';
import {
    buildRuleMessages,
    defaultPanelOptions,
    panelBeaconKey,
    panelBeaconS,
    panelReportMs,
    PANEL_BEACON_UUID,
    PanelManager,
    type PanelHost,
    type PanelOptions,
} from './panel-manager';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PanelSimulator } = require('../../test/panel-simulator.js');

/** made-up key and addresses */
const IRK = '000102030405060708090a0b0c0d0e0f';
const BEACON = 'c00000000001' + '1';
const TV = 'c00000000002' + '1';
const MACS = ['aa0000000001', 'aa0000000002'];

/**
 * Resolvable address of the test key.
 *
 * @param prand first three bytes, the top bits have to be 01
 * @returns address key
 */
function rpa(prand: string): string {
    const cipher = createCipheriv('aes-128-ecb', Buffer.from(IRK, 'hex'), null);
    const hash = cipher
        .update(Buffer.from('00'.repeat(13) + prand, 'hex'))
        .subarray(13)
        .toString('hex');
    return `${prand}${hash}1`;
}

const ad = (type: number, data: string): string =>
    (data.length / 2 + 1).toString(16).padStart(2, '0') + type.toString(16).padStart(2, '0') + data;
const name = (s: string): string => ad(0x09, Buffer.from(s).toString('hex'));
const APPLE = ad(0xff, '4c0010050000000000');
const IBEACON = ad(0xff, `4c000215${'00112233445566778899aabbccddeeff'}00010002c5`);
const IBEACON_ID = 'iBeacon:00112233-4455-6677-8899-aabbccddeeff-1-2';

/** Broker, clock and panels in memory */
class World {
    time = 1_800_000_000_000;
    log: string[] = [];
    emitted: { topic: string; message: any; t: number }[] = [];
    states: Record<string, unknown> = {};
    epoch = 0;
    calibration: [string, string, number, number][] = [];
    retained = new Map<string, string>();
    connected = true;
    /** drop messages of the adapter to the panels */
    drop: (topic: string, retain: boolean) => boolean = () => false;
    panels: any[];
    manager!: PanelManager;
    sent: { topic: string; payload: string; retain: boolean }[] = [];
    directory!: DeviceDirectory;
    nodes: string[] = [];
    air: () => void = () => {};

    constructor(count = 1) {
        this.panels = MACS.slice(0, count).map(
            (mac, i) =>
                new PanelSimulator({
                    mac,
                    name: `Raum${i + 1}`,
                    now: () => this.time,
                    send: (topic: string, payload: string, retain: boolean) => {
                        if (retain) {
                            this.retained.set(topic, payload);
                        }
                        if (this.connected) {
                            this.manager?.onMessage(topic, payload, false);
                        }
                    },
                }),
        );
    }

    async startAdapter(options: Partial<PanelOptions> = {}, requested = new Set<string>()): Promise<void> {
        this.directory = new DeviceDirectory();
        const add =
            (level: string) =>
            (text: string): void => {
                this.log.push(`${level}: ${text}`);
            };
        const host: PanelHost = {
            log: { debug: add('debug'), info: add('info'), warn: add('warn') },
            publish: (topic, payload, retain) => {
                if (!this.connected) {
                    return;
                }
                this.sent.push({ topic, payload, retain });
                if (retain) {
                    this.retained.set(topic, payload);
                }
                if (!this.drop(topic, retain)) {
                    const [, mac, kind] = topic.split('/');
                    this.panels.find(p => p.mac === mac)?.receive(kind, payload);
                }
            },
            requestInfo: mac => {
                const info = this.retained.get(`nlui-ble/${mac}/info`);
                if (info) {
                    this.manager.onMessage(`nlui-ble/${mac}/info`, info, true);
                }
            },
            watchLwt: topic => {
                const lwt = this.retained.get(topic);
                if (lwt) {
                    this.manager.onMessage(topic, lwt, true);
                }
            },
            emit: (topic, message) => this.emitted.push({ topic, message, t: this.time }),
            value: (device, room, v) => this.calibration.push([device, room, v.rssi, v.n]),
            prepareRoom: (_mac, suggested) =>
                Promise.resolve(
                    this.nodes.includes(suggested)
                        ? undefined
                        : { room: suggested, settings: { absorption: 2.7, rxOffset: 0, maxDistance: 0 } },
                ),
            setPanelState: (mac, key, value) => {
                this.states[`${mac}.${key}`] = value;
            },
            saveEpoch: epoch => {
                this.epoch = epoch;
            },
        };
        this.manager = new PanelManager(
            host,
            { ...defaultPanelOptions, ...options },
            this.directory,
            this.epoch,
            requested,
            () => this.time,
        );
        this.manager.onConnected();
        this.replay();
        this.manager.start();
        await this.settle();
    }

    /** the broker delivers what it has stored */
    replay(): void {
        for (const [topic, payload] of [...this.retained]) {
            this.manager.onMessage(topic, payload, true);
        }
    }

    async settle(): Promise<void> {
        for (let i = 0; i < 5; i++) {
            await Promise.resolve();
        }
    }

    async run(seconds: number): Promise<void> {
        for (let i = 0; i < seconds; i++) {
            this.time += 1000;
            this.air();
            this.panels.forEach(p => p.step());
            this.manager.tick();
            await this.settle();
        }
    }

    devices(id?: string): { topic: string; message: any; t: number }[] {
        return this.emitted.filter(e => e.topic.startsWith(`espresense/devices/${id ? `${id}/` : ''}`));
    }
    rules(): [string, number, number][] {
        return this.sent.filter(s => s.topic.endsWith('/rule')).flatMap(s => JSON.parse(s.payload).r);
    }
}

async function world(options: Partial<PanelOptions> = {}, count = 1): Promise<World> {
    const w = new World(count);
    w.panels.forEach(p => p.online());
    await w.startAdapter({ scanner: true, ...options });
    return w;
}

describe('panel-manager: decisions', () => {
    it('only selected devices are reported, everything else is filtered on the panel', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        const rotating = '4400000000011';
        w.air = () => {
            w.panels[0].advertise(BEACON, -70, IBEACON);
            w.panels[0].advertise(TV, -60, name('TV'));
            w.panels[0].advertise(rotating, -60, '020106');
        };
        await w.run(20);
        expect(w.panels[0].action(BEACON)).to.equal(1);
        expect(w.panels[0].action(TV)).to.equal(0);
        const rules = w.rules();
        expect(rules).to.deep.include([BEACON, 1, 0]);
        expect(rules).to.deep.include([TV, 0, 0]);
        expect(rules).to.deep.include([rotating, 0, 3600]);
        expect(w.devices().length).to.be.greaterThan(2);
        expect(w.devices().every(d => d.topic === `espresense/devices/${IBEACON_ID}/Raum1`)).to.equal(true);
        const message = w.devices().at(-1)?.message;
        expect(message).to.deep.include({
            mac: 'c00000000001',
            id: IBEACON_ID,
            'rssi@1m': -59,
            rssi: -70,
            rawRssi: -70,
            rssiVar: 0,
            var: 0,
            distance: 2.56,
            int: 1000,
        });
        expect(message).to.not.have.property('close');
        expect(message).to.not.have.property('name');
    });

    it('empty selection: nothing is reported', async () => {
        const w = await world();
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(30);
        expect(w.panels[0].action(BEACON)).to.equal(0);
        expect(w.devices()).to.have.length(0);
    });

    it('the selection is compared with the alias, exactly', async () => {
        const w = await world({ selected: new Set(['phone:tim']) });
        w.directory.set(`irk:${IRK}`, { id: 'phone:tim', name: 'iPhone Tim' });
        w.directory.set('name:tv', { id: 'phone:tim2' });
        w.air = () => {
            w.panels[0].advertise(rpa('400001'), -70, APPLE);
            w.panels[0].advertise(TV, -60, name('TV'));
        };
        await w.run(10);
        expect(w.panels[0].action(rpa('400001'))).to.equal(1);
        expect(w.panels[0].action(TV)).to.equal(0);
        expect(w.devices().at(-1)?.message).to.include({ id: 'phone:tim', name: 'iPhone Tim' });
        expect(w.log.join('\n')).to.not.include(IRK);
        expect(w.sent.map(s => s.payload).join()).to.not.include(IRK);
    });

    it('weak signals of selected devices are never ignored', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        w.air = () => w.panels[0].advertise(BEACON, -99, IBEACON);
        await w.run(10);
        expect(w.panels[0].action(BEACON)).to.equal(1);
        expect(w.devices().length).to.be.greaterThan(0);
    });

    it('a later packet improves the id on all panels', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) }, 2);
        w.air = () => w.panels.forEach(p => p.advertise(BEACON, -70, name('Tag')));
        await w.run(5);
        expect(w.panels.map(p => p.action(BEACON))).to.deep.equal([0, 0]);
        // only the first panel hears the other packet
        w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(2);
        expect(w.panels.map(p => p.action(BEACON))).to.deep.equal([1, 1]);
    });

    it('messages stay below 1000 bytes', () => {
        const rules = Array.from({ length: 512 }, (_, i): [string, number, number] => [
            `${i.toString(16).padStart(12, '0')}1`,
            0,
            3600,
        ]);
        const messages = buildRuleMessages(1800000000, rules);
        expect(Math.max(...messages.map(m => Buffer.byteLength(m)))).to.be.within(900, 1000);
        expect(messages.flatMap(m => JSON.parse(m).r)).to.deep.equal(rules);
        expect(buildRuleMessages(1, [])).to.deep.equal([]);
    });
});

describe('panel-manager: scanner switch', () => {
    it('never switched on: only listens, but shows the values other programs ask for', async () => {
        const w = new World();
        w.panels[0].online();
        w.panels[0].receive('cfg', JSON.stringify({ v: 1, e: 5, on: 1 }));
        await w.startAdapter({ scanner: false, selected: new Set([IBEACON_ID]) });
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(3);
        w.panels[0].receive('rule', JSON.stringify({ e: 5, r: [[BEACON, 1, 0]] }));
        await w.run(400);
        w.directory.set('x', { id: 'y' });
        w.manager.devicesChanged();
        w.manager.onDisconnected();
        w.manager.onConnected();
        await w.run(100);
        expect(w.sent).to.deep.equal([]);
        expect(w.devices().length).to.be.greaterThan(10);
        expect(w.manager.startSearch(300)).to.equal('scannerOff');
        expect(w.sent).to.deep.equal([]);
    });

    it('switching off sends on:0 once, retained, and nothing after the next start', async () => {
        const w = await world();
        await w.run(5);
        expect(w.states[`${MACS[0]}.scannerRequested`]).to.equal(true);
        expect(w.panels[0].cfg).to.include({ on: 1, v: 1 });
        const epoch = w.panels[0].cfg.e;
        w.sent = [];
        await w.startAdapter({ scanner: false }, new Set(MACS.slice(0, 1)));
        await w.run(130);
        expect(w.sent).to.have.length(1);
        expect(w.sent[0].retain).to.equal(true);
        const cfg = JSON.parse(w.sent[0].payload);
        expect(cfg.on).to.equal(0);
        expect(cfg.e).to.be.greaterThan(epoch);
        expect(w.states[`${MACS[0]}.scannerRequested`]).to.equal(false);
        w.sent = [];
        await w.startAdapter({ scanner: false });
        await w.run(130);
        expect(w.sent).to.deep.equal([]);
    });

    it('on:0 is repeated without retain if the panel goes on scanning, at most three times', async () => {
        const w = await world();
        await w.run(5);
        w.sent = [];
        w.drop = () => true;
        await w.startAdapter({ scanner: false }, new Set(MACS.slice(0, 1)));
        await w.run(600);
        expect(w.sent.map(s => s.retain)).to.deep.equal([true, false, false, false]);
    });
});

describe('panel-manager: epoch and lost messages', () => {
    it('the epoch rises over restarts, also if the clock was set back', async () => {
        const w = await world();
        const first = w.panels[0].cfg.e;
        expect(first).to.equal(Math.floor(w.time / 1000));
        w.time -= 1_000_000;
        await w.startAdapter({ scanner: true });
        expect(w.panels[0].cfg.e).to.equal(first + 1);
    });

    it('a lost retained cfg is sent again without retain', async () => {
        const w = new World();
        w.panels[0].online();
        w.drop = (topic, retain) => topic.endsWith('/cfg') && retain;
        await w.startAdapter({ scanner: true });
        expect(w.panels[0].cfg).to.equal(undefined);
        await w.run(130);
        expect(w.panels[0].cfg.on).to.equal(1);
        const cfgs = w.sent.filter(s => s.topic.endsWith('/cfg'));
        expect(cfgs.map(c => c.retain)).to.deep.equal([true, false]);
    });

    it('a wrong epoch leads to a new cfg, its values are used but not answered', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(5);
        // another program takes over
        w.panels[0].cfg = { ...w.panels[0].cfg, e: 3 };
        w.sent = [];
        const before = w.devices().length;
        await w.run(4);
        expect(w.rules()).to.deep.equal([]);
        expect(w.devices().length).to.be.greaterThan(before);
        await w.run(10);
        expect(w.panels[0].cfg.e).to.equal(w.epoch);
        expect(w.states[`${MACS[0]}.configConfirmed`]).to.equal(true);
    });

    it('changes of device settings are collected into one new epoch', async () => {
        const w = await world({ selected: new Set(['phone:tim']) });
        w.air = () => w.panels[0].advertise(rpa('400001'), -70, APPLE);
        await w.run(5);
        expect(w.panels[0].action(rpa('400001'))).to.equal(0);
        const count = w.panels[0].cfgs.length;
        for (const key of ['a', 'b', `irk:${IRK}`]) {
            w.directory.set(key, { id: 'phone:tim' });
            w.manager.devicesChanged();
            await w.run(1);
        }
        await w.run(6);
        expect(w.panels[0].cfgs.length).to.equal(count + 1);
        expect(w.panels[0].action(rpa('400001'))).to.equal(1);
    });

    it('reports without a known packet: the panel is asked for all packets', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        await w.run(2);
        w.manager.onMessage(
            `nlui-ble/${MACS[0]}/rssi`,
            JSON.stringify({ e: w.epoch, iv: 1000, d: [[BEACON, 3, -70, 10]] }),
        );
        expect(w.rules()).to.deep.equal([[BEACON, 2, 0]]);
    });

    it('restart of the adapter: answers come back, no unknown decisions stay', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(10);
        await w.startAdapter({ scanner: true, selected: new Set([IBEACON_ID]) });
        w.emitted = [];
        await w.run(10);
        expect(w.devices(IBEACON_ID).length).to.be.greaterThan(0);
        // deselected
        await w.startAdapter({ scanner: true });
        await w.run(5);
        expect(w.panels[0].action(BEACON)).to.equal(0);
    });

    it('restart of the panel is noticed by a smaller uptime if info got lost', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(70);
        const panel = w.panels[0];
        panel.boot();
        // only stored, not delivered
        const send = panel.transport;
        panel.transport = (topic: string, payload: string): void => {
            w.retained.set(topic, payload);
        };
        panel.sendInfo();
        panel.transport = send;
        panel.receive('cfg', w.retained.get(`nlui-ble/${panel.mac}/cfg`));
        w.emitted = [];
        await w.run(5);
        expect(w.log.filter(l => l.includes('was restarted'))).to.have.length(1);
        expect(panel.action(BEACON)).to.equal(1);
        expect(w.devices().length).to.be.greaterThan(0);
    });

    it('unknown protocol version: warning, nothing is processed', async () => {
        const w = new World();
        w.panels[0].online();
        w.retained.set(
            `nlui-ble/${MACS[0]}/info`,
            String(w.retained.get(`nlui-ble/${MACS[0]}/info`)).replace('"v":1', '"v":2'),
        );
        await w.startAdapter({ scanner: true });
        w.replay();
        await w.run(70);
        expect(w.sent).to.deep.equal([]);
        expect(w.emitted).to.deep.equal([]);
        expect(w.log.filter(l => l.startsWith('warn'))).to.have.length(1);
    });

    it('broken messages are ignored', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        const e = w.epoch;
        const base = `nlui-ble/${MACS[0]}`;
        for (const payload of [
            '',
            'x',
            '[]',
            'null',
            '1',
            '{}',
            '{"e":1}',
            `{"e":${e},"d":{}}`,
            `{"e":${e},"d":[1,null,[],["x"],["c000000000011",1],["c000000000011",-70,5],["C000000000011",-70,"0201"],["c000000000019",-70,"0201"]]}`,
            `{"e":${e},"d":[["c000000000011",0,-70,1],["c000000000011",1,null,1],["c000000000011",1,-70,-5],["c000000000011","1","-70","5"]]}`,
            `{"e":"${e}","d":[["c000000000011",1,-70,1]]}`,
            `{"v":"1"}`,
        ]) {
            for (const kind of ['new', 'rssi', 'stat', 'cfg', 'rule', 'other']) {
                expect(() => w.manager.onMessage(`${base}/${kind}`, payload), payload).to.not.throw();
            }
        }
        for (const topic of ['nlui-ble', 'nlui-ble/x/new', `${base}/new/more`, 'nlui-ble//new', 'a/b']) {
            expect(() => w.manager.onMessage(topic, '{"v":1}')).to.not.throw();
        }
        expect(w.devices()).to.deep.equal([]);
    });
});

describe('panel-manager: distance and reports', () => {
    it('the panels report as often as the node tuning asks for', async () => {
        expect(panelReportMs(undefined)).to.equal(1000);
        expect(panelReportMs(3000)).to.equal(3000);
        expect(panelReportMs(0)).to.equal(500);
        expect(panelReportMs(99_999)).to.equal(10_000);
        for (const [reportMs, quiet] of [
            [3000, 3000],
            [5000, 5000],
        ]) {
            const w = await world({ scanner: true, reportMs });
            await w.run(5);
            const cfg = w.sent.find(m => m.topic.endsWith('/cfg'));
            expect(JSON.parse(cfg!.payload)).to.include({ on: 1, iv: reportMs, quiet });
        }
    });

    const start = async (options: Partial<PanelOptions> = {}, count = 1): Promise<World> =>
        world({ selected: new Set(['phone:tim', IBEACON_ID]), ...options }, count);

    it('lying device: every skip_ms, moved device: earlier but at most once per second', async () => {
        const w = await start();
        let rssi = -70;
        w.air = () => w.panels[0].advertise(BEACON, rssi, IBEACON);
        await w.run(60);
        expect(w.devices().length).to.be.within(10, 13);
        w.emitted = [];
        rssi = -50;
        await w.run(15);
        expect(w.devices().length).to.be.greaterThan(3);
        const times = w.devices().map(d => d.t);
        expect(Math.min(...times.slice(1).map((t, i) => t - times[i]))).to.be.at.least(1000);
        expect(w.devices().at(-1)?.message.distance).to.be.closeTo(0.46, 0.05);
    });

    it('change of the address of a phone: no jump, the older address no longer counts', async () => {
        const w = await start();
        w.directory.set(`irk:${IRK}`, { id: 'phone:tim' });
        const [old, young] = [rpa('400001'), rpa('400002')];
        w.air = () => w.panels[0].advertise(old, -70, APPLE);
        await w.run(30);
        const before = w.devices().at(-1)?.message.distance;
        // both at the same time, the old one with a different level
        w.air = () => {
            w.panels[0].advertise(old, -90, APPLE);
            w.panels[0].advertise(young, -70, APPLE);
        };
        w.emitted = [];
        await w.run(30);
        expect(w.devices('phone:tim').length).to.be.greaterThan(4);
        for (const d of w.devices('phone:tim').slice(1)) {
            expect(d.message.distance).to.equal(before);
            expect(d.message.mac).to.equal(young.slice(0, 12));
        }
    });

    it('an older address is used again when the newer one is silent', async () => {
        const w = await start();
        w.directory.set(`irk:${IRK}`, { id: 'phone:tim' });
        w.air = () => w.panels[0].advertise(rpa('400001'), -70, APPLE);
        await w.run(5);
        w.panels[0].advertise(rpa('400002'), -70, APPLE);
        await w.run(40);
        expect(w.devices().at(-1)?.message.mac).to.equal(rpa('400001').slice(0, 12));
    });

    it('close: on above -40, off below -50', async () => {
        const w = await start();
        let rssi = -38;
        w.air = () => w.panels[0].advertise(BEACON, rssi, IBEACON);
        await w.run(10);
        expect(w.devices().at(-1)?.message.close).to.equal(true);
        rssi = -47;
        await w.run(30);
        expect(w.devices().at(-1)?.message.close).to.equal(true);
        rssi = -53;
        await w.run(30);
        expect(w.devices().at(-1)?.message).to.not.have.property('close');
    });

    it('settings of the panel: offset, absorption, max_distance', async () => {
        const w = await start();
        await w.run(2);
        w.air = () => w.panels[0].advertise(BEACON, -75, IBEACON);
        w.manager.updateSettings('Raum1', { rxOffset: 6, absorption: 2 });
        await w.run(5);
        expect(w.devices().at(-1)?.message).to.include({ rssi: -69, rawRssi: -75, distance: 3.16 });
        expect(w.calibration.at(-1)).to.deep.equal([IBEACON_ID, 'Raum1', -69, 1]);
        w.emitted = [];
        w.manager.updateSettings('Raum1', { maxDistance: 3 });
        await w.run(20);
        expect(w.devices()).to.have.length(0);
    });

    it('device is forgotten after 150 s without a packet', async () => {
        const w = await start();
        w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(3);
        w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(100);
        expect(w.manager.sizes.series).to.equal(1);
        await w.run(60);
        expect(w.manager.sizes.series).to.equal(0);
    });
});

describe('panel-manager: online, offline and outages', () => {
    const statuses = (w: World): string[] =>
        w.emitted.filter(e => e.topic.endsWith('/status')).map(e => String(e.message));

    it('last will, telemetry without version', async () => {
        const w = await world();
        await w.run(2);
        await w.settle();
        w.manager.onMessage(w.panels[0].lwt, 'Offline');
        w.manager.onMessage(w.panels[0].lwt, 'Online');
        expect(statuses(w)).to.deep.equal(['online', 'offline', 'online']);
        const telemetry = w.emitted.find(e => e.topic === 'espresense/rooms/Raum1/telemetry')?.message;
        expect(telemetry).to.include({ ip: '10.0.0.1', freeHeap: 70000, adverts: 100 });
        expect(telemetry).to.not.have.property('ver');
    });

    it('without a last will: offline after 150 s, online with the next stat', async () => {
        const w = await world();
        await w.run(2);
        for (let i = 0; i < 155; i++) {
            w.time += 1000;
            w.manager.tick();
        }
        expect(statuses(w).at(-1)).to.equal('offline');
        await w.run(1);
        expect(statuses(w).at(-1)).to.equal('online');
    });

    it('readings are held for 60 s after the connection dropped, but not longer', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        await w.run(5);
        const ts = w.time - 5000;
        expect(w.manager.holdBonus('Raum1', ts, 30000)).to.equal(0);
        w.connected = false;
        w.manager.onDisconnected();
        const valid = (t: number): boolean => w.time - (t + w.manager.holdBonus('Raum1', t, 30000)) <= 30000;
        const since = w.time;
        w.time = since + 59_000;
        expect(valid(ts)).to.equal(true);
        // was already too old when the connection dropped
        expect(valid(since - 31_000)).to.equal(false);
        w.time = since + 61_000;
        expect(valid(ts)).to.equal(false);
    });

    it('stored messages of a removed panel: no room, not online', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        for (let i = 0; i < 300; i++) {
            w.time += 1000;
            w.manager.tick();
        }
        w.replay();
        await w.settle();
        expect(w.emitted).to.deep.equal([]);
        expect(w.states).to.not.have.property(`${MACS[0]}.room`);
        expect(w.manager.found).to.deep.equal([]);
        // it comes back
        await w.run(2);
        expect(w.states[`${MACS[0]}.room`]).to.equal('Raum1');
        expect(w.states[`${MACS[0]}.online`]).to.equal(true);
    });

    it('a panel without usable room is switched off again', async () => {
        const w = new World();
        w.nodes = ['Raum1'];
        w.panels[0].online();
        await w.startAdapter({ scanner: true });
        await w.run(70);
        expect(w.panels[0].cfgs.map((c: any) => c.on)).to.deep.equal([1, 0]);
        expect(w.emitted).to.deep.equal([]);
    });

    it('a node with the same name wins', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) });
        await w.run(2);
        expect(w.manager.releaseRoom('raum1')).to.equal(true);
        w.emitted = [];
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(70);
        expect(w.emitted).to.deep.equal([]);
    });
});

describe('panel-manager: device search', () => {
    it('reports everything recognised for a limited time, then only the selection again', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]) }, 2);
        w.directory.set(`irk:${IRK}`, { id: `irk:${IRK}` });
        w.air = () => {
            w.panels[0].advertise(BEACON, -80, IBEACON);
            w.panels[0].advertise(TV, -50, name('TV'));
            w.panels[1].advertise(TV, -70, name('TV'));
            w.panels[0].advertise('4400000000011', -40, APPLE);
            w.panels[0].advertise('4400000000021', -40, '020106');
            w.panels[0].advertise(rpa('400001'), -60, '020106');
        };
        // everything was ignored long ago
        await w.run(4000);
        expect(w.panels[0].action(TV)).to.equal(0);
        w.emitted = [];
        expect(w.manager.startSearch(60)).to.equal(undefined);
        await w.run(20);
        expect(w.panels.map(p => p.action(TV))).to.deep.equal([1, 1]);
        const result = w.manager.searchResult;
        expect(result.active).to.equal(true);
        expect(result.remaining).to.equal(40);
        expect(result.panels).to.deep.equal(['Raum1', 'Raum2']);
        expect(result.unknown).to.equal(1);
        expect(result.hits.map(h => h.id)).to.deep.equal(['name:tv', '', IBEACON_ID, 'apple:1005:9']);
        expect(result.hits[0]).to.deep.include({
            name: 'TV',
            kind: 'name',
            panel: 'Raum1',
            rssi: -50,
            selected: false,
            selectable: true,
            ambiguous: false,
        });
        expect(result.hits[1]).to.include({ kind: 'irk', selectable: false });
        expect(result.hits[2].selected).to.equal(true);
        expect(result.hits[3].ambiguous).to.equal(true);
        expect(JSON.stringify(result)).to.not.include(IRK);
        // hits are not handed over to rooms and presence
        expect(w.devices().every(d => d.message.id === IBEACON_ID)).to.equal(true);
        await w.run(45);
        expect(w.manager.searchResult.active).to.equal(false);
        expect(w.panels.map(p => p.action(TV))).to.deep.equal([0, 0]);
        expect(w.panels[0].action(BEACON)).to.equal(1);
        // the list stays for the selection
        expect(w.manager.searchResult.hits).to.have.length(4);
    });

    it('can be ended early', async () => {
        const w = await world();
        w.air = () => w.panels[0].advertise(TV, -50, name('TV'));
        await w.run(5);
        w.manager.startSearch(300);
        await w.run(5);
        expect(w.panels[0].action(TV)).to.equal(1);
        w.manager.stopSearch();
        expect(w.panels[0].action(TV)).to.equal(0);
    });

    it('ends after a restart of the adapter', async () => {
        const w = await world();
        w.air = () => w.panels[0].advertise(TV, -50, name('TV'));
        await w.run(5);
        w.manager.startSearch(300);
        await w.run(5);
        expect(w.panels[0].action(TV)).to.equal(1);
        await w.startAdapter({ scanner: true });
        await w.run(5);
        expect(w.manager.searchResult.active).to.equal(false);
        expect(w.panels[0].action(TV)).to.equal(0);
    });

    it('ends if the connection was lost meanwhile', async () => {
        const w = await world();
        w.air = () => w.panels[0].advertise(TV, -50, name('TV'));
        await w.run(5);
        w.manager.startSearch(30);
        await w.run(5);
        w.connected = false;
        w.manager.onDisconnected();
        await w.run(60);
        expect(w.panels[0].action(TV)).to.equal(1);
        w.connected = true;
        w.manager.onConnected();
        w.replay();
        await w.run(5);
        expect(w.panels[0].action(TV)).to.equal(0);
    });

    it('a lost last decision is repeated', async () => {
        const w = await world();
        w.air = () => w.panels[0].advertise(TV, -50, name('TV'));
        await w.run(5);
        w.manager.startSearch(10);
        await w.run(8);
        w.drop = topic => topic.endsWith('/rule');
        await w.run(5);
        w.drop = () => false;
        expect(w.panels[0].action(TV)).to.equal(1);
        await w.run(35);
        expect(w.panels[0].action(TV)).to.equal(0);
    });

    it('needs connection and panels', async () => {
        const w = new World();
        await w.startAdapter({ scanner: true });
        expect(w.manager.startSearch(300)).to.equal('noPanels');
        w.manager.onDisconnected();
        expect(w.manager.startSearch(300)).to.equal('notConnected');
    });
});

describe('panel-manager: long run', () => {
    it('tables and log do not grow with changing random addresses', async function () {
        this.timeout(60000);
        const w = await world({ selected: new Set([IBEACON_ID]) });
        const panel = w.panels[0];
        let n = 0;
        w.air = () => {
            if (Math.floor(w.time / 1000) % 2 === 0) {
                n++;
                // half of them not recognised, half with a name of the address
                const a = `4${n.toString(16).padStart(11, '0')}1`;
                panel.advertise(a, -80, n % 2 ? '020106' : ad(0x03, 'edfe'));
                panel.advertise(a, -80, n % 2 ? '020106' : ad(0x03, 'edfe'));
            }
            panel.advertise(BEACON, -70, IBEACON);
        };
        await w.run(3 * 3600);
        const early = w.manager.sizes;
        const logged = w.log.filter(l => !l.startsWith('debug')).length;
        w.log = [];
        w.emitted = [];
        w.sent = [];
        w.panels[0].received = [];
        await w.run(6 * 3600);
        expect(n).to.be.greaterThan(16000);
        expect(w.manager.sizes.addresses).to.be.at.most(early.addresses + 60);
        expect(w.manager.sizes.perPanel).to.be.at.most(early.perPanel + 60);
        expect(w.manager.sizes.series).to.equal(1);
        expect(w.manager.sizes.hits).to.equal(0);
        expect(w.log.filter(l => !l.startsWith('debug'))).to.have.length(0);
        expect(logged).to.be.lessThan(10);
        expect(new Set(w.devices().map(d => d.topic)).size).to.equal(1);
    });
});

describe('panel-manager: walk', () => {
    const halfSeconds = async (w: World, count: number): Promise<void> => {
        for (let i = 0; i < count; i++) {
            w.time += 500;
            w.air();
            w.panels.forEach(p => p.step());
            w.manager.tick();
            await w.settle();
        }
    };

    it('boost: fastest rate without a stored cfg, every raw value arrives; afterwards as configured', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]), reportMs: 2000, skipMs: 3000, skipDistance: 100 });
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(20);
        const normal = w.panels[0].cfgs.at(-1);
        expect(normal).to.include({ iv: 2000, quiet: 3000 });
        w.sent.length = 0;
        // says whether a panel was told, for the log
        expect(w.manager.setBoost(true)).to.equal(true);
        expect(w.manager.setBoost(true)).to.equal(false);
        const cfg = w.sent.filter(s => s.topic.endsWith('/cfg'));
        expect(cfg).to.have.length(1);
        expect(cfg[0].retain).to.equal(false);
        // the same epoch: the panel keeps its decisions
        expect(JSON.parse(cfg[0].payload)).to.deep.equal({ ...normal, iv: 500, quiet: 500 });
        const [values, states] = [w.calibration.length, w.devices().length];
        await halfSeconds(w, 40);
        expect(w.calibration.length - values).to.equal(40);
        // the states are throttled as before
        expect(w.devices().length - states).to.be.at.most(8);
        w.sent.length = 0;
        w.manager.setBoost(false);
        const back = w.sent.filter(s => s.topic.endsWith('/cfg'));
        expect(back).to.have.length(1);
        expect(back[0].retain).to.equal(true);
        expect(JSON.parse(back[0].payload)).to.deep.equal(normal);
    });

    it('boost: a lost cfg is sent again, also after the walk', async () => {
        const w = await world({ selected: new Set([IBEACON_ID]), reportMs: 2000 });
        w.air = () => w.panels[0].advertise(BEACON, -70, IBEACON);
        await w.run(20);
        w.drop = topic => topic.endsWith('/cfg');
        w.manager.setBoost(true);
        w.drop = () => false;
        await w.run(20);
        expect(w.panels[0].cfgs.at(-1)).to.include({ iv: 500 });
        w.drop = topic => topic.endsWith('/cfg');
        w.manager.setBoost(false);
        w.drop = () => false;
        await w.run(20);
        expect(w.panels[0].cfgs.at(-1)).to.include({ iv: 2000 });
    });
});

describe('panel-manager: beacons of the panels', () => {
    // beacon of a panel as it is sent over the air
    const beacon = (mac: string): string =>
        ad(0x01, '1a') + ad(0xff, `4c000215${PANEL_BEACON_UUID.replace(/-/g, '')}${mac.slice(4)}c5`);
    const beaconId = (mac: string): string =>
        `iBeacon:${PANEL_BEACON_UUID}-${parseInt(mac.slice(4, 8), 16)}-${parseInt(mac.slice(8), 16)}`;
    const KNOWN = 'c00000000003' + '1';
    const FOREIGN = 'c00000000004' + '1';

    // like a panel with a firmware that can send: info announces adv
    const flash = (w: World, i: number): void => {
        const p = w.panels[i];
        p.sendInfo = () =>
            p.send(
                'info',
                { v: 1, mac: p.mac, name: p.name, lwt: p.lwt, boot: p.bootTime, adv: 1, badr: `${p.mac}0` },
                true,
            );
        p.sendInfo();
    };

    it('the id of a beacon gives the end of the MAC', () => {
        const id = `iBeacon:${PANEL_BEACON_UUID}-25940-47952`;
        expect(panelBeaconKey(id)).to.equal('6554bb50');
        expect(beaconId('a0b76554bb50')).to.equal(id);
        expect(panelBeaconKey(IBEACON_ID)).to.equal(undefined);
        expect(panelBeaconKey(`iBeacon:${PANEL_BEACON_UUID}-70000-1`)).to.equal(undefined);
    });

    it('interval of the setting', () => {
        for (const [value, seconds] of [
            [undefined, 30],
            [null, 30],
            ['', 30],
            ['x', 30],
            [0, 0],
            ['0', 0],
            [1, 2],
            [45, 45],
            [99_999, 3600],
        ]) {
            expect(panelBeaconS(value), String(value)).to.equal(seconds);
        }
    });

    it('adv only in the cfg of panels that can send', async () => {
        const w = await world();
        await w.run(2);
        expect(w.panels[0].cfg).to.not.have.property('adv');
        const before = w.panels[0].cfgs.length;
        w.panels[0].sendInfo();
        expect(w.panels[0].cfgs.length).to.equal(before);
        // flashed: cfg is sent again with the interval
        flash(w, 0);
        expect(w.panels[0].cfgs.length).to.equal(before + 1);
        expect(w.panels[0].cfg.adv).to.equal(30);
        flash(w, 0);
        expect(w.panels[0].cfgs.length).to.equal(before + 1);

        const off = await world({ beaconS: 0 });
        flash(off, 0);
        expect(off.panels[0].cfg.adv).to.equal(0);
    });

    it('a beacon of a known panel is reported without being selected, a foreign one is not', async () => {
        const w = await world({}, 2);
        w.air = () => {
            w.panels[0].advertise(KNOWN, -60, beacon(MACS[1]));
            w.panels[0].advertise(FOREIGN, -60, beacon('ffffffffffff'));
        };
        await w.run(20);
        expect(w.manager.beaconRoom(beaconId(MACS[1]))).to.equal('Raum2');
        expect(w.manager.beaconRoom(beaconId('ffffffffffff'))).to.equal(undefined);
        expect(w.rules()).to.deep.include([KNOWN, 1, 0]);
        expect(w.rules()).to.deep.include([FOREIGN, 0, 0]);
        expect(w.devices().length).to.be.greaterThan(0);
        expect(w.devices().every(d => d.topic === `espresense/devices/${beaconId(MACS[1])}/Raum1`)).to.equal(true);
        expect(w.calibration.length).to.be.greaterThan(0);
        expect(w.calibration.every(c => c[0] === beaconId(MACS[1]) && c[1] === 'Raum1')).to.equal(true);
    });

    it('the decision follows as soon as the sending panel has its room', async () => {
        const w = new World(2);
        w.panels[0].online();
        await w.startAdapter({ scanner: true });
        w.air = () => w.panels[0].advertise(KNOWN, -60, beacon(MACS[1]));
        // longer than decisions are pushed for ordinary addresses
        await w.run(20 * 60);
        expect(w.panels[0].action(KNOWN)).to.equal(0);
        w.panels[1].online();
        await w.settle();
        await w.run(5);
        expect(w.panels[0].action(KNOWN)).to.equal(1);
        expect(w.devices().length).to.be.greaterThan(0);
    });

    it('a node heard by a panel is reported as that node, at a low rate', async () => {
        const w = await world();
        const NODE = 'c00000000005' + '0';
        // every node publishes the alias of its own beacon in its settings
        w.directory.set('iBeacon:e5ca1ade-f007-ba11-0000-000000000000-176-11977', { id: 'node:test1', name: 'test1' });
        await w.run(2);
        expect(w.manager.startSearch(30)).to.equal(undefined);
        w.air = () =>
            w.panels[0].advertise(
                NODE,
                -70,
                ad(0x01, '04') + ad(0xff, '4c000215e5ca1adef007ba1100000000000000000' + '0b02ec9c5'),
            );
        await w.run(100);
        expect(w.rules()).to.deep.include([NODE, 1, 0]);
        const reports = w.devices();
        expect(reports.every(d => d.topic === 'espresense/devices/node:test1/Raum1')).to.equal(true);
        // the node does not move: far fewer reports than readings
        expect(reports.length).to.be.within(3, 6);
        expect(w.calibration.filter(c => c[0] === 'node:test1').length).to.be.greaterThan(20);
        expect(w.manager.searchResult.hits).to.deep.equal([]);
    });

    it('beacons are no result of the device search', async () => {
        const w = await world({}, 2);
        await w.run(2);
        expect(w.manager.startSearch(30)).to.equal(undefined);
        w.air = () => {
            w.panels[0].advertise(KNOWN, -60, beacon(MACS[1]));
            w.panels[0].advertise(FOREIGN, -60, beacon('ffffffffffff'));
            w.panels[0].advertise(TV, -60, name('TV'));
        };
        await w.run(10);
        const result = w.manager.searchResult;
        expect(result.hits.map(h => h.id)).to.deep.equal(['name:tv']);
        expect(result.unknown).to.equal(0);
        expect(w.rules()).to.deep.include([KNOWN, 1, 0]);
        expect(w.rules()).to.deep.include([FOREIGN, 0, 0]);
    });
});

describe('panel-manager: two connections and devices with their own firmware', () => {
    it('a connection that is gone takes only its own scanners offline', async () => {
        const w = await world({ scanner: true }, 2);
        await w.run(5);
        expect(w.states[`${MACS[0]}.online`]).to.equal(true);
        expect(w.states[`${MACS[1]}.online`]).to.equal(true);
        w.manager.onDisconnected(mac => mac === MACS[0]);
        expect(w.states[`${MACS[0]}.online`]).to.equal(false);
        expect(w.states[`${MACS[1]}.online`]).to.equal(true);
        // the other connection is still there
        expect(w.manager.startSearch(30)).to.equal(undefined);
        w.manager.onDisconnected();
        expect(w.states[`${MACS[1]}.online`]).to.equal(false);
        expect(w.manager.startSearch(30)).to.equal('notConnected');
    });

    it('the epoch in stat confirms the configuration where no device is in range', async () => {
        const w = await world({ scanner: true });
        await w.run(70);
        const mac = MACS[0];
        expect(w.states[`${mac}.configConfirmed`]).to.equal(false);
        const stat = { up: 100, heap: 1, adv: 0, lost: 0, used: 0, rep: 0, on: 1, e: w.panels[0].cfg.e };
        w.manager.onMessage(`nlui-ble/${mac}/stat`, JSON.stringify(stat));
        expect(w.states[`${mac}.configConfirmed`]).to.equal(true);
    });

    it('tells the kind of the device as firmware of the receiver', async () => {
        const w = await world({ scanner: true });
        await w.run(70);
        const firm = (): unknown =>
            (w.emitted.filter(e => e.topic === 'espresense/rooms/Raum1/telemetry').pop()?.message as { firm?: string })
                ?.firm;
        // the driver of the NSPanels sends drv and no model
        expect(firm()).to.equal('nspanel');
        const info = { v: 1, name: 'Raum1', ip: '10.0.0.1', fw: '1.0', boot: 1, slots: 64, model: 'speaker' };
        w.manager.onMessage(`nlui-ble/${MACS[0]}/info`, JSON.stringify(info));
        await w.run(70);
        expect(firm()).to.equal('speaker');
    });
});
