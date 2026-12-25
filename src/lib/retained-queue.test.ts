import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo, Server } from 'node:net';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Aedes } from 'aedes';
import { Level } from 'level';
import mqtt from 'mqtt';
//@ts-expect-error no types
import aedesPersistencelevel from 'aedes-persistence-level';
import { storeRetainedInBackground } from './retained-queue';

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('storeRetainedInBackground', () => {
    describe('with the real broker', () => {
        let dir: string;
        let db: Level;
        let broker: Aedes;
        let server: Server;
        let stored: () => Promise<void>;
        let clients: mqtt.MqttClient[];
        const errors: unknown[] = [];

        const connect = async (): Promise<mqtt.MqttClient> => {
            const client = await mqtt.connectAsync({ host: '127.0.0.1', port: (server.address() as AddressInfo).port });
            clients.push(client);
            return client;
        };

        beforeEach(async () => {
            clients = [];
            errors.length = 0;
            dir = await mkdtemp(join(tmpdir(), 'retained-'));
            db = new Level(dir);
            const persistence = aedesPersistencelevel(db);
            stored = storeRetainedInBackground(persistence, (_topic, e) => errors.push(e));
            broker = new Aedes({ persistence });
            await broker.listen();
            server = createServer(broker.handle);
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        });
        afterEach(async () => {
            clients.forEach(c => c.end(true));
            await new Promise<void>(resolve => broker.close(() => resolve()));
            await new Promise(resolve => server.close(resolve));
            await stored();
            await db.close();
            await rm(dir, { recursive: true, force: true });
        });

        for (const qos of [0, 1] as const) {
            it(`delivers every retained message in order next to other traffic (qos ${qos})`, async () => {
                const [sub, a, b] = [await connect(), await connect(), await connect()];
                const got: string[] = [];
                sub.on('message', (topic, payload) => topic === 't/a/info' && got.push(payload.toString()));
                await sub.subscribeAsync('t/+/+', { qos });
                const sent: string[] = [];
                for (let i = 0; i < 100; i++) {
                    sent.push(String(i));
                    a.publish('t/a/info', String(i), { retain: true, qos });
                    b.publish('t/b/rssi', String(i), { qos });
                    await sleep(5);
                }
                await sleep(200);
                expect(got).to.deep.equal(sent);

                const late = await connect();
                const retained: string[] = [];
                late.on('message', (_t, payload) => retained.push(payload.toString()));
                await late.subscribeAsync('t/a/info');
                await sleep(100);
                expect(retained).to.deep.equal(['99']);
                expect(errors).to.deep.equal([]);
            }).timeout(10000);
        }

        it('delivers retained messages followed by another one in the same TCP chunk', async () => {
            const [sub, node] = [await connect(), await connect()];
            const got: string[] = [];
            sub.on('message', (topic, payload) => got.push(`${topic}=${payload.toString()}`));
            await sub.subscribeAsync('t/#');
            const sent: string[] = [];
            for (let i = 0; i < 50; i++) {
                node.stream.cork();
                for (const [name, retain] of [
                    ['status', true],
                    ['absorption', true],
                    ['device', false],
                ] as const) {
                    node.publish(`t/${name}`, String(i), { retain });
                    sent.push(`t/${name}=${i}`);
                }
                node.stream.uncork();
                await sleep(5);
            }
            await sleep(200);
            expect(got).to.deep.equal(sent);
        }).timeout(10000);

        it('an empty message still deletes the retained one', async () => {
            const [a, late] = [await connect(), await connect()];
            await a.publishAsync('t/a/info', 'x', { retain: true, qos: 1 });
            await a.publishAsync('t/a/info', '', { retain: true, qos: 1 });
            const got: string[] = [];
            late.on('message', (_t, payload) => got.push(payload.toString()));
            await late.subscribeAsync('t/a/info');
            await sleep(100);
            expect(got).to.deep.equal([]);
        });
    });

    describe('order and errors', () => {
        const slow = (): { db: Map<string, string>; persistence: any } => {
            const db = new Map<string, string>();
            let delay = 30;
            return {
                db,
                persistence: {
                    async storeRetained(p: { topic: string; payload: string }) {
                        // the first write takes longest
                        await sleep((delay -= 10));
                        if (p.payload === 'bad') {
                            throw new Error('disk full');
                        }
                        db.set(p.topic, p.payload);
                    },
                    createRetainedStream: () => Readable.from([...db.values()]),
                    createRetainedStreamCombi: () => Readable.from([...db.values()]),
                },
            };
        };

        it('keeps the order, and a reader waits for pending writes', async () => {
            const { persistence } = slow();
            storeRetainedInBackground(persistence, () => {});
            await persistence.storeRetained({ topic: 't', payload: 'old' });
            await persistence.storeRetained({ topic: 't', payload: 'new' });
            const got: unknown[] = [];
            for await (const p of persistence.createRetainedStreamCombi(['t'])) {
                got.push(p);
            }
            expect(got).to.deep.equal(['new']);
        });

        it('reports a failed write and goes on', async () => {
            const { db, persistence } = slow();
            const failed: string[] = [];
            const stored = storeRetainedInBackground(persistence, topic => failed.push(topic));
            await persistence.storeRetained({ topic: 'a', payload: 'bad' });
            await persistence.storeRetained({ topic: 'b', payload: 'ok' });
            await stored();
            expect(failed).to.deep.equal(['a']);
            expect(db.get('b')).to.equal('ok');
        });
    });
});
