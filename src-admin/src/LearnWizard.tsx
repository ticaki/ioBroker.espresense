import React from 'react';
import {
    Alert,
    Box,
    Button,
    Chip,
    CircularProgress,
    LinearProgress,
    Paper,
    Switch,
    ToggleButton,
    ToggleButtonGroup,
    Typography,
} from '@mui/material';
import { iconUri } from '../../src/lib/device-looks';
import HeightField, { parseHeight } from './HeightField';
import {
    formatNumber,
    learnDevice,
    pointsIn,
    samePlace,
    type LearnCheck,
    type LearnPoint,
    type LearnStatus,
    type LearnStep,
    type Look,
    type Translate,
} from './learn';
import { BIG, DeviceChips, ReceiverChips } from './parts';
import type { LearnCanvas } from './plan-data';

interface LearnWizardProps {
    /** language of the page, for numbers */
    lang: string;
    status: LearnStatus;
    /** devices points can be recorded with */
    devices: { id: string; name: string }[];
    receiverName: (id: string) => string;
    roomName: (id: string) => string;
    look: (device: string) => Look;
    /** room of the floor plan at a place; without id it is not among the learned rooms. undefined = not known */
    roomAtPlace: (x: number, y: number) => { id?: string; name: string } | undefined;
    /** point that is recorded again at the same place */
    repeat?: LearnPoint;
    /** the walls of the floor plan are considered */
    walls: boolean;
    /** floor shown on the plan, if it has several */
    floor?: string;
    /** choice of the floor, empty if there is only one */
    floorSelect: React.JSX.Element | null;
    onFloor: (floor: string | undefined) => void;
    floorName: (floor: string | undefined) => string;
    onWalls: (walls: boolean) => Promise<boolean>;
    busy: boolean;
    /** furniture of the floor plan at a place */
    furnitureAt: (x: number, y: number) => { name: string; height: number } | undefined;
    onRepeat: (point: LearnPoint | undefined) => void;
    onSession: (change: { device?: string; step?: LearnStep; room?: string }) => void;
    command: (command: string, data?: Record<string, unknown>) => Promise<boolean>;
    check: () => Promise<LearnCheck | undefined>;
    onClose: () => void;
    renderPlan: (canvas: LearnCanvas) => React.JSX.Element;
    t: Translate;
}

/**
 * Single points on the plan, to refine what was learned in the setup, and what the learned rooms say about each other.
 * Everything that must survive a reload is kept by the adapter.
 */
export default function LearnWizard(props: LearnWizardProps): React.JSX.Element {
    const { status, t } = props;
    const fixed = status.recording ?? status.pending ?? status.interrupted ?? props.repeat;
    const view = !fixed && status.session?.step === 'check' ? 'check' : 'record';
    return (
        <Paper
            variant="outlined"
            sx={{ p: { xs: 1, sm: 2 }, mb: 1 }}
            data-testid="learn-wizard"
        >
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 1 }}>
                <Typography variant="h6">{t('flTitle')}</Typography>
                <Button
                    size="small"
                    onClick={props.onClose}
                    data-testid="learn-close"
                >
                    {t('fpClose')}
                </Button>
            </Box>
            {!fixed && (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 1 }}>
                    <ToggleButtonGroup
                        exclusive
                        value={view}
                        onChange={(_e, step: LearnStep | null) => step && props.onSession({ step })}
                    >
                        {(['record', 'check'] as const).map(step => (
                            <ToggleButton
                                key={step}
                                value={step}
                                sx={{ minHeight: 44, textTransform: 'none' }}
                                data-testid={`learn-view-${step}`}
                            >
                                {t(`flStep_${step}`)}
                            </ToggleButton>
                        ))}
                    </ToggleButtonGroup>
                    <DeviceChips
                        devices={props.devices}
                        value={learnDevice(status) ?? props.devices[0]?.id}
                        look={props.look}
                        onChange={device => props.onSession({ device })}
                    />
                </Box>
            )}
            {view === 'record' ? <RecordStep {...props} /> : <CheckStep {...props} />}
        </Paper>
    );
}

