import type React from 'react';
import { FormHelperText, FormControl, InputLabel, MenuItem, Select, Typography } from '@mui/material';
import type { EnumInfo, Translate } from './learn';

/** Choice of the ioBroker room of a receiver or learned room. Writes the state rooms.<id>.roomEnum, nothing else. */
export default function RoomSelect(props: {
    /** receiver or learned room */
    id: string;
    enums?: EnumInfo;
    disabled?: boolean;
    /** say what is chosen here and what to do without rooms; in a table the head of the column does that */
    labelled?: boolean;
    onChoose: (id: string, value: string) => void;
    t: Translate;
}): React.JSX.Element | null {
    const { id, enums, t } = props;
    if (!enums) {
        return null;
    }
    if (props.labelled && !enums.rooms.length) {
        return (
            <Typography
                variant="body2"
                color="text.secondary"
                data-testid={`room-enum-none-${id}`}
            >
                {t('frNoRooms')}
            </Typography>
        );
    }
    const assignment = enums.receivers[id];
    const value = assignment?.value ?? '';
    const invalid = !!assignment && !assignment.valid;
    return (
        <FormControl
            variant="standard"
            error={invalid}
            sx={{ minWidth: 150, maxWidth: 260 }}
            onClick={e => e.stopPropagation()}
        >
            {props.labelled && <InputLabel shrink>{t('frRoom')}</InputLabel>}
            <Select
                displayEmpty
                value={value}
                disabled={props.disabled}
                renderValue={v => enums.rooms.find(r => r.id === v)?.label ?? (v ? `? ${v}` : t('frNone'))}
                onChange={e => props.onChoose(id, e.target.value)}
                SelectDisplayProps={{ 'data-testid': `room-enum-${id}` } as React.HTMLAttributes<HTMLDivElement>}
            >
                <MenuItem value="">{t('frNone')}</MenuItem>
                {invalid && (
                    <MenuItem
                        value={value}
                        disabled
                    >
                        ? {value}
                    </MenuItem>
                )}
                {enums.rooms.map(r => (
                    <MenuItem
                        key={r.id}
                        value={r.id}
                    >
                        {r.label}
                    </MenuItem>
                ))}
            </Select>
            {(invalid || (value && !assignment?.chosen)) && (
                <FormHelperText>{t(invalid ? 'frInvalid' : 'frAuto')}</FormHelperText>
            )}
        </FormControl>
    );
}
