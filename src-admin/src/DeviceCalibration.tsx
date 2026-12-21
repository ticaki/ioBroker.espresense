import type React from 'react';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';
import { Alert, Box, Button, Chip, LinearProgress, Paper, Typography } from '@mui/material';
import { ask } from './learn';

/** Part of the answer of learnGet, see calibrationStatus in src/lib/learning.ts */
interface CalibrationStatus {
    steps: number;
    running?: { device: string; step: number; remaining: number; total: number };
    reference?: string;
    devices: Record<string, { done: number[]; offset?: number; spread?: number; failed: boolean }>;
}

interface DeviceCalibrationState extends ConfigGenericState {
    devices: { id: string; name: string }[];
    device?: string;
    status?: CalibrationStatus;
    busy: boolean;
    error?: string;
}

const POLL_MS = 1500;
const STEP_SECONDS = 25;

/** Guided one-time calibration of the devices: 8 positions at one spot, see src/lib/device-calibration.ts */
export default class DeviceCalibration extends ConfigGeneric<ConfigGenericProps, DeviceCalibrationState> {
    private timer: ReturnType<typeof setInterval> | null = null;
    private mounted = false;
    private polling = false;
    /** revision of the last answer: the learned points are only sent again if they changed */
    private rev = -1;

    constructor(props: ConfigGenericProps) {
        super(props);
        this.state = { ...this.state, devices: [], busy: false };
    }

    async componentDidMount(): Promise<void> {
        await super.componentDidMount();
        this.mounted = true;
        await this.loadDevices();
        await this.poll();
        if (this.mounted) {
            this.timer = setInterval(() => void this.poll(), POLL_MS);
        }
    }

    componentWillUnmount(): void {
        this.mounted = false;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        super.componentWillUnmount();
    }

    private get ns(): string {
        return `${this.props.oContext.adapterName}.${this.props.oContext.instance}`;
    }

    private tr(key: string, values: Record<string, string | number> = {}): string {
        return Object.entries(values).reduce(
            (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
            this.getText(key),
        );
    }

    private nameOf(obj: ioBroker.Object | undefined, fallback: string): string {
        const name = obj?.common?.name;
        if (!name) {
            return fallback;
        }
        if (typeof name === 'string') {
            return name;
        }
        const lang = this.props.oContext.systemConfig?.language ?? 'en';
        return name[lang] ?? name.en ?? Object.values(name)[0] ?? fallback;
    }

    private async loadDevices(): Promise<void> {
        const prefix = `${this.ns}.devices.`;
        try {
            const objs = await this.props.oContext.socket.getObjectViewSystem('device', prefix, `${prefix}\u9999`);
            const devices = Object.entries(objs)
                .map(([id, obj]) => ({ id: id.slice(prefix.length), obj }))
                .filter(({ id }) => !id.includes('.') && !id.startsWith('node_'))
                .map(({ id, obj }) => ({ id, name: this.nameOf(obj, id) }))
                .sort((a, b) => a.name.localeCompare(b.name));
            if (this.mounted) {
                this.setState({ devices });
            }
        } catch {
            // shown as "no devices"
        }
    }

    private async poll(): Promise<void> {
        if (this.polling || !this.props.alive) {
            return;
        }
        this.polling = true;
        try {
            const { device } = this.state;
            const answer = await ask<{ rev: number; calibration: CalibrationStatus }>(
                this.props.oContext.socket,
                this.ns,
                'learnGet',
                { ...(device ? { device } : {}), rev: this.rev },
            );
            this.rev = answer.rev;
            if (this.mounted) {
                const running = answer.calibration.running?.device;
                this.setState({ status: answer.calibration, ...(running && !device ? { device: running } : {}) });
            }
        } catch {
            // the next request follows
        }
        this.polling = false;
    }

    private async command(command: string, data: Record<string, unknown>): Promise<void> {
        this.setState({ busy: true, error: undefined });
        try {
            const answer = await ask<{ calibration: CalibrationStatus }>(
                this.props.oContext.socket,
                this.ns,
                command,
                data,
            );
            if (this.mounted) {
                this.setState({ status: answer.calibration });
            }
        } catch (e) {
            if (this.mounted) {
                this.setState({ error: this.getText((e as Error).message) });
            }
        }
        if (this.mounted) {
            this.setState({ busy: false });
        }
    }

    /** dB with one decimal in the language of the admin, e.g. 1,4 */
    private db(value: number | undefined, sign = false): string {
        if (value === undefined) {
            return '?';
        }
        const lang = this.props.oContext.systemConfig?.language ?? 'en';
        const text = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value);
        return sign && value > 0 ? `+${text}` : text;
    }

    private deviceName = (id: string): string => this.state.devices.find(d => d.id === id)?.name ?? id;

    private position(step: number): string {
        return `${this.getText(step < 4 ? 'dcFace_up' : 'dcFace_down')}, ${this.getText(`dcDir_${step % 4}`)}`;
    }

