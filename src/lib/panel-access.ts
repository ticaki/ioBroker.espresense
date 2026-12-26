/**
 * Login for the panel connection from the NSPanel adapter (sendTo command getMqttAccess).
 * The password goes only into the answer to the admin, which encrypts it when the user saves.
 */

import { connect } from 'node:net';

const COMMAND = 'getMqttAccess';
const TIMEOUT_MS = 10_000;
const PROBE_MS = 2000;

/** Error codes are keys of the admin translations */
export type PanelAccessAnswer = { native: Record<string, unknown>; result: string } | { error: string };

export type PanelAccessAdapter = Pick<
    ioBroker.Adapter,
    'namespace' | 'getForeignObjectAsync' | 'getForeignStateAsync' | 'sendToAsync' | 'setTimeout' | 'clearTimeout'
> & { log: Pick<ioBroker.Logger, 'debug' | 'info' | 'warn'> };

const KNOWN_ERRORS = ['noInternalBroker', 'locked', 'invalidName', 'noAddress', 'saveFailed'];

/**
 * First address that accepts a connection.
 *
 * @param hosts addresses, best first
 * @param port the port
 * @returns the address; the first one if none answers
 */
async function reachableHost(hosts: string[], port: number): Promise<string> {
    for (const host of hosts.length > 1 ? hosts.slice(0, 5) : []) {
        const reachable = await new Promise<boolean>(resolve => {
            const socket = connect({ host, port, timeout: PROBE_MS });
            const done = (ok: boolean) => (): void => {
                socket.destroy();
                resolve(ok);
            };
            socket.once('connect', done(true));
            socket.once('timeout', done(false));
            socket.once('error', done(false));
        });
        if (reachable) {
            return host;
        }
    }
    return hosts[0];
}

/** Every successful request makes the password before invalid: a double click must not send a second one. */
const running = new Map<string, Promise<PanelAccessAnswer>>();

/**
 * Ask an instance of the NSPanel adapter for a login; one request at a time.
 *
 * @param adapter this adapter
 * @param instance e.g. nspanel-lovelace-ui.0
 * @param timeoutMs time to wait for the answer
 * @returns values for the admin form or an error code
 */
export function fetchPanelAccess(
    adapter: PanelAccessAdapter,
    instance: unknown,
    timeoutMs = TIMEOUT_MS,
): Promise<PanelAccessAnswer> {
    const key = `${adapter.namespace} ${JSON.stringify(instance)}`;
    let request = running.get(key);
    if (!request) {
        request = requestAccess(adapter, instance, timeoutMs).finally(() => running.delete(key));
        running.set(key, request);
    }
    return request;
}

/**
 * Ask an instance of the NSPanel adapter for a login to its internal MQTT broker.
 *
 * @param adapter this adapter
 * @param instance e.g. nspanel-lovelace-ui.0
 * @param timeoutMs time to wait for the answer
 * @returns values for the admin form or an error code
 */
async function requestAccess(
    adapter: PanelAccessAdapter,
    instance: unknown,
    timeoutMs: number,
): Promise<PanelAccessAnswer> {
    const fail = (code: string): PanelAccessAnswer => {
        adapter.log.info(`MQTT access for the panels: ${code}`);
        return { error: `panelAccess_${code}` };
    };
    if (typeof instance !== 'string' || !/^nspanel-lovelace-ui\.\d+$/.test(instance)) {
        return fail('noInstance');
    }
    const object = await adapter.getForeignObjectAsync(`system.adapter.${instance}`);
    const alive = await adapter.getForeignStateAsync(`system.adapter.${instance}.alive`);
    if (!object || alive?.val !== true) {
        return fail('notRunning');
    }
    let answer: unknown;
    let timer: ioBroker.Timeout | undefined;
    try {
        answer = await Promise.race([
            adapter.sendToAsync(instance, COMMAND, { iam: adapter.namespace }),
            new Promise((_, reject) => {
                timer = adapter.setTimeout(() => reject(new Error('timeout')), timeoutMs);
            }),
        ]);
    } catch {
        return fail('noAnswer');
    } finally {
        adapter.clearTimeout(timer);
    }
    const a = (typeof answer === 'object' && answer !== null ? answer : {}) as Record<string, unknown>;
    if (a.error !== undefined) {
        return fail(typeof a.error === 'string' && KNOWN_ERRORS.includes(a.error) ? a.error : 'unknownAnswer');
    }
    const port = Number(a.port);
    if (
        a.ok !== true ||
        typeof a.host !== 'string' ||
        !a.host ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        typeof a.username !== 'string' ||
        typeof a.password !== 'string' ||
        !a.password
    ) {
        return fail('unknownAnswer');
    }
    const others = Array.isArray(a.hosts) ? a.hosts.filter((h): h is string => typeof h === 'string' && !!h) : [];
    const host = await reachableHost([...new Set([a.host, ...others])], port);
    adapter.log.info(`MQTT access for the panels received from ${instance}`);
    return {
        native: {
            panelsIp: host,
            panelsPort: port,
            panelsUsername: a.username,
            panelsPassword: a.password,
            panelsTls: a.tls !== false,
            panelsVerifyTls: a.rejectUnauthorized !== false,
        },
        result: 'panelAccess_ok',
    };
}
