import React from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { TEST_CARRIED_MS, TEST_LEAD_MS, TEST_STILL_MS } from '../../src/lib/room-test';
import type { Translate } from './learn';
import { BIG, ConfirmButton, DeviceChips, minutes } from './parts';
import { VerdictActions, VerdictMark, verdictOf } from './RoomVerdict';
import RunFrame from './RunFrame';
import { untested } from './setup-state';
import type { RunProps } from './SetupRun';
import { allowSignal, signal } from './signal';

/** What to do in a test, one line per phase */
const PHASES = [
    { phase: 'lead', seconds: TEST_LEAD_MS / 1000 },
    { phase: 'still', seconds: TEST_STILL_MS / 1000 },
    { phase: 'carried', seconds: TEST_CARRIED_MS / 1000 },
] as const;
const TEST_S = PHASES.reduce((sum, p) => sum + p.seconds, 0);

function TestSteps(props: {
    t: Translate;
    room: string;
    current?: string;
    /** seconds of the current phase, as the adapter says */
    total?: number;
}): React.JSX.Element {
    const { t, current, total } = props;
    return (
        <ol style={{ margin: '4px 0 12px', paddingLeft: 24, fontSize: 16 }}>
            {PHASES.map(({ phase, seconds }) => (
                <li
                    key={phase}
                    style={{ fontWeight: phase === current ? 700 : undefined }}
                    aria-current={phase === current ? 'step' : undefined}
                >
                    <Typography
                        sx={{ py: 0.5, fontWeight: 'inherit' }}
                        color={current && phase !== current ? 'text.secondary' : undefined}
                    >
                        {t(`suTestStep_${phase}`, { room: props.room, n: (phase === current && total) || seconds })}
                    </Typography>
                </li>
            ))}
        </ol>
    );
}

/** One room: go there, let the device lie, carry it around, see how well the room is found and go on. */
export default function TestRun(props: RunProps): React.JSX.Element {
    const { model: m, learn, room, onRun, onClose } = props;
    const { t } = m;
    const { testing } = learn;
    const name = m.roomName(room);
    /** end of the last test before this one, set while one runs */
    const before = React.useRef<number | undefined>(undefined);
    const [done, setDone] = React.useState(false);
    const last = Math.max(0, ...learn.tests.map(r => r.time));
    React.useEffect(() => {
        if (testing) {
            before.current ??= last;
            setDone(false);
        } else if (before.current !== undefined) {
            setDone(last > before.current);
            before.current = undefined;
        }
    }, [!!testing]);
    const failed = !testing && learn.testFailed?.room === room ? learn.testFailed : undefined;
    const start = (): void => {
        allowSignal();
        void m.command('testStart', { device: m.device, room });
    };
    /** The way to the next room is part of the test, so it starts at once; if it does not, that room shows why */
    const startNext = (next: string): void => {
        allowSignal();
        void m.command('testStart', { device: m.device, room: next }).then(() => onRun({ kind: 'test', room: next }));
    };
    const phase = testing?.phase;
    const phaseBefore = React.useRef(phase);
    React.useEffect(() => {
        // the device lies somewhere, the user stands some steps away
        if (phase !== phaseBefore.current && (phase === 'carried' || (!phase && phaseBefore.current === 'carried'))) {
            signal();
        }
        phaseBefore.current = phase;
    }, [phase]);

    if (testing) {
        return (
            <RunFrame
                model={m}
                title={t('suTestIn', { room: name })}
                device={testing.device}
                time={minutes(testing.remaining)}
                state={t(`suTestNow_${testing.phase}`, { room: name })}
                alert={testing.phase === 'carried'}
                progress={(1 - testing.remaining / testing.total) * 100}
                footer={
                    <>
                        {m.error && <Alert severity="warning">{m.error}</Alert>}
                        <ConfirmButton
                            big
                            label={t('suTestStop')}
                            confirm={t('suTestStopConfirm')}
                            disabled={m.busy}
                            onConfirm={() => void m.command('testStop')}
                            testId="test-stop"
                        />
                    </>
                }
            >
                <TestSteps
                    t={t}
                    room={name}
                    current={testing.phase}
                    total={testing.total}
                />
                {testing.phase === 'lead' && <Typography sx={{ mb: 1 }}>{t('suTestLead')}</Typography>}
                {testing.phase !== 'carried' && (
                    <Typography data-testid="test-left">
                        {t('suTestEnd', { time: minutes(testing.remainingAll) })}
                    </Typography>
                )}
                {testing.phase !== 'lead' && testing.heard > 0 && (
                    <Typography data-testid="test-tally">
                        {t('suTally', { n: testing.learned, total: testing.heard })}
                    </Typography>
                )}
                <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mt: 2 }}
                >
                    {t('suGoesOn')}
                </Typography>
            </RunFrame>
        );
    }

    if (done && !failed) {
        const verdict = verdictOf(m, room);
        const next = untested(m.use).find(r => r !== room);
        const good = verdict.mark === 'good';
        return (
            <RunFrame
                model={m}
                title={`${name}: ${verdict.title}`}
                device={m.device}
                onClose={() => onClose('test')}
                footer={
                    <>
                        {next ? (
                            <Button
                                variant={good ? 'contained' : 'outlined'}
                                sx={BIG}
                                disabled={m.busy}
                                onClick={() => startNext(next)}
                                data-testid="test-next-room"
                            >
                                {t('suStartTest', { room: m.roomName(next) })}
                            </Button>
                        ) : (
                            <Button
                                variant={good ? 'contained' : 'outlined'}
                                sx={BIG}
                                onClick={() => onClose('test')}
                                data-testid="test-finish"
                            >
                                {t('suToResult')}
                            </Button>
                        )}
                        {next && (
                            <Button
                                sx={BIG}
                                onClick={() => onClose('test')}
                                data-testid="test-later"
                            >
                                {t('suLater')}
                            </Button>
                        )}
                    </>
                }
            >
                <Box
                    sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mb: 2 }}
                    data-testid="test-result"
                    data-mark={verdict.mark}
                >
                    <VerdictMark mark={verdict.mark} />
                    <Typography>{verdict.text}</Typography>
                </Box>
                {!good && (
                    <VerdictActions
                        model={m}
                        verdict={verdict}
                        strong
                        onRun={onRun}
                        onRooms={() => onClose('rooms')}
                    />
                )}
                {m.use && untested(m.use).length > 0 && (
                    <Typography sx={{ mt: 2 }}>
                        {t('suTestLeft', { n: untested(m.use).length, total: m.use.rooms.length })}
                    </Typography>
                )}
            </RunFrame>
        );
    }

    return (
        <RunFrame
            model={m}
            title={t('suTestIn', { room: name })}
            device={m.device}
            onClose={() => onClose('test')}
            footer={
                <>
                    {m.error && <Alert severity="warning">{m.error}</Alert>}
                    <Button
                        variant="contained"
                        sx={BIG}
                        disabled={m.busy || !m.device}
                        onClick={start}
                        data-testid="test-start"
                    >
                        {t(failed ? 'suTestAgain' : 'suTestStart')}
                    </Button>
                </>
            }
        >
            {failed && (
                <Alert
                    severity="warning"
                    sx={{ mb: 2 }}
                    data-testid="test-failed"
                >
                    {t(failed.part ? `suTestFailed_${failed.part}` : failed.error)}
                </Alert>
            )}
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
            <Typography>{t('suTestText', { time: minutes(TEST_S) })}</Typography>
            <TestSteps
                t={t}
                room={name}
            />
        </RunFrame>
    );
}
