import React from 'react';
import { Alert, Box, Button, ButtonBase, CircularProgress, Collapse, Paper, Typography } from '@mui/material';
import CheckCircle from '@mui/icons-material/CheckCircle';
import ErrorOutlined from '@mui/icons-material/ErrorOutlined';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { BIG } from './parts';
import type { LearnStatus } from './learn';
import {
    deviceStand,
    enoughReceivers,
    nextStep,
    SETUP_STEPS,
    setupTarget,
    stepStates,
    untested,
    type DeviceStand,
    type StepId,
    type StepState,
} from './setup-state';
import SetupConnection from './SetupConnection';
import SetupDevices from './SetupDevices';
import SetupMap from './SetupMap';
import type { SetupModel } from './SetupModel';
import SetupRooms from './SetupRooms';
import SetupRun, { type Run } from './SetupRun';
import SetupTest from './SetupTest';

/** So long after the page was opened a missing connection is nothing that passes by itself (ms) */
const START_MS = 10000;

/** In this order the devices are named */
const STANDS: DeviceStand[] = ['untested', 'open', 'partly', 'failed', 'good', 'off'];

/** How far each device is, those with something left first */
function standsText(m: SetupModel, learn: LearnStatus): string {
    const names = new Map<string, string[]>();
    const stands = m.facts.devices.map(id => ({ id, ...deviceStand(learn, id) }));
    for (const wanted of STANDS) {
        for (const { id, stand, open, total } of stands.filter(s => s.stand === wanted)) {
            const text = m.t(`suStand_${stand}`, { n: open, total });
            names.set(text, [...(names.get(text) ?? []), m.deviceName(id)]);
        }
    }
    return [...names].map(([text, devices]) => `${devices.join(', ')}: ${text}`).join(' · ');
}

/** One line per step that says where it stands, also while it is folded */
function summary(m: SetupModel, step: StepId, state: StepState): string {
    const { t, facts, learn } = m;
    switch (step) {
        case 'connect':
            return state === 'done'
                ? t(facts.receivers.length === 1 ? 'suConnectedOne' : 'suConnected', {
                      n: facts.receivers.length,
                      names: facts.receivers.map(r => r.name).join(', '),
                  })
                : facts.connected
                  ? t('suNoReceivers')
                  : t('suNotConnected');
        case 'device':
            return m.selected
                .map(d => d.name || d.id)
                .slice(0, 5)
                .join(', ');
        case 'map': {
            const missing = facts.receivers.filter(r => !r.placed && !r.offMap).length;
            const kind = facts.map && t(`suMap_${facts.map}`);
            return kind && facts.map !== 'none' && missing
                ? `${kind} · ${t('suUnplaced', { n: missing })}`
                : (kind ?? t('suMapQuestion'));
        }
        case 'rooms':
            return state !== 'locked' && facts.rooms.length
                ? t(facts.devices.length > 1 ? 'suRoomsDoneAll' : 'suRoomsDone', {
                      n: facts.rooms.filter(r => !r.missing).length,
                      total: facts.rooms.length,
                  })
                : '';
        case 'test': {
            if (state === 'locked' || !m.use) {
                return '';
            }
            if (learn && facts.devices.length > 1) {
                return standsText(m, learn);
            }
            const open = untested(m.use).length;
            const all = m.use.rooms.length;
            const left = open ? t('suTestLeft', { n: open, total: all }) : '';
            const on = m.use.on ? t(state === 'done' ? 'suOnGood' : 'suOnPartly') : '';
            return [left, on].filter(Boolean).join(' · ') || (learn?.testable ? t('suTestAll') : '');
        }
    }
}

function StepMark(props: { state: StepState; number: number }): React.JSX.Element {
    if (props.state === 'done') {
        return <CheckCircle sx={{ color: 'success.main', fontSize: 32 }} />;
    }
    if (props.state === 'partly') {
        return <ErrorOutlined sx={{ color: 'warning.main', fontSize: 32 }} />;
    }
    return (
        <Box
            sx={{
                width: 28,
                height: 28,
                m: '2px',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                border: '2px solid',
                borderColor: props.state === 'locked' ? 'text.disabled' : 'primary.main',
                color: props.state === 'locked' ? 'text.disabled' : 'primary.main',
            }}
        >
            {props.number}
        </Box>
    );
}

