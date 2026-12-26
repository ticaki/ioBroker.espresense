import React from 'react';
import { Alert, Box, Button, ButtonBase, Collapse, LinearProgress, Paper, TextField, Typography } from '@mui/material';
import CheckCircle from '@mui/icons-material/CheckCircle';
import ExpandMore from '@mui/icons-material/ExpandMore';
import RadioButtonUnchecked from '@mui/icons-material/RadioButtonUnchecked';
import { NOT_HOME } from '../../src/lib/room-assignment';
import { formatNumber, type WalkInfo } from './learn';
import { BIG, ConfirmButton, DeviceChips, minutes } from './parts';
import RoomSelect from './RoomSelect';
import { deviceStand, openPlanRooms, type SetupRoom } from './setup-state';
import type { SetupModel } from './SetupModel';

/** Creates the room of a receiver as soon as something happens with it. */
export async function ensureRoom(m: SetupModel, room: SetupRoom, name = room.name): Promise<boolean> {
    return !!room.room || m.command('learnRoomSave', { id: room.receiver, name });
}

/** Stored walks, the newest first, each can be deleted */
function WalkList(props: { model: SetupModel; walks: WalkInfo[] }): React.JSX.Element {
    const { model: m, walks } = props;
    const { t, lang } = m;
    return (
        <>
            {[...walks]
                .sort((a, b) => b.start - a.start)
                .map(w => (
                    <Box
                        key={w.id}
                        sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
                        data-testid={`setup-walk-stored-${w.id}`}
                    >
                        <Typography
                            variant="body2"
                            sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
                        >
                            {[
                                m.deviceName(w.device),
                                new Date(w.start).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }),
                                minutes(w.seconds),
                                w.anchored && t(w.rounds === 0 ? 'suGuidedNoRounds' : 'flWalkGuided'),
                                w.height !== undefined && t('flPointHeight', { m: formatNumber(w.height, lang) }),
                                w.marks > 0 && t('flWalkMarks', { n: w.marks }),
                                w.note,
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </Typography>
                        <ConfirmButton
                            label={t('flDeleteLast')}
                            confirm={t('flWalkDeleteConfirm')}
                            disabled={m.busy}
                            onConfirm={() => void m.command('walkDelete', { id: w.id })}
                            testId={`setup-walk-delete-${w.id}`}
                        />
                    </Box>
                ))}
        </>
    );
}

/** So long the step unfolds (ms) */
const UNFOLD_MS = 400;

/** Walks outside, only for who is at home: no room, so it stands apart and nothing is missing without it */
function NotHome(props: {
    model: SetupModel;
    /** a link on another tab led here */
    wanted?: boolean;
    onWalk: (room: string) => void;
}): React.JSX.Element {
    const { model: m, wanted } = props;
    const { t } = m;
    const walks = m.learn?.notHome ?? [];
    const box = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (!wanted) {
            return undefined;
        }
        // the rooms of ioBroker above it may come later
        const timer = setTimeout(() => {
            void box.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, UNFOLD_MS);
        return () => clearTimeout(timer);
    }, [wanted, !!m.enums]);
    return (
        <Paper
            ref={box}
            variant="outlined"
            sx={{
                mt: 4,
                p: 1.5,
                ...(wanted ? { border: '2px solid', borderColor: 'primary.main' } : { borderStyle: 'dashed' }),
            }}
            data-testid="setup-not-home"
        >
            <Typography sx={{ fontWeight: 600 }}>{t('prNotHomeTitle')}</Typography>
            <Typography
                variant="body2"
                sx={{ my: 1 }}
            >
                {t('prNotHomeText')}
            </Typography>
            <WalkList
                model={m}
                walks={walks}
            />
            <Button
                variant="outlined"
                sx={{ minHeight: 44, textTransform: 'none', mt: 0.5 }}
                disabled={m.busy || !m.device}
                onClick={() => props.onWalk(NOT_HOME)}
                data-testid="setup-walk-not-home"
            >
                {t(walks.length ? 'suWalkAgain' : 'suWalk')}
            </Button>
        </Paper>
    );
}

