/**
 * The protocol nlui-ble, version 1, as it goes over the wire. Firmware of others is built against the specification
 * docs/protocol-nlui-ble.md: whatever fails here changes the protocol. Do not adapt these tests to the code, but ask whether the
 * change is wanted, and whether it needs a new version.
 */
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DeviceDirectory } from './ble-identify';
import {
    buildRuleMessages,
    defaultPanelOptions,
    PANEL_BEACON_UUID,
    PANEL_PREFIX,
    PanelManager,
    type PanelHost,
    type PanelOptions,
} from './panel-manager';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { formOf } = require('../../test/scanner-form.js') as { formOf: (hex: string) => string };

const MAC = 'd8132a4b26cc';
const START = 1_800_000_000_000;
const EPOCH = START / 1000;
const BEACON = 'c000000000011';
const STRANGER = '7a99887766551';
const NAMED = 'c000000000021';
const ad = (type: number, data: string): string =>
    (data.length / 2 + 1).toString(16).padStart(2, '0') + type.toString(16).padStart(2, '0') + data;
const IBEACON = ad(0xff, `4c000215${'00112233445566778899aabbccddeeff'}00010002c5`);
const IBEACON_ID = 'iBeacon:00112233-4455-6677-8899-aabbccddeeff-1-2';

/** The examples of the specification, character by character */
const EXAMPLE = {
    info: '{"v":1,"mac":"d8132a4b26cc","ip":"192.168.1.112","name":"Hall","model":"my-speaker","lwt":"speaker_hall/tele/LWT","fw":"1.0.0","boot":1734600000,"slots":128}',
    new: '{"e":7,"d":[["4c11223344551",-67,"02011a1aff4c00021500112233445566778899aabbccddeeff00010002c5"]]}',
    rssi: '{"e":7,"iv":1000,"d":[["4c11223344551",9,-67,120]]}',
    stat: '{"up":86400,"heap":92000,"adv":5321,"lost":0,"used":41,"rep":5,"on":1,"e":7}',
    cfg: '{"v":1,"e":7,"on":1,"win":75,"iv":1000,"quiet":3000,"minrssi":-95,"hits":2,"forget":150}',
    rule: '{"e":7,"r":[["4c11223344551",1,0],["7a99887766551",0,3600]]}',
};

class Wire {
    time = START;
    sent: { topic: string; payload: string; retain: boolean }[] = [];
    emitted: { topic: string; message: any }[] = [];
    states: Record<string, unknown> = {};
    log: string[] = [];
    manager: PanelManager;

    constructor(options: Partial<PanelOptions> = {}, requested = new Set<string>()) {
        const add =
            (level: string) =>
            (text: string): void => {
                this.log.push(`${level}: ${text}`);
            };
        const host: PanelHost = {
            log: { debug: add('debug'), info: add('info'), warn: add('warn') },
            publish: (topic, payload, retain) => this.sent.push({ topic, payload, retain }),
            requestInfo: () => {},
            watchLwt: () => {},
            emit: (topic, message) => this.emitted.push({ topic, message }),
            value: () => {},
            prepareRoom: (_mac, suggested) =>
                Promise.resolve({ room: suggested, settings: { absorption: 2.7, rxOffset: 0, maxDistance: 0 } }),
            setPanelState: (mac, key, value) => {
                this.states[`${mac}.${key}`] = value;
            },
            saveEpoch: () => {},
        };
        this.manager = new PanelManager(
            host,
            { ...defaultPanelOptions, scanner: true, selected: new Set([IBEACON_ID]), ...options },
            new DeviceDirectory(),
            0,
            requested,
            () => this.time,
        );
        this.manager.onConnected();
        this.manager.start();
    }

    async receive(kind: string, payload: string | object, mac = MAC): Promise<void> {
        const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
        this.manager.onMessage(`${PANEL_PREFIX}/${mac}/${kind}`, text);
        for (let i = 0; i < 5; i++) {
            await Promise.resolve();
        }
    }

    async seconds(n: number): Promise<void> {
        for (let i = 0; i < n; i++) {
            this.time += 1000;
            this.manager.tick();
            for (let k = 0; k < 5; k++) {
                await Promise.resolve();
            }
        }
    }

    of(kind: string): string[] {
        return this.sent.filter(s => s.topic === `${PANEL_PREFIX}/${MAC}/${kind}`).map(s => s.payload);
    }
}

