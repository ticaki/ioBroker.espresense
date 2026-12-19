import React from 'react';
import {
    Alert,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    LinearProgress,
    Radio,
    RadioGroup,
    Typography,
} from '@mui/material';
import type { CalibrationInfo, Translate } from './learn';

interface CalibrateDialogProps {
    deviceName: string;
    roomName: string;
    /** the receiver is a panel: its offset can be set instead */
    panel: boolean;
    /** running or last calibration of this pair */
    info?: CalibrationInfo;
    error?: string;
    onStart: (target: 'device' | 'offset') => void;
    onClose: () => void;
    t: Translate;
}

/** Calibration in 2 m: explanation, countdown and result. It runs in the adapter, the dialog may be closed meanwhile. */
export default function CalibrateDialog(props: CalibrateDialogProps): React.JSX.Element {
    const { info, t } = props;
    const [target, setTarget] = React.useState<'device' | 'offset'>('device');
    const [starting, setStarting] = React.useState(false);
    const running = info?.status === 'running';
    const names = { device: props.deviceName, room: props.roomName };
    React.useEffect(() => {
        if (running || props.error) {
            setStarting(false);
        }
    }, [running, props.error]);

    return (
        <Dialog
            open
            fullWidth
            maxWidth="sm"
            onClose={props.onClose}
            data-testid="calibrate-dialog"
        >
            <DialogTitle>{t('calTitle', names)}</DialogTitle>
            <DialogContent>
                {running ? (
                    <>
                        <Typography>{t('calRunning', names)}</Typography>
                        <Typography
                            variant="h3"
                            align="center"
                            sx={{ my: 2 }}
                            data-testid="calibrate-countdown"
                        >
                            {info.remaining} s
                        </Typography>
                        <LinearProgress
                            variant="determinate"
                            value={(1 - info.remaining / info.total) * 100}
                            sx={{ height: 8, borderRadius: 4 }}
                        />
                        <Typography sx={{ mt: 1 }}>{t('calReadings', { n: info.readings })}</Typography>
                    </>
                ) : (
                    <>
                        {props.error && <Alert severity="error">{t(props.error)}</Alert>}
                        {info && !props.error && (
                            <Alert
                                severity={info.status === 'done' ? 'success' : 'error'}
                                sx={{ mb: 2 }}
                                data-testid="calibrate-result"
                            >
                                {info.status === 'done'
                                    ? t(info.target === 'offset' ? 'calDoneOffset' : 'calDoneDevice', {
                                          ...names,
                                          before: info.before ?? '–',
                                          after: info.after ?? '–',
                                          n: info.readings,
                                      })
                                    : t(`calError_${info.error ?? 'failed'}`, { n: info.readings })}
                            </Alert>
                        )}
                        <Typography>{t('calHowTo', names)}</Typography>
                        {props.panel ? (
                            <RadioGroup
                                value={target}
                                onChange={e => setTarget(e.target.value as 'device' | 'offset')}
                                sx={{ mt: 1 }}
                            >
                                <FormControlLabel
                                    value="device"
                                    control={<Radio />}
                                    label={t('calTargetDevice')}
                                />
                                <FormControlLabel
                                    value="offset"
                                    control={<Radio />}
                                    label={t('calTargetOffset')}
                                    data-testid="calibrate-offset"
                                />
                            </RadioGroup>
                        ) : null}
                        <Typography
                            variant="body2"
                            color="text.secondary"
                            sx={{ mt: 1 }}
                        >
                            {t(target === 'offset' ? 'calExplainOffset' : 'calExplainDevice', names)}
                        </Typography>
                    </>
                )}
            </DialogContent>
            <DialogActions>
                <Button
                    size="large"
                    onClick={props.onClose}
                >
                    {t('fpClose')}
                </Button>
                <Button
                    size="large"
                    variant="contained"
                    disabled={running || starting}
                    data-testid="calibrate-start"
                    onClick={() => {
                        setStarting(true);
                        props.onStart(target);
                    }}
                >
                    {t(info && !running ? 'calRepeat' : 'calStart')}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