    private renderResult(id: string): React.JSX.Element | null {
        const { status } = this.state;
        const own = status?.devices[id];
        if (!own || own.done.length < (status?.steps ?? 8)) {
            return null;
        }
        if (own.failed) {
            return <Alert severity="warning">{this.getText('dcFailed')}</Alert>;
        }
        if (status?.reference === id) {
            return <Alert severity="success">{this.tr('dcReference', { spread: this.db(own.spread) })}</Alert>;
        }
        if (own.offset === undefined) {
            return <Alert severity="warning">{this.getText('dcNoOffset')}</Alert>;
        }
        return (
            <Alert severity="success">
                {this.tr('dcOffset', {
                    offset: this.db(own.offset, true),
                    reference: status?.reference ? this.deviceName(status.reference) : '',
                    spread: this.db(own.spread),
                })}
            </Alert>
        );
    }

    renderItem(): React.JSX.Element {
        const { devices, device, status, busy, error } = this.state;
        const steps = status?.steps ?? 8;
        const running = status?.running;
        const own = device ? status?.devices[device] : undefined;
        const done = new Set(own?.done ?? []);
        const next = [...Array(steps).keys()].find(i => !done.has(i));
        const step = running && running.device === device ? running.step : next;
        const others = Object.keys(status?.devices ?? {}).filter(id => id !== device);
        return (
            <Box sx={{ maxWidth: 900 }}>
                <Typography variant="h6">{this.getText('dcTitle')}</Typography>
                <Typography sx={{ my: 1 }}>{this.getText('dcIntro')}</Typography>
                <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mb: 2 }}
                >
                    {this.getText('dcHint')}
                </Typography>
                {error && (
                    <Alert
                        severity="error"
                        sx={{ mb: 1 }}
                    >
                        {error}
                    </Alert>
                )}
                <Typography sx={{ fontWeight: 600 }}>{this.getText('dcChooseDevice')}</Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, my: 1 }}>
                    {devices.map(d => (
                        <Button
                            key={d.id}
                            variant={d.id === device ? 'contained' : 'outlined'}
                            disabled={!!running}
                            onClick={() => this.setState({ device: d.id })}
                            sx={{ textTransform: 'none' }}
                            data-testid={`calibrate-device-${d.id}`}
                        >
                            {d.name}
                            {status?.devices[d.id]?.done.length === steps ? ' ✓' : ''}
                        </Button>
                    ))}
                </Box>
                {!devices.length && <Alert severity="info">{this.getText('dcNoDevices')}</Alert>}
                {device && (
                    <Paper
                        variant="outlined"
                        sx={{ p: 2, my: 2 }}
                    >
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mb: 2 }}>
                            {[...Array(steps).keys()].map(i => (
                                <Chip
                                    key={i}
                                    label={`${i + 1}`}
                                    color={done.has(i) ? 'success' : i === step ? 'primary' : 'default'}
                                    variant={i === step ? 'filled' : 'outlined'}
                                    title={this.position(i)}
                                    // a position can be recorded again
                                    onClick={running || busy ? undefined : () => void this.start(device, i)}
                                    data-testid={`calibrate-step-${i}`}
                                />
                            ))}
                        </Box>
                        {step !== undefined && (
                            <>
                                <Typography variant="h6">{this.tr('dcStep', { n: step + 1, total: steps })}</Typography>
                                <Typography sx={{ fontSize: 18, my: 1 }}>{this.position(step)}</Typography>
                            </>
                        )}
                        {running?.device === device ? (
                            <Box sx={{ my: 2 }}>
                                <Typography>{this.tr('dcRunning', { s: running.remaining })}</Typography>
                                <LinearProgress
                                    variant="determinate"
                                    value={((running.total - running.remaining) / running.total) * 100}
                                    sx={{ height: 8, borderRadius: 4, mt: 1 }}
                                />
                            </Box>
                        ) : (
                            step !== undefined && (
                                <Button
                                    variant="contained"
                                    size="large"
                                    disabled={busy || !!running || !this.props.alive}
                                    onClick={() => void this.start(device, step)}
                                    sx={{ my: 1, minHeight: 48 }}
                                    data-testid="calibrate-start"
                                >
                                    {this.tr('dcStart', { n: step + 1, s: STEP_SECONDS })}
                                </Button>
                            )
                        )}
                        {this.renderResult(device)}
                        {done.size > 0 && !running && (
                            <Button
                                size="small"
                                color="warning"
                                disabled={busy}
                                onClick={() => void this.command('learnCalibrateReset', { device })}
                                sx={{ mt: 1 }}
                            >
                                {this.getText('dcReset')}
                            </Button>
                        )}
                    </Paper>
                )}
                {others.length > 0 && (
                    <>
                        <Typography sx={{ fontWeight: 600, mt: 2 }}>{this.getText('dcCalibrated')}</Typography>
                        {others.map(id => (
                            <Box
                                key={id}
                                sx={{ my: 1 }}
                            >
                                <Typography variant="body2">{this.deviceName(id)}</Typography>
                                {this.renderResult(id) ?? (
                                    <Typography
                                        variant="body2"
                                        color="text.secondary"
                                    >
                                        {this.tr('dcPartly', {
                                            n: status?.devices[id].done.length ?? 0,
                                            total: steps,
                                        })}
                                    </Typography>
                                )}
                            </Box>
                        ))}
                    </>
                )}
            </Box>
        );
    }

    private async start(device: string, step: number): Promise<void> {
        await this.command('learnCalibrate', { device, step });
    }
}
