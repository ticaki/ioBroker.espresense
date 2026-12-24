import React from 'react';
import {
    Alert,
    Box,
    Button,
    Chip,
    CircularProgress,
    FormControl,
    FormControlLabel,
    IconButton,
    LinearProgress,
    MenuItem,
    Paper,
    Select,
    Switch,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Typography,
} from '@mui/material';
import HeightField, { parseHeight } from './HeightField';
import RoomSelect from './RoomSelect';
import type { CanvasPoint, FloorplanCanvasProps } from './FloorplanCanvas';
import {
    DEFAULT_TARGET,
    LEARN_STEPS,
    nextRoom,
    pointsIn,
    learnDevice,
    progress,
    samePlace,
    teacherOf,
    deviceColors,
    formatNumber,
    type EnumInfo,
    type LearnCheck,
    type LearnPoint,
    type LearnRoom,
    type LearnStatus,
    type LearnStep,
    type PlanRoom,
    type Route,
    type RoomSize,
    type Translate,
    type WalkStepKind,
} from './learn';

/** What the wizard shows on the plan */
export type LearnCanvas = Pick<
    FloorplanCanvasProps,
    | 'marker'
    | 'onMoveMarker'
    | 'onMovePoint'
    | 'onSelectPoint'
    | 'points'
    | 'live'
    | 'locked'
    | 'suggestions'
    | 'basePlaces'
    | 'walkMarks'
    | 'anchor'
    | 'route'
> & {
    /** learned room the plan shows as large as possible */
    focusRoom?: string;
};

interface LearnWizardProps {
    /** language of the page, for numbers */
    lang: string;
    status: LearnStatus;
    step: LearnStep;
    /** cleaned device id */
    device?: string;
    devices: { id: string; name: string }[];
    receiverName: (id: string) => string;
    roomName: (id: string) => string;
    /** room of the floor plan at a place; without id it is not among the learned rooms. undefined = not known */
    roomAtPlace: (x: number, y: number) => { id?: string; name: string } | undefined;
    /** point that is recorded again at the same place */
    repeat?: LearnPoint;
    /** there is a sketch or a placed receiver: the plan is no empty grid */
    planReady: boolean;
    /** the walls of the floor plan are considered */
    walls: boolean;
    /** floor shown on the plan, if it has several */
    floor?: string;
    /** choice of the floor, empty if there is only one */
    floorSelect: React.JSX.Element | null;
    onFloor: (floor: string | undefined) => void;
    floorName: (floor: string | undefined) => string;
    onWalls: (walls: boolean) => Promise<boolean>;
    enums?: EnumInfo;
    onEnum: (id: string, value: string) => void;
    busy: boolean;
    /** why the last command failed */
    error?: string;
    /** furniture of the floor plan at a place */
    furnitureAt: (x: number, y: number) => { name: string; height: number } | undefined;
    /** proposal for the route of a room; undefined if the adapter refused */
    suggestRoute: (room: string, anchor: string) => Promise<[number, number][] | undefined>;
    onRepeat: (point: LearnPoint | undefined) => void;
    onSession: (change: { device?: string; step?: LearnStep; room?: string }) => void;
    command: (command: string, data?: Record<string, unknown>) => Promise<boolean>;
    check: () => Promise<LearnCheck | undefined>;
    onClose: () => void;
    renderPlan: (canvas: LearnCanvas) => React.JSX.Element;
    t: Translate;
}

const BIG = { minHeight: 52, fontSize: 16, textTransform: 'none' } as const;
const TIPS = ['flTipCentre', 'flTipCorner', 'flTipFavourite', 'flTipDoor'];

/** The colour shows the device a point was recorded with, the room can be seen on the plan. */
export function toCanvasPoints(
    status: LearnStatus,
    t: Translate,
    roomName: (id: string) => string,
    deviceName: (id: string) => string,
    lang: string,
): CanvasPoint[] {
    const colors = deviceColors(status.points);
    return status.points.map(p => ({
        id: p.id,
        x: p.x,
        y: p.y,
        color: colors.get(p.device) ?? '#757575',
        group: deviceName(p.device),
        conflict: p.conflict && t('flPointConflict', { room: roomName(p.conflict) }),
        room: p.room,
        floor: p.floor,
        label: `${roomName(p.room)} · ${deviceName(p.device)} (${t(`flPointQuality_${p.quality}`)})${
            p.z === undefined ? '' : ` · ${t('flPointHeight', { m: formatNumber(p.z, lang) })}`
        }`,
    }));
}

/**
 * What the check says about a room, in words.
 *
 * @param quality result of the check
 * @param t translation
 * @param roomName name of a learned room
 * @param lang language of the page
 */
export function qualityText(
    quality: NonNullable<LearnRoom['quality']>,
    t: Translate,
    roomName: (id: string) => string,
    lang: string,
): string {
    // rounded down like on the plan
    const share = (Math.floor(quality.share * 100 + 1e-9) / 100).toLocaleString(lang, { style: 'percent' });
    const checked = t(quality.n === 1 ? 'flRoomQualityOne' : 'flRoomQuality', { share, n: quality.n });
    if (quality.few) {
        return `${checked}. ${t('flRoomQualityFew')}`;
    }
    return quality.confused ? `${checked}. ${t('flRoomConfused', { room: roomName(quality.confused) })}` : checked;
}

/** Quality per room of the floor plan, for the colours. */
export function toRoomQuality(
    status: LearnStatus,
    t: Translate,
    roomName: (id: string) => string,
    lang: string,
): NonNullable<FloorplanCanvasProps['roomQuality']> {
    return Object.fromEntries(
        (status.planRooms ?? []).flatMap(p => {
            const quality = status.rooms.find(r => r.id === p.room)?.quality;
            // too few checks: no colour, it would say more than is known
            return quality && !quality.few
                ? [[p.id, { share: quality.share, info: `${p.name}: ${qualityText(quality, t, roomName, lang)}` }]]
                : [];
        }),
    );
}

/** chosen start point of a room, '' = none */
type WalkAnchorChoice = { room: string; point: string };

/** Route being edited; touched = changed by the user, not only proposed */
type RouteDraft = Pick<Route, 'anchor' | 'points'> & { touched: boolean };

/**
 * What the page remembers of walks. Kept at the top: the parts below are rendered anew when a preparation opens or
 * closes, a walk ends or the step changes.
 */
function useWalkUi(): {
    preparing: boolean;
    setPreparing: (preparing: boolean) => void;
    picked?: string;
    setPicked: (room: string) => void;
    chosen?: WalkAnchorChoice;
    setChosen: (choice: WalkAnchorChoice) => void;
    note: string;
    setNote: (note: string) => void;
    drafts: Partial<Record<string, RouteDraft>>;
    setDrafts: React.Dispatch<React.SetStateAction<Partial<Record<string, RouteDraft>>>>;
    returned: React.MutableRefObject<boolean>;
} {
    /** a walk is prepared: its view has the plan for itself */
    const [preparing, setPreparing] = React.useState(false);
    /** room chosen for the walk, undefined = the current one */
    const [picked, setPicked] = React.useState<string | undefined>();
    const [chosen, setChosen] = React.useState<WalkAnchorChoice | undefined>();
    const [note, setNote] = React.useState('');
    /** not stored routes per room */
    const [drafts, setDrafts] = React.useState<Partial<Record<string, RouteDraft>>>({});
    /** the view of the walk was open: what follows it is to be seen */
    const returned = React.useRef(false);
    return {
        preparing,
        setPreparing,
        picked,
        setPicked,
        chosen,
        setChosen,
        note,
        setNote,
        drafts,
        setDrafts,
        returned,
    };
}