function RecordStep(props: LearnWizardProps): React.JSX.Element {
    const { status, command, repeat, lang, t } = props;
    const device = learnDevice(status) ?? props.devices[0]?.id;
    const { recording, pending, interrupted } = status;
    const [marker, setMarker] = React.useState<{ x: number; y: number } | undefined>();
    const fixed = recording ?? pending ?? interrupted ?? repeat;
    const chosen = status.session?.room;
    // the floor plan knows the room of a place better than the choice made before
    const byPlace = marker ? props.roomAtPlace(marker.x, marker.y) : undefined;
    const room = byPlace?.id ?? fixed?.room ?? chosen ?? status.rooms[0]?.id;
    const foreign = byPlace && !byPlace.id ? byPlace.name : undefined;
    const plan = status.planRooms?.find(p => p.room === room);
    const info = status.rooms.find(r => r.id === room);
    const changeable = !recording && !interrupted && !repeat;
    const place = (changeable && marker) || fixed;
    const fixedId = repeat?.id ?? pending?.id;
    /** typed height, undefined = what is proposed */
    const [heightDraft, setHeightDraft] = React.useState<string | undefined>();
    React.useEffect(() => {
        setMarker(undefined);
        setHeightDraft(undefined);
    }, [fixedId, props.floor]);
    // a new point on furniture lies at its height; a point recorded again keeps what it had
    const under = !fixed && place ? props.furnitureAt(place.x, place.y) : undefined;
    const proposed = fixed ? fixed.z : under && under.height <= 3 ? Math.round(under.height * 20) / 20 : undefined;
    const heightText = heightDraft ?? (proposed === undefined ? '' : formatNumber(proposed, lang));
    const height = parseHeight(heightText);
    // points of the other devices: recorded at exactly such a place, the point is a base (see src/lib/extrapolate.ts)
    const nameOfDevice = (id: string): string => props.devices.find(d => d.id === id)?.name ?? id;
    const basePlaces = changeable
        ? status.points
              .filter(
                  p =>
                      p.device !== device &&
                      (p.floor ?? props.floor) === props.floor &&
                      !status.points.some(o => o.device === device && samePlace(o, p)),
              )
              .map(p => ({
                  id: p.id,
                  x: p.x,
                  y: p.y,
                  color: props.look(p.device).color,
                  label: `${props.roomName(p.room)} · ${nameOfDevice(p.device)}`,
              }))
        : [];
    const basePlace = place && status.points.find(p => p.device !== device && samePlace(p, place));
    // the plan shows the floor of the chosen room, or where something is being recorded
    const next = chosen ?? status.rooms[0]?.id;
    const goal = fixed ? fixed.floor : status.rooms.find(r => r.id === next)?.floor;
    const { onFloor } = props;
    React.useEffect(() => onFloor(goal), [goal, next, fixedId]);
    /** where the point was before it was dragged */
    const [undo, setUndo] = React.useState<{ id: string; x: number; y: number } | undefined>();
    const movePoint = (id: string, x: number, y: number): void => {
        const before = status.points.find(p => p.id === id);
        void command('learnPointMove', { id, x, y }).then(
            ok => ok && setUndo(before && { id, x: before.x, y: before.y }),
        );
    };
    const replaces = (recording ?? pending ?? interrupted)?.replaces ?? repeat?.id;

    const start = (p: { room: string; x: number; y: number; z?: number; replaces?: string }): void => {
        // a point is recorded again with its own device, whatever is chosen
        const owner = status.points.find(o => o.id === p.replaces)?.device ?? device;
        void command('learnStart', {
            device: owner,
            room: p.room,
            x: p.x,
            y: p.y,
            z: p.z,
            replaces: p.replaces,
        }).then(ok => {
            if (ok) {
                if (p.room !== chosen && !p.replaces) {
                    props.onSession({ room: p.room });
                }
                setMarker(undefined);
                setHeightDraft(undefined);
                props.onRepeat(undefined);
            }
        });
    };
    // the point of the last recording is stored at once
    const last = !fixed ? status.last : undefined;
    const lastPoint = last && status.points.find(p => p.id === last.id);
    const text = t(recording ? 'flRecording' : repeat ? 'flRepeatText' : 'flTap');

    return (
        <>
            <Typography
                variant="subtitle1"
                sx={{ fontWeight: 600 }}
                data-testid="learn-progress"
            >
                {repeat || replaces
                    ? t('flRepeatTitle', { room: props.roomName(room ?? '') })
                    : info
                      ? t('flRoomPoints', { room: info.name, n: pointsIn(status, info.id, device) })
                      : t('flChooseRoom')}
            </Typography>
            {!fixed && (
                <Box sx={{ display: 'flex', gap: 1, overflowX: 'auto', py: 1 }}>
                    {status.rooms.map(r => (
                        <Chip
                            key={r.id}
                            label={`${r.name} (${pointsIn(status, r.id, device)})`}
                            variant={r.id === room ? 'filled' : 'outlined'}
                            color={r.id === room ? 'primary' : 'default'}
                            sx={{ height: 40, borderRadius: 20, flexShrink: 0, fontSize: 15 }}
                            onClick={() => props.onSession({ room: r.id })}
                            data-testid={`learn-pick-${r.id}`}
                        />
                    ))}
                </Box>
            )}
            {interrupted && (
                <Alert
                    severity="warning"
                    data-testid="learn-interrupted"
                >
                    {t('flInterrupted')}
                </Alert>
            )}
            {!pending && !interrupted && (
                <Typography sx={{ my: 1 }}>
                    {text}
                    {!recording && !repeat && plan && ` ${t('fhPlaces')}`}
                </Typography>
            )}
            {recording && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                    <Box sx={{ position: 'relative', display: 'inline-flex' }}>
                        <CircularProgress
                            variant="determinate"
                            size={92}
                            thickness={5}
                            value={(1 - recording.remaining / recording.total) * 100}
                        />
                        <Box
                            sx={{
                                position: 'absolute',
                                inset: 0,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                        >
                            <Typography
                                variant="h4"
                                data-testid="learn-countdown"
                            >
                                {recording.remaining}
                            </Typography>
                        </Box>
                    </Box>
                    <Box sx={{ flex: 1 }}>
                        <ReceiverChips {...props} />
                    </Box>
                </Box>
            )}
            {last && lastPoint && (
                <Alert
                    severity={last.quality === 'good' ? 'success' : 'warning'}
                    sx={{ my: 1 }}
                    data-testid="learn-result"
                    action={
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                            <Button
                                color="inherit"
                                size="small"
                                disabled={props.busy}
                                onClick={() =>
                                    start({
                                        room: lastPoint.room,
                                        x: lastPoint.x,
                                        y: lastPoint.y,
                                        replaces: lastPoint.id,
                                    })
                                }
                                data-testid="learn-repeat"
                            >
                                {t('flRepeat')}
                            </Button>
                            <Button
                                color="inherit"
                                size="small"
                                disabled={props.busy}
                                onClick={() => void command('learnPointDelete', { id: lastPoint.id })}
                                data-testid="learn-delete-last"
                            >
                                {t('flDeleteLast')}
                            </Button>
                        </Box>
                    }
                >
                    <b>{t(`flQuality_${last.quality}`)}</b>
                    {` · ${t('flStored')}`}
                    <br />
                    {t(`flResult_${last.quality}`)}
                    <Box sx={{ mt: 0.5, fontSize: 13 }}>
                        {Object.entries(last.signals)
                            .map(
                                ([id, s]) =>
                                    `${props.receiverName(id)} ${s.heard ? `${Math.round(s.rssi)} dBm` : t('flSilent')}`,
                            )
                            .join(' · ')}
                    </Box>
                </Alert>
            )}
            {!fixed && props.floorSelect}
            {props.renderPlan({
                locked: true,
                marker: place,
                onMoveMarker: changeable
                    ? (x, y) => {
                          setMarker({ x, y });
                          setHeightDraft(undefined);
                      }
                    : undefined,
                onMovePoint: fixed || props.busy ? undefined : movePoint,
                suggestions: fixed || plan?.floor !== props.floor ? undefined : plan?.places,
                basePlaces,
            })}
            {basePlace ? (
                <Alert
                    severity="info"
                    sx={{ mt: 1 }}
                    data-testid="learn-base"
                >
                    {t(fixed ? 'flBaseRecorded' : 'flBase', { device: nameOfDevice(basePlace.device) })}
                </Alert>
            ) : (
                basePlaces.length > 0 &&
                !marker && (
                    <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ mt: 1 }}
                    >
                        {t('flBaseHint')}
                    </Typography>
                )
            )}
            {foreign && (
                <Alert
                    severity="warning"
                    sx={{ mt: 1 }}
                >
                    {t('fhForeign', { room: foreign })}
                </Alert>
            )}
            {/* below the plan: a text above would push the plan away under the finger */}
            {undo && !fixed && (
                <Alert
                    severity="success"
                    sx={{ mt: 1, alignItems: 'center' }}
                    data-testid="learn-moved"
                    action={
                        <Button
                            color="inherit"
                            disabled={props.busy}
                            onClick={() => void command('learnPointMove', undo).then(ok => ok && setUndo(undefined))}
                            data-testid="learn-undo"
                        >
                            {t('flUndo')}
                        </Button>
                    }
                >
                    {t('flMoved')}
                </Alert>
            )}
            {!fixed && !marker && status.points.some(p => !device || p.device === device) && (
                <Typography
                    variant="body2"
                    sx={{ mt: 1 }}
                >
                    {t('flPointHelp')}
                </Typography>
            )}
            {marker && !fixed && <Typography sx={{ mt: 1 }}>{t('flHold')}</Typography>}
            {place && !recording && (
                <HeightField
                    lang={lang}
                    value={heightText}
                    onChange={setHeightDraft}
                    helper={under && heightDraft === undefined ? t('flHeightOn', { name: under.name }) : undefined}
                    t={t}
                />
            )}
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1 }}>
                {recording ? (
                    <Button
                        variant="outlined"
                        color="error"
                        sx={BIG}
                        disabled={props.busy}
                        onClick={() => void command('learnCancel')}
                        data-testid="learn-cancel"
                    >
                        {t('flCancel')}
                    </Button>
                ) : (
                    <>
                        <Button
                            variant="contained"
                            sx={BIG}
                            disabled={!place || !room || !device || !!foreign || height === undefined || props.busy}
                            onClick={() =>
                                place &&
                                room &&
                                start({
                                    x: place.x,
                                    y: place.y,
                                    z: height ?? undefined,
                                    room,
                                    replaces,
                                })
                            }
                            data-testid="learn-start"
                        >
                            {t(interrupted ? 'flRepeat' : 'flStart')}
                        </Button>
                        {interrupted ? (
                            <Button
                                sx={BIG}
                                onClick={() => void command('learnDiscard')}
                            >
                                {t('flDiscard')}
                            </Button>
                        ) : repeat ? (
                            <Button
                                sx={BIG}
                                onClick={() => props.onRepeat(undefined)}
                            >
                                {t('flKeepOld')}
                            </Button>
                        ) : null}
                    </>
                )}
            </Box>
        </>
    );
}

