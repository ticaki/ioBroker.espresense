import type React from 'react';
import { Box, Typography } from '@mui/material';
import type { FloorplanCanvasProps } from './FloorplanCanvas';
import type { Translate } from './learn';
import { PASS_SHARE } from '../../src/lib/room-test';
import { groupMarks } from '../../src/lib/same-mark';

/** Colours of the plan that are explained by the legend */
export const PLAN_COLORS = {
    marker: '#d81b60',
    door: '#c98b4f',
    window: '#5aa9e6',
};

/** A room found again at least this often is green, as in the final test; from the second value yellow, below red */
const QUALITY_GOOD = PASS_SHARE;
const QUALITY_FAIR = 0.6;
const QUALITY_COLORS = { good: '#43a047', fair: '#fbc02d', bad: '#e53935' };

export const qualityColor = (share: number): string =>
    QUALITY_COLORS[share >= QUALITY_GOOD ? 'good' : share >= QUALITY_FAIR ? 'fair' : 'bad'];

const SIZE = 16;

/** An open door with an arrow leading out, 16 x 16 around 0,0 */
export function OutsideIcon(): React.JSX.Element {
    return (
        <>
            <rect
                x={-7.5}
                y={-7.5}
                width={15}
                height={15}
                rx={3}
                fill="#ffca28"
                stroke="#212121"
                strokeWidth={1}
            />
            <path
                d="M 0 -4.5 H -4.5 V 4.5 H 0 M -2 0 H 4.5 M 2 -2.5 L 4.5 0 L 2 2.5"
                fill="none"
                stroke="#212121"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </>
    );
}