type WalkUi = ReturnType<typeof useWalkUi>;

/** Guided way: prepare, rooms, record, check, switch on. Everything that must survive a reload is kept by the adapter. */
export default function LearnWizard(props: LearnWizardProps): React.JSX.Element {
    const { status, step, t } = props;
    const index = LEARN_STEPS.indexOf(step);
    const device = learnDevice(status) ?? props.device;
    const { done, total } = progress(status, device);
    const top = React.useRef<HTMLDivElement>(null);
    const walk = useWalkUi();
    // the view of a walk has its own way back
    const walkView =
        step === 'record' &&
        (!!status.walking ||
            (walk.preparing && !status.recording && !status.pending && !status.interrupted && !props.repeat));
    const go = (target: LearnStep): void => {
        walk.setPreparing(false);
        walk.returned.current = false;
        props.onSession({ step: target });
        top.current?.scrollIntoView({ block: 'start' });
    };
    const locked = !!status.recording || !!status.walking || !!status.pending;
    const deviceName = device ? (props.devices.find(d => d.id === device)?.name ?? device) : undefined;

    return (
        <Paper
            ref={top}
            variant="outlined"
            sx={{ p: { xs: 1, sm: 2 }, mb: 1 }}
            data-testid="learn-wizard"
        >
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0 }}>
                    <Typography variant="h6">{t('flTitle')}</Typography>
                    {deviceName && (
                        <Chip
                            color="primary"
                            variant="outlined"
                            label={`${t('flDevice')}: ${deviceName}`}
                            title={locked || step === 'prepare' ? undefined : t('flDeviceChange')}
                            onClick={locked || step === 'prepare' ? undefined : () => go('prepare')}
                            data-testid="learn-device-shown"
                        />
                    )}
                </Box>
                <Button
                    size="small"
                    onClick={props.onClose}
                    data-testid="learn-close"
                >
                    {t('flLater')}
                </Button>
            </Box>
            <Typography
                variant="body2"
                color="text.secondary"
                data-testid="learn-step"
            >
                {t('flStep', { n: index + 1, total: LEARN_STEPS.length })}: <b>{t(`flStep_${step}`)}</b>
                {total > 0 && step !== 'record' && ` · ${t('flProgress', { done, total })}`}
            </Typography>
            <LinearProgress
                variant="determinate"
                value={((index + (step === 'record' && total ? done / total : 0)) / (LEARN_STEPS.length - 1)) * 100}
                sx={{ my: 1, height: 6, borderRadius: 3 }}
            />
            {step === 'prepare' && <PrepareStep {...props} />}
            {step === 'rooms' && <RoomsStep {...props} />}
            {step === 'record' && (
                <RecordStep
                    {...props}
                    walk={walk}
                />
            )}
            {step === 'check' && <CheckStep {...props} />}
            {step === 'enable' && <EnableStep {...props} />}
            {step === 'rooms' && status.rooms.length < status.needed.rooms && (
                <Alert
                    severity="warning"
                    sx={{ mt: 2 }}
                >
                    {t('flNeedRooms', { n: status.needed.rooms })}
                </Alert>
            )}
            <Box sx={{ display: walkView ? 'none' : 'flex', gap: 1, mt: 2 }}>
                {index > 0 && (
                    <Button
                        variant="outlined"
                        sx={{ ...BIG, flex: 1 }}
                        disabled={locked}
                        onClick={() => go(LEARN_STEPS[index - 1])}
                    >
                        {t('flBack')}
                    </Button>
                )}
                {index < LEARN_STEPS.length - 1 ? (
                    <Button
                        variant={step === 'record' && done < total ? 'outlined' : 'contained'}
                        sx={{ ...BIG, flex: 1 }}
                        disabled={
                            locked ||
                            (step === 'prepare' && !props.device) ||
                            (step === 'rooms' && status.rooms.length < status.needed.rooms)
                        }
                        onClick={() => go(LEARN_STEPS[index + 1])}
                        data-testid="learn-next"
                    >
                        {t(step === 'rooms' ? 'flNextRecord' : 'flNext')}
                    </Button>
                ) : (
                    <Button
                        variant="contained"
                        sx={{ ...BIG, flex: 1 }}
                        onClick={props.onClose}
                    >
                        {t('flFinish')}
                    </Button>
                )}
            </Box>
        </Paper>
    );
}

function ReceiverChips(props: {
    status: LearnStatus;
    receiverName: (id: string) => string;
    t: Translate;
}): React.JSX.Element {
    const { status, t } = props;
    const reports = status.recording?.reports ?? status.walking?.reports;
    return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, my: 1 }}>
            {status.receivers.map(r => {
                const heard = reports ? (reports[r.id] ?? 0) > 0 : r.state === 'heard';
                const offline = r.state === 'offline';
                return (
                    <Chip
                        key={r.id}
                        color={offline ? 'error' : heard ? 'success' : 'default'}
                        variant={heard && !offline ? 'filled' : 'outlined'}
                        label={`${props.receiverName(r.id)}: ${
                            offline
                                ? t('flOffline')
                                : reports
                                  ? heard
                                      ? t('flValues', { n: reports[r.id] })
                                      : t('flSilent')
                                  : r.state === 'heard'
                                    ? `${r.rssi} dBm`
                                    : t(r.state === 'waiting' ? 'flWaiting' : 'flSilent')
                        }`}
                        data-testid={`learn-receiver-${r.id}`}
                    />
                );
            })}
        </Box>
    );
}

function PrepareStep(props: LearnWizardProps): React.JSX.Element {
    const { status, device, t } = props;
    const online = status.receivers.filter(r => r.state !== 'offline').length;
    const heard = status.receivers.filter(r => r.state === 'heard').length;
    return (
        <>
            <Typography>{t('flPrepareText')}</Typography>
            <Typography
                variant="subtitle1"
                sx={{ mt: 2, fontWeight: 600 }}
            >
                {t('flChooseDevice')}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                {props.devices.map(d => (
                    <Button
                        key={d.id}
                        variant={d.id === device ? 'contained' : 'outlined'}
                        sx={{ ...BIG, minHeight: 48 }}
                        onClick={() => props.onSession({ device: d.id })}
                        data-testid={`learn-device-${d.id}`}
                    >
                        {d.name}
                    </Button>
                ))}
            </Box>
            {!props.devices.length && <Alert severity="warning">{t('flNoDevices')}</Alert>}
            {device && (
                <>
                    <Typography
                        variant="subtitle1"
                        sx={{ mt: 2, fontWeight: 600 }}
                    >
                        {t('flReceivers')}
                    </Typography>
                    <ReceiverChips {...props} />
                    {online < status.needed.receivers ? (
                        <Alert severity="error">
                            {t('flTooFewReceivers', { n: online, need: status.needed.receivers })}
                        </Alert>
                    ) : heard === 0 ? (
                        <Alert severity="warning">{t('flNotHeard')}</Alert>
                    ) : online === status.needed.receivers ? (
                        <Alert severity="info">{t('flFewReceivers', { n: online })}</Alert>
                    ) : (
                        <Alert severity="success">{t('flReceiversOk', { n: heard, total: online })}</Alert>
                    )}
                </>
            )}
            {!props.planReady && (
                <Alert
                    severity="warning"
                    sx={{ mt: 1 }}
                >
                    {t('flNoPlan')}
                </Alert>
            )}
        </>
    );
}

