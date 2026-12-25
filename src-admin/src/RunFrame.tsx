import React from 'react';
import { Box, IconButton, LinearProgress, Typography } from '@mui/material';
import Close from '@mui/icons-material/Close';
import { LookIcon } from './parts';
import type { SetupModel } from './SetupModel';

/** Window of a recording or test: head with time and state, content that scrolls, buttons that never move. */
export default function RunFrame(props: {
    model: SetupModel;
    title: string;
    device?: string;
    /** big: the time that is left */
    time?: string;
    /** what happens right now */
    state?: string;
    /** 0..100 */
    progress?: number;
    /** the content begins at its top again when this changes, as with another title */
    section?: number;
    /** missing while something runs */
    onClose?: () => void;
    children: React.ReactNode;
    footer: React.ReactNode;
}): React.JSX.Element {
    const { model: m } = props;
    const body = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        void body.current?.scrollTo({ top: 0 });
    }, [props.title, props.section]);
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 }}>
            <Box sx={{ p: { xs: 1.5, sm: 2 }, pb: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    {props.device && (
                        <LookIcon
                            look={m.look(props.device)}
                            size={32}
                        />
                    )}
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography
                            sx={{ fontWeight: 700, fontSize: 18, lineHeight: 1.2 }}
                            data-testid="run-title"
                        >
                            {props.title}
                        </Typography>
                        {props.device && (
                            <Typography
                                variant="body2"
                                color="text.secondary"
                                noWrap
                            >
                                {m.deviceName(props.device)}
                            </Typography>
                        )}
                    </Box>
                    {props.onClose && (
                        <IconButton
                            aria-label={m.t('fpClose')}
                            onClick={props.onClose}
                            data-testid="run-close"
                        >
                            <Close />
                        </IconButton>
                    )}
                </Box>
                {props.time && (
                    <Typography
                        sx={{
                            fontSize: 40,
                            fontWeight: 700,
                            lineHeight: 1.1,
                            mt: 0.5,
                            fontVariantNumeric: 'tabular-nums',
                        }}
                        data-testid="run-time"
                    >
                        {props.time}
                    </Typography>
                )}
                {props.state && (
                    <Typography
                        sx={{ fontWeight: 600 }}
                        data-testid="run-state"
                    >
                        {props.state}
                    </Typography>
                )}
                {props.progress !== undefined && (
                    <LinearProgress
                        variant="determinate"
                        value={Math.min(Math.max(props.progress, 0), 100)}
                        sx={{ mt: 1, height: 8, borderRadius: 4 }}
                    />
                )}
            </Box>
            <Box
                ref={body}
                sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', p: { xs: 1.5, sm: 2 } }}
            >
                {props.children}
            </Box>
            <Box
                sx={{
                    p: { xs: 1.5, sm: 2 },
                    pt: 1,
                    borderTop: '1px solid',
                    borderColor: 'divider',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 1,
                }}
                data-testid="run-footer"
            >
                {props.footer}
            </Box>
        </Box>
    );
}
