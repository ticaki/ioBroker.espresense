import React from 'react';
import { Box, Button, IconButton, Paper, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import Close from '@mui/icons-material/Close';
import { isOn } from '../../src/lib/home-presence';
import { LookIcon } from './parts';
import type { HomeStateDraft } from './presence-state';
import type { PresenceModel } from './PresenceModel';

/** A chosen state: its name and what it says right now, also before the choice is saved */
export function StateRow(props: {
    model: PresenceModel;
    id: string;
    /** its value in words */
    say: (on: boolean) => string;
    onRemove: () => void;
}): React.JSX.Element {
    const { model: m, id } = props;
    /** null: it does not exist or says nothing */
    const [value, setValue] = React.useState<ioBroker.StateValue | undefined>();
    const [name, setName] = React.useState('');
    React.useEffect(() => {
        let there = true;
        void m.stateName(id).then(n => there && setName(n));
        const end = m.watch(id, v => there && setValue(v ?? null));
        return () => {
            there = false;
            end();
        };
    }, [id]);
    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                py: 0.5,
                borderBottom: '1px solid',
                borderColor: 'divider',
            }}
            data-testid={`state-${id}`}
        >
            <Box sx={{ flex: 1, minWidth: 0 }}>
                {name && name !== id && <Typography sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>}
                <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ overflowWrap: 'anywhere' }}
                >
                    {id}
                </Typography>
                {value !== undefined && (
                    <Typography
                        variant="body2"
                        color={value === null ? 'warning.main' : 'text.primary'}
                        data-testid={`state-value-${id}`}
                    >
                        {value === null ? m.t('prNoValue') : m.t('prSaysNow', { state: props.say(isOn(value)) })}
                    </Typography>
                )}
            </Box>
            <IconButton
                aria-label={m.t('fpRemove')}
                title={m.t('fpRemove')}
                sx={{ width: 44, height: 44 }}
                onClick={props.onRemove}
                data-testid={`state-remove-${id}`}
            >
                <Close />
            </IconButton>
        </Box>
    );
}

/** Button that opens the choice of a state */
export function StateButton(props: {
    model: PresenceModel;
    label: string;
    strong?: boolean;
    onPick: (id: string) => void;
    testId: string;
}): React.JSX.Element {
    const [open, setOpen] = React.useState(false);
    return (
        <>
            <Button
                variant={props.strong ? 'contained' : 'outlined'}
                sx={{ minHeight: 44, textTransform: 'none', mt: 1 }}
                onClick={() => setOpen(true)}
                data-testid={props.testId}
            >
                {props.label}
            </Button>
            {open && props.model.renderPicker(props.label, props.onPick, () => setOpen(false))}
        </>
    );
}

const WEIGHTS = ['take', 'require', 'off'] as const;

/** What a state counts when it says "away" or "at home" */
function WeightChoice(props: {
    model: PresenceModel;
    kind: 'away' | 'present';
    value: HomeStateDraft['away'];
    onChange: (value: HomeStateDraft['away']) => void;
}): React.JSX.Element {
    const { t } = props.model;
    const { kind, value } = props;
    return (
        <Box sx={{ mt: 1.5 }}>
            <Typography
                variant="subtitle2"
                sx={{ mb: 0.5 }}
            >
                {t(kind === 'away' ? 'prSaysAway' : 'prSaysPresent')}
            </Typography>
            <ToggleButtonGroup
                exclusive
                value={value}
                onChange={(_e, v: HomeStateDraft['away'] | null) => v && props.onChange(v)}
            >
                {WEIGHTS.map(w => (
                    <ToggleButton
                        key={w}
                        value={w}
                        color="primary"
                        sx={{ minHeight: 44, textTransform: 'none', px: 1.5 }}
                        data-testid={`weight-${kind}-${w}`}
                    >
                        {t(`prWeight_${w}`)}
                    </ToggleButton>
                ))}
            </ToggleButtonGroup>
            <Typography
                variant="body2"
                color="text.secondary"
                sx={{ mt: 0.5 }}
                data-testid={`weight-text-${kind}`}
            >
                {t(kind === 'away' ? `prAway_${value}` : `prPresent_${value}`)}
            </Typography>
        </Box>
    );
}

/** The state "I am at home" of one device and what it counts */
export default function PresenceState(props: {
    model: PresenceModel;
    device: { id: string; key: string; name: string };
    value?: HomeStateDraft;
    onChange: (value: HomeStateDraft | undefined) => void;
}): React.JSX.Element {
    const { model: m, device, value } = props;
    const { t } = m;
    return (
        <Paper
            variant="outlined"
            sx={{ p: 1.5, mb: 1 }}
            data-testid={`home-state-${device.key}`}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <LookIcon
                    look={m.look(device.key)}
                    size={28}
                />
                <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{device.name}</Typography>
            </Box>
            {value ? (
                <>
                    <StateRow
                        model={m}
                        id={value.state}
                        say={on => t(on ? 'prHome' : 'prAway')}
                        onRemove={() => props.onChange(undefined)}
                    />
                    <WeightChoice
                        model={m}
                        kind="away"
                        value={value.away}
                        onChange={away => props.onChange({ ...value, away })}
                    />
                    <WeightChoice
                        model={m}
                        kind="present"
                        value={value.present}
                        onChange={present => props.onChange({ ...value, present })}
                    />
                </>
            ) : (
                <StateButton
                    model={m}
                    label={t('prChooseState')}
                    onPick={state => props.onChange({ device: device.id, state, away: 'take', present: 'off' })}
                    testId={`home-state-pick-${device.key}`}
                />
            )}
        </Paper>
    );
}