function RoomsStep(props: LearnWizardProps): React.JSX.Element {
    const { status, command, t } = props;
    const [name, setName] = React.useState('');
    const [remove, setRemove] = React.useState<string | undefined>();
    const planRooms = (status.planRooms ?? []).filter(p => !p.room && (!props.floorSelect || p.floor === props.floor));
    // a receiver in a room of the plan is taken over together with the room
    const inPlan = new Set((status.planRooms ?? []).flatMap(p => [...p.receivers, p.receiver]));
    const usedEnums = new Set(status.rooms.flatMap(r => (r.enumId ? [r.enumId] : [])));
    const open = status.receivers.filter(
        (r, i) =>
            !inPlan.has(r.id) &&
            !status.rooms.some(l => l.id === r.id) &&
            // two receivers in one room: it is learned only once
            !(r.enumId && (usedEnums.has(r.enumId) || status.receivers.findIndex(o => o.enumId === r.enumId) < i)),
    );
    const freeEnums = (props.enums?.rooms ?? []).filter(e => !usedEnums.has(e.id));
    const takePlanRoom = (p: PlanRoom): Promise<boolean> =>
        command('learnRoomSave', { id: p.receiver, name: p.name, planRoom: p.id });
    const take = (id: string): Promise<boolean> =>
        command('learnRoomSave', {
            id,
            name: props.receiverName(id),
            size: 'medium',
            target: DEFAULT_TARGET.medium,
        });
    const add = async (): Promise<void> => {
        if (
            name.trim() &&
            (await command('learnRoomSave', { name: name.trim(), size: 'medium', target: DEFAULT_TARGET.medium }))
        ) {
            setName('');
        }
    };
    const device = learnDevice(status) ?? props.device;
    const { total, done } = progress(status, device);
    const teacher = device ? teacherOf(status.points, device) : undefined;
    const nameOfDevice = (id: string): string => props.devices.find(d => d.id === id)?.name ?? id;
    return (
        <>
            {device && teacher && (
                <Alert
                    severity="info"
                    sx={{ mb: 1 }}
                    data-testid="learn-second-device"
                >
                    {t(teacher.shared ? 'flSecondDeviceShared' : 'flSecondDevice', {
                        n: teacher.shared,
                        device: nameOfDevice(device),
                        other: nameOfDevice(teacher.device),
                    })}
                </Alert>
            )}
            <Typography sx={{ mb: 1 }}>{t('flPointMeaning')}</Typography>
            <Typography>{t('flRoomsText')}</Typography>
            {props.floorSelect}
            {planRooms.length > 0 && (
                <Box sx={{ my: 1 }}>
                    <Typography variant="subtitle2">{t('fhRooms')}</Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                        {planRooms.map(p => (
                            <Button
                                key={p.id}
                                variant="outlined"
                                color={p.small ? 'inherit' : 'primary'}
                                disabled={props.busy}
                                sx={{ ...BIG, minHeight: 44, fontSize: 15, ...(p.small && { opacity: 0.6 }) }}
                                onClick={() => void takePlanRoom(p)}
                                data-testid={`learn-plan-${p.id}`}
                            >
                                + {p.name} ({p.area} m²)
                            </Button>
                        ))}
                        {planRooms.some(p => !p.small) && (
                            <Button
                                variant="contained"
                                disabled={props.busy}
                                sx={{ ...BIG, minHeight: 44, fontSize: 15 }}
                                onClick={() =>
                                    void (async () => {
                                        for (const p of planRooms.filter(r => !r.small)) {
                                            await takePlanRoom(p);
                                        }
                                    })()
                                }
                                data-testid="learn-take-plan"
                            >
                                {t('flTakeAll')}
                            </Button>
                        )}
                    </Box>
                </Box>
            )}
            {open.length > 0 && (
                <Box sx={{ my: 1 }}>
                    <Typography variant="subtitle2">{t('flRoomsOfReceivers')}</Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                        {open.map(r => (
                            <Button
                                key={r.id}
                                variant="outlined"
                                disabled={props.busy}
                                sx={{ ...BIG, minHeight: 44, fontSize: 15 }}
                                onClick={() => void take(r.id)}
                            >
                                + {props.receiverName(r.id)}
                            </Button>
                        ))}
                        {open.length > 1 && (
                            <Button
                                variant="contained"
                                disabled={props.busy}
                                sx={{ ...BIG, minHeight: 44, fontSize: 15 }}
                                onClick={() =>
                                    void (async () => {
                                        for (const r of open) {
                                            await take(r.id);
                                        }
                                    })()
                                }
                                data-testid="learn-take-all"
                            >
                                {t('flTakeAll')}
                            </Button>
                        )}
                    </Box>
                </Box>
            )}
            {status.rooms.map(room => (
                <RoomCard
                    key={room.id}
                    room={room}
                    floor={props.floorName(room.floor)}
                    points={pointsIn(status, room.id)}
                    quality={room.quality && qualityText(room.quality, t, props.roomName, props.lang)}
                    confirm={remove === room.id}
                    onRemove={() => {
                        if (remove === room.id) {
                            setRemove(undefined);
                            void command('learnRoomDelete', { id: room.id });
                        } else {
                            setRemove(room.id);
                        }
                    }}
                    onChange={change => void command('learnRoomSave', { id: room.id, ...change })}
                    enumSelect={
                        <RoomSelect
                            id={room.id}
                            enums={props.enums}
                            onChoose={props.onEnum}
                            t={t}
                        />
                    }
                    t={t}
                />
            ))}
            <Box sx={{ display: 'flex', gap: 1, mt: 1, alignItems: 'stretch' }}>
                <TextField
                    fullWidth
                    label={t('flNewRoom')}
                    helperText={t('flNewRoomHelp')}
                    value={name}
                    onChange={e => setName(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            void add();
                        }
                    }}
                    slotProps={{
                        htmlInput: { 'data-testid': 'learn-new-room', maxLength: 60, style: { fontSize: 16 } },
                    }}
                />
                <Button
                    variant="contained"
                    disabled={!name.trim() || props.busy}
                    sx={{ height: 56, textTransform: 'none' }}
                    onClick={() => void add()}
                    data-testid="learn-add-room"
                >
                    {t('flAdd')}
                </Button>
            </Box>
            {freeEnums.length > 0 && (
                <FormControl
                    fullWidth
                    variant="standard"
                    sx={{ mt: 1 }}
                >
                    <Select
                        displayEmpty
                        value=""
                        disabled={props.busy}
                        renderValue={() => t('frAddFromList')}
                        onChange={e => {
                            const room = freeEnums.find(r => r.id === e.target.value);
                            if (room) {
                                void command('learnRoomSave', {
                                    name: room.name,
                                    enumId: room.id,
                                    size: 'medium',
                                    target: DEFAULT_TARGET.medium,
                                });
                            }
                        }}
                        SelectDisplayProps={{ 'data-testid': 'learn-add-enum' } as React.HTMLAttributes<HTMLDivElement>}
                        sx={{ minHeight: 44 }}
                    >
                        {freeEnums.map(r => (
                            <MenuItem
                                key={r.id}
                                value={r.id}
                                sx={{ minHeight: 44 }}
                            >
                                {r.label}
                            </MenuItem>
                        ))}
                    </Select>
                </FormControl>
            )}
            {total > 0 && !teacher && (
                <Alert
                    severity="info"
                    sx={{ mt: 1 }}
                >
                    {t('flEffort', { total, minutes: Math.ceil(total - done) })}
                </Alert>
            )}
            <Typography
                variant="subtitle2"
                sx={{ mt: 1 }}
            >
                {t('flWhere')}
            </Typography>
            <ul style={{ margin: '4px 0', paddingLeft: 20 }}>
                {TIPS.map(tip => (
                    <li key={tip}>
                        <Typography variant="body2">{t(tip)}</Typography>
                    </li>
                ))}
            </ul>
        </>
    );
}

