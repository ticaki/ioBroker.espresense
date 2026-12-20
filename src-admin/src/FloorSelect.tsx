import type React from 'react';
import { Box, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import type { HouseFloor } from '../../src/lib/house-plan';
import type { Translate } from './learn';

/** Which floor the plan shows. Nothing to choose if there is only one. */
export default function FloorSelect(props: {
    floors: HouseFloor[];
    value?: string;
    /** devices per floor: those on a floor that is not shown must not simply disappear */
    devices?: Record<string, number>;
    disabled?: boolean;
    onChange: (floor: string) => void;
    t: Translate;
}): React.JSX.Element | null {
    if (props.floors.length < 2) {
        return null;
    }
    return (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', my: 1 }}>
            <Typography variant="body2">{props.t('fhFloor')}</Typography>
            <ToggleButtonGroup
                exclusive
                disabled={props.disabled}
                value={props.value}
                onChange={(_e, floor: string | null) => floor && props.onChange(floor)}
            >
                {props.floors.map(f => (
                    <ToggleButton
                        key={f.id}
                        value={f.id}
                        sx={{ minHeight: 44, textTransform: 'none' }}
                        data-testid={`floor-${f.id}`}
                    >
                        {f.name}
                        {!!props.devices?.[f.id] && ` (${props.devices[f.id]})`}
                    </ToggleButton>
                ))}
            </ToggleButtonGroup>
        </Box>
    );
}