export default function SetupSteps(props: { model: SetupModel }): React.JSX.Element {
    const { model: m } = props;
    const { t, facts, learn } = m;
    const states = stepStates(facts);
    const next = nextStep(states);
    /** chosen by the user or found when the page was opened, null = all folded */
    const [open, setOpen] = React.useState<StepId | null | undefined>();
    // the page may have been opened while the adapter starts: with a known broker the connection follows in a moment
    const configured = !!m.setting(m.setting('MQTTUseServer') === true ? 'MQTTUsername' : 'MQTTServerIp');
    const [waited, setWaited] = React.useState(false);
    React.useEffect(() => {
        const timer = setTimeout(() => setWaited(true), START_MS);
        return () => clearTimeout(timer);
    }, []);
    // the receivers are read apart from the status: without them a finished step would look open
    const ready = !!facts.connected && !!learn && m.loaded && (facts.receivers.length > 0 || !learn.setup.receivers);
    // the adapter needs a moment after a start: nothing is claimed until it answered and everything is read
    const loading = facts.alive && (facts.connected === undefined || (facts.connected && !ready && !waited));
    const settled = !loading && (facts.connected ? ready : !configured || waited);
    /** a link led to the box for outside, until another step is opened */
    const [notHome, setNotHome] = React.useState(false);
    /** opened without a connection that may still come, and nothing was touched since */
    const waiting = React.useRef(false);
    React.useEffect(() => {
        if (settled && (open === undefined || (ready && waiting.current))) {
            waiting.current = !ready && configured;
            const { step: target, notHome: outside } = setupTarget;
            setupTarget.step = undefined;
            setupTarget.notHome = undefined;
            setNotHome(!!outside);
            setOpen(
                target && states[target] !== 'locked' ? target : (next ?? (states.test === 'locked' ? null : 'test')),
            );
        }
    }, [settled, ready]);
    const touched = m.unsaved('MQTTUseServer', 'MQTTServerIp', 'MQTTServerPort', 'MQTTUsername', 'MQTTPassword');
    React.useEffect(() => {
        if (touched) {
            waiting.current = false;
        }
    }, [touched]);
    const refs = React.useRef<Partial<Record<StepId, HTMLDivElement | null>>>({});
    const goTo = (step: StepId | null): void => {
        waiting.current = false;
        setOpen(step);
        setNotHome(false);
        m.clearError();
        if (step) {
            // after the others are folded
            setTimeout(() => refs.current[step]?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 350);
        }
    };
    /** recording or test, in a window of its own: time, state and button have to be seen together */
    const [run, setRun] = React.useState<Run | undefined>();
    const running = learn?.walking ? 'walk' : learn?.testing ? 'test' : undefined;
    React.useEffect(() => {
        // it belongs to the adapter: the page may have been closed or asleep meanwhile
        if (running && !run && learn) {
            setRun({ kind: running, room: (learn.walking ?? learn.testing)?.room ?? '' });
        }
    }, [running]);
    const enough = enoughReceivers(facts);
    const steps = enough ? SETUP_STEPS : SETUP_STEPS.slice(0, 2);
    const content = (step: StepId): React.JSX.Element => {
        switch (step) {
            case 'connect':
                return <SetupConnection model={m} />;
            case 'device':
                return <SetupDevices model={m} />;
            case 'map':
                return (
                    <SetupMap
                        model={m}
                        onNext={() => goTo('rooms')}
                    />
                );
            case 'rooms':
                return (
                    <SetupRooms
                        model={m}
                        notHome={notHome}
                        onWalk={room => setRun({ kind: 'walk', room })}
                    />
                );
            case 'test':
                return (
                    <SetupTest
                        model={m}
                        onRun={setRun}
                        onRooms={() => goTo('rooms')}
                    />
                );
        }
    };
    if (loading) {
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, p: 2 }}>
                <CircularProgress size={28} />
                <Typography>{t('suLoading')}</Typography>
            </Box>
        );
    }
    return (
        <>
            {steps.map((step, i) => {
                const state = states[step];
                const unfolded = open === step;
                const following = steps[i + 1];
                const onward = following && (state === 'done' || state === 'partly') && states[following] !== 'locked';
                return (
                    <Paper
                        key={step}
                        ref={el => {
                            refs.current[step] = el;
                        }}
                        variant="outlined"
                        sx={{ mb: 1, scrollMarginTop: 8, ...(unfolded && { borderColor: 'primary.main' }) }}
                        data-testid={`setup-${step}`}
                        data-state={state}
                    >
                        <ButtonBase
                            disabled={state === 'locked'}
                            onClick={() => goTo(unfolded ? null : step)}
                            aria-expanded={unfolded}
                            sx={{
                                width: '100%',
                                display: 'flex',
                                gap: 1.5,
                                p: 1.5,
                                textAlign: 'left',
                                justifyContent: 'flex-start',
                            }}
                            data-testid={`setup-open-${step}`}
                        >
                            <StepMark
                                state={state}
                                number={i + 1}
                            />
                            <Box sx={{ flex: 1, minWidth: 0 }}>
                                <Typography
                                    sx={{ fontWeight: 600, fontSize: 17 }}
                                    color={state === 'locked' ? 'text.disabled' : 'text.primary'}
                                >
                                    {t(`suStep_${step}`)}
                                </Typography>
                                <Typography
                                    variant="body2"
                                    color="text.secondary"
                                    data-testid={`setup-summary-${step}`}
                                >
                                    {summary(m, step, state)}
                                </Typography>
                            </Box>
                            {state !== 'locked' && (
                                <ExpandMore sx={{ transform: unfolded ? 'rotate(180deg)' : undefined }} />
                            )}
                        </ButtonBase>
                        <Collapse
                            in={unfolded}
                            unmountOnExit
                        >
                            <Box sx={{ px: { xs: 1.5, sm: 2 }, pb: 2 }}>
                                {m.error && !run && (
                                    <Alert
                                        severity="warning"
                                        sx={{ mb: 1 }}
                                        onClose={m.clearError}
                                        data-testid="setup-error"
                                    >
                                        {m.error}
                                    </Alert>
                                )}
                                {content(step)}
                                {onward && (
                                    <Button
                                        variant="contained"
                                        sx={{ ...BIG, mt: 2 }}
                                        onClick={() => goTo(following)}
                                        data-testid={`setup-next-${step}`}
                                    >
                                        {t('suNext', { step: t(`suStep_${following}`) })}
                                    </Button>
                                )}
                            </Box>
                        </Collapse>
                    </Paper>
                );
            })}
            {!enough && facts.connected && facts.receivers.length > 0 && (
                <Alert
                    severity="info"
                    data-testid="setup-few"
                >
                    {t(facts.receivers.length === 1 ? 'suFewReceiversOne' : 'suFewReceivers', {
                        n: facts.receivers.length,
                        need: learn?.setup.needed ?? 3,
                    })}
                </Alert>
            )}
            {states.rooms === 'done' && facts.map !== 'none' && facts.receivers.some(r => r.placed) && (
                <Box
                    sx={{ mt: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}
                    data-testid="setup-position"
                >
                    <Typography>{t('suSeePosition')}</Typography>
                    {m.openPlan && (
                        <Button
                            sx={{ minHeight: 44, textTransform: 'none', px: 0 }}
                            onClick={m.openPlan}
                            data-testid="setup-to-plan"
                        >
                            {t('suToPlan')}
                        </Button>
                    )}
                </Box>
            )}
            {facts.chosen && enough && (
                <Box
                    sx={{ mt: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}
                    data-testid="setup-presence"
                >
                    <Typography>{t('prFromSetup')}</Typography>
                    {m.openPresence && (
                        <Button
                            sx={{ minHeight: 44, textTransform: 'none', px: 0 }}
                            onClick={m.openPresence}
                            data-testid="setup-to-presence"
                        >
                            {t('prToPresence')}
                        </Button>
                    )}
                </Box>
            )}
            {run && learn && (
                <SetupRun
                    model={m}
                    learn={learn}
                    run={run}
                    onRun={setRun}
                    onClose={target => {
                        setRun(undefined);
                        m.clearError();
                        if (target) {
                            goTo(target);
                        }
                    }}
                />
            )}
        </>
    );
}