describe('protocol nlui-ble version 1: what the adapter sends', () => {
    it('uses the fixed prefix and the fixed beacon', () => {
        expect(PANEL_PREFIX).to.equal('nlui-ble');
        expect(PANEL_BEACON_UUID).to.equal('6e6c7569-2d62-6c65-2d70-616e656c7631');
    });

    it('cfg: retained, exactly these fields in this order', async () => {
        const w = new Wire();
        await w.receive('info', EXAMPLE.info);
        expect(w.sent).to.deep.equal([
            {
                topic: `nlui-ble/${MAC}/cfg`,
                payload: `{"v":1,"e":${EPOCH},"on":1,"win":75,"iv":${defaultPanelOptions.reportMs},"quiet":${Math.max(3000, defaultPanelOptions.reportMs)},"minrssi":-95,"hits":2,"forget":150}`,
                retain: true,
            },
        ]);
    });

    it('cfg: adv only for a device that can send, with the seconds between two beacons', async () => {
        const w = new Wire({ beaconS: 30 });
        await w.receive('info', { ...JSON.parse(EXAMPLE.info), adv: 1 });
        expect(Object.keys(JSON.parse(w.of('cfg')[0]))).to.deep.equal([
            'v',
            'e',
            'on',
            'win',
            'iv',
            'quiet',
            'minrssi',
            'hits',
            'forget',
            'adv',
        ]);
        expect(JSON.parse(w.of('cfg')[0]).adv).to.equal(30);
    });

    it('cfg to switch the scanner off: retained, only v, e and on', () => {
        const w = new Wire({ scanner: false }, new Set([MAC]));
        expect(w.sent).to.deep.equal([
            { topic: `nlui-ble/${MAC}/cfg`, payload: `{"v":1,"e":${EPOCH},"on":0}`, retain: true },
        ]);
    });

    it('rule: not retained, [address, action, ttl] with the epoch of the question', async () => {
        const w = new Wire();
        await w.receive('info', EXAMPLE.info);
        await w.receive('new', {
            e: EPOCH,
            d: [
                [BEACON, -67, IBEACON],
                [NAMED, -70, ad(0x09, Buffer.from('TV').toString('hex'))],
                [STRANGER, -70, ad(0x01, '06')],
            ],
        });
        await w.seconds(2);
        const rules = w.sent.filter(s => s.topic.endsWith('/rule'));
        expect(rules.every(r => r.topic === `nlui-ble/${MAC}/rule` && !r.retain)).to.equal(true);
        const entries = rules.flatMap(r => {
            const message = JSON.parse(r.payload);
            expect(Object.keys(message)).to.deep.equal(['e', 'r']);
            expect(message.e).to.equal(EPOCH);
            return message.r as unknown[];
        });
        // a selected device is reported and a known one that is not selected ignored, for as long as the address is known
        expect(entries).to.deep.include([BEACON, 1, 0]);
        expect(entries).to.deep.include([NAMED, 0, 0]);
        // what cannot be recognised is ignored, and the device asks again after an hour
        expect(entries).to.deep.include([STRANGER, 0, 3600]);
    });

    it('rule: the form of the specification, and never more than 1000 bytes per message', () => {
        expect(
            buildRuleMessages(7, [
                ['4c11223344551', 1, 0],
                ['7a99887766551', 0, 3600],
            ]),
        ).to.deep.equal([EXAMPLE.rule]);
        const many = Array.from({ length: 400 }, (_, i): [string, number, number] => [
            `${i.toString(16).padStart(12, '0')}1`,
            0,
            3600,
        ]);
        const messages = buildRuleMessages(1_800_000_000, many);
        expect(messages.length).to.be.greaterThan(1);
        expect(Math.max(...messages.map(m => Buffer.byteLength(m)))).to.be.at.most(1000);
        expect(messages.flatMap(m => JSON.parse(m).r)).to.deep.equal(many);
    });

    it('publishes nothing but cfg and rule', async () => {
        const w = new Wire();
        await w.receive('info', EXAMPLE.info);
        await w.receive('new', { e: EPOCH, d: [[BEACON, -67, IBEACON]] });
        await w.receive('stat', EXAMPLE.stat);
        await w.seconds(120);
        const kinds = new Set(w.sent.map(s => s.topic.replace(`nlui-ble/${MAC}/`, '')));
        expect([...kinds].sort()).to.deep.equal(['cfg', 'rule']);
        expect(w.sent.filter(s => s.retain).every(s => s.topic.endsWith('/cfg'))).to.equal(true);
        expect(Math.max(...w.sent.map(s => Buffer.byteLength(s.payload)))).to.be.at.most(1000);
    });
});

