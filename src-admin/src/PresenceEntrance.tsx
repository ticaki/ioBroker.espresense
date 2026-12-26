import type React from 'react';
import { Alert, Box, Button, Chip, FormControlLabel, Paper, Switch, TextField, Typography } from '@mui/material';
import { ConfirmButton } from './parts';
import { findRoom, type EntranceDraft, type ExitRoom } from './presence-state';
import type { PresenceModel } from './PresenceModel';
import { StateButton, StateRow } from './PresenceState';

/** One way out of the flat: its rooms and the sensors of its door */
export default function PresenceEntrance(props: {
    model: PresenceModel;
    entrance: EntranceDraft;
    index: number;
    onChange: (entrance: EntranceDraft) => void;
    onDelete: () => void;
}): React.JSX.Element {
    const { model: m, entrance: e, index, onChange } = props;
    const { t } = m;
    const rooms = m.rooms ?? [];
    const chosen = e.rooms.map(entry => ({ entry, room: findRoom(entry, rooms) }));
    const has = (room: ExitRoom): boolean => chosen.some(c => c.room?.id === room.id);
    const toggle = (room: ExitRoom): void =>
        onChange({
            ...e,
            rooms: has(room) ? chosen.filter(c => c.room?.id !== room.id).map(c => c.entry) : [...e.rooms, room.id],
        });
    const known = chosen.flatMap(c => (c.room ? [c.room] : []));
    const never = known.filter(r => r.known === 'never');
    // one room that is recognised is enough
    const nearest = known.some(r => r.known === 'yes') ? [] : known.filter(r => r.known === 'nearest');
    const names = (list: ExitRoom[]): string => list.map(r => r.name).join(', ');
    const recordHint = (severity: 'warning' | 'info', text: string, testId: string): React.JSX.Element => (
        <Alert
            severity={severity}
            sx={{ mt: 1 }}
            data-testid={testId}
        >
            {text}
            {m.openSetup && (
                <Box>
                    <Button
                        color="inherit"
                        sx={{ minHeight: 44, textTransform: 'none', px: 0, fontWeight: 700 }}
                        onClick={m.openSetup}
                    >
                        {t('prToRooms')}
                    </Button>
                </Box>
            )}
        </Alert>
    );
    return (
        <Paper
            variant="outlined"
            sx={{ p: 1.5, mb: 1 }}
            data-testid={`entrance-${index}`}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <TextField
                    fullWidth
                    size="small"
                    label={t('prEntranceName')}
                    placeholder={known[0]?.name ?? t('prEntranceExample')}
                    value={e.name}
                    onChange={ev => onChange({ ...e, name: ev.target.value })}
                    slotProps={{
                        inputLabel: { shrink: true },
                        htmlInput: { maxLength: 60, 'data-testid': `entrance-name-${index}`, style: { fontSize: 16 } },
                    }}
                />
                <ConfirmButton
                    label={t('flDeleteLast')}
                    confirm={t('flWalkDeleteConfirm')}
                    onConfirm={props.onDelete}
                    testId={`entrance-delete-${index}`}
                />
            </Box>
            <Typography
                variant="subtitle2"
                sx={{ mt: 1.5, mb: 0.5 }}
            >
                {t('prExitRooms')}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {rooms.map(r => (
                    <Chip
                        key={r.id}
                        label={r.name}
                        color={has(r) ? 'primary' : 'default'}
                        variant={has(r) ? 'filled' : 'outlined'}
                        aria-pressed={has(r)}
                        sx={{ height: 44, borderRadius: 22, fontSize: 15, px: 0.5 }}
                        onClick={() => toggle(r)}
                        data-testid={`entrance-${index}-room-${r.id}`}
                    />
                ))}
                {m.rooms &&
                    chosen
                        .filter(c => !c.room)
                        .map(c => (
                            <Chip
                                key={c.entry}
                                color="warning"
                                label={t('prRoomUnknown', { room: c.entry })}
                                sx={{ height: 44, borderRadius: 22, fontSize: 15, px: 0.5 }}
                                onDelete={() => onChange({ ...e, rooms: e.rooms.filter(r => r !== c.entry) })}
                                data-testid={`entrance-${index}-unknown`}
                            />
                        ))}
            </Box>
            {!e.rooms.length && (
                <Alert
                    severity="info"
                    sx={{ mt: 1 }}
                    data-testid={`entrance-${index}-empty`}
                >
                    {t('prNoRoom')}
                </Alert>
            )}
            {never.length > 0 &&
                recordHint('warning', t('prRoomNever', { rooms: names(never) }), `entrance-${index}-never`)}
            {nearest.length > 0 &&
                recordHint('info', t('prRoomNearest', { rooms: names(nearest) }), `entrance-${index}-nearest`)}
            <Typography
                variant="subtitle2"
                sx={{ mt: 2 }}
            >
                {t('prSensors')}
            </Typography>
            {e.sensors.map(id => (
                <StateRow
                    key={id}
                    model={m}
                    id={id}
                    say={on => t(on === !e.invert ? 'prOpen' : 'prClosed')}
                    onRemove={() => onChange({ ...e, sensors: e.sensors.filter(s => s !== id) })}
                />
            ))}
            {!e.sensors.length && (
                <Alert
                    severity="warning"
                    sx={{ mt: 0.5 }}
                    data-testid={`entrance-${index}-no-sensor`}
                >
                    {t('prSensorAdvice')}
                </Alert>
            )}
            <StateButton
                model={m}
                label={t(e.sensors.length ? 'prSensorMore' : 'prSensorAdd')}
                strong={!e.sensors.length && e.rooms.length > 0}
                onPick={id => !e.sensors.includes(id) && onChange({ ...e, sensors: [...e.sensors, id] })}
                testId={`entrance-sensor-${index}`}
            />
            {e.sensors.length > 0 && (
                <Box>
                    <FormControlLabel
                        sx={{ mt: 1 }}
                        control={
                            <Switch
                                checked={!!e.invert}
                                onChange={ev => {
                                    const { invert: _none, ...rest } = e;
                                    onChange(ev.target.checked ? { ...rest, invert: true } : rest);
                                }}
                            />
                        }
                        label={t('prInvert')}
                        data-testid={`entrance-invert-${index}`}
                    />
                    <Typography
                        variant="body2"
                        color="text.secondary"
                    >
                        {t('prInvertHelp')}
                    </Typography>
                </Box>
            )}
        </Paper>
    );
}
