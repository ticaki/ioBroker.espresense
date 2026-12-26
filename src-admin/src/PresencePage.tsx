import React from 'react';
import { Alert, Box, Button, CircularProgress, Typography } from '@mui/material';
import { cleanId } from './geometry';
import NumberInput from './NumberInput';
import { BIG, minutes } from './parts';
import {
    entranceBegun,
    entrancesOf,
    findRoom,
    hasEntrance,
    homeStatesOf,
    INSIDE_RANGE,
    INSIDE_S,
    oldPresence,
    takeOver,
    type EntranceDraft,
    type HomeInfo,
    type HomeStateDraft,
} from './presence-state';
import PresenceEntrance from './PresenceEntrance';
import type { PresenceModel, PresenceSetting } from './PresenceModel';
import PresenceNow from './PresenceNow';
import PresenceState from './PresenceState';

const POLL_MS = 2000;
const SETTINGS: PresenceSetting[] = ['entrances', 'homeStates', 'insideSeconds'];

function Section(props: { title: string; children: React.ReactNode; testId: string }): React.JSX.Element {
    return (
        <Box
            component="section"
            sx={{ mb: 3 }}
            data-testid={props.testId}
        >
            <Typography
                component="h2"
                sx={{ fontWeight: 700, fontSize: 18, mb: 0.5 }}
            >
                {props.title}
            </Typography>
            {props.children}
        </Box>
    );
}

