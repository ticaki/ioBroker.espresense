import React from 'react';
import { TextField } from '@mui/material';
import { formatNumber } from './learn';

/** Number input that only commits on blur/Enter, so typing is not disturbed by live updates. */
export default function NumberInput(props: {
    value: number | undefined;
    onCommit: (v: number) => void;
    width?: number;
    step?: number;
    testId?: string;
    /** language of the page, decides between comma and point */
    lang?: string;
}): React.JSX.Element {
    const [draft, setDraft] = React.useState<string | null>(null);
    const shown = draft ?? (props.value === undefined ? '' : formatNumber(props.value, props.lang ?? 'en'));
    const commit = (): void => {
        if (draft === null) {
            return;
        }
        const n = Number(draft.replace(',', '.'));
        if (draft.trim() !== '' && Number.isFinite(n) && n !== props.value) {
            props.onCommit(n);
        }
        setDraft(null);
    };
    return (
        <TextField
            variant="standard"
            size="small"
            value={shown}
            onChange={e => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={e => {
                if (e.key === 'Enter') {
                    commit();
                } else if (e.key === 'Escape') {
                    setDraft(null);
                }
            }}
            slotProps={{
                htmlInput: { inputMode: 'decimal', 'data-testid': props.testId, style: { width: props.width ?? 56 } },
            }}
        />
    );
}