function RoomRow(props: {
    model: SetupModel;
    room: SetupRoom;
    /** the one to go on with */
    next: boolean;
    onWalk: (room: string) => void;
}): React.JSX.Element {
    const { model: m, room } = props;
    const { t, learn } = m;
    const [open, setOpen] = React.useState(false);
    const [draft, setDraft] = React.useState<string | undefined>();
    const rename = async (): Promise<void> => {
        const name = draft?.trim();
        if (name && name !== room.name) {
            await (room.room ? m.command('learnRoomSave', { id: room.room.id, name }) : ensureRoom(m, room, name));
        }
        setDraft(undefined);
    };
    const walks = (learn?.walks ?? []).filter(w => w.room === room.key);
    const floor = m.floorName(room.floor);
    const done = [
        room.walks === 1
            ? t('suWalkOne', { time: minutes(room.seconds) })
            : room.walks > 1 && t('suWalks', { n: room.walks, time: minutes(room.seconds) }),
        room.points > 0 && t('suPoints', { n: room.points }),
    ].filter(Boolean);
    return (
        <Paper
            variant="outlined"
            sx={{ mb: 1, p: 1 }}
            data-testid={`setup-room-${room.key}`}
            data-missing={room.missing}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <ButtonBase
                    title={t('suRoomMore')}
                    aria-expanded={open}
                    sx={{
                        flex: 1,
                        minWidth: 0,
                        minHeight: 44,
                        gap: 1,
                        justifyContent: 'flex-start',
                        textAlign: 'left',
                        borderRadius: 1,
                    }}
                    onClick={() => setOpen(!open)}
                    data-testid={`setup-room-more-${room.key}`}
                >
                    {room.missing ? (
                        <RadioButtonUnchecked sx={{ color: 'text.disabled' }} />
                    ) : (
                        <CheckCircle sx={{ color: 'primary.main' }} />
                    )}
                    <Box sx={{ minWidth: 0 }}>
                        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                            {room.name}
                            {floor && ` (${floor})`}
                        </Typography>
                        <Typography
                            variant="body2"
                            color="text.secondary"
                        >
                            {done.length ? done.join(' · ') : t('suNothingYet')}
                        </Typography>
                    </Box>
                    <ExpandMore sx={{ transform: open ? 'rotate(180deg)' : undefined, color: 'text.secondary' }} />
                </ButtonBase>
                <Button
                    variant={props.next ? 'contained' : 'outlined'}
                    sx={{ minHeight: 44, textTransform: 'none', flexShrink: 0 }}
                    disabled={m.busy || !m.device}
                    onClick={() => void ensureRoom(m, room).then(ok => ok && props.onWalk(room.key))}
                    data-testid={`setup-walk-${room.key}`}
                >
                    {t('suWalk')}
                </Button>
            </Box>
            <Collapse
                in={open}
                unmountOnExit
            >
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1.5 }}>
                    <TextField
                        size="small"
                        label={t('suRoomName')}
                        value={draft ?? room.name}
                        disabled={m.busy}
                        onChange={e => setDraft(e.target.value)}
                        onBlur={() => void rename()}
                        onKeyDown={e => e.key === 'Enter' && void rename()}
                        slotProps={{
                            htmlInput: {
                                maxLength: 60,
                                'data-testid': `setup-room-name-${room.key}`,
                                style: { fontSize: 16 },
                            },
                        }}
                    />
                    <Box>
                        <RoomSelect
                            id={room.key}
                            enums={m.enums}
                            labelled
                            onChoose={(id, value) => m.chooseEnum(id, value)}
                            t={t}
                        />
                        <Typography
                            variant="caption"
                            component="div"
                            color="text.secondary"
                        >
                            {!!m.enums?.rooms.length && t('suRoomEnumHint')}
                        </Typography>
                    </Box>
                    <WalkList
                        model={m}
                        walks={walks}
                    />
                    {room.room && (!room.receiver || room.walks + room.points > 0) && (
                        <Box>
                            <ConfirmButton
                                label={t(room.room.receiver ? 'suRoomReset' : 'suRoomDelete')}
                                confirm={t('suRoomDeleteConfirm')}
                                disabled={m.busy}
                                onConfirm={() => void m.command('learnRoomDelete', { id: room.key })}
                                testId={`setup-room-delete-${room.key}`}
                            />
                        </Box>
                    )}
                </Box>
            </Collapse>
        </Paper>
    );
}