function RoomCard(props: {
    room: LearnRoom;
    /** name of its floor, empty if there is only one */
    floor: string;
    points: number;
    /** what the check says, missing until checked */
    quality?: string;
    confirm: boolean;
    onRemove: () => void;
    onChange: (change: Partial<LearnRoom>) => void;
    enumSelect: React.JSX.Element;
    t: Translate;
}): React.JSX.Element {
    const { room, t } = props;
    const [draft, setDraft] = React.useState<string | undefined>();
    const rename = (): void => {
        if (draft?.trim() && draft.trim() !== room.name) {
            props.onChange({ name: draft.trim() });
        }
        setDraft(undefined);
    };
    return (
        <Paper
            variant="outlined"
            sx={{ p: 1, my: 1 }}
            data-testid={`learn-room-${room.id}`}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                {room.receiver ? (
                    <Typography sx={{ flex: 1, fontWeight: 600 }}>{room.name}</Typography>
                ) : (
                    <TextField
                        variant="standard"
                        sx={{ flex: 1 }}
                        value={draft ?? room.name}
                        helperText={t('flNoReceiver')}
                        onChange={e => setDraft(e.target.value)}
                        onBlur={rename}
                        onKeyDown={e => e.key === 'Enter' && rename()}
                        slotProps={{ htmlInput: { maxLength: 60, style: { fontSize: 16, fontWeight: 600 } } }}
                    />
                )}
                {props.floor && (
                    <Typography
                        variant="body2"
                        color="text.secondary"
                    >
                        {props.floor}
                    </Typography>
                )}
                <Button
                    size="small"
                    color="error"
                    variant={props.confirm ? 'contained' : 'text'}
                    onClick={props.onRemove}
                >
                    {props.confirm ? t('flRemoveConfirm', { n: props.points }) : t('flRemove')}
                </Button>
            </Box>
            {props.quality && (
                <Typography
                    variant="body2"
                    color="text.secondary"
                    data-testid={`learn-quality-${room.id}`}
                >
                    {props.quality}
                </Typography>
            )}
            <Box sx={{ mt: 1 }}>{props.enumSelect}</Box>
            <Typography
                variant="caption"
                component="div"
                sx={{ mt: 1 }}
            >
                {t('flRoomSize')}
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <ToggleButtonGroup
                    exclusive
                    value={room.size}
                    onChange={(_e, size: RoomSize | null) =>
                        size && props.onChange({ size, target: DEFAULT_TARGET[size] })
                    }
                >
                    {(['small', 'medium', 'large'] as const).map(size => (
                        <ToggleButton
                            key={size}
                            value={size}
                            sx={{ minHeight: 44, textTransform: 'none' }}
                        >
                            {t(`flSize_${size}`)}
                        </ToggleButton>
                    ))}
                </ToggleButtonGroup>
                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                    <IconButton
                        sx={{ width: 44, height: 44 }}
                        aria-label="-"
                        disabled={room.target <= Math.max(props.points, 1)}
                        onClick={() => props.onChange({ target: room.target - 1 })}
                    >
                        −
                    </IconButton>
                    <Typography>{t('flPoints', { n: room.target })}</Typography>
                    <IconButton
                        sx={{ width: 44, height: 44 }}
                        aria-label="+"
                        onClick={() => props.onChange({ target: room.target + 1 })}
                    >
                        +
                    </IconButton>
                </Box>
            </Box>
        </Paper>
    );
}

function RecordStep(props: LearnWizardProps & { walk: WalkUi }): React.JSX.Element {
    const { status, command, device, repeat, walk, lang, t } = props;
    const { recording, pending, interrupted } = status;
    const [marker, setMarker] = React.useState<{ x: number; y: number } | undefined>();
    const fixed = recording ?? pending ?? interrupted ?? repeat;
    const chosen = status.session?.room;
    // the counts are those of the device in use, a room learned with another device still needs points with this one
    const counted = learnDevice(status) ?? device;
    // the floor plan knows the room of a place better than the choice made before
    const byPlace = marker ? props.roomAtPlace(marker.x, marker.y) : undefined;
    const room = byPlace?.id ?? fixed?.room ?? chosen ?? nextRoom(status, undefined, counted);
    const foreign = byPlace && !byPlace.id ? byPlace.name : undefined;
    const plan = status.planRooms?.find(p => p.room === room);
    const info = status.rooms.find(r => r.id === room);
    const count = info ? pointsIn(status, info.id, counted) : 0;
    const { done, total } = progress(status, counted);
    const complete = !!info && count >= info.target;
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
    const colors = deviceColors(status.points);
    const nameOfDevice = (id: string): string => props.devices.find(d => d.id === id)?.name ?? id;
    const basePlaces = changeable
        ? status.points
              .filter(
                  p =>
                      p.device !== counted &&
                      (p.floor ?? props.floor) === props.floor &&
                      !status.points.some(o => o.device === counted && samePlace(o, p)),
              )
              .map(p => ({
                  id: p.id,
                  x: p.x,
                  y: p.y,
                  color: colors.get(p.device) ?? '#757575',
                  label: `${props.roomName(p.room)} · ${nameOfDevice(p.device)}`,
              }))
        : [];
    const basePlace = place && status.points.find(p => p.device !== counted && samePlace(p, place));
    // the plan shows the floor of the room that comes next, or where something is being recorded
    const next = chosen ?? nextRoom(status, undefined, counted);
    const goal = fixed ? fixed.floor : status.rooms.find(r => r.id === next)?.floor;
    const { onFloor } = props;
    const walkView = !!status.walking || (walk.preparing && !fixed);
    // the walk shows the floor of its own room
    React.useEffect(() => {
        if (!walkView) {
            onFloor(goal);
        }
    }, [goal, next, fixedId, walkView]);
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
    /** skipped = one planned point less: this may complete the room */
    const decide = async (cmd: 'learnSkip'): Promise<void> => {
        if (!room) {
            return;
        }
        const ok = await command(cmd, { room });
        if (ok && info && !replaces && count + 1 >= info.target) {
            const following = nextRoom(
                { ...status, rooms: status.rooms.map(r => (r.id === room ? { ...r, target: 0 } : r)) },
                room,
                counted,
            );
            props.onSession({ room: following ?? room });
        }
    };

    // the point of the last recording is stored at once: stay in the room until it is complete, then the next one
    const last = !fixed ? status.last : undefined;
    const lastPoint = last && status.points.find(p => p.id === last.id);
    React.useEffect(() => {
        const learned =
            status.last && !status.last.replaced ? status.rooms.find(r => r.id === status.last?.room) : undefined;
        if (learned && pointsIn(status, learned.id, counted) >= learned.target) {
            props.onSession({ room: nextRoom(status, learned.id, counted) ?? learned.id });
        }
    }, [status.last?.id]);

    const text = t(recording ? 'flRecording' : repeat ? 'flRepeatText' : 'flTap');

    // nothing else during a walk: no points can be recorded then
    if (walkView) {
        return (
            <WalkSection
                {...props}
                room={room}
                open
            />
        );
    }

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
                      ? t(complete ? 'flRoomComplete' : 'flRoomProgress', {
                            room: info.name,
                            n: Math.min(count + 1, Math.max(info.target, 1)),
                            count: info.target,
                            done,
                            total,
                        })
                      : t('flChooseRoom')}
            </Typography>
            {!fixed && (
                <Box sx={{ display: 'flex', gap: 1, overflowX: 'auto', py: 1 }}>
                    {status.rooms.map(r => (
                        <Chip
                            key={r.id}
                            label={`${r.name} ${pointsIn(status, r.id, counted)}/${r.target}`}
                            variant={r.id === room ? 'filled' : 'outlined'}
                            color={r.id === room ? 'primary' : 'default'}
                            sx={{ height: 40, borderRadius: 20, flexShrink: 0, fontSize: 15 }}
                            onClick={() => props.onSession({ room: r.id })}
                            data-testid={`learn-pick-${r.id}`}
                        />
                    ))}
                </Box>
            )}
            {!fixed && done >= total && <Alert severity="success">{t('flAllDone')}</Alert>}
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
                    {!recording &&
                        !repeat &&
                        !complete &&
                        (plan ? ` ${t('fhPlaces')}` : ` ${t('flHint')}: ${t(TIPS[count % TIPS.length])}`)}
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
                suggestions: fixed || complete || plan?.floor !== props.floor ? undefined : plan?.places,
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
            {!fixed && !marker && status.points.some(p => !counted || p.device === counted) && (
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
                        ) : (
                            // the plan of a room counts the points of all devices: below them there is nothing to leave out
                            !complete &&
                            pointsIn(status, room ?? '') < (status.rooms.find(r => r.id === room)?.target ?? 0) && (
                                <Button
                                    sx={BIG}
                                    disabled={props.busy || !room}
                                    onClick={() => void decide('learnSkip')}
                                >
                                    {t('flSkip')}
                                </Button>
                            )
                        )}
                    </>
                )}
            </Box>
            {!recording && !pending && !interrupted && !repeat && status.rooms.length > 0 && (
                <WalkSection
                    {...props}
                    room={room}
                    open={false}
                />
            )}
        </>
    );
}

