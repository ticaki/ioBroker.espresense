import type React from 'react';
import {
    Alert,
    Box,
    Button,
    CircularProgress,
    FormControlLabel,
    LinearProgress,
    Switch,
    Typography,
} from '@mui/material';
import { BIG, DeviceChips } from './parts';
import { VerdictRow } from './RoomVerdict';
import type { SetupModel } from './SetupModel';
import type { Run } from './SetupRun';
import { roomFits, untested } from './setup-state';
import { worsePart } from './test-text';

/** Step 5: a test in every room. The adapter switches on by itself what passed; here it can be switched off again. */
export default function SetupTest(props: {
    model: SetupModel;
    onRun: (run: Run) => void;
    onRooms: () => void;
}): React.JSX.Element {
    const { model: m } = props;
    const { t, facts, use, learn } = m;
    const rooms = use?.rooms ?? [];
    const open = untested(use);
    const missing = rooms.filter(r => r.state === 'record');
    const left = open.length + missing.length;
    const unsure = rooms.filter(r => !open.includes(r.room) && r.state !== 'record' && !roomFits(facts, r.room));
    const place = m.device && m.whereIs(m.device);
    const names = (ids: { room: string }[]): string => ids.map(r => m.roomName(r.room)).join(', ');
    /** what the state of the switch means right now; green only if really everything fits */
    const state = (): [severity: 'success' | 'info' | 'warning', text: string] => {
        if (use?.on) {
            return unsure.length
                ? ['warning', t('suStateOnUnsure', { rooms: names(unsure) })]
                : left
                  ? ['info', t('suStateOnOpen', { n: left })]
                  : ['success', t('suStateOn')];
        }
        if (use?.offer) {
            return ['info', t('suStateOffer')];
        }
        const worse = rooms
            .filter(r => r.state === 'worse')
            .map(r => {
                const test = facts.tests.find(o => o.room === r.room);
                const part = test && worsePart(test);
                return `${m.roomName(r.room)}${part ? ` (${t(`suPart_${part}`)})` : ''}`;
            });
        return ['warning', worse.length ? t('suStateWorse', { rooms: worse.join(', ') }) : t('suStateSame')];
    };
    const [severity, text] = state();
    const enable = (enabled: boolean): void => void m.command('learnDeviceEnable', { device: m.device, enabled });
    return (
        <>
            {m.devices.length > 1 && (
                <Box sx={{ mb: 1.5 }}>
                    <DeviceChips
                        devices={m.devices}
                        value={m.device}
                        look={m.look}
                        disabled={m.busy}
                        onChange={device => void m.command('learnSession', { device })}
                    />
                </Box>
            )}
            {left > 0 && (
                <>
                    <Typography sx={{ mb: 1 }}>{t('suTestIntro')}</Typography>
                    <LinearProgress
                        variant="determinate"
                        value={rooms.length ? (1 - left / rooms.length) * 100 : 0}
                        sx={{ height: 6, borderRadius: 3, my: 0.5 }}
                    />
                </>
            )}
            {open.length > 0 && (
                <Button
                    variant="contained"
                    sx={{ ...BIG, my: 1 }}
                    disabled={m.busy || !learn?.testable}
                    onClick={() => props.onRun({ kind: 'test', room: open[0] })}
                    data-testid="setup-test-next"
                >
                    {t('suNextTest', { room: m.roomName(open[0]) })}
                </Button>
            )}
            {learn?.recalculating && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, my: 1 }}>
                    <CircularProgress size={18} />
                    <Typography variant="body2">{t('suRecalculating')}</Typography>
                </Box>
            )}
            {(use?.on || (!left && rooms.length > 0)) && (
                <Alert
                    severity={severity}
                    sx={{ my: 1 }}
                    data-testid="setup-use"
                >
                    {text}
                    {use?.offer && (
                        <Box sx={{ mt: 1 }}>
                            <Button
                                variant="contained"
                                sx={BIG}
                                disabled={m.busy}
                                onClick={() => enable(true)}
                                data-testid="setup-offer"
                            >
                                {t('flStep_enable')}
                            </Button>
                        </Box>
                    )}
                    {use?.on && place && (
                        <Typography sx={{ mt: 1 }}>
                            <b>{m.deviceName(use.device)}</b>: {t('suNowAt', { room: place })}
                        </Typography>
                    )}
                </Alert>
            )}
            {rooms.map(r => (
                <VerdictRow
                    key={r.room}
                    model={m}
                    room={r.room}
                    onRun={props.onRun}
                    onRooms={props.onRooms}
                />
            ))}
            <FormControlLabel
                sx={{ mt: 1 }}
                control={
                    <Switch
                        checked={!!use?.on}
                        disabled={m.busy || !use || (!use.on && !learn?.testable)}
                        onChange={e => enable(e.target.checked)}
                    />
                }
                label={t('suUse', { device: m.device ? m.deviceName(m.device) : '' })}
                data-testid="setup-switch"
                data-on={!!use?.on}
            />
        </>
    );
}