/** Step 4: the rooms and a walk in each of them */
export default function SetupRooms(props: {
    model: SetupModel;
    /** the box for outside is meant */
    notHome?: boolean;
    onWalk: (room: string) => void;
}): React.JSX.Element {
    const { model: m } = props;
    const { t, facts, learn } = m;
    const [name, setName] = React.useState('');
    const { rooms } = facts;
    const planRooms = openPlanRooms(learn);
    const large = planRooms.filter(p => !p.small);
    const small = planRooms.filter(p => p.small);
    // rooms of ioBroker that are neither learned nor the one of a receiver
    const used = new Set([
        ...(learn?.rooms.flatMap(r => (r.enumId ? [r.enumId] : [])) ?? []),
        ...(learn?.receivers.flatMap(r => (r.enumId ? [r.enumId] : [])) ?? []),
    ]);
    const names = new Set(rooms.map(r => r.name.toLowerCase()));
    const enums = (m.enums?.rooms ?? []).filter(r => !used.has(r.id) && !names.has(r.name.toLowerCase()));
    const next = rooms.find(r => r.missing)?.key;
    const recorded = rooms.filter(r => !r.missing).length;
    const untested = learn ? facts.devices.filter(d => deviceStand(learn, d).stand === 'untested') : [];
    const add = async (): Promise<void> => {
        if (name.trim() && (await m.command('learnRoomSave', { name: name.trim() }))) {
            setName('');
        }
    };
    const takePlan = async (): Promise<void> => {
        for (const p of large) {
            await m.command('learnRoomSave', { id: p.receiver, name: p.name, planRoom: p.id });
        }
    };
    return (
        <>
            <Typography sx={{ mb: 1 }}>{t('suRoomsText')}</Typography>
            {m.devices.length > 1 && (
                <Box sx={{ mb: 1.5 }}>
                    <Typography
                        variant="subtitle2"
                        sx={{ mb: 0.5 }}
                    >
                        {t('suWalkWith')}
                    </Typography>
                    <DeviceChips
                        devices={m.devices}
                        value={m.device}
                        look={m.look}
                        disabled={m.busy}
                        onChange={device => void m.command('learnSession', { device })}
                    />
                    <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ mt: 1 }}
                        data-testid="setup-walks-for-all"
                    >
                        {[
                            t('suWalksForAll'),
                            recorded > 0 &&
                                untested.length > 0 &&
                                `${untested.map(m.deviceName).join(', ')}: ${t('suStand_untested')}.`,
                        ]
                            .filter(Boolean)
                            .join(' ')}
                    </Typography>
                </Box>
            )}
            {large.length > 0 && (
                <Alert
                    severity="info"
                    sx={{ mb: 1.5 }}
                    data-testid="setup-plan-rooms"
                >
                    {t('suPlanRooms', { rooms: large.map(p => p.name).join(', ') })}
                    <Box sx={{ mt: 1 }}>
                        <Button
                            variant="contained"
                            sx={BIG}
                            disabled={m.busy}
                            onClick={() => void takePlan()}
                            data-testid="setup-take-plan"
                        >
                            {t(large.length === 1 ? 'suTakePlanOne' : 'suTakePlan', { n: large.length })}
                        </Button>
                    </Box>
                </Alert>
            )}
            {rooms.length > 0 && (
                <LinearProgress
                    variant="determinate"
                    value={(recorded / rooms.length) * 100}
                    sx={{ height: 6, borderRadius: 3, mb: 1.5 }}
                />
            )}
            {rooms.map(room => (
                <RoomRow
                    key={room.key}
                    model={m}
                    room={room}
                    next={room.key === next && !large.length}
                    onWalk={props.onWalk}
                />
            ))}
            <Box sx={{ display: 'flex', gap: 1, mt: 1.5, alignItems: 'flex-start' }}>
                <TextField
                    size="small"
                    fullWidth
                    label={t('suNewRoom')}
                    helperText={t('suNewRoomHelp')}
                    value={name}
                    onChange={e => setName(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && void add()}
                    slotProps={{
                        htmlInput: { 'data-testid': 'setup-new-room', maxLength: 60, style: { fontSize: 16 } },
                    }}
                />
                <Button
                    variant="outlined"
                    disabled={!name.trim() || m.busy}
                    sx={{ minHeight: 44, textTransform: 'none' }}
                    onClick={() => void add()}
                    data-testid="setup-add-room"
                >
                    {t('flAdd')}
                </Button>
            </Box>
            {enums.length > 0 && !large.length && (
                <Box sx={{ mt: 1 }}>
                    <Typography variant="body2">{t('suEnumRooms')}</Typography>
                    {enums.map(r => (
                        <Button
                            key={r.id}
                            size="small"
                            sx={{ minHeight: 44, textTransform: 'none' }}
                            disabled={m.busy}
                            onClick={() => void m.command('learnRoomSave', { name: r.name, enumId: r.id })}
                            data-testid={`setup-add-enum-${r.id}`}
                        >
                            + {r.label}
                        </Button>
                    ))}
                </Box>
            )}
            {small.length > 0 && (
                <Box sx={{ mt: 1 }}>
                    <Typography variant="body2">{t('suSmallRooms')}</Typography>
                    {small.map(p => (
                        <Button
                            key={p.id}
                            size="small"
                            sx={{ minHeight: 44, textTransform: 'none' }}
                            disabled={m.busy}
                            onClick={() =>
                                void m.command('learnRoomSave', { id: p.receiver, name: p.name, planRoom: p.id })
                            }
                        >
                            + {p.name}
                        </Button>
                    ))}
                </Box>
            )}
            {rooms.length < (learn?.needed.rooms ?? 2) && !large.length && (
                <Alert
                    severity="info"
                    sx={{ mt: 1 }}
                >
                    {t('suNeedRooms', { n: learn?.needed.rooms ?? 2 })}
                </Alert>
            )}
            {m.entrances && (
                <NotHome
                    model={m}
                    wanted={props.notHome}
                    onWalk={props.onWalk}
                />
            )}
        </>
    );
}
