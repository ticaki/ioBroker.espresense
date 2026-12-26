import React from 'react';
import {
    Alert,
    Box,
    Button,
    CircularProgress,
    Collapse,
    Link,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Typography,
} from '@mui/material';
import { NOT_HOME } from '../../src/lib/room-assignment';
import { parseHeight } from './HeightField';
import { formatNumber, type WalkInfo } from './learn';
import { BIG, ConfirmButton, DeviceChips, minutes, ReceiverChips } from './parts';
import RunFrame from './RunFrame';
import type { RunProps } from './SetupRun';
import { fittingTests, onMap, spoiledRooms } from './setup-state';
import { guide, STEP_BUTTONS, stepText, WALK_STEP_TEXTS } from './walk-guide';
import WalkRoute, { storedRoute, type RouteDraft } from './WalkRoute';

/** Choices in seconds, 0 = until it is stopped */
const DURATIONS = [180, 300, 600, 900, 0];
const DELAYS = [0, 20, 60];
/** Shorter walks are not stored */
const MIN_S = 20;
/** Rooms from this size on need more time (m²) */
const LARGE_M2 = 20;
const MAX_CARRY = 2.5;

const planHeight = (share: number): number => Math.round(Math.min(Math.max(window.innerHeight * share, 220), 440));

/** A choice of a few values, wraps on a phone */
function Choice(props: {
    label: string;
    value: number;
    options: [number, string][];
    onChange: (value: number) => void;
    testId: string;
}): React.JSX.Element {
    return (
        <Box sx={{ mb: 1.5 }}>
            <Typography
                variant="subtitle2"
                sx={{ mb: 0.5 }}
            >
                {props.label}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {props.options.map(([value, text]) => (
                    <ToggleButton
                        key={value}
                        value={value}
                        selected={value === props.value}
                        color="primary"
                        sx={{ minHeight: 44, textTransform: 'none', px: 1.5 }}
                        onChange={() => props.onChange(value)}
                        data-testid={`${props.testId}-${value}`}
                    >
                        {text}
                    </ToggleButton>
                ))}
            </Box>
        </Box>
    );
}

