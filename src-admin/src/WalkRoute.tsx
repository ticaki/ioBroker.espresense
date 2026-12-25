import React from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import type { LearnStatus, PlanRoom } from './learn';
import type { SetupModel } from './SetupModel';

/** Where a guided walk starts: a place, or a learned point in routes of earlier versions */
export interface RouteStart {
    x: number;
    y: number;
    floor?: string;
    anchor?: string;
}

export interface RouteDraft {
    from?: RouteStart;
    points: [number, number][];
}

const MAX_POINTS = 60;

/** The stored route of a room */
export function storedRoute(learn: LearnStatus, room: string): RouteDraft {
    const route = learn.routes.find(r => r.room === room);
    const point = route?.anchor && learn.points.find(p => p.id === route.anchor);
    const from = point ? { x: point.x, y: point.y, floor: point.floor, anchor: point.id } : route?.start;
    return route && from ? { from, points: route.points } : { points: [] };
}

/** The way of a guided walk is tapped on the plan or proposed, if the plan knows the room. */
export default function WalkRoute(props: {
    model: SetupModel;
    room: string;
    plan?: PlanRoom;
    draft: RouteDraft;
    onChange: (draft: RouteDraft) => void;
    height: number;
}): React.JSX.Element {
    const { model: m, room, plan, draft, onChange } = props;
    const { t } = m;
    const { from, points } = draft;
    const [selected, setSelected] = React.useState<number | undefined>();
    const change = (next: RouteDraft): void => {
        setSelected(undefined);
        onChange(next);
    };
    const propose = async (): Promise<void> => {
        const place = plan?.places[0];
        const start = from ?? (place && { x: place[0], y: place[1], floor: plan?.floor });
        const found = start && (await m.suggestRoute(room, start));
        if (found) {
            change({ from: start, points: found });
        }
    };
    React.useEffect(() => {
        if (plan && !from) {
            void propose();
        }
    }, [plan?.places[0]?.join()]);
    return (
        <>
            <Typography
                sx={{ mb: 1 }}
                data-testid="route-hint"
            >
                {t(!from ? 'suRouteStart' : points.length < 2 ? 'suRoutePoints' : 'suRouteReady')}
            </Typography>
            {m.renderPlan({
                locked: true,
                fixedHeight: true,
                plain: true,
                height: props.height,
                focusRoom: plan ? room : undefined,
                points: [],
                walkMarks: [],
                anchor: from,
                onMoveMarker: from ? undefined : (x, y) => change({ from: { x, y, floor: m.floor }, points: [] }),
                route: from && {
                    anchor: from,
                    points,
                    selected,
                    onAdd: (index, x, y) => {
                        if (points.length < MAX_POINTS) {
                            change({ from, points: [...points.slice(0, index), [x, y], ...points.slice(index)] });
                        }
                    },
                    onMove: (index, x, y) =>
                        change({ from, points: points.map((p, i): [number, number] => (i === index ? [x, y] : p)) }),
                    onSelect: index => setSelected(index === selected ? undefined : index),
                },
            })}
            {from && (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                    <Button
                        variant="outlined"
                        sx={{ minHeight: 44, textTransform: 'none' }}
                        disabled={!points.length}
                        onClick={() =>
                            change({ from, points: points.filter((_p, i) => i !== (selected ?? points.length - 1)) })
                        }
                        data-testid="route-remove-point"
                    >
                        {t(selected === undefined ? 'suRouteUndo' : 'flRouteRemovePoint')}
                    </Button>
                    <Button
                        sx={{ minHeight: 44, textTransform: 'none' }}
                        onClick={() => change({ points: [] })}
                        data-testid="route-clear"
                    >
                        {t('suRouteClear')}
                    </Button>
                    {plan && (
                        <Button
                            sx={{ minHeight: 44, textTransform: 'none' }}
                            onClick={() => void propose()}
                            data-testid="route-suggest"
                        >
                            {t('flRouteSuggest')}
                        </Button>
                    )}
                </Box>
            )}
            {m.error && (
                <Alert
                    severity="warning"
                    sx={{ mt: 1 }}
                >
                    {m.error}
                </Alert>
            )}
        </>
    );
}