describe('protocol nlui-ble version 1: what the adapter accepts', () => {
    it('info of the specification: name, address and firmware, and the kind of the device', async () => {
        const w = new Wire();
        await w.receive('info', EXAMPLE.info);
        expect(w.states[`${MAC}.name`]).to.equal('Hall');
        expect(w.states[`${MAC}.ip`]).to.equal('192.168.1.112');
        expect(w.states[`${MAC}.firmware`]).to.equal('1.0.0');
        expect(w.states[`${MAC}.room`]).to.equal('Hall');
    });

    it('info with another version: nothing is processed, a warning is logged', async () => {
        const w = new Wire();
        await w.receive('info', { ...JSON.parse(EXAMPLE.info), v: 2 });
        expect(w.sent).to.deep.equal([]);
        expect(w.states[`${MAC}.name`]).to.equal(undefined);
        expect(w.log.filter(l => l.startsWith('warn') && l.includes('version'))).to.have.length(1);
    });

    it('unknown fields are ignored, missing optional ones are no error', async () => {
        const w = new Wire();
        await w.receive('info', { v: 1, name: 'Hall', later: { a: 1 }, more: [1, 2] });
        expect(w.of('cfg')).to.have.length(1);
        expect(w.log.filter(l => l.startsWith('warn'))).to.deep.equal([]);
    });

    it('rssi: [address, count, median, age] of an address with the decision 1 becomes a reading', async () => {
        const w = new Wire();
        await w.receive('info', EXAMPLE.info);
        await w.receive('new', { e: EPOCH, d: [[BEACON, -67, IBEACON]] });
        for (let i = 0; i < 20; i++) {
            await w.seconds(1);
            await w.receive('rssi', { e: EPOCH, iv: 1000, d: [[BEACON, 9, -67, 120]] });
        }
        const reading = w.emitted.filter(e => e.topic === `espresense/devices/${IBEACON_ID}/Hall`).pop()?.message;
        expect(reading).to.include({ id: IBEACON_ID, rssi: -67 });
    });

    it('stat of the specification: the fields arrive as telemetry of the receiver', async () => {
        const w = new Wire();
        await w.receive('info', EXAMPLE.info);
        await w.receive('stat', EXAMPLE.stat);
        const telemetry = w.emitted.filter(e => e.topic === 'espresense/rooms/Hall/telemetry').pop()?.message;
        expect(telemetry).to.deep.equal({
            ip: '192.168.1.112',
            uptime: 86400,
            firm: 'my-speaker',
            adverts: 5321,
            seen: 41,
            reported: 5,
            freeHeap: 92000,
        });
        expect(w.states[`${MAC}.scanning`]).to.equal(true);
        expect(w.states[`${MAC}.lost`]).to.equal(0);
    });

    it('only info, new, rssi and stat below nlui-ble/<12 hex characters, lower case>/', async () => {
        const w = new Wire();
        const info = EXAMPLE.info;
        for (const topic of [
            `nlui-ble/${MAC.toUpperCase()}/info`,
            `nlui-ble/${MAC.slice(1)}/info`,
            `nlui-ble/${MAC}/info/more`,
            `nlui-ble/${MAC}`,
            `nlui-ble/${MAC}/cfg`,
            `nlui-ble/${MAC}/rule`,
            `nlui-ble/${MAC}/other`,
        ]) {
            w.manager.onMessage(topic, info);
        }
        await w.seconds(1);
        expect(w.sent).to.deep.equal([]);
        expect(w.states).to.deep.equal({});
    });

    it('a message of more than 4096 characters or without JSON is dropped', async () => {
        const w = new Wire();
        await w.receive('info', `{"v":1,"name":"${'x'.repeat(5000)}"}`);
        await w.receive('info', 'Online');
        expect(w.sent).to.deep.equal([]);
    });
});

