import mqtt from 'mqtt';

const RECONNECT_MS = 2000;
/** The login will not work without the user: do not fill the log of the broker. */
const REFUSED_RECONNECT_MS = 60_000;

export type PanelConnectionOptions = {
    host: string;
    port: number;
    username: string;
    password: string;
    tls: boolean;
    /** false: accept a self-signed certificate */
    rejectUnauthorized: boolean;
    clientId: string;
};

export type PanelConnectionEvents = {
    log: { debug(text: string): void; info(text: string): void; warn(text: string): void };
    onConnected(): void;
    onDisconnected(): void;
    onMessage(topic: string, payload: string, retained: boolean): void;
};

/**
 * Second MQTT connection, only for the NSPanels. Subscribes nlui-ble/ and the last will topics of the panels,
 * has no last will of its own and never touches espresense/.
 */
export class PanelConnection {
    private readonly client: mqtt.MqttClient;
    private readonly lwtTopics = new Set<string>();
    private connected = false;
    private errorLogged = false;
    private readonly timers = new Set<NodeJS.Timeout>();

    /**
     * @param options address and login
     * @param events callbacks
     */
    constructor(
        options: PanelConnectionOptions,
        private readonly events: PanelConnectionEvents,
    ) {
        this.client = mqtt.connect({
            protocol: options.tls ? 'mqtts' : 'mqtt',
            host: options.host,
            port: options.port,
            username: options.username || undefined,
            password: options.password || undefined,
            clientId: options.clientId,
            rejectUnauthorized: options.rejectUnauthorized,
            keepalive: 20,
            reconnectPeriod: RECONNECT_MS,
            // subscribing again on every connection also brings the retained messages
            resubscribe: false,
            // messages of an old epoch must not be sent after a reconnect
            queueQoSZero: false,
        });
        this.client.on('connect', () => {
            this.connected = true;
            this.errorLogged = false;
            events.log.info(`Connected to ${options.host}:${options.port}`);
            events.onConnected();
            this.subscribe('nlui-ble/+/+', true);
            for (const topic of this.lwtTopics) {
                this.subscribe(topic);
            }
        });
        this.client.on('close', () => {
            if (this.connected) {
                this.connected = false;
                events.log.info('Connection is closed');
                events.onDisconnected();
            }
        });
        this.client.on('error', (err: Error & { code?: string | number }) => {
            const text = `Connection to ${options.host}:${options.port} failed: ${err.message || err.code}`;
            const refused = err.code === 4 || err.code === 5;
            this.client.options.reconnectPeriod = refused ? REFUSED_RECONNECT_MS : RECONNECT_MS;
            // the client tries again every 2 seconds: only the first error is worth a warning
            if (this.errorLogged) {
                events.log.debug(text);
            } else {
                this.errorLogged = true;
                const hint = String(err.code).includes('CERT')
                    ? '. The certificate is not trusted: switch off the certificate check if the broker uses a self-signed one'
                    : refused
                      ? '. User or password are wrong, or the access was deleted in the NSPanel adapter: get a new access in the settings'
                      : '';
                events.log.warn(`${text}${hint}`);
            }
        });
        this.client.on('message', (topic, payload, packet) =>
            events.onMessage(topic, payload.toString('utf8'), packet.retain),
        );
    }

    publish(topic: string, payload: string, retain: boolean): void {
        if (!this.connected) {
            return;
        }
        this.client.publish(topic, payload, { qos: 0, retain }, err => {
            if (err) {
                this.events.log.debug(`Publishing ${topic} failed: ${err.message}`);
            }
        });
    }

    watchLwt(topic: string): void {
        if (this.lwtTopics.size >= 100 || this.lwtTopics.has(topic)) {
            return;
        }
        this.lwtTopics.add(topic);
        this.subscribe(topic);
    }

    /**
     * Get the retained info of a panel again.
     *
     * @param mac the panel
     */
    requestInfo(mac: string): void {
        const topic = `nlui-ble/${mac}/info`;
        this.subscribe(topic);
        // nlui-ble/+/+ stays subscribed, this one is needed for the retained message only
        const timer = setTimeout(() => {
            this.timers.delete(timer);
            if (this.connected) {
                this.client.unsubscribe(topic, () => {});
            }
        }, 5000);
        this.timers.add(timer);
    }

    private subscribe(topic: string, required = false): void {
        if (!this.connected) {
            return;
        }
        this.client.subscribe(topic, { qos: 0 }, (err, granted) => {
            // a broker refuses a subscription with the reason code 128 or higher
            if (!err && !granted?.some(g => g.qos >= 128)) {
                return;
            }
            if (!this.connected) {
                return;
            }
            if (required) {
                this.events.log.warn(`The broker refused the subscription of ${topic}: no data from the panels`);
            } else {
                // online/offline is also derived from the messages of the panel
                this.events.log.info(`The broker refused the subscription of ${topic}, going on without it`);
            }
        });
    }

    destroy(): void {
        for (const timer of this.timers) {
            clearTimeout(timer);
        }
        this.timers.clear();
        this.client.end();
    }
}
