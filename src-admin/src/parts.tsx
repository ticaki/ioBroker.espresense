/** Small pieces that the setup and the recording of single points share */
import React from 'react';
import { Box, Button, ButtonBase, Chip, Typography } from '@mui/material';
import { iconUri } from '../../src/lib/device-looks';
import type { LearnStatus, Look, Translate } from './learn';

/** Buttons for fingers: used while standing in a room with a phone in the hand */
export const BIG = { minHeight: 52, fontSize: 16, textTransform: 'none' } as const;

export const minutes = (seconds: number): string =>
    `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Icon of a device in its colour, everywhere the same */
export function LookIcon(props: { look: Look; size?: number }): React.JSX.Element {
    const { look, size = 24 } = props;
    return (
        <img
            alt=""
            src={iconUri(look.icon, look.color)}
            width={size}
            height={size}
            style={{ flexShrink: 0, display: 'block' }}
        />
    );
}

/** Choice of a device as chips with icon, only if there is something to choose. */
export function DeviceChips(props: {
    devices: { id: string; name: string }[];
    value?: string;
    look: (id: string) => Look;
    disabled?: boolean;
    onChange: (id: string) => void;
}): React.JSX.Element {
    return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {props.devices.map(d => (
                <Chip
                    key={d.id}
                    icon={<LookIcon look={props.look(d.id)} />}
                    label={d.name}
                    color={d.id === props.value ? 'primary' : 'default'}
                    variant={d.id === props.value ? 'filled' : 'outlined'}
                    disabled={props.disabled}
                    sx={{ height: 44, borderRadius: 22, fontSize: 15, px: 0.5 }}
                    onClick={props.devices.length > 1 ? () => props.onChange(d.id) : undefined}
                    data-testid={`device-chip-${d.id}`}
                />
            ))}
        </Box>
    );
}

/** Deletes or discards: the first tap only asks. */
export function ConfirmButton(props: {
    label: string;
    confirm: string;
    disabled?: boolean;
    onConfirm: () => void;
    testId?: string;
    big?: boolean;
}): React.JSX.Element {
    const [asked, setAsked] = React.useState(false);
    React.useEffect(() => {
        if (!asked) {
            return undefined;
        }
        const timer = setTimeout(() => setAsked(false), 5000);
        return () => clearTimeout(timer);
    }, [asked]);
    return (
        <Button
            size="small"
            color="error"
            variant={asked ? 'contained' : 'text'}
            disabled={props.disabled}
            sx={props.big ? BIG : { minHeight: 44, flexShrink: 0, textTransform: 'none' }}
            onClick={() => {
                if (asked) {
                    props.onConfirm();
                }
                setAsked(!asked);
            }}
            data-testid={props.testId}
        >
            {asked ? props.confirm : props.label}
        </Button>
    );
}

/** Which receivers hear the device */
export function ReceiverChips(props: {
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

/** One of a few answers, big enough for a finger and with a line that explains it */
export function ChoiceCard(props: {
    title: string;
    text: string;
    selected?: boolean;
    disabled?: boolean;
    onClick: () => void;
    testId?: string;
}): React.JSX.Element {
    return (
        <ButtonBase
            onClick={props.onClick}
            disabled={props.disabled}
            aria-pressed={!!props.selected}
            sx={{
                display: 'block',
                textAlign: 'left',
                p: 1.5,
                minHeight: 64,
                borderRadius: 1,
                border: '2px solid',
                borderColor: props.selected ? 'primary.main' : 'divider',
                bgcolor: props.selected ? 'action.selected' : undefined,
                opacity: props.disabled ? 0.5 : 1,
            }}
            data-testid={props.testId}
        >
            <Typography sx={{ fontWeight: 600 }}>{props.title}</Typography>
            <Typography
                variant="body2"
                color="text.secondary"
            >
                {props.text}
            </Typography>
        </ButtonBase>
    );
}
