import React from 'react';
import { Alert, Box, Button, Checkbox, Link, Popover, TextField, Typography } from '@mui/material';
import type { DeviceIcon } from '../../src/lib/device-looks';
import { cleanId } from './geometry';
import { BIG, LookIcon } from './parts';
import type { KnownDevice, SelectedDevice } from './PlanBase';
import type { SetupModel } from './SetupModel';

/** Devices of strangers are only listed when asked for */
const OTHERS_SHOWN = 3;

/** Choice of icon and colour, both at once visible */
function LookChoice(props: {
    model: SetupModel;
    device: string;
    anchor: HTMLElement;
    onClose: () => void;
}): React.JSX.Element {
    const { model: m, device } = props;
    const look = m.look(cleanId(device));
    const others = m.selected.filter(d => d.id !== device).map(d => m.look(cleanId(d.id)).color);
    return (
        <Popover
            open
            anchorEl={props.anchor}
            onClose={props.onClose}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        >
            <Box
                sx={{ p: 2, maxWidth: 300 }}
                data-testid="setup-look"
            >
                <Typography variant="subtitle2">{m.t('suIcon')}</Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 1.5 }}>
                    {(m.looks?.icons ?? []).map((icon: DeviceIcon) => (
                        <Button
                            key={icon}
                            aria-label={m.t(`suIcon_${icon}`)}
                            title={m.t(`suIcon_${icon}`)}
                            variant={icon === look.icon ? 'outlined' : 'text'}
                            sx={{ minWidth: 48, width: 48, height: 48, p: 0 }}
                            onClick={() => void m.saveLook(device, { icon })}
                            data-testid={`setup-icon-${icon}`}
                        >
                            <LookIcon
                                look={{ icon, color: look.color }}
                                size={34}
                            />
                        </Button>
                    ))}
                </Box>
                <Typography variant="subtitle2">{m.t('suColor')}</Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                    {(m.looks?.colors ?? []).map(color => (
                        <Button
                            key={color}
                            aria-label={color}
                            variant={color === look.color ? 'outlined' : 'text'}
                            sx={{
                                minWidth: 48,
                                width: 48,
                                height: 48,
                                p: 0,
                                opacity: others.includes(color) ? 0.35 : 1,
                            }}
                            onClick={() => void m.saveLook(device, { color })}
                            data-testid={`setup-color-${color.slice(1)}`}
                        >
                            <Box sx={{ width: 30, height: 30, borderRadius: '50%', bgcolor: color }} />
                        </Button>
                    ))}
                </Box>
                <Button
                    sx={{ mt: 1 }}
                    onClick={props.onClose}
                >
                    {m.t('fpClose')}
                </Button>
            </Box>
        </Popover>
    );
}

