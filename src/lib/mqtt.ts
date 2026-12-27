import type { IClientPublishOptions } from 'mqtt';
import mqtt from 'mqtt'; // import namespace "mqtt"
import { Level } from 'level';

//@ts-expect-error no types
import aedesPersistencelevel from 'aedes-persistence-level';

import type { AdapterClassDefinition } from './library';
import { BaseClass } from './library';
import { storeRetainedInBackground } from './retained-queue';

import { Aedes } from 'aedes';
import type { Client } from 'aedes';
import type { Server } from 'node:net';
import { createServer } from 'node:net';
import type { Espresense } from '../main';

export class MQTTClientClass extends BaseClass {
    client: mqtt.MqttClient;
    data: any = {};
    /** messages outside espresense/: the BLE scanners that use this connection */
    other: ((topic: string, payload: string, retained: boolean) => void) | undefined;
    constructor(adapter: AdapterClassDefinition, ip: string, port: number, username: string, password: string) {
        super(adapter, 'mqttClient');
        this.client = mqtt.connect(`mqtt://${ip}:${port}`, {
            username: username,
            password: password,
            clientId: `${this.adapter.host}_${this.adapter.namespace}`,
        });
        this.client.on('connect', () => {
            this.log.info(`Connection is active.`);
            this.adapter.setState('info.connection', true, true).catch(() => {});
            this.client.subscribe('espresense/#', err => {
                if (err) {
                    this.log.error(`On subscribe: ${err}`);
                } else {
                    this.log.info('Subscripe to topic espresense/#');
                }
            });
        });
        this.client.on('disconnect', () => {
            this.adapter.setState('info.connection', false, true).catch(() => {});
            this.log.debug(`disconnected`);
        });
        this.client.on('error', err => {
            this.log.error(`${err as unknown as string}`);
        });

        this.client.on('close', () => {
            this.adapter.setState('info.connection', false, true).catch(() => {});
            this.log.info(`Connection is closed.`);
        });

        this.client.on('message', (topic, message, packet) => {
            const raw = message.toString();
            if (!topic.startsWith('espresense/')) {
                this.other?.(topic, raw, packet.retain);
                return;
            }
            let value: any;
            try {
                value = JSON.parse(raw);
                if (typeof value === 'string') {
                    throw new Error('nope');
                }
            } catch {
                if (raw === 'ON' || raw === 'OFF') {
                    value = raw === 'ON';
                } else if (raw.trim() === '' || isNaN(Number(raw))) {
                    // Number() (not parseFloat) so strings like "192.168.1.5" or "4.0.1" stay strings
                    value = raw;
                } else {
                    value = parseFloat(raw);
                }
            }
            this.adapter.handleMessage(topic, value).catch(e => this.log.error(`handleMessage: ${e}`));
        });
    }
    async publish(topic: string, message: string, opt: IClientPublishOptions): Promise<void> {
        this.log.debug(`Publishing topic: ${topic} with message: ${message}.`);
        await this.client.publishAsync(topic, message, opt);
    }

    destroy(): void {
        this.client.end();
    }
}

export class MQTTServerClass extends BaseClass {
    aedes: Aedes;
    server: Server;
    private port: number;
    constructor(adapter: Espresense, port: number, username: string, password: string, path: string) {
        super(adapter, 'mqttServer');
        this.port = port;
        const persistence = aedesPersistencelevel(new Level(path));
        storeRetainedInBackground(persistence, (topic, e) =>
            this.log.warn(`Cannot store retained message ${topic}: ${String(e)}`),
        );
        // maxSubscriptions: limit per client (aedes advisory GHSA-7rcr-g932-x8pv); a node needs only a few
        this.aedes = new Aedes({ persistence: persistence, maxSubscriptions: 100 });
        this.server = createServer(this.aedes.handle);

        this.aedes.authenticate = (
            client: Client,
            un: Readonly<string | undefined>,
            pw: Readonly<Buffer | undefined>,
            callback: any,
        ) => {
            const confirm = username === un && pw !== undefined && password === pw.toString();
            if (!confirm) {
                this.log.warn(`Login denied client: ${client.id}. User name or password wrong!`);
            } else {
                this.log.info(`Client ${client.id} login successful.`);
            }
            callback(null, confirm);
        };
    }

    async start(): Promise<void> {
        // aedes 1.x: broker.closed = true until listen() is called
        await this.aedes.listen();
        await new Promise<void>((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(this.port, () => {
                this.server.removeListener('error', reject);
                this.log.info(`Started and listening on port ${this.port}`);
                resolve();
            });
        });
    }

    destroy(): void {
        this.aedes.close();
        this.server.close();
    }
}