describe('protocol nlui-ble version 1: the specification docs/protocol-nlui-ble.md', () => {
    const root = join(__dirname, '..', '..');
    const spec = readFileSync(join(root, 'docs', 'protocol-nlui-ble.md'), 'utf8');
    /**
     * The code block that follows a marker.
     *
     * @param marker text of the comment in front of the block, e.g. example:info
     * @returns the content of the block
     */
    const block = (marker: string): string => {
        const match = new RegExp(`<!-- ${marker} -->\\n\`\`\`\\w*\\n([\\s\\S]*?)\\n\`\`\``).exec(spec);
        expect(match, `block ${marker}`).to.not.equal(null);
        return match![1];
    };

    it('shows exactly the examples these tests use', () => {
        for (const kind of Object.keys(EXAMPLE) as (keyof typeof EXAMPLE)[]) {
            expect(block(`example:${kind}`), kind).to.equal(EXAMPLE[kind]);
        }
        // and no example that is not checked
        expect([...spec.matchAll(/<!-- example:(\w+) -->/g)].map(m => m[1])).to.deep.equal(Object.keys(EXAMPLE));
    });

    it('lists every field of cfg the adapter sends, in its order, and no other', async () => {
        const w = new Wire({ beaconS: 30 });
        await w.receive('info', { ...JSON.parse(EXAMPLE.info), adv: 1 });
        const sent = Object.keys(JSON.parse(w.of('cfg')[0]));
        const table = spec.slice(
            spec.indexOf('<!-- table:cfg -->'),
            spec.indexOf('Rules for the scanner', spec.indexOf('<!-- table:cfg -->')),
        );
        expect([...table.matchAll(/^\| `(\w+)` \|/gm)].map(m => m[1])).to.deep.equal(sent);
    });

    it('the defaults of cfg in the table are the values the adapter sends', async () => {
        const w = new Wire();
        await w.receive('info', EXAMPLE.info);
        const sent = JSON.parse(w.of('cfg')[0]) as Record<string, number>;
        const table = spec.slice(spec.indexOf('<!-- table:cfg -->'));
        for (const key of ['win', 'iv', 'quiet', 'minrssi', 'hits', 'forget']) {
            const row = new RegExp(`^\\| \`${key}\` \\| integer \\| (-?\\d+) \\|`, 'm').exec(table);
            expect(Number(row?.[1]), key).to.equal(sent[key]);
        }
    });

    it('the form of a packet: the reference passes all test vectors', () => {
        const vectors = JSON.parse(block('vectors:form')) as { a: string; b: string; same: boolean; why: string }[];
        expect(vectors.length).to.be.at.least(18);
        for (const v of vectors) {
            expect(formOf(v.a) === formOf(v.b), `${v.why}: ${v.a} / ${v.b}`).to.equal(v.same);
        }
    });

    it('prints the reference for the form as it is in test/scanner-form.js', () => {
        const file = readFileSync(join(root, 'test', 'scanner-form.js'), 'utf8');
        expect(file).to.include(block('code:form'));
    });

    it('the example of a session is what the adapter really answers', async () => {
        type Step = { at: number; from: 'scanner' | 'adapter'; kind: string; retained?: boolean; payload: object };
        const steps = JSON.parse(block('vectors:session')) as Step[];
        const w = new Wire();
        const answers: Step[] = [];
        let seen = 0;
        for (const step of steps.filter(s => s.from === 'scanner')) {
            await w.seconds(step.at - (w.time - START) / 1000);
            await w.receive(step.kind, step.payload);
            for (const sent of w.sent.slice(seen)) {
                answers.push({
                    at: step.at,
                    from: 'adapter',
                    kind: sent.topic.split('/')[2],
                    retained: sent.retain,
                    payload: JSON.parse(sent.payload),
                });
            }
            seen = w.sent.length;
        }
        // compared as text: the order of the fields is part of what is shown
        expect(answers.map(a => JSON.stringify(a))).to.deep.equal(
            steps.filter(s => s.from === 'adapter').map(s => JSON.stringify(s)),
        );
        expect(steps[1].payload).to.deep.include({ e: EPOCH });
    });

    it('names the limits the code has', () => {
        for (const text of [
            'at most 1000 bytes per message',
            '150 s without a message',
            'QoS 0',
            'exactly `Online` and `Offline`',
            'after 10, 20, 40',
            'at most 32 characters',
        ]) {
            expect(spec, text).to.include(text);
        }
    });
});

describe('protocol nlui-ble version 1: the README', () => {
    const readme = readFileSync(join(__dirname, '..', '..', 'README.md'), 'utf8');
    const section = readme.slice(
        readme.indexOf('## Protocol for receivers with their own firmware'),
        readme.indexOf('## Changelog'),
    );

    it('tells the version it needs and leads to the specification', () => {
        expect(section).to.include('Needs a version of this adapter newer than 2.1.x');
        expect(section).to.include('docs/protocol-nlui-ble.md');
        // the details are in one place only
        expect(section).to.not.include('```json');
    });
});