/** Who is at home right now and everything that decides it */
export default function PresencePage(props: { model: PresenceModel }): React.JSX.Element {
    const { model: m } = props;
    const { t, settings, saved, rooms } = m;
    const [info, setInfo] = React.useState<HomeInfo | undefined>();
    const ask = React.useRef(m.ask);
    ask.current = m.ask;
    React.useEffect(() => {
        let there = true;
        const poll = async (): Promise<void> => {
            if (document.visibilityState === 'hidden') {
                return;
            }
            try {
                const answer = await ask.current();
                if (there) {
                    setInfo(answer);
                }
            } catch {
                // starting, the next request follows
            }
        };
        if (!m.alive) {
            setInfo(undefined);
            return undefined;
        }
        void poll();
        const timer = setInterval(() => void poll(), POLL_MS);
        return () => {
            there = false;
            clearInterval(timer);
        };
    }, [m.alive]);

    const entrances = entrancesOf(settings);
    const states = homeStatesOf(settings);
    const old = oldPresence(settings);
    const inUse = hasEntrance(settings);
    const inside = Number(settings.insideSeconds ?? INSIDE_S);
    const unsaved = SETTINGS.some(
        name =>
            JSON.stringify(settings[name] ?? (name === 'insideSeconds' ? INSIDE_S : [])) !==
            JSON.stringify(saved[name] ?? (name === 'insideSeconds' ? INSIDE_S : [])),
    );
    const change = (list: EntranceDraft[]): void => m.change('entrances', list);
    const setState = (key: string, value: HomeStateDraft | undefined): void => {
        const at = states.findIndex(s => cleanId(s.device) === key);
        const list = states.flatMap((s, i) => (i !== at ? [s] : value ? [value] : []));
        m.change('homeStates', at < 0 && value ? [...list, value] : list);
    };
    // a device that is no longer chosen keeps its entry until it is removed here
    const devices = [
        ...m.devices,
        ...states
            .filter(s => !m.devices.some(d => d.key === cleanId(s.device)))
            .map(s => ({ id: s.device, key: cleanId(s.device), name: s.device })),
    ];
    return (
        <>
            {m.error && (
                <Alert
                    severity="warning"
                    sx={{ mb: 2 }}
                    data-testid="presence-error"
                >
                    {m.error}
                </Alert>
            )}
            <Section
                title={t('prNow')}
                testId="presence-now"
            >
                {!m.alive ? (
                    <Typography>{t('prStopped')}</Typography>
                ) : !info ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 1 }}>
                        <CircularProgress size={24} />
                        <Typography>{t('suLoading')}</Typography>
                    </Box>
                ) : info.active ? (
                    <PresenceNow
                        model={m}
                        info={info}
                    />
                ) : (
                    !old && <Typography data-testid="presence-intro">{t(inUse ? 'prSaveFirst' : 'prIntro')}</Typography>
                )}
                {old && (
                    <Alert
                        severity="info"
                        data-testid="presence-old"
                    >
                        <Typography variant="body2">{t('prOldText')}</Typography>
                        {old.rooms.length > 0 && (
                            <Typography variant="body2">
                                {t('prOldRooms', {
                                    rooms: old.rooms.map(r => findRoom(r, rooms ?? [])?.name ?? r).join(', '),
                                })}
                            </Typography>
                        )}
                        {old.sensor && (
                            <Typography
                                variant="body2"
                                sx={{ overflowWrap: 'anywhere' }}
                            >
                                {t('prOldSensor', { id: old.sensor })}
                            </Typography>
                        )}
                        <Button
                            variant="contained"
                            sx={{ ...BIG, mt: 1 }}
                            disabled={!rooms}
                            onClick={() =>
                                change([...entrances.filter(e => e.sensors.length), takeOver(old, rooms ?? [])])
                            }
                            data-testid="presence-take-over"
                        >
                            {t('prTakeOver')}
                        </Button>
                    </Alert>
                )}
            </Section>

            <Section
                title={t('prEntrances')}
                testId="presence-entrances"
            >
                <Typography sx={{ mb: 1 }}>{t('prEntrancesText')}</Typography>
                {entrances.map((entrance, i) => (
                    <PresenceEntrance
                        key={i}
                        model={m}
                        entrance={entrance}
                        index={i}
                        onChange={changed => change(entrances.map((e, j) => (j === i ? changed : e)))}
                        onDelete={() => change(entrances.filter((_e, j) => j !== i))}
                    />
                ))}
                <Button
                    variant={entrances.length || old ? 'outlined' : 'contained'}
                    sx={BIG}
                    disabled={!rooms}
                    onClick={() => change([...entrances, { name: '', rooms: [], sensors: [] }])}
                    data-testid="entrance-add"
                >
                    {t('prEntranceAdd')}
                </Button>
            </Section>

            {(entranceBegun(settings) || entranceBegun(saved)) && m.outside !== undefined && (
                <Section
                    title={t('prNotHome')}
                    testId="presence-not-home"
                >
                    {m.outside > 0 ? (
                        <Typography
                            variant="body2"
                            color="text.secondary"
                        >
                            {t('prNotHomeDone', { time: minutes(m.outside) })}
                        </Typography>
                    ) : (
                        <Alert
                            severity="warning"
                            data-testid="presence-not-home-missing"
                        >
                            {t('prNotHomeAdvice')}
                            {m.openSetup && (
                                <Box>
                                    <Button
                                        variant="outlined"
                                        color="inherit"
                                        sx={{ minHeight: 44, textTransform: 'none', mt: 1 }}
                                        onClick={m.openSetup}
                                        data-testid="presence-to-setup"
                                    >
                                        {t('prToRooms')}
                                    </Button>
                                </Box>
                            )}
                        </Alert>
                    )}
                </Section>
            )}
            {inUse && (
                <>
                    <Section
                        title={t('prStates')}
                        testId="presence-states"
                    >
                        <Typography sx={{ mb: 1 }}>{t('prStatesText')}</Typography>
                        {devices.map(d => (
                            <PresenceState
                                key={d.key}
                                model={m}
                                device={d}
                                value={states.find(s => cleanId(s.device) === d.key)}
                                onChange={value => setState(d.key, value)}
                            />
                        ))}
                        {!devices.length && <Typography>{t('prNoDevices')}</Typography>}
                    </Section>
                    <Section
                        title={t('prInside')}
                        testId="presence-inside"
                    >
                        <Typography>{t('prInsideText')}</Typography>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
                            <NumberInput
                                value={inside}
                                lang={m.lang}
                                onCommit={v =>
                                    m.change(
                                        'insideSeconds',
                                        Math.round(Math.min(Math.max(v, INSIDE_RANGE[0]), INSIDE_RANGE[1])),
                                    )
                                }
                                testId="presence-inside-seconds"
                            />
                            <Typography>{t('prSeconds')}</Typography>
                        </Box>
                    </Section>
                </>
            )}
            {unsaved && (
                <Alert
                    severity="info"
                    sx={{
                        position: 'sticky',
                        bottom: 0,
                        zIndex: 2,
                        alignItems: 'center',
                        border: '1px solid',
                        borderColor: 'info.main',
                    }}
                    action={
                        <Button
                            variant="contained"
                            sx={BIG}
                            onClick={m.save}
                            data-testid="presence-save"
                        >
                            {t('suSave')}
                        </Button>
                    }
                    data-testid="presence-unsaved"
                >
                    {t('prUnsaved')}
                </Alert>
            )}
        </>
    );
}