const minutes = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** The device lies this long after the start and after every return to the point (s): 10 s and some time to get there */
const LIE_S = 12;
const WALK_STEP_TEXTS = ['flWalkStep1', 'flWalkStep2', 'flWalkStep3', 'flWalkStep4', 'flWalkStep5'];

/**
 * Where a guided walk probably is: from the hints of the user and the time.
 *
 * @param elapsed seconds since the start
 * @param steps hints of the user
 */
function guide(
    elapsed: number,
    steps: [number, WalkStepKind][],
): { current: number; next?: WalkStepKind; countdown: number } {
    const last = steps[steps.length - 1];
    const lying = steps.filter(s => s[1] === 'lying').length;
    if (steps.some(s => s[1] === 'free')) {
        return { current: 5, countdown: 0 };
    }
    if (!last) {
        const countdown = Math.max(Math.ceil(LIE_S - elapsed), 0);
        return { current: countdown ? 1 : 2, next: 'round', countdown };
    }
    if (last[1] === 'round') {
        return { current: lying ? 4 : 2, next: 'lying', countdown: 0 };
    }
    const countdown = Math.max(Math.ceil(LIE_S - (elapsed - last[0] / 1000)), 0);
    return lying < 2
        ? { current: countdown ? 3 : 4, next: 'round', countdown }
        : { current: countdown ? 4 : 5, next: 'free', countdown };
}

const STEP_BUTTONS: Record<WalkStepKind, string> = { round: 'flWalkRound', lying: 'flWalkLying', free: 'flWalkFree' };

/**
 * The steps of a guided walk, all of them in advance: nobody may be able to tap on the way. While it runs a small
 * screen shows only the current one unless all are asked for.
 */
function WalkSteps(props: { current?: number; t: Translate }): React.JSX.Element {
    const { current, t } = props;
    const [all, setAll] = React.useState(false);
    const folded = current !== undefined && !all;
    return (
        <Box data-testid="learn-walk-steps">
            <ol style={{ margin: '4px 0', paddingLeft: 22 }}>
                {WALK_STEP_TEXTS.map((key, i) => (
                    <Box
                        component="li"
                        key={key}
                        // the number stays also if the ones before are hidden
                        value={i + 1}
                        sx={{ display: folded && current !== i + 1 ? { xs: 'none', sm: 'list-item' } : 'list-item' }}
                    >
                        <Typography
                            variant="body2"
                            sx={{
                                p: 0.5,
                                borderRadius: 1,
                                ...(current === i + 1 && { bgcolor: 'action.selected', fontWeight: 600 }),
                            }}
                        >
                            {t(key)}
                        </Typography>
                    </Box>
                ))}
            </ol>
            {current !== undefined && (
                <Button
                    sx={{ display: { sm: 'none' }, minHeight: 40, textTransform: 'none' }}
                    onClick={() => setAll(!all)}
                    data-testid="learn-walk-all-steps"
                >
                    {t(all ? 'flWalkFewerSteps' : 'flWalkAllSteps')}
                </Button>
            )}
            <Typography
                variant="caption"
                component="div"
                color="text.secondary"
                sx={{ mb: 1, display: folded ? { xs: 'none', sm: 'block' } : 'block' }}
            >
                {t('flWalkStepsNote')}
            </Typography>
        </Box>
    );
}

/**
 * Walking around a room with the device: all raw values are recorded. What runs is known by the adapter alone, the
 * page only remembers that a walk is being prepared.
 */