/** Step 2: which devices, their names, icons and colours. The choice itself is a setting and has to be saved. */
export default function SetupDevices(props: { model: SetupModel }): React.JSX.Element {
    const { model: m } = props;
    const { t } = m;
    const [all, setAll] = React.useState(false);
    const [editing, setEditing] = React.useState<{ device: string; anchor: HTMLElement } | undefined>();
    // an empty list means all devices: own ones are proposed, nothing is written before the user agrees
    const [touched, setTouched] = React.useState(false);
    const proposal = !m.selected.length && !touched;
    const own = m.known.filter(d => m.looks?.looks.some(l => l.device === cleanId(d.id)));
    const chosen: SelectedDevice[] = proposal ? own.map(d => ({ id: d.id, name: d.name })) : m.selected;
    const others = m.known.filter(d => !chosen.some(c => c.id === d.id));
    /** unticked on this page: it stays in sight */
    const [unticked, setUnticked] = React.useState<string[]>([]);
    const shown =
        all || others.length <= OTHERS_SHOWN
            ? others
            : !chosen.length
              ? others.slice(0, 8)
              : others.filter(d => unticked.includes(d.id));
    const toggle = (device: KnownDevice): void => {
        const rest = chosen.filter(d => d.id !== device.id);
        setTouched(true);
        setUnticked([...unticked, device.id]);
        void m.select(rest.length < chosen.length ? rest : [...chosen, { id: device.id, name: device.name }]);
    };
    const save = async (): Promise<void> => {
        if (proposal) {
            await m.select(chosen);
        }
        for (const d of chosen) {
            if (!m.looks?.looks.some(l => l.device === cleanId(d.id))) {
                // the proposed icon and colour stay
                const { icon, color } = m.look(cleanId(d.id));
                await m.saveLook(d.id, { icon, color });
            }
        }
        m.save();
    };
    const row = (device: KnownDevice, checked: boolean): React.JSX.Element => {
        const id = cleanId(device.id);
        const place = m.whereIs(id);
        const received = m.known.find(d => d.id === device.id)?.received;
        return (
            <Box
                key={device.id}
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.5,
                    borderBottom: '1px solid',
                    borderColor: 'divider',
                    py: 0.5,
                }}
                data-testid={`setup-device-${id}`}
            >
                <Checkbox
                    checked={checked}
                    onChange={() => toggle(device)}
                    slotProps={{ input: { 'aria-label': device.name } }}
                />
                <Button
                    sx={{ minWidth: 44, width: 44, height: 44, p: 0, display: checked ? undefined : 'none' }}
                    title={t('suLook')}
                    aria-label={t('suLook')}
                    onClick={e => setEditing({ device: device.id, anchor: e.currentTarget })}
                    data-testid={`setup-look-${id}`}
                >
                    <LookIcon
                        look={m.look(id)}
                        size={34}
                    />
                </Button>
                <Box
                    sx={{ flex: 1, minWidth: 0, ml: 0.5, ...(!checked && { cursor: 'pointer', py: 0.5 }) }}
                    // the name is a bigger target than the box; for the keyboard the box is enough
                    onClick={checked ? undefined : () => toggle(device)}
                >
                    {checked ? (
                        <TextField
                            fullWidth
                            variant="standard"
                            value={device.name}
                            placeholder={t('suDeviceName')}
                            onChange={e =>
                                void m.select(
                                    chosen.map(d => (d.id === device.id ? { ...d, name: e.target.value } : d)),
                                )
                            }
                            slotProps={{
                                htmlInput: {
                                    maxLength: 60,
                                    'aria-label': t('suDeviceName'),
                                    'data-testid': `setup-name-${id}`,
                                    style: { fontSize: 16, fontWeight: 600 },
                                },
                            }}
                        />
                    ) : (
                        <Typography sx={{ overflowWrap: 'anywhere' }}>{device.name}</Typography>
                    )}
                    <Typography
                        variant="body2"
                        color="text.secondary"
                        data-testid={`setup-place-${id}`}
                    >
                        {place
                            ? t('suNowAt', { room: place })
                            : received
                              ? t('suReceived')
                              : (checked || received === false) && t('suNowhere')}
                    </Typography>
                </Box>
            </Box>
        );
    };
    return (
        <>
            <Typography sx={{ mb: 1 }}>{t('suDeviceQuestion')}</Typography>
            {!m.known.length && !chosen.length && (
                <Alert
                    severity="info"
                    data-testid="setup-no-devices"
                >
                    {t('suNoDevices')}
                </Alert>
            )}
            {chosen.map(d => row(d, true))}
            {others.length > 0 && (
                <Typography
                    variant="subtitle2"
                    sx={{ mt: 2 }}
                >
                    {t('suOtherDevices', { n: others.length })}
                </Typography>
            )}
            {shown.map(d => row(d, false))}
            {shown.length < others.length && (
                <Box>
                    <Link
                        component="button"
                        sx={{ py: 1.5 }}
                        onClick={() => setAll(true)}
                        data-testid="setup-all-devices"
                    >
                        {t('suShowAll')}
                    </Link>
                </Box>
            )}
            {(m.unsaved('selectedDevices') || (proposal && chosen.length > 0)) && (
                <Alert
                    severity="info"
                    sx={{ mt: 2 }}
                    data-testid="setup-unsaved-devices"
                >
                    {chosen.length ? t('suDevicesUnsaved') : t('suDevicesNone')}
                    <Box sx={{ mt: 1 }}>
                        <Button
                            variant="contained"
                            sx={BIG}
                            disabled={!chosen.length || !chosen.every(d => d.name.trim())}
                            onClick={() => void save()}
                            data-testid="setup-save-devices"
                        >
                            {t('suSave')}
                        </Button>
                    </Box>
                </Alert>
            )}
            {editing && (
                <LookChoice
                    model={m}
                    device={editing.device}
                    anchor={editing.anchor}
                    onClose={() => setEditing(undefined)}
                />
            )}
        </>
    );
}