function LiveView(props: LearnWizardProps): React.JSX.Element {
    const { status, t, roomName } = props;
    const { live } = status;
    const look = props.look(learnDevice(status) ?? '');
    const here = live && live.room !== 'not_home';
    const floor = here
        ? (status.rooms.find(r => r.id === live.room)?.floor ??
          status.planRooms?.find(p => p.room === live.room || p.receivers.includes(live.room))?.floor)
        : undefined;
    const { onFloor } = props;
    React.useEffect(() => onFloor(floor), [floor]);
    return (
        <>
            <Typography
                variant="subtitle1"
                sx={{ mt: 2, fontWeight: 600 }}
            >
                {t('flLive')}
            </Typography>
            <Typography variant="body2">{t('flLiveText')}</Typography>
            <Paper
                variant="outlined"
                sx={{ p: 1.5, my: 1 }}
                data-testid="learn-live-room"
            >
                <Typography variant="h5">
                    {here ? roomName(live.room) : t('flNowhere')}
                    {here && props.floorName(floor) && ` (${props.floorName(floor)})`}
                </Typography>
                {here && (
                    <Typography variant="body2">
                        {(live.learned
                            ? [
                                  live.uncertainty !== undefined && t('flLiveLearned', { m: live.uncertainty }),
                                  t('flWithout', { room: roomName(live.byDistance) }),
                              ]
                            : [t('flLiveDistance')]
                        )
                            .filter(Boolean)
                            .join(' · ')}
                    </Typography>
                )}
                {live?.rooms?.map(r => (
                    <Box
                        key={r.room}
                        sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5 }}
                    >
                        <Typography
                            variant="body2"
                            noWrap
                            sx={{ width: 110 }}
                        >
                            {roomName(r.room)}
                        </Typography>
                        <LinearProgress
                            variant="determinate"
                            value={r.fit}
                            sx={{ flex: 1, height: 8, borderRadius: 4 }}
                        />
                    </Box>
                ))}
            </Paper>
            {props.floorSelect}
            {props.renderPlan({
                locked: true,
                live:
                    here && live.position && (floor === undefined || floor === props.floor)
                        ? {
                              x: live.position[0],
                              y: live.position[1],
                              r: live.uncertainty ?? 1,
                              label: roomName(live.room),
                              color: look.color,
                              icon: iconUri(look.icon, look.color),
                          }
                        : undefined,
            })}
        </>
    );
}

