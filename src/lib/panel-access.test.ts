import { expect } from 'chai';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { fetchPanelAccess, type PanelAccessAdapter, type PanelAccessAnswer } from './panel-access';
import { parseIrks, parseMacs, roomId, sameBroker } from './panel-bridge';

const PASSWORD = 'secret-of-the-test';
const granted = (over = {}): Record<string, unknown> => ({
    ok: true,
    host: '127.0.0.1',
    hosts: ['127.0.0.1'],
    port: 8883,
    tls: true,
    rejectUnauthorized: false,
    username: 'espresense.0',
    password: PASSWORD,
    topics: ['nlui-ble/#'],
    ...over,
});

type Setup = {
    ask: (instance?: unknown) => Promise<PanelAccessAnswer>;
    log: string[];
    requests: unknown[][];
};

function setup(answer: () => Promise<unknown>, alive: boolean | null = true): Setup {
    const log: string[] = [];
    const requests: unknown[][] = [];
    const add = (text: string): void => {
        log.push(text);
    };
    const adapter = {
        namespace: 'espresense.0',
        log: { debug: add, info: add, warn: add },
        getForeignObjectAsync: () => Promise.resolve(alive === null ? null : {}),
        getForeignStateAsync: () => Promise.resolve(alive === null ? null : { val: alive }),
        sendToAsync: (...args: unknown[]) => {
            requests.push(args);
            return answer();
        },
        setTimeout,
        clearTimeout,
    } as unknown as PanelAccessAdapter;
    return {
        ask: (...args) => fetchPanelAccess(adapter, args.length ? args[0] : 'nspanel-lovelace-ui.0', 100),
        log,
        requests,
    };
}

describe('panel-access', () => {
    it('fills the fields of the admin and never logs the password', async () => {
        const t = setup(() => Promise.resolve(granted()));
        expect(await t.ask()).to.deep.equal({
            native: {
                panelsIp: '127.0.0.1',
                panelsPort: 8883,
                panelsUsername: 'espresense.0',
                panelsPassword: PASSWORD,
                panelsTls: true,
                panelsVerifyTls: false,
            },
            result: 'panelAccess_ok',
        });
        expect(t.requests).to.deep.equal([['nspanel-lovelace-ui.0', 'getMqttAccess', { iam: 'espresense.0' }]]);
        expect(t.log.join('\n')).to.not.include(PASSWORD);
    });

    for (const code of ['noInternalBroker', 'locked', 'invalidName', 'noAddress', 'saveFailed']) {
        it(`error ${code}`, async () => {
            const t = setup(() => Promise.resolve({ error: code, message: 'text' }));
            expect(await t.ask()).to.deep.equal({ error: `panelAccess_${code}` });
        });
    }

    it('answers of other versions', async () => {
        const answers = [null, undefined, 'x', {}, { error: {} }, { error: 'new' }];
        for (const answer of [...answers, granted({ password: '' }), granted({ port: 0 })]) {
            const t = setup(() => Promise.resolve(answer));
            expect(await t.ask()).to.deep.equal({ error: 'panelAccess_unknownAnswer' });
        }
    });

    it('no answer: timeout instead of waiting forever', async () => {
        const silent = setup(() => new Promise(() => {}));
        expect(await silent.ask()).to.deep.equal({ error: 'panelAccess_noAnswer' });
        const failing = setup(() => Promise.reject(new Error('x')));
        expect(await failing.ask()).to.deep.equal({ error: 'panelAccess_noAnswer' });
    });

    it('instance missing, stopped or of another adapter: no request', async () => {
        const stopped = setup(() => Promise.resolve(granted()), false);
        expect(await stopped.ask()).to.deep.equal({ error: 'panelAccess_notRunning' });
        const missing = setup(() => Promise.resolve(granted()), null);
        expect(await missing.ask()).to.deep.equal({ error: 'panelAccess_notRunning' });
        const t = setup(() => Promise.resolve(granted()));
        for (const instance of ['', undefined, 'admin.0', 'nspanel-lovelace-ui', {}]) {
            expect(await t.ask(instance)).to.deep.equal({ error: 'panelAccess_noInstance' });
        }
        expect([...stopped.requests, ...missing.requests, ...t.requests]).to.deep.equal([]);
    });

    it('double click: one request, the same answer', async () => {
        const t = setup(() => new Promise(r => setTimeout(() => r(granted()), 20)));
        const [a, b] = await Promise.all([t.ask(), t.ask()]);
        expect(a).to.deep.equal(b);
        expect(t.requests).to.have.length(1);
    });

    it('uses another address if the first one does not answer', async () => {
        const server: Server = createServer(s => s.destroy());
        await new Promise<void>(r => {
            server.listen(0, '127.0.0.1', r);
        });
        const { port } = server.address() as AddressInfo;
        try {
            // nothing listens on 127.0.0.2
            const hosts = ['127.0.0.2', '127.0.0.1'];
            const t = setup(() => Promise.resolve(granted({ host: hosts[0], hosts, port })));
            const answer = (await t.ask()) as { native: Record<string, unknown> };
            expect(answer.native.panelsIp).to.equal('127.0.0.1');
        } finally {
            server.close();
        }
    });
});

describe('panel-bridge: texts of the configuration', () => {
    it('room ids', () => {
        expect(roomId('NSPanel Küche')).to.equal('NSPanel_Kueche');
        expect(roomId(' Büro/1.OG ')).to.equal('Buero_1_OG');
        expect(roomId('Café')).to.equal('Cafe');
        expect(roomId('**')).to.equal('');
    });
    it('keys', () => {
        const key = '000102030405060708090a0b0c0d0e0f';
        const text = `${key}=phone:tim; irk:${key.toUpperCase()}=ipad:tim, ${key}, x=y ${key}=irk:${key}`;
        expect(parseIrks(text)).to.deep.equal({
            irks: [
                { irk: key, id: 'phone:tim' },
                { irk: key, id: 'ipad:tim' },
            ],
            invalid: 3,
        });
        expect(parseIrks(undefined)).to.deep.equal({ irks: [], invalid: 0 });
    });
    it('addresses', () => {
        expect([...parseMacs('AA:BB:CC:DD:EE:01 aabbccddee02,x')]).to.deep.equal(['aabbccddee01', 'aabbccddee02']);
    });
});

describe('panel-bridge: both connections to one broker', () => {
    it('is the same broker by address and port, whatever the spelling', () => {
        expect(sameBroker({ host: 'Broker.lan ', port: 1883 }, { host: 'broker.lan', port: 1883 })).to.equal(true);
        expect(sameBroker({ host: 'localhost', port: 1883 }, { host: '127.0.0.1', port: 1883 })).to.equal(true);
        expect(sameBroker({ host: 'broker.lan', port: 8883 }, { host: 'broker.lan', port: 1883 })).to.equal(false);
        expect(sameBroker({ host: '10.0.0.1', port: 1883 }, { host: '10.0.0.2', port: 1883 })).to.equal(false);
        expect(sameBroker({ host: '', port: 1883 }, { host: '', port: 1883 })).to.equal(false);
    });
});