/** One room: prepare the walk, walk, see that it is stored and go on with the next room. */
export default function WalkRun(props: RunProps): React.JSX.Element {
    const { model: m, learn, room, onRun, onClose } = props;
    const { t, lang } = m;
    const { walking } = learn;
    /** outside there is no room: no plan, no next room, and few receivers are nothing bad */
    const outside = room === NOT_HOME;
    const plan = m.planRoomOf(room);
    const name = outside ? t('prNotHome') : m.roomName(room);
    const hint = t(outside ? 'prNotHomeHint' : 'suWalkHint');
    const storedWalks = outside ? learn.notHome : learn.walks;
    const drawn = outside ? 'no' : onMap(m.facts, room);
    const hasPlan = drawn !== 'no' && m.nodes.some(n => n.pos);
    const floor = walking?.anchor?.floor ?? learn.rooms.find(r => r.id === room)?.floor;
    React.useEffect(() => m.showFloor(floor), [floor]);

    // ---- what is chosen before the start
    const [guided, setGuided] = React.useState(hasPlan && drawn === 'yes');
    const [duration, setDuration] = React.useState(hasPlan || (plan?.area ?? 0) > LARGE_M2 ? 300 : 180);
    // whoever holds the phone in the hand can start at once, at a computer the way to the room takes time
    const [handy] = React.useState(() => window.matchMedia('(pointer: coarse)').matches);
    const [delay, setDelay] = React.useState(handy ? 0 : 20);
    const [route, setRoute] = React.useState<RouteDraft>(() => storedRoute(learn, room));
    const [note, setNote] = React.useState('');
    const [more, setMore] = React.useState(false);
    const before = [...learn.walks]
        .sort((a, b) => b.start - a.start)
        .find(w => w.device === m.device && w.height !== undefined);
    const [carryText, setCarryText] = React.useState(() => formatNumber(before?.height ?? 1.1, lang));
    const carry = parseHeight(carryText, MAX_CARRY);

    // ---- what came out of it
    const known = React.useRef<Set<string> | undefined>(undefined);
    /** tests that fitted before this walk: it may make another room worse */
    const fitted = React.useRef<ReturnType<typeof fittingTests>>([]);
    const [stored, setStored] = React.useState<WalkInfo | undefined>();
    React.useEffect(() => {
        if (walking) {
            known.current ??= new Set(storedWalks.map(w => w.id));
            fitted.current = fittingTests(learn, m.facts.devices);
        } else if (known.current) {
            const before = known.current;
            known.current = undefined;
            // nothing new: it was discarded or too short, then the preparation is shown again
            setStored(storedWalks.find(w => w.room === room && !before.has(w.id)));
        }
    }, [!!walking]);

    const start = async (): Promise<void> => {
        const { from, points } = route;
        let place: Record<string, unknown> = {};
        if (guided && from) {
            const at = from.anchor ? { anchor: from.anchor } : { x: from.x, y: from.y, floor: from.floor };
            const old = storedRoute(learn, room);
            if (
                JSON.stringify([old.from, old.points]) !== JSON.stringify([from, points]) &&
                !(await m.command('routeSave', { room, points, ...at }))
            ) {
                return;
            }
            place = {
                ...(from.anchor ? { point: from.anchor } : { x: from.x, y: from.y, floor: from.floor }),
                height: carry,
            };
        }
        await m.command('walkStart', {
            device: m.device,
            room,
            note: note.trim() || undefined,
            delay,
            ...(duration ? { duration } : {}),
            ...place,
        });
    };

    if (walking) {
        const waiting = walking.phase === 'delay';
        const steps = !waiting && walking.anchor ? guide(walking.elapsed, walking.steps) : undefined;
        const open = walking.max > Math.max(...DURATIONS);
        const step = steps?.next;
        return (
            <RunFrame
                model={m}
                title={t(waiting ? 'suWalkIn' : 'flWalkRunning', { room: name })}
                device={walking.device}
                time={
                    waiting
                        ? `${walking.delay} s`
                        : open
                          ? minutes(walking.elapsed)
                          : t('suLeft', { time: minutes(walking.remaining) })
                }
                state={
                    waiting
                        ? t(outside ? 'prNotHomeSoon' : 'suStartsSoon')
                        : steps && steps.countdown > 0
                          ? t('flWalkCountdown', { n: steps.countdown })
                          : t(open ? 'suRecordingOpen' : 'suRecording', { max: Math.round(walking.max / 60) })
                }
                progress={waiting ? 0 : (walking.elapsed / walking.max) * 100}
                section={steps?.current}
                footer={
                    <>
                        {m.error && <Alert severity="warning">{m.error}</Alert>}
                        {step && (
                            <Button
                                fullWidth
                                variant={steps.countdown ? 'outlined' : 'contained'}
                                sx={{ ...BIG, minHeight: 60, fontSize: 18 }}
                                disabled={m.busy}
                                onClick={() => void m.command('walkStep', { kind: step })}
                                data-testid="walk-step"
                            >
                                {t(STEP_BUTTONS[step])}
                            </Button>
                        )}
                        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                            {!waiting && (
                                <Button
                                    variant={step ? 'outlined' : 'contained'}
                                    sx={{ ...BIG, flex: 1 }}
                                    disabled={m.busy || walking.elapsed < MIN_S}
                                    onClick={() => void m.command('walkStop')}
                                    data-testid="walk-stop"
                                >
                                    {walking.elapsed < MIN_S
                                        ? t('suStopFrom', { n: MIN_S - walking.elapsed })
                                        : t('flWalkStop')}
                                </Button>
                            )}
                            <ConfirmButton
                                big
                                label={t(waiting ? 'fpSketchCancel' : 'flDiscard')}
                                confirm={t('flWalkDiscardConfirm')}
                                disabled={m.busy}
                                onConfirm={() => void m.command('walkCancel')}
                                testId="walk-cancel"
                            />
                        </Box>
                    </>
                }
            >
                {steps ? (
                    <Typography
                        sx={{ mb: 1 }}
                        data-testid="walk-current-step"
                    >
                        <b>{t('flStep', { n: steps.current, total: WALK_STEP_TEXTS.length })}:</b>{' '}
                        {stepText(steps.current, t, steps.countdown ? 'none' : (step ?? 'none'))}
                    </Typography>
                ) : (
                    <Typography sx={{ mb: 1 }}>{waiting && walking.anchor ? t('flWalkStep1') : hint}</Typography>
                )}
                {step && !handy && (
                    <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ mb: 1 }}
                        data-testid="walk-no-buttons"
                    >
                        {t('suButtonsAway')}
                    </Typography>
                )}
                {hasPlan && (
                    <>
                        {!waiting && (!steps || steps.current === WALK_STEP_TEXTS.length) && (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                                <Typography
                                    variant="body2"
                                    sx={{ flex: 1 }}
                                >
                                    {t('flWalkMarkHint')}
                                </Typography>
                                {walking.marks.length > 0 && (
                                    <Button
                                        variant="outlined"
                                        sx={{ minHeight: 44, textTransform: 'none' }}
                                        disabled={m.busy}
                                        onClick={() => void m.command('walkUnmark')}
                                        data-testid="walk-unmark"
                                    >
                                        {t('flWalkUnmark')}
                                    </Button>
                                )}
                            </Box>
                        )}
                        {m.renderPlan({
                            locked: true,
                            fixedHeight: true,
                            plain: true,
                            height: planHeight(0.36),
                            focusRoom: walking.room,
                            points: [],
                            walkMarks: walking.marks,
                            anchor: walking.anchor,
                            route: walking.anchor?.route && { anchor: walking.anchor, points: walking.anchor.route },
                            onMoveMarker: waiting ? undefined : (x, y) => void m.command('walkMark', { x, y }),
                        })}
                    </>
                )}
                {!waiting && (
                    <>
                        <Typography
                            variant="subtitle2"
                            sx={{ mt: 1 }}
                        >
                            {t('suReceiversNow')}
                        </Typography>
                        <ReceiverChips
                            status={learn}
                            receiverName={m.receiverName}
                            t={t}
                        />
                    </>
                )}
                <Typography
                    variant="body2"
                    color="text.secondary"
                >
                    {t('suGoesOn')}
                </Typography>
            </RunFrame>
        );
    }

    if (stored) {
        const next = outside ? undefined : m.facts.rooms.find(r => r.missing && r.key !== room);
        const spoiled = outside || learn.recalculating ? [] : spoiledRooms(learn, fitted.current);
        const heard = Object.values(stored.reports).filter(n => n > 0).length;
        return (
            <RunFrame
                model={m}
                title={t('suWalkStored', { room: name })}
                device={stored.device}
                state={t('suWalkLasted', { time: minutes(stored.seconds) })}
                onClose={() => onClose()}
                footer={
                    <>
                        {next ? (
                            <Button
                                variant="contained"
                                sx={BIG}
                                disabled={m.busy}
                                onClick={() => {
                                    const go = (): void => onRun({ kind: 'walk', room: next.key });
                                    if (next.room) {
                                        go();
                                    } else {
                                        // the room of a receiver is created with its first walk
                                        void m
                                            .command('learnRoomSave', { id: next.receiver, name: next.name })
                                            .then(ok => ok && go());
                                    }
                                }}
                                data-testid="walk-next-room"
                            >
                                {t('suNextRoom', { room: next.name })}
                            </Button>
                        ) : (
                            <Button
                                variant="contained"
                                sx={BIG}
                                onClick={() => onClose(outside ? undefined : 'test')}
                                data-testid={outside ? 'walk-close' : 'walk-to-test'}
                            >
                                {t(outside ? 'fpClose' : 'suToTest')}
                            </Button>
                        )}
                        <Box sx={{ display: 'flex', gap: 1 }}>
                            <Button
                                sx={{ ...BIG, flex: 1 }}
                                onClick={() => setStored(undefined)}
                                data-testid="walk-again"
                            >
                                {t('suWalkAgain')}
                            </Button>
                            {!outside && (
                                <Button
                                    sx={{ ...BIG, flex: 1 }}
                                    onClick={() => onClose()}
                                    data-testid="walk-later"
                                >
                                    {t('suLater')}
                                </Button>
                            )}
                        </Box>
                    </>
                }
            >
                {outside ? (
                    <Alert severity="success">{t('prNotHomeStored')}</Alert>
                ) : heard < learn.needed.receivers ? (
                    <Alert severity="warning">{t('suWalkFew', { n: heard })}</Alert>
                ) : hasPlan && stored.anchored && stored.rounds === 0 ? (
                    // recognised only by means of the buttons
                    <Alert
                        severity="info"
                        data-testid="walk-no-rounds"
                    >
                        {t('suWalkNoRounds', { n: heard })}
                    </Alert>
                ) : (
                    <Alert severity="success">{t('suWalkGood', { n: heard })}</Alert>
                )}
                {!outside && learn.recalculating && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 2 }}>
                        <CircularProgress size={18} />
                        <Typography variant="body2">{t('suRecalculating')}</Typography>
                    </Box>
                )}
                {spoiled.length > 0 && (
                    <Alert
                        severity="warning"
                        sx={{ mt: 2 }}
                        data-testid="walk-spoiled"
                    >
                        {t('suSpoiled', { rooms: spoiled.map(m.roomName).join(', ') })}
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                            {spoiled.map(id => (
                                <Button
                                    key={id}
                                    variant="outlined"
                                    color="inherit"
                                    sx={{ minHeight: 44, textTransform: 'none' }}
                                    disabled={m.busy}
                                    onClick={() =>
                                        id === room ? setStored(undefined) : onRun({ kind: 'walk', room: id })
                                    }
                                    data-testid={`walk-spoiled-${id}`}
                                >
                                    {t('suWalkInAgain', { room: m.roomName(id) })}
                                </Button>
                            ))}
                        </Box>
                    </Alert>
                )}
                {next && (
                    <Typography sx={{ mt: 2 }}>
                        {t('suRoomsDone', {
                            n: m.facts.rooms.filter(r => !r.missing).length,
                            total: m.facts.rooms.length,
                        })}
                    </Typography>
                )}
            </RunFrame>
        );
    }

    const routeMissing = guided && (!route.from || route.points.length < 2);
    const carryWrong = guided && typeof carry !== 'number';
    const silent = learn.receivers.length > 0 && !learn.receivers.some(r => r.state === 'heard');
    return (
        <RunFrame
            model={m}
            title={t('suWalkIn', { room: name })}
            device={m.device}
            onClose={() => onClose()}
            footer={
                <>
                    {m.error && !guided && <Alert severity="warning">{m.error}</Alert>}
                    {routeMissing && (
                        <Typography
                            variant="body2"
                            color="text.secondary"
                        >
                            {t(route.from ? 'suRouteNeedsPoints' : 'suRouteNeedsStart')}
                        </Typography>
                    )}
                    <Button
                        variant="contained"
                        sx={BIG}
                        disabled={m.busy || !m.device || routeMissing || carryWrong}
                        onClick={() => void start()}
                        data-testid="walk-start"
                    >
                        {delay ? t('suStartIn', { n: delay }) : t('flWalkStart')}
                    </Button>
                </>
            }
        >
            {learn.walkInterrupted?.room === room && (
                <Alert
                    severity="warning"
                    sx={{ mb: 1.5 }}
                    data-testid="walk-interrupted"
                >
                    {t('suInterrupted')}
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
            {silent && (
                <Alert
                    severity="warning"
                    sx={{ mb: 1.5 }}
                    data-testid="walk-silent"
                >
                    {t('flNotHeard')}
                </Alert>
            )}
            {hasPlan && (
                <ToggleButtonGroup
                    exclusive
                    value={guided ? 'guided' : 'free'}
                    onChange={(_e, value: string | null) => value && setGuided(value === 'guided')}
                    sx={{ mb: 1.5 }}
                >
                    <ToggleButton
                        value="guided"
                        color="primary"
                        sx={{ minHeight: 44, textTransform: 'none' }}
                        data-testid="walk-guided"
                    >
                        {t('suGuided')}
                    </ToggleButton>
                    <ToggleButton
                        value="free"
                        color="primary"
                        sx={{ minHeight: 44, textTransform: 'none' }}
                        data-testid="walk-free"
                    >
                        {t('suFree')}
                    </ToggleButton>
                </ToggleButtonGroup>
            )}
            {guided ? (
                <>
                    <Typography
                        variant="body2"
                        sx={{ mb: 1 }}
                    >
                        {t('suGuidedText')}
                    </Typography>
                    {!handy && (
                        <Alert
                            severity="info"
                            sx={{ mb: 1 }}
                            data-testid="walk-better-phone"
                        >
                            {t('suBetterPhone')}
                        </Alert>
                    )}
                    <WalkRoute
                        model={m}
                        room={room}
                        plan={plan}
                        draft={route}
                        onChange={setRoute}
                        height={planHeight(0.38)}
                    />
                </>
            ) : (
                <Typography
                    sx={{ mb: 1.5 }}
                    data-testid="walk-hint"
                >
                    {hasPlan && `${t('suFreeText')} `}
                    {drawn === 'no' && !outside && m.facts.map !== 'none' && `${t('suNotDrawn')} `}
                    {hint}
                </Typography>
            )}
            <Box sx={{ mt: 1.5 }}>
                <Choice
                    label={t('suDuration')}
                    value={duration}
                    options={DURATIONS.map(s => [s, s ? t('suMinutes', { n: s / 60 }) : t('suUntilStop')])}
                    onChange={setDuration}
                    testId="walk-duration"
                />
                <Choice
                    label={t('suDelay')}
                    value={delay}
                    options={DELAYS.map(s => [s, s ? t('suDelaySeconds', { n: s }) : t('suAtOnce')])}
                    onChange={setDelay}
                    testId="walk-delay"
                />
            </Box>
            {guided && (
                <>
                    <Typography variant="subtitle2">{t('suGuidedSteps')}</Typography>
                    <ol style={{ margin: '4px 0 12px', paddingLeft: 22 }}>
                        {WALK_STEP_TEXTS.map((key, i) => (
                            <li key={key}>
                                <Typography variant="body2">{stepText(i + 1, t)}</Typography>
                            </li>
                        ))}
                    </ol>
                </>
            )}
            <Link
                component="button"
                sx={{ py: 1 }}
                onClick={() => setMore(!more)}
                data-testid="walk-more"
            >
                {t(more ? 'suLess' : 'suMore')}
            </Link>
            <Collapse in={more || carryWrong}>
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
                    {guided && (
                        <TextField
                            size="small"
                            label={t('flWalkHeight')}
                            value={carryText}
                            error={carryWrong}
                            helperText={t('flWalkHeightHelp')}
                            onChange={e => setCarryText(e.target.value)}
                            slotProps={{
                                htmlInput: {
                                    inputMode: 'decimal',
                                    'data-testid': 'walk-height',
                                    style: { fontSize: 16 },
                                },
                            }}
                        />
                    )}
                    <TextField
                        size="small"
                        label={t('flWalkNote')}
                        value={note}
                        onChange={e => setNote(e.target.value)}
                        slotProps={{
                            htmlInput: { 'data-testid': 'walk-note', maxLength: 100, style: { fontSize: 16 } },
                        }}
                    />
                </Box>
            </Collapse>
        </RunFrame>
    );
}