function WalkSection(props: LearnWizardProps & { walk: WalkUi; room?: string; open: boolean }): React.JSX.Element {
    const { status, command, roomName, open, walk, lang, t } = props;
    const { picked, setPicked, chosen, setChosen, note, setNote, drafts, setDrafts, returned } = walk;
    const { walking } = status;
    const device = learnDevice(status) ?? props.device;
    const [remove, setRemove] = React.useState<string | undefined>();
    const room = [picked, props.room].find(id => status.rooms.some(r => r.id === id)) ?? '';
    const nameOfDevice = (id: string): string => props.devices.find(d => d.id === id)?.name ?? id;
    const points = status.points
        .filter(p => p.room === room)
        .sort((a, b) => Number(b.device === device) - Number(a.device === device) || b.time - a.time);
    const latest = [...points].sort((a, b) => b.time - a.time)[0]?.id ?? '';
    const anchorId =
        chosen?.room === room && (!chosen.point || points.some(p => p.id === chosen.point)) ? chosen.point : latest;
    const anchor = walking ? walking.anchor : points.find(p => p.id === anchorId);
    const floor = status.rooms.find(r => r.id === (walking?.room ?? room))?.floor;
    const { onFloor } = props;
    React.useEffect(() => {
        if (open) {
            onFloor(floor);
        }
    }, [open, floor]);
    const walks = [...status.walks].sort((a, b) => b.start - a.start);
    const guided = walking?.anchor ? guide(walking.elapsed, walking.steps) : undefined;
    const [carryDraft, setCarryDraft] = React.useState<string | undefined>();
    const carryText =
        carryDraft ?? formatNumber(walks.find(w => w.device === device && w.height !== undefined)?.height ?? 1.1, lang);
    const carry = parseHeight(carryText, 2.5);

    // the route of the room: the stored one of this anchor or what is being edited
    const [selected, setSelected] = React.useState<number | undefined>();
    const [confirm, setConfirm] = React.useState<'suggest' | 'delete' | undefined>();
    const [noProposal, setNoProposal] = React.useState(false);
    /** the running walk was asked to be thrown away, a second tap does it */
    const [discard, setDiscard] = React.useState(false);
    const saved = status.routes.find(r => r.room === room);
    const draft = drafts[room];
    const edited = draft?.anchor === anchorId ? draft : undefined;
    const stored = saved?.anchor === anchorId ? saved : undefined;
    const waypoints = (edited ?? stored)?.points ?? [];
    const changed = !!edited && JSON.stringify(edited.points) !== JSON.stringify(stored?.points);
    const storable = changed && waypoints.length >= 2;
    const keep = (of: string, value: RouteDraft | undefined): void => setDrafts(all => ({ ...all, [of]: value }));
    const change = (points: [number, number][], touched = true): void => {
        keep(room, { anchor: anchorId, points, touched });
        setSelected(undefined);
        setConfirm(undefined);
    };
    const propose = async (asked: boolean): Promise<void> => {
        const points = await props.suggestRoute(room, anchorId);
        if (points) {
            change(points, asked);
            setNoProposal(!points.length);
        }
    };
    React.useEffect(() => {
        setSelected(undefined);
        setConfirm(undefined);
        setNoProposal(false);
        setDiscard(false);
        // a room without any route yet: show a proposal at once
        if (open && !walking && anchorId && !saved && !edited) {
            void propose(false);
        }
    }, [open, !!walking, room, anchorId]);
    const saveRoute = async (): Promise<boolean> => {
        const ok = await command('routeSave', { room, anchor: anchorId, points: waypoints });
        if (ok) {
            keep(room, undefined);
            setSelected(undefined);
        }
        return ok;
    };
    const start = async (): Promise<void> => {
        if (anchorId && storable && !(await saveRoute())) {
            return;
        }
        const data = anchorId ? { point: anchorId, height: carry } : {};
        if (await command('walkStart', { device, room, note, ...data })) {
            setNote('');
            walk.setPreparing(false);
        }
    };
    const unsaved = status.rooms.flatMap(r => {
        const left = drafts[r.id];
        const before = status.routes.find(o => o.room === r.id && o.anchor === left?.anchor);
        return left?.touched &&
            left.points.length >= 2 &&
            status.points.some(p => p.id === left.anchor) &&
            JSON.stringify(left.points) !== JSON.stringify(before?.points)
            ? [{ room: r.id, anchor: left.anchor, points: left.points }]
            : [];
    });
    const panel = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (open) {
            returned.current = true;
            panel.current?.scrollIntoView({ block: 'start' });
        } else if (returned.current) {
            returned.current = false;
            panel.current?.scrollIntoView({ block: 'nearest' });
        }
    }, [open, !!walking]);
    const markHint = (!guided || guided.current === 5) && (
        <Typography
            variant="body2"
            sx={{ mb: 1 }}
        >
            {t('flWalkMarkHint')}
        </Typography>
    );
    const boost = (
        <Typography
            variant="body2"
            color="text.secondary"
            sx={{ mb: 1 }}
        >
            {t('flWalkBoost')}
        </Typography>
    );
    return (
        <Paper
            ref={panel}
            variant="outlined"
            sx={{ p: 1, mt: walking || open ? 0 : 2 }}
            data-testid="learn-walk"
        >
            <Typography
                variant="subtitle1"
                sx={{ fontWeight: 600 }}
            >
                {walking ? t('flWalkRunning', { room: roomName(walking.room) }) : t('flWalk')}
            </Typography>
            {!walking && (
                <>
                    <Typography
                        variant="body2"
                        sx={{ my: 1 }}
                    >
                        {t('flWalkText')}
                    </Typography>
                    {boost}
                    {/* also without walks: the text above speaks of it */}
                    <FormControlLabel
                        control={
                            <Switch
                                checked={status.useWalks}
                                disabled={props.busy}
                                onChange={e => void command('learnUseWalks', { on: e.target.checked })}
                            />
                        }
                        label={
                            status.useWalks
                                ? `${t('flUseWalks')} ${t('flWalkPlaces', { n: status.walkPlaces })}`
                                : t('flUseWalks')
                        }
                        data-testid="learn-walk-use"
                    />
                </>
            )}
            {walking ? (
                <>
                    <Typography
                        variant="h4"
                        data-testid="learn-walk-time"
                    >
                        {minutes(walking.elapsed)} / {minutes(walking.max)}
                    </Typography>
                    {guided ? (
                        <>
                            {guided.countdown > 0 && (
                                <Typography
                                    variant="h6"
                                    data-testid="learn-walk-countdown"
                                >
                                    {t('flWalkCountdown', { n: guided.countdown })}
                                </Typography>
                            )}
                            {guided.next && (
                                <Button
                                    fullWidth
                                    variant={guided.countdown ? 'outlined' : 'contained'}
                                    sx={{ ...BIG, minHeight: 72, fontSize: 20, mt: 1 }}
                                    disabled={props.busy}
                                    onClick={() => void command('walkStep', { kind: guided.next })}
                                    data-testid="learn-walk-step"
                                >
                                    {t(STEP_BUTTONS[guided.next])}
                                </Button>
                            )}
                            <WalkSteps
                                current={guided.current}
                                t={t}
                            />
                        </>
                    ) : (
                        <Typography
                            variant="body2"
                            sx={{ my: 1 }}
                        >
                            {t('flWalkHint')}
                        </Typography>
                    )}
                    {props.planReady && (
                        <Box sx={{ mb: 1 }}>
                            {markHint}
                            {props.renderPlan({
                                locked: true,
                                focusRoom: walking.room,
                                walkMarks: walking.marks,
                                anchor: walking.anchor,
                                route: walking.anchor?.route && {
                                    anchor: walking.anchor,
                                    points: walking.anchor.route,
                                },
                                onMoveMarker: (x, y) => void command('walkMark', { x, y }),
                            })}
                            {/* the message of the page is out of sight while looking at the plan */}
                            {props.error && (
                                <Alert
                                    severity="warning"
                                    sx={{ mt: 1 }}
                                >
                                    {props.error}
                                </Alert>
                            )}
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
                                <Typography
                                    sx={{ flex: 1 }}
                                    data-testid="learn-walk-marks"
                                >
                                    {t('flWalkMarks', { n: walking.marks.length })}
                                </Typography>
                                <Button
                                    variant="outlined"
                                    sx={{ minHeight: 44, textTransform: 'none' }}
                                    disabled={!walking.marks.length || props.busy}
                                    onClick={() => void command('walkUnmark')}
                                    data-testid="learn-walk-unmark"
                                >
                                    {t('flWalkUnmark')}
                                </Button>
                            </Box>
                        </Box>
                    )}
                    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                        <Button
                            fullWidth
                            variant={guided?.next ? 'outlined' : 'contained'}
                            sx={BIG}
                            disabled={props.busy}
                            onClick={() => void command('walkStop')}
                            data-testid="learn-walk-stop"
                        >
                            {t('flWalkStop')}
                        </Button>
                        <Button
                            size="small"
                            variant={discard ? 'contained' : 'text'}
                            color="error"
                            sx={{ minHeight: 44, textTransform: 'none' }}
                            disabled={props.busy}
                            onClick={() => {
                                if (discard) {
                                    setDiscard(false);
                                    void command('walkCancel');
                                } else {
                                    setDiscard(true);
                                }
                            }}
                            data-testid="learn-walk-cancel"
                        >
                            {t(discard ? 'flWalkDiscardConfirm' : 'flCancel')}
                        </Button>
                    </Box>
                    <ReceiverChips {...props} />
                    {boost}
                </>
            ) : open ? (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <TextField
                        select
                        fullWidth
                        label={t('flWalkRoom')}
                        value={room}
                        onChange={e => setPicked(e.target.value)}
                        data-testid="learn-walk-room"
                    >
                        {status.rooms.map(r => (
                            <MenuItem
                                key={r.id}
                                value={r.id}
                                sx={{ minHeight: 44 }}
                            >
                                {r.name}
                            </MenuItem>
                        ))}
                    </TextField>
                    {points.length > 0 ? (
                        <>
                            <TextField
                                select
                                fullWidth
                                label={t('flWalkAnchor')}
                                value={anchorId}
                                onChange={e => setChosen({ room, point: e.target.value })}
                                slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
                                data-testid="learn-walk-anchor-select"
                            >
                                <MenuItem
                                    value=""
                                    sx={{ minHeight: 44 }}
                                >
                                    {t('flWalkNoAnchor')}
                                </MenuItem>
                                {points.map(p => (
                                    <MenuItem
                                        key={p.id}
                                        value={p.id}
                                        sx={{ minHeight: 44, whiteSpace: 'normal' }}
                                    >
                                        {`${nameOfDevice(p.device)} · ${new Date(p.time).toLocaleString(undefined, {
                                            dateStyle: 'short',
                                            timeStyle: 'short',
                                        })} (${formatNumber(p.x, lang, 1, 1)} / ${formatNumber(p.y, lang, 1, 1)})${
                                            p.z === undefined
                                                ? ''
                                                : ` · ${t('flPointHeight', { m: formatNumber(p.z, lang) })}`
                                        }`}
                                    </MenuItem>
                                ))}
                            </TextField>
                            {anchorId && props.planReady && <Typography variant="body2">{t('flRouteHelp')}</Typography>}
                            {anchorId && saved && saved.anchor !== anchorId && (
                                <Alert severity="warning">{t('flRouteOtherAnchor')}</Alert>
                            )}
                            {props.planReady &&
                                props.renderPlan({
                                    locked: true,
                                    focusRoom: room,
                                    // all points of the room can be tapped, nodes are out of the way
                                    walkMarks: [],
                                    points: toCanvasPoints(status, t, roomName, nameOfDevice, lang).filter(c =>
                                        points.some(p => p.id === c.id),
                                    ),
                                    onSelectPoint: id => setChosen({ room, point: id }),
                                    anchor,
                                    route:
                                        anchorId && anchor
                                            ? {
                                                  anchor,
                                                  points: waypoints,
                                                  selected,
                                                  onAdd: (index, x, y) => {
                                                      if (waypoints.length < 60) {
                                                          change([
                                                              ...waypoints.slice(0, index),
                                                              [x, y],
                                                              ...waypoints.slice(index),
                                                          ]);
                                                      }
                                                  },
                                                  onMove: (index, x, y) =>
                                                      change(waypoints.map((p, i) => (i === index ? [x, y] : p))),
                                                  onSelect: index =>
                                                      setSelected(index === selected ? undefined : index),
                                              }
                                            : undefined,
                                })}
                            {anchorId && (
                                <>
                                    {props.planReady && (
                                        <Typography
                                            variant="caption"
                                            color="text.secondary"
                                        >
                                            {t('flRouteEdit')}
                                        </Typography>
                                    )}
                                    {noProposal && <Alert severity="info">{t('flRouteNone')}</Alert>}
                                    {waypoints.length < 2 && <Alert severity="info">{t('flRouteNeeded')}</Alert>}
                                    {props.error && <Alert severity="warning">{props.error}</Alert>}
                                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                                        <Button
                                            variant="outlined"
                                            sx={{ minHeight: 44, textTransform: 'none' }}
                                            disabled={selected === undefined}
                                            onClick={() => change(waypoints.filter((_p, i) => i !== selected))}
                                            data-testid="learn-waypoint-remove"
                                        >
                                            {t('flRouteRemovePoint')}
                                        </Button>
                                        <Button
                                            variant={confirm === 'suggest' ? 'contained' : 'outlined'}
                                            sx={{ minHeight: 44, textTransform: 'none' }}
                                            disabled={props.busy}
                                            onClick={() =>
                                                saved && confirm !== 'suggest'
                                                    ? setConfirm('suggest')
                                                    : void propose(true)
                                            }
                                            data-testid="learn-route-suggest"
                                        >
                                            {t(confirm === 'suggest' ? 'flRouteReplaceConfirm' : 'flRouteSuggest')}
                                        </Button>
                                        <Button
                                            variant="contained"
                                            sx={{ minHeight: 44, textTransform: 'none' }}
                                            disabled={!storable || props.busy}
                                            onClick={() => void saveRoute()}
                                            data-testid="learn-route-save"
                                        >
                                            {t('flRouteSave')}
                                        </Button>
                                        <Button
                                            color="error"
                                            variant={confirm === 'delete' ? 'contained' : 'outlined'}
                                            sx={{ minHeight: 44, textTransform: 'none' }}
                                            disabled={!saved || props.busy}
                                            onClick={() => {
                                                if (confirm !== 'delete') {
                                                    setConfirm('delete');
                                                    return;
                                                }
                                                // an empty draft, otherwise a proposal would follow at once
                                                change([], false);
                                                void command('routeDelete', { room });
                                            }}
                                            data-testid="learn-route-delete"
                                        >
                                            {t(confirm === 'delete' ? 'flRouteDeleteConfirm' : 'flRouteDelete')}
                                        </Button>
                                    </Box>
                                    <TextField
                                        fullWidth
                                        label={t('flWalkHeight')}
                                        value={carryText}
                                        error={typeof carry !== 'number'}
                                        helperText={t('flWalkHeightHelp')}
                                        onChange={e => setCarryDraft(e.target.value)}
                                        slotProps={{
                                            htmlInput: {
                                                inputMode: 'decimal',
                                                'data-testid': 'learn-walk-height',
                                                style: { fontSize: 16 },
                                            },
                                        }}
                                        sx={{ mt: 1 }}
                                    />
                                </>
                            )}
                        </>
                    ) : (
                        <Typography variant="body2">{t('flWalkNoPoint')}</Typography>
                    )}
                    {anchor && <WalkSteps t={t} />}
                    <TextField
                        fullWidth
                        label={t('flWalkNote')}
                        value={note}
                        onChange={e => setNote(e.target.value)}
                        slotProps={{
                            htmlInput: { 'data-testid': 'learn-walk-note', maxLength: 100, style: { fontSize: 16 } },
                        }}
                    />
                    <Button
                        variant="contained"
                        sx={BIG}
                        disabled={
                            !device ||
                            !room ||
                            props.busy ||
                            (!!anchorId && (waypoints.length < 2 || typeof carry !== 'number'))
                        }
                        onClick={() => void start()}
                        data-testid="learn-walk-start"
                    >
                        {t('flWalkStart')}
                    </Button>
                    <Button
                        sx={BIG}
                        onClick={() => walk.setPreparing(false)}
                        data-testid="learn-walk-back"
                    >
                        {t('flWalkBack')}
                    </Button>
                </Box>
            ) : (
                <>
                    {/* e.g. a walk too short to be stored: the message of the page is out of sight down here */}
                    {props.error && (
                        <Alert
                            severity="warning"
                            sx={{ mb: 1 }}
                        >
                            {props.error}
                        </Alert>
                    )}
                    {unsaved.map(route => (
                        <Alert
                            key={route.room}
                            severity="info"
                            sx={{ mb: 1, alignItems: 'center' }}
                            data-testid="learn-route-unsaved"
                            action={
                                <Button
                                    color="inherit"
                                    sx={{ minHeight: 44 }}
                                    disabled={props.busy}
                                    onClick={() =>
                                        void command('routeSave', route).then(ok => ok && keep(route.room, undefined))
                                    }
                                    data-testid="learn-route-unsaved-save"
                                >
                                    {t('flWalkSave')}
                                </Button>
                            }
                        >
                            {t('flRouteUnsaved', { room: roomName(route.room) })}
                        </Alert>
                    ))}
                    <Button
                        fullWidth
                        variant="outlined"
                        sx={BIG}
                        onClick={() => walk.setPreparing(true)}
                        data-testid="learn-walk-prepare"
                    >
                        {t('flWalkPrepare')}
                    </Button>
                </>
            )}
            {!walking &&
                walks.map(w => (
                    <Box
                        key={w.id}
                        sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}
                        data-testid={`learn-walk-${w.id}`}
                    >
                        <Typography
                            variant="body2"
                            sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
                        >
                            <b>{roomName(w.room)}</b> · {nameOfDevice(w.device)} ·{' '}
                            {new Date(w.start).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })} ·{' '}
                            {minutes(w.seconds)}
                            {w.anchored && ` · ${t('flWalkGuided')}`}
                            {w.height !== undefined && ` · ${t('flPointHeight', { m: formatNumber(w.height, lang) })}`}
                            {w.marks > 0 && ` · ${t('flWalkMarks', { n: w.marks })}`}
                            {w.note && ` · ${w.note}`}
                        </Typography>
                        <Button
                            size="small"
                            color="error"
                            variant={remove === w.id ? 'contained' : 'text'}
                            sx={{ minHeight: 44, flexShrink: 0 }}
                            disabled={props.busy}
                            onClick={() => {
                                if (remove === w.id) {
                                    setRemove(undefined);
                                    void command('walkDelete', { id: w.id });
                                } else {
                                    setRemove(w.id);
                                }
                            }}
                        >
                            {t(remove === w.id ? 'flWalkDeleteConfirm' : 'flDeleteLast')}
                        </Button>
                    </Box>
                ))}
        </Paper>
    );
}