/** Explains only the symbols that can be seen on the plan right now. */
export default function PlanLegend(props: {
    canvas: Pick<
        FloorplanCanvasProps,
        | 'points'
        | 'nodes'
        | 'devices'
        | 'selectedDevice'
        | 'area'
        | 'live'
        | 'marker'
        | 'onMoveMarker'
        | 'suggestions'
        | 'house'
        | 'basePlaces'
        | 'roomQuality'
    >;
    t: Translate;
}): React.JSX.Element {
    const { canvas, t } = props;
    const symbol = (children: React.ReactNode): React.JSX.Element => (
        <svg
            width={SIZE}
            height={SIZE}
            viewBox="-8 -8 16 16"
            style={{ flexShrink: 0 }}
            aria-hidden
        >
            {children}
        </svg>
    );
    const picture = (icon: string): React.JSX.Element =>
        symbol(
            <image
                href={icon}
                x={-8}
                y={-8}
                width={16}
                height={16}
            />,
        );
    const line = (color: string): React.JSX.Element =>
        symbol(
            <line
                x1={-8}
                x2={8}
                stroke={color}
                strokeWidth={4}
            />,
        );
    const groups = new Map<string, { color: string; count: number }>();
    for (const p of canvas.points ?? []) {
        const group = groups.get(p.group);
        groups.set(p.group, { color: p.color, count: (group?.count ?? 0) + 1 });
    }
    const entries: [string, React.JSX.Element, string][] = [];
    if (canvas.nodes.some(n => n.pos)) {
        entries.push([
            'node',
            symbol(
                <>
                    <circle
                        r={7}
                        fill="#607d8b"
                    />
                    <path
                        d="M -3.5 0 A 5 5 0 0 1 3.5 0"
                        fill="none"
                        stroke="#fff"
                        strokeWidth={1.4}
                    />
                    <circle
                        cy={2.5}
                        r={1.4}
                        fill="#fff"
                    />
                </>,
            ),
            t('lgNode'),
        ]);
    }
    const placed = canvas.devices.filter(d => d.pos);
    // with many devices the names on the plan are enough
    for (const d of placed.slice(0, 6)) {
        entries.push([`device ${d.id}`, picture(d.icon), t('lgDevice', { device: d.name })]);
    }
    const selected = placed.find(d => d.id === canvas.selectedDevice);
    if (selected && (canvas.area || selected.quality !== undefined)) {
        entries.push([
            'area',
            symbol(
                <circle
                    r={6.5}
                    fill={canvas.area ? 'none' : selected.color}
                    fillOpacity={0.18}
                    stroke={selected.color}
                    strokeOpacity={canvas.area ? 1 : 0.6}
                    strokeWidth={canvas.area ? 1.5 : 1}
                    strokeDasharray={canvas.area ? '3 2' : undefined}
                />,
            ),
            t(canvas.area ? 'lgArea' : 'lgUncertainty'),
        ]);
    }
    if (placed.some(d => d.outside)) {
        entries.push(['outside', symbol(<OutsideIcon />), t('lgOutside')]);
    }
    if (canvas.live) {
        entries.push(['live', picture(canvas.live.icon), t('lgLive')]);
    }
    for (const [name, { color, count }] of groups) {
        entries.push([
            `point ${name}`,
            symbol(
                <rect
                    x={-4.5}
                    y={-4.5}
                    width={9}
                    height={9}
                    rx={1.5}
                    transform="rotate(45)"
                    fill={color}
                />,
            ),
            t('lgPoint', { device: name, n: count }),
        ]);
    }
    if (groupMarks(canvas.points ?? []).some(m => m.length > 1)) {
        entries.push([
            'pie',
            symbol(
                <>
                    <path
                        d="M 0 0 V -7 A 7 7 0 0 1 0 7 Z"
                        fill="#1e88e5"
                    />
                    <path
                        d="M 0 0 V 7 A 7 7 0 0 1 0 -7 Z"
                        fill="#8e24aa"
                    />
                </>,
            ),
            t('lgPie'),
        ]);
    }
    if (canvas.points?.some(p => p.conflict)) {
        entries.push([
            'conflict',
            symbol(
                <>
                    <path
                        d="M 0 -7 L 7.5 6 H -7.5 Z"
                        fill="#ffca28"
                        stroke="#212121"
                        strokeWidth={1.2}
                        strokeLinejoin="round"
                    />
                    <path
                        d="M 0 -2.5 V 2 M 0 4 V 4.2"
                        stroke="#212121"
                        strokeWidth={1.6}
                        strokeLinecap="round"
                    />
                </>,
            ),
            t('lgConflict'),
        ]);
    }
    if (canvas.house?.rooms.some(r => canvas.roomQuality?.[r.id])) {
        for (const [name, key] of [
            ['good', 'lgQualityGood'],
            ['fair', 'lgQualityFair'],
            ['bad', 'lgQualityBad'],
        ] as const) {
            entries.push([
                `quality ${name}`,
                symbol(
                    <rect
                        x={-7}
                        y={-6}
                        width={14}
                        height={12}
                        fill={QUALITY_COLORS[name]}
                        fillOpacity={0.35}
                        stroke={QUALITY_COLORS[name]}
                    />,
                ),
                t(key),
            ]);
        }
    }
    if (canvas.marker) {
        entries.push([
            'marker',
            symbol(
                <>
                    <path
                        d="M -8 0 H 8 M 0 -8 V 8"
                        stroke={PLAN_COLORS.marker}
                        strokeWidth={1.2}
                    />
                    <circle
                        r={4}
                        fill={PLAN_COLORS.marker}
                    />
                </>,
            ),
            t('lgMarker'),
        ]);
    } else if (canvas.suggestions?.length) {
        entries.push([
            'suggestion',
            symbol(
                <circle
                    r={6}
                    fill="none"
                    stroke={PLAN_COLORS.marker}
                    strokeWidth={1.4}
                    strokeDasharray="3 2.4"
                />,
            ),
            t('lgSuggestion'),
        ]);
    }
    // one entry per device, in its colour
    for (const [color, label] of new Map(
        (canvas.basePlaces ?? []).map(b => [b.color, b.label.split(' · ').pop() ?? '']),
    )) {
        entries.push([
            `base_${color}`,
            symbol(
                <path
                    d="M0 -6L6 0L0 6L-6 0Z"
                    fill={color}
                    fillOpacity={0.12}
                    stroke={color}
                    strokeWidth={1.4}
                    strokeDasharray="3 2"
                />,
            ),
            t('lgBase', { device: label }),
        ]);
    }
    if (canvas.house?.openings.some(o => o.kind === 'door')) {
        entries.push(['door', line(PLAN_COLORS.door), t('lgDoor')]);
    }
    if (canvas.house?.openings.some(o => o.kind !== 'door')) {
        entries.push(['window', line(PLAN_COLORS.window), t('lgWindow')]);
    }
    return (
        <Box
            data-testid="plan-legend"
            sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.25, mt: 0.5 }}
        >
            {entries.map(([key, icon, text]) => (
                <Box
                    key={key}
                    sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}
                >
                    {icon}
                    <Typography variant="caption">{text}</Typography>
                </Box>
            ))}
        </Box>
    );
}
