import React from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { BIG, ConfirmButton, DeviceChips, minutes } from './parts';
import { VerdictActions, VerdictMark, verdictOf } from './RoomVerdict';
import RunFrame from './RunFrame';
import { untested } from './setup-state';
import type { RunProps } from './SetupRun';

/** One room: go there, stay there, see how well it is found and go on. */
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
    const start = (): void => void m.command('testStart', { device: m.device, room });
    /** The way to the next room is part of the test, so it starts at once; if it does not, that room shows why */
    const startNext = (next: string): void =>
        void m.command('testStart', { device: m.device, room: next }).then(() => onRun({ kind: 'test', room: next }));

    if (testing) {
        const lead = testing.phase === 'lead';
        return (
            <RunFrame
                model={m}
                title={t('suTestIn', { room: name })}
                device={testing.device}
                time={minutes(testing.remaining)}
                state={t(lead ? 'suGoThere' : 'suStayThere', { room: name })}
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
                <Typography sx={{ mb: 1 }}>{t(lead ? 'suTestLead' : 'suTestCount', { room: name })}</Typography>
                {!lead && testing.heard > 0 && (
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
                    {t(failed.error)}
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
            <Typography>{t('suTestText', { room: name })}</Typography>
        </RunFrame>
    );
}