function LiveView(props: LearnWizardProps): React.JSX.Element {
    const { status, t, roomName } = props;
    const { live } = status;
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
                        {live.learned ? t('flLiveLearned', { m: live.uncertainty ?? '?' }) : t('flLiveDistance')}
                        {live.learned && ` · ${t('flWithout', { room: roomName(live.byDistance) })}`}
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
                          }
                        : undefined,
            })}
        </>
    );
}

function CheckStep(props: LearnWizardProps): React.JSX.Element {
    const { status, command, roomName, check, t } = props;
    const [result, setResult] = React.useState<LearnCheck | undefined>();
    const key = status.points.map(p => `${p.id}${p.time}`).join();
    React.useEffect(() => {
        void check().then(setResult);
    }, [key]);
    const more = async (rooms: string[]): Promise<void> => {
        const device = learnDevice(status) ?? props.device;
        for (const id of rooms) {
            // one more point with the device in use, at least as many as planned
            const n = pointsIn(status, id, device);
            const target = status.rooms.find(r => r.id === id)?.target ?? 0;
            await command('learnRoomSave', { id, target: Math.max(target, n + 1) });
        }
        props.onSession({ step: 'record', room: rooms[0] });
    };
    const checked = result?.points.filter(p => p.found !== undefined) ?? [];
    const right = checked.filter(p => p.found === p.room).length;
    // rooms with a receiver that nobody learned: a device in there is searched in the other rooms
    const inPlan = new Set((status.planRooms ?? []).flatMap(p => p.receivers));
    const missing = [
        ...status.receivers
            .filter(r => r.state !== 'offline' && !inPlan.has(r.id) && !pointsIn(status, r.id))
            .filter(r => !status.rooms.some(l => l.enumId && l.enumId === r.enumId && pointsIn(status, l.id)))
            .map(r => props.receiverName(r.id)),
        ...(status.planRooms ?? [])
            // floors that are not learned at all are no oversight
            .filter(p => status.rooms.some(r => r.floor === p.floor))
            .filter(p => !p.small && !(p.room && pointsIn(status, p.room)))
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
                        onClick={() => void more(rooms)}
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
            <Typography>{t('flCheckText')}</Typography>
            {!status.usable ? (
                <Alert
                    severity="warning"
                    sx={{ mt: 1 }}
                >
                    {t('flNotEnough', { points: status.needed.points, rooms: status.needed.rooms })}
                </Alert>
            ) : (
                result && (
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
                            suggestion('single', t('flSingle', { rooms: names(result.single) }), result.single, 'info')}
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
                )
            )}
            {missing.length > 0 &&
                suggestion('missing', t('flMissing', { rooms: [...new Set(missing)].join(', ') }), [], 'info')}
            <LiveView {...props} />
        </>
    );
}

function EnableStep(props: LearnWizardProps): React.JSX.Element {
    const { status, t } = props;
    return (
        <>
            <Typography>{t('flEnableText')}</Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, my: 2 }}>
                <Switch
                    checked={status.enabled}
                    disabled={!status.usable || props.busy}
                    onChange={e => void props.command('learnEnable', { enabled: e.target.checked })}
                    slotProps={{ input: { 'aria-label': t('flUse') } }}
                    data-testid="learn-enable"
                />
                <Typography sx={{ fontWeight: 600 }}>{t('flUse')}</Typography>
            </Box>
            {status.usable ? (
                <Alert severity={status.enabled ? 'success' : 'info'}>
                    {t(status.enabled ? 'flEnabled' : 'flDisabled')}
                </Alert>
            ) : (
                <Alert severity="warning">
                    {t('flNotEnough', { points: status.needed.points, rooms: status.needed.rooms })}
                </Alert>
            )}
            <LiveView {...props} />
        </>
    );
}
