import React from 'react';
import {
    Alert,
    Box,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogContentText,
    FormControlLabel,
    Slider,
    Switch,
    Typography,
} from '@mui/material';
import NumberInput from './NumberInput';
import { SKETCH_ACCEPT, type Sketch, type SketchPlacement } from './sketch';

interface SketchBarProps {
    /** stored sketch */
    sketch?: Sketch;
    /** sketch being edited */
    draft?: Sketch;
    visible: boolean;
    busy: boolean;
    onVisible: (visible: boolean) => void;
    onFile: (file: File) => void;
    onEdit: () => void;
    onChange: (change: Partial<SketchPlacement>) => void;
    onFix: () => void;
    onCancel: () => void;
    onRemove: () => void;
    t: (key: string) => string;
}

/** Controls for the background sketch. A fixed sketch can only be changed after a confirmation. */
export default function SketchBar(props: SketchBarProps): React.JSX.Element {
    const { sketch, draft, busy, t } = props;
    const input = React.useRef<HTMLInputElement>(null);
    const [confirm, setConfirm] = React.useState<'edit' | 'remove' | undefined>();

    const picker = (
        <input
            ref={input}
            type="file"
            accept={SKETCH_ACCEPT}
            style={{ display: 'none' }}
            data-testid="sketch-file"
            onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = ''; // so that the same file can be chosen again
                if (file) {
                    props.onFile(file);
                }
            }}
        />
    );
    const field = (label: string, key: 'x' | 'y' | 'width' | 'rotation'): React.JSX.Element => (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="body2">{label}</Typography>
            <NumberInput
                value={draft?.[key]}
                onCommit={v => props.onChange({ [key]: v })}
                testId={`sketch-${key}`}
            />
        </Box>
    );

    return (
        <Box sx={{ mb: 1 }}>
            {picker}
            {draft ? (
                <Alert
                    severity="info"
                    icon={false}
                    data-testid="sketch-editor"
                >
                    <Typography variant="body2">{t('fpSketchHint')}</Typography>
                    <Box
                        sx={{ display: 'flex', alignItems: 'center', columnGap: 3, rowGap: 1, flexWrap: 'wrap', mt: 1 }}
                    >
                        {field(t('fpSketchWidth'), 'width')}
                        {field(t('fpSketchRotation'), 'rotation')}
                        {field(`${t('fpSketchCenter')} x (m)`, 'x')}
                        {field('y (m)', 'y')}
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                            <Typography variant="body2">{t('fpSketchTransparency')}</Typography>
                            <Slider
                                size="small"
                                sx={{ width: 140 }}
                                min={0}
                                max={95}
                                value={Math.round((1 - draft.opacity) * 100)}
                                valueLabelDisplay="auto"
                                valueLabelFormat={v => `${v}%`}
                                aria-label={t('fpSketchTransparency')}
                                onChange={(_e, v) => props.onChange({ opacity: 1 - v / 100 })}
                            />
                        </Box>
                    </Box>
                    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 1 }}>
                        <Button
                            size="small"
                            variant="contained"
                            disabled={busy}
                            onClick={props.onFix}
                        >
                            {t('fpSketchFix')}
                        </Button>
                        <Button
                            size="small"
                            disabled={busy}
                            onClick={props.onCancel}
                        >
                            {t('fpSketchCancel')}
                        </Button>
                        <Button
                            size="small"
                            disabled={busy}
                            onClick={() => input.current?.click()}
                        >
                            {t('fpSketchReplace')}
                        </Button>
                        {sketch && (
                            <Button
                                size="small"
                                color="error"
                                disabled={busy}
                                onClick={() => setConfirm('remove')}
                            >
                                {t('fpSketchRemove')}
                            </Button>
                        )}
                    </Box>
                </Alert>
            ) : sketch ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <FormControlLabel
                        control={
                            <Switch
                                size="small"
                                checked={props.visible}
                                onChange={e => props.onVisible(e.target.checked)}
                            />
                        }
                        label={t('fpSketchShow')}
                    />
                    <Button
                        size="small"
                        onClick={() => setConfirm('edit')}
                    >
                        {t('fpSketchEdit')}
                    </Button>
                </Box>
            ) : (
                <Button
                    size="small"
                    variant="outlined"
                    disabled={busy}
                    onClick={() => input.current?.click()}
                >
                    {t('fpSketchUpload')}
                </Button>
            )}
            <Dialog
                open={!!confirm}
                onClose={() => setConfirm(undefined)}
            >
                <DialogContent>
                    <DialogContentText>
                        {t(confirm === 'remove' ? 'fpSketchRemoveConfirm' : 'fpSketchEditConfirm')}
                    </DialogContentText>
                </DialogContent>
                <DialogActions>
                    <Button
                        autoFocus
                        onClick={() => setConfirm(undefined)}
                    >
                        {t('fpSketchCancel')}
                    </Button>
                    <Button
                        color={confirm === 'remove' ? 'error' : 'primary'}
                        onClick={() => {
                            setConfirm(undefined);
                            (confirm === 'remove' ? props.onRemove : props.onEdit)();
                        }}
                    >
                        {t(confirm === 'remove' ? 'fpSketchRemove' : 'fpSketchEdit')}
                    </Button>
                </DialogActions>
            </Dialog>
        </Box>
    );
}