function CheckStep(props: LearnWizardProps): React.JSX.Element {
    const { status, roomName, check, t } = props;
    const [result, setResult] = React.useState<LearnCheck | undefined>();
    const key = status.points.map(p => `${p.id}${p.time}`).join();
    React.useEffect(() => {
        void check().then(setResult);
    }, [key]);
    const more = (room: string): void => props.onSession({ step: 'record', room });
    const checked = result?.points.filter(p => p.found !== undefined) ?? [];
    const right = checked.filter(p => p.found === p.room).length;
    const learnedIn = (room: string): boolean => pointsIn(status, room) > 0 || status.walks.some(w => w.room === room);
    // rooms with a receiver that nobody learned: a device in there is searched in the other rooms
    const inPlan = new Set((status.planRooms ?? []).flatMap(p => p.receivers));
    const missing = [
        ...status.receivers
            .filter(r => r.state !== 'offline' && !inPlan.has(r.id) && !learnedIn(r.id))
            .filter(r => !status.rooms.some(l => l.enumId && l.enumId === r.enumId && learnedIn(l.id)))
            .map(r => props.receiverName(r.id)),
        ...(status.planRooms ?? [])
            // floors that are not learned at all are no oversight
            .filter(p => status.rooms.some(r => r.floor === p.floor))
            .filter(p => !p.small && !(p.room && learnedIn(p.room)))
            .map(p => p.name),
    ];
    const suggestion = (id: string, text: string, rooms: string[], severity: 'warning' | 'info'): React.JSX.Element => (
        <Alert
            key={id}
            severity={severity}
            sx={{ mt: 1 }}
            data-testid="learn-suggestion"
        >
            {text}
            {rooms.length > 0 && (
                <Box sx={{ mt: 1 }}>
                    <Button
                        variant="outlined"
                        sx={{ minHeight: 44, textTransform: 'none' }}
                        onClick={() => more(rooms[0])}
                    >
                        {t('flMore')}
                    </Button>
                </Box>
            )}
        </Alert>
    );
    const names = (ids: string[]): string => ids.map(roomName).join(', ');
    return (
        <>
            {(status.points.length > 0 || !status.walks.length) && <Typography>{t('flCheckText')}</Typography>}
            {!status.usable
                ? // with walks no points are needed
                  !status.walks.length && (
                      <Alert
                          severity="warning"
                          sx={{ mt: 1 }}
                      >
                          {t('flNotEnough', { points: status.needed.points, rooms: status.needed.rooms })}
                      </Alert>
                  )
                : result && (
                      <>
                          {checked.length > 0 && (
                              <Alert
                                  severity={
                                      right === checked.length
                                          ? 'success'
                                          : right / checked.length >= 0.8
                                            ? 'info'
                                            : 'warning'
                                  }
                                  sx={{ mt: 1 }}
                                  data-testid="learn-check"
                              >
                                  {t('flCheckResult', { right, total: checked.length })}
                                  {result.error !== undefined && (
                                      <>
                                          <br />
                                          <b>{t('flCheckError', { m: result.error })}</b>
                                      </>
                                  )}
                              </Alert>
                          )}
                          {result.plan && (
                              <Alert
                                  severity="info"
                                  sx={{ mt: 1 }}
                                  data-testid="learn-walls"
                              >
                                  {t('fhCompare', {
                                      without: `${result.plan.noWalls.right}/${result.plan.noWalls.total}, ${result.plan.noWalls.error ?? '–'} m`,
                                      with: `${result.plan.walls.right}/${result.plan.walls.total}, ${result.plan.walls.error ?? '–'} m`,
                                  })}
                                  <Box sx={{ display: 'flex', alignItems: 'center' }}>
                                      <Switch
                                          checked={props.walls}
                                          onChange={e =>
                                              void props.onWalls(e.target.checked).then(() => check().then(setResult))
                                          }
                                      />
                                      {t('fhUseWalls')}
                                  </Box>
                              </Alert>
                          )}
                          {result.confused
                              .filter(c => c.count > 0)
                              .slice(0, 4)
                              .map(c =>
                                  suggestion(
                                      c.rooms.join('|'),
                                      t('flConfused', { a: roomName(c.rooms[0]), b: roomName(c.rooms[1]) }),
                                      c.rooms,
                                      'warning',
                                  ),
                              )}
                          {result.single.length > 0 &&
                              suggestion(
                                  'single',
                                  t('flSingle', { rooms: names(result.single) }),
                                  result.single,
                                  'info',
                              )}
                          {result.unknownReceivers.length > 0 &&
                              suggestion(
                                  'receivers',
                                  t('flNewReceiver', {
                                      receivers: result.unknownReceivers
                                          .map(r => props.receiverName(r.receiver))
                                          .join(', '),
                                  }),
                                  [],
                                  'info',
                              )}
                      </>
                  )}
            {missing.length > 0 &&
                suggestion('missing', t('flMissing', { rooms: [...new Set(missing)].join(', ') }), [], 'info')}
            <LiveView {...props} />
        </>
    );
}
