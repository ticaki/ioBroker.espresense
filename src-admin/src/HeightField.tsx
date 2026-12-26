import React from 'react';
import { Box, Button, Chip, TextField } from '@mui/material';
import { formatNumber, type Translate } from './learn';

/** Quick choice of common heights (m) */
const HEIGHTS: [string, number][] = [
    ['flHeightFloor', 0],
    ['flHeightSeat', 0.45],
    ['flHeightTable', 0.75],
];

/**
 * Height typed by the user.
 *
 * @param value content of the field
 * @param max largest height
 * @returns metres, null if nothing is entered, undefined if it is no usable height
 */
export function parseHeight(value: string, max = 3): number | null | undefined {
    if (!value.trim()) {
        return null;
    }
    const height = Number(value.replace(',', '.'));
    return height >= 0 && height <= max ? height : undefined;
}

/** Height of a learned point above the floor of its room. */
export default function HeightField(props: {
    value: string;
    onChange: (value: string) => void;
    helper?: string;
    /** language of the page, for the decimal sign */
    lang: string;
    t: Translate;
}): React.JSX.Element {
    const { value, lang, t } = props;
    return (
        <Box sx={{ my: 1 }}>
            <TextField
                fullWidth
                label={t('flHeight')}
                value={value}
                error={parseHeight(value) === undefined}
                helperText={props.helper}
                onChange={e => props.onChange(e.target.value)}
                slotProps={{
                    htmlInput: { inputMode: 'decimal', 'data-testid': 'learn-height', style: { fontSize: 16 } },
                }}
            />
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                {HEIGHTS.map(([key, height]) => (
                    <Chip
                        key={key}
                        label={`${t(key)} ${formatNumber(height, lang)}`}
                        color={parseHeight(value) === height ? 'primary' : 'default'}
                        sx={{ height: 40, borderRadius: 20 }}
                        onClick={() => props.onChange(formatNumber(height, lang))}
                    />
                ))}
            </Box>
        </Box>
    );
}

/** Height of a stored point: shown and changed where the point is managed. */
export function PointHeight(props: {
    z: number | undefined;
    busy: boolean;
    /** null removes the height */
    onSave: (z: number | null) => void;
    lang: string;
    t: Translate;
}): React.JSX.Element {
    const [draft, setDraft] = React.useState<string | undefined>();
    const value = draft ?? (props.z === undefined ? '' : formatNumber(props.z, props.lang));
    const height = parseHeight(value);
    return (
        <>
            <HeightField
                value={value}
                onChange={setDraft}
                lang={props.lang}
                t={props.t}
            />
            <Button
                variant="outlined"
                disabled={props.busy || height === undefined || height === (props.z ?? null)}
                onClick={() => {
                    if (height !== undefined) {
                        props.onSave(height);
                        setDraft(undefined);
                    }
                }}
                data-testid="learn-height-save"
            >
                {props.t('flHeightSave')}
            </Button>
        </>
    );
}
