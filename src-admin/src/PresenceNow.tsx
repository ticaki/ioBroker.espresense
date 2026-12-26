import React from 'react';
import { Box, Button, Chip, Paper, Typography } from '@mui/material';
import { LookIcon } from './parts';
import { ago, clock, type HomeInfo } from './presence-state';
import type { PresenceModel } from './PresenceModel';

/** Received within so many seconds: it is there right now */
const NOW_S = 20;
/** Seen outside so long ago it still is (ms) */
const OUTSIDE_MS = 20_000;

type Status = HomeInfo['devices'][number];

/**
 * When and where the device was received last.
 *
 * @param m the page
 * @param d the device
 * @param outside it was just seen outside
 */
function heardText(m: PresenceModel, d: Status, outside: boolean): string {
    const { t, lang } = m;
    if (d.heard === undefined) {
        return t('prNever');
    }
    // away the recognised room is empty: then the last measurement counts
    const room = (d.home ? outside && d.marker === 'running' : d.place === 'outside')
        ? t('prOutside')
        : d.home
          ? m.whereIs(d.device)
          : d.roomName;
    const now = d.heard < NOW_S;
    return [now ? t('prHeardNow') : t('prHeardAgo', { ago: ago(d.heard, lang) }), room].filter(Boolean).join(': ');
}

/**
 * Why it is like that and what happens next, only what is not obvious.
 *
 * @param m the page
 * @param d the device
 * @param outside it was just seen outside
 */
function reasons(m: PresenceModel, d: Status, outside: boolean): string[] {
    const { t } = m;
    // a time to stay may be left from before the start of the adapter
    const silent = d.heard === undefined ? d.marker !== 'none' : d.heard >= NOW_S;
    // while it is silent the time runs towards leaving, not towards staying
    const stays =
        silent || d.markerLeft === undefined ? '' : ` ${t('prStaysIn', { n: Math.max(1, Math.round(d.markerLeft)) })}`;
    const byState = d.state?.value === d.home && d.reason.includes(d.state.id);
    // set by hand, and the state says something else than what is shown
    const ignored = d.overridden && typeof d.state?.value === 'boolean' && d.state.value !== d.home;
    const settled = d.home && d.own && !d.waiting;
    return [
        (d.untilGone || ignored) &&
            [t('prByHand'), d.untilGone && t('prUntilGone'), ignored && t('prOverridden')].filter(Boolean).join(' '),
        d.waiting && t(d.waiting === 'left' ? 'prWaitingLeft' : 'prWaitingArrived'),
        byState && t('prByState'),
        !d.home && !silent && !byState && !d.untilGone && !d.waiting && d.heard !== undefined && t('prArrives'),
        // while it is seen outside its time to stay starts again and again
        settled &&
            d.marker === 'running' &&
            (silent ? t('prLeaving') : outside ? t('prStillOutside') : `${t('prRunning')}${stays}`),
        settled && d.marker === 'paused' && !silent && `${t('prPaused')}${stays}`,
        settled && d.marker !== 'running' && silent && t('prSilent'),
    ].filter((text): text is string => !!text);
}

function DeviceRow(props: { model: PresenceModel; id: string; name: string; status?: Status }): React.JSX.Element {
    const { model: m, id, status: d } = props;
    const { t } = m;
    const buttons = m.button(id, true);
    // a single measurement in between says nothing
    const seenOutside = React.useRef(0);
    if (d?.place === 'outside') {
        seenOutside.current = Date.now();
    }
    const outside = Date.now() - seenOutside.current < OUTSIDE_MS;
    return (
        <Paper
            variant="outlined"
            sx={{ p: 1.5, mb: 1 }}
            data-testid={`presence-${id}`}
            data-home={d?.home}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                <LookIcon
                    look={m.look(id)}
                    size={40}
                />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{props.name}</Typography>
                    <Typography
                        variant="body2"
                        color="text.secondary"
                        data-testid={`presence-heard-${id}`}
                    >
                        {d ? heardText(m, d, outside) : t('prNever')}
                    </Typography>
                </Box>
                {d && (
                    <Box sx={{ textAlign: 'right', flexShrink: 0 }}>
                        <Chip
                            color={d.home ? 'success' : 'default'}
                            label={t(d.home ? 'prHome' : 'prAway')}
                            sx={{ fontWeight: 600, fontSize: 15 }}
                            data-testid={`presence-state-${id}`}
                        />
                        {d.home === d.own && (
                            <Typography
                                variant="caption"
                                component="div"
                                color="text.secondary"
                            >
                                {t('prSince', { time: clock(d.since, m.lang) })}
                            </Typography>
                        )}
                    </Box>
                )}
            </Box>
            {d &&
                reasons(m, d, outside).map(text => (
                    <Typography
                        key={text}
                        variant="body2"
                        sx={{ mt: 1 }}
                        data-testid={`presence-reason-${id}`}
                    >
                        {text}
                    </Typography>
                ))}
            {buttons && (
                <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                    {[true, false].map(home => (
                        <Button
                            key={String(home)}
                            variant="outlined"
                            sx={{ minHeight: 44, textTransform: 'none', flex: { xs: 1, sm: '0 0 140px' } }}
                            disabled={!m.alive}
                            onClick={() => m.press(id, home)}
                            data-testid={`presence-${home ? 'here' : 'gone'}-${id}`}
                        >
                            {t(home ? 'device.setHome' : 'device.setAway')}
                        </Button>
                    ))}
                </Box>
            )}
        </Paper>
    );
}

/** Who is at home, in words, with the buttons that override it */
export default function PresenceNow(props: { model: PresenceModel; info: HomeInfo }): React.JSX.Element {
    const { model: m, info } = props;
    const { t } = m;
    const rows = [
        ...m.devices.map(d => ({ id: d.key, name: d.name })),
        ...info.devices
            .filter(d => !m.devices.some(o => o.key === d.device))
            .map(d => ({ id: d.device, name: d.name })),
    ];
    const example = rows.find(r => m.button(r.id, true))?.id;
    return (
        <>
            {rows.map(r => (
                <DeviceRow
                    key={r.id}
                    model={m}
                    id={r.id}
                    name={r.name}
                    status={info.devices.find(d => d.device === r.id)}
                />
            ))}
            {!rows.length && <Typography>{t('prNoDevices')}</Typography>}
            {example && (
                <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ overflowWrap: 'anywhere' }}
                    data-testid="presence-buttons"
                >
                    {t('prButtons')}
                    {[true, false].map(home => (
                        <Box
                            key={String(home)}
                            component="code"
                            sx={{ display: 'block' }}
                        >
                            {// breaks at the dots
                            m
                                .button(example, home)
                                ?.split('.')
                                .map((part, i) => (
                                    <React.Fragment key={i}>
                                        {i > 0 && '.'}
                                        <wbr />
                                        {part}
                                    </React.Fragment>
                                ))}
                        </Box>
                    ))}
                </Typography>
            )}
        </>
    );
}
