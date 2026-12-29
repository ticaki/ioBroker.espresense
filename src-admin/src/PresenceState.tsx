import React from 'react';
import { Alert, Box, Button, IconButton, Paper, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import Close from '@mui/icons-material/Close';
import { isOn } from '../../src/lib/home-presence';
import {
    distanceM,
    homeByDistance,
    positionOf,
    RADIUS_M,
    radiusOf,
    type Coordinates,
    type Gps,
} from '../../src/lib/home-gps';
import { formatNumber } from './learn';
import NumberInput from './NumberInput';
import { LookIcon } from './parts';
import type { HomeStateDraft } from './presence-state';
import type { PresenceModel, StateKind } from './PresenceModel';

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
    /** offer only those */
    only?: StateKind;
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
            {open && props.model.renderPicker(props.label, props.onPick, () => setOpen(false), props.only)}
        </>
    );
}

/** A chosen position: how far from home it is right now, and which distance still counts as at home */
function GpsRow(props: {
    model: PresenceModel;
    state: string;
    gps: Gps;
    onRadius: (radius: number) => void;
    onRemove: () => void;
}): React.JSX.Element {
    const { model: m, state, gps } = props;
    const { t } = m;
    const [values, setValues] = React.useState<Record<string, unknown>>({});
    /** null: ioBroker does not know it */
    const [home, setHome] = React.useState<Coordinates | null | undefined>();
    React.useEffect(() => {
        let there = true;
        const ids = [state, gps.longitude, gps.accuracy].filter(id => id !== undefined);
        const ends = ids.map(id => m.watch(id, v => there && setValues(old => ({ ...old, [id]: v ?? null }))));
        m.homePosition().then(
            p => there && setHome(p ?? null),
            () => there && setHome(null),
        );
        return () => {
            there = false;
            ends.forEach(end => end());
        };
    }, [state, gps.longitude, gps.accuracy]);
    const parts = [state, gps.longitude].filter(id => id !== undefined);
    const loaded = parts.every(id => id in values);
    const here = positionOf(gps, values[state], values[gps.longitude ?? '']);
    const distance = home && here && distanceM(home, here);
    const isHome =
        distance === undefined || distance === null
            ? undefined
            : homeByDistance(distance, gps.radius, values[gps.accuracy ?? '']);
    const far =
        typeof distance === 'number'
            ? distance < 1000
                ? `${Math.round(distance)} m`
                : `${formatNumber(Math.round(distance / 100) / 10, m.lang)} km`
            : '';
    return (
        <Box data-testid={`gps-${state}`}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.5 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    {parts.map(id => (
                        <Typography
                            key={id}
                            variant="body2"
                            color="text.secondary"
                            sx={{ overflowWrap: 'anywhere' }}
                        >
                            {id}
                        </Typography>
                    ))}
                    {loaded && home !== undefined && home !== null && (
                        <Typography
                            variant="body2"
                            color={here ? 'text.primary' : 'warning.main'}
                            data-testid={`gps-value-${state}`}
                        >
                            {!here
                                ? t('prNoValue')
                                : `${t('prGpsDistance', { distance: far })}${
                                      isHome === undefined ? '' : `: ${t(isHome ? 'prHome' : 'prAway')}`
                                  }`}
                        </Typography>
                    )}
                </Box>
                <IconButton
                    aria-label={t('fpRemove')}
                    title={t('fpRemove')}
                    sx={{ width: 44, height: 44 }}
                    onClick={props.onRemove}
                    data-testid={`gps-remove-${state}`}
                >
                    <Close />
                </IconButton>
            </Box>
            {home === null && (
                <Alert
                    severity="warning"
                    data-testid="gps-no-home"
                >
                    {t('prGpsNoHome')}
                </Alert>
            )}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
                <Typography>{t('prGpsRadius')}</Typography>
                <NumberInput
                    value={gps.radius}
                    lang={m.lang}
                    onCommit={v => props.onRadius(Math.round(radiusOf(v)))}
                    testId={`gps-radius-${state}`}
                />
                <Typography>m</Typography>
            </Box>
            <Typography
                variant="body2"
                color="text.secondary"
            >
                {t('prGpsRadiusText')}
            </Typography>
        </Box>
    );
}

/** Which kind of state tells it, and the choice of one */
function ChooseState(props: {
    model: PresenceModel;
    deviceKey: string;
    onPick: (state: string, gps?: Gps) => void;
}): React.JSX.Element {
    const { model: m, deviceKey } = props;
    const { t } = m;
    // chosen first: the dialog only offers states of this kind
    const [kind, setKind] = React.useState<StateKind | null>(null);
    const [incomplete, setIncomplete] = React.useState(false);
    const pick = async (id: string): Promise<void> => {
        if (kind !== 'gps') {
            props.onPick(id);
            return;
        }
        const found = await m.gpsStates(id).catch(() => undefined);
        setIncomplete(!found);
        if (found) {
            const { state, ...gps } = found;
            props.onPick(state, { ...gps, radius: RADIUS_M });
        }
    };
    return (
        <Box sx={{ mt: 1 }}>
            <ToggleButtonGroup
                exclusive
                value={kind}
                onChange={(_e, v: StateKind | null) => {
                    if (v) {
                        setKind(v);
                        setIncomplete(false);
                    }
                }}
            >
                {(['boolean', 'gps'] as const).map(k => (
                    <ToggleButton
                        key={k}
                        value={k}
                        color="primary"
                        sx={{ minHeight: 44, textTransform: 'none', px: 1.5 }}
                        data-testid={`home-state-kind-${k}-${deviceKey}`}
                    >
                        {k === 'gps' ? t('prKindGps') : 'true / false'}
                    </ToggleButton>
                ))}
            </ToggleButtonGroup>
            {kind && (
                <>
                    <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ mt: 0.5 }}
                    >
                        {t(kind === 'gps' ? 'prKindGpsText' : 'prKindBooleanText')}
                    </Typography>
                    <StateButton
                        key={kind}
                        model={m}
                        label={t('prChooseState')}
                        only={kind}
                        onPick={id => void pick(id)}
                        testId={`home-state-pick-${deviceKey}`}
                    />
                </>
            )}
            {incomplete && (
                <Alert
                    severity="warning"
                    sx={{ mt: 1 }}
                    data-testid={`gps-incomplete-${deviceKey}`}
                >
                    {t('prGpsIncomplete')}
                </Alert>
            )}
        </Box>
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
                    {value.gps ? (
                        <GpsRow
                            model={m}
                            state={value.state}
                            gps={value.gps}
                            onRadius={radius =>
                                value.gps && props.onChange({ ...value, gps: { ...value.gps, radius } })
                            }
                            onRemove={() => props.onChange(undefined)}
                        />
                    ) : (
                        <StateRow
                            model={m}
                            id={value.state}
                            say={on => t(on ? 'prHome' : 'prAway')}
                            onRemove={() => props.onChange(undefined)}
                        />
                    )}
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
                <ChooseState
                    model={m}
                    deviceKey={device.key}
                    onPick={(state, gps) =>
                        props.onChange({
                            device: device.id,
                            state,
                            away: 'take',
                            present: 'off',
                            ...(gps ? { gps } : {}),
                        })
                    }
                />
            )}
        </Paper>
    );
}
