// @ts-nocheck
'use strict';

/**
 * Simulated NSPanel for the tests: the panel side of the protocol nlui-ble, version 1.
 * Clock and transport are supplied by the test.
 */
class PanelSimulator {
    /**
     * @param {{mac: string, name?: string, adv?: boolean, lwt?: string, now: () => number, send: (topic: string, payload: string, retain: boolean) => void}} options
     */
    constructor(options) {
        this.mac = options.mac;
        this.name = options.name ?? 'Tasmota';
        /** the firmware can send its own beacon */
        this.adv = !!options.adv;
        this.lwt = options.lwt ?? `sim/${options.mac}/tele/LWT`;
        this.now = options.now;
        this.transport = options.send;
        /** everything received, newest last */
        this.received = [];
        this.boot();
    }

    boot() {
        this.bootTime = Math.floor(this.now() / 1000);
        this.bootMs = this.now();
        this.cfg = undefined;
        this.table = new Map();
        this.lastStat = -Infinity;
    }

    send(kind, message, retain = false) {
        const payload = JSON.stringify(message);
        if (Buffer.byteLength(payload) > 1000) {
            throw new Error(`panel message of ${payload.length} bytes`);
        }
        this.transport(`nlui-ble/${this.mac}/${kind}`, payload, retain);
    }

    /** MQTT connection established */
    online() {
        this.transport(this.lwt, 'Online', true);
        this.sendInfo();
        this.lastStat = -Infinity;
    }

    sendInfo() {
        this.send(
            'info',
            {
                v: 1,
                mac: this.mac,
                ip: '10.0.0.1',
                name: this.name,
                lwt: this.lwt,
                fw: '15.2.0',
                drv: 1,
                boot: this.bootTime,
                slots: 512,
                ...(this.adv ? { adv: 1 } : {}),
            },
            true,
        );
    }

    /** Message of the adapter */
    receive(kind, payload) {
        const message = JSON.parse(payload);
        this.received.push({ kind, message, length: Buffer.byteLength(payload) });
        if (kind === 'cfg') {
            const changed = !this.cfg || this.cfg.e !== message.e;
            const on = !!this.cfg?.on;
            this.cfg = message;
            if (changed) {
                for (const entry of this.table.values()) {
                    entry.ask = this.now();
                    entry.wait = 5000;
                }
            }
            if (on !== !!message.on) {
                this.lastStat = -Infinity;
            }
        } else if (kind === 'rule' && this.cfg && message.e === this.cfg.e) {
            for (const [a, action, ttl] of message.r) {
                const entry = this.table.get(a);
                if (!entry) {
                    continue;
                }
                if (action === 2) {
                    entry.ask = this.now();
                    continue;
                }
                entry.action = action;
                entry.ask = ttl ? this.now() + ttl * 1000 : Infinity;
                entry.wait = 5000;
            }
        }
    }

    /** A packet was received over the air */
    advertise(a, rssi, payload) {
        if (!this.cfg?.on) {
            return;
        }
        let entry = this.table.get(a);
        if (!entry) {
            entry = { forms: new Set(), action: undefined, ask: this.now(), wait: 5000, values: [] };
            this.table.set(a, entry);
        }
        if (!entry.forms.has(payload) && entry.forms.size < 4) {
            entry.forms.add(payload);
            entry.ask = this.now();
        }
        entry.values.push(rssi);
        entry.last = this.now();
    }

    /** Call about once per second */
    step() {
        const now = this.now();
        if (this.cfg?.on) {
            const asked = [];
            for (const [a, entry] of this.table) {
                if (now - entry.last > 150000) {
                    this.table.delete(a);
                } else if (entry.ask <= now && entry.forms.size) {
                    for (const form of entry.forms) {
                        asked.push([a, entry.values.at(-1) ?? -80, form]);
                    }
                    entry.ask = now + entry.wait;
                    entry.wait = Math.min(entry.wait * 3, 300000);
                }
            }
            for (const item of asked) {
                this.send('new', { e: this.cfg.e, d: [item] });
            }
            const iv = this.cfg.iv || 1000;
            if (now - (this.lastReport || 0) >= iv) {
                this.lastReport = now;
                const reports = [];
                for (const [a, entry] of this.table) {
                    if (entry.action === 1 && entry.values.length) {
                        const sorted = [...entry.values].sort((x, y) => x - y);
                        reports.push([a, sorted.length, sorted[sorted.length >> 1], now - entry.last]);
                    }
                    entry.values = [];
                }
                if (reports.length) {
                    this.send('rssi', { e: this.cfg.e, iv, d: reports });
                }
            }
        }
        if (now - this.lastStat >= 60000) {
            this.lastStat = now;
            this.send('stat', {
                up: Math.floor((now - this.bootMs) / 1000),
                heap: 70000,
                minheap: 60000,
                adv: 100,
                lost: 0,
                used: this.table.size,
                rep: [...this.table.values()].filter(e => e.action === 1).length,
                on: this.cfg?.on ? 1 : 0,
            });
        }
    }

    get cfgs() {
        return this.received.filter(r => r.kind === 'cfg').map(r => r.message);
    }

    /** last decision for an address */
    action(a) {
        return this.table.get(a)?.action;
    }
}

module.exports = { PanelSimulator };
