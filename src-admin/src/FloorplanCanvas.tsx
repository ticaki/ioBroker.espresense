import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { House } from '../../src/lib/house-plan';
import { groupMarks } from '../../src/lib/same-mark';
import {
    bounds,
    classifyDeviation,
    deviationColor,
    formatLevels,
    distance3,
    gridStep,
    labelEvery,
    roundCm,
    type Vec3,
    wallDistance,
    middleOfOpening,
    middleOfWall,
} from './geometry';
import { formatNumber, type Translate } from './learn';
import PlanLegend, { OutsideIcon, PLAN_COLORS, qualityColor } from './PlanLegend';
import { insidePolygon, nearestOnLine, roomCentre } from '../../src/lib/house-plan';
import { smoothPath } from './smooth-path';
import { rotationTo, scaleSketch, sketchCorners, type Sketch, type SketchPlacement } from './sketch';

export interface CanvasNode {
    id: string;
    name: string;
    pos?: Vec3;
    online: boolean;
    /** number of its colour, the same as in the tables */
    color?: number;
}

export interface CanvasDevice {
    id: string;
    name: string;
    color: string;
    /** data URL of its round icon */
    icon: string;
    pos?: Vec3;
    quality?: number;
    room?: string;
    /** it is received, but sounds like the recordings outside */
    outside?: boolean;
    /** distanceConverted per node id, empty if the position does not come from distances */
    distances: Record<string, number>;
}

/** A learned point. A tap selects it, dragging moves it if that is allowed. */
export interface CanvasPoint {
    id: string;
    x: number;
    y: number;
    color: string;
    label: string;
    /** name of the device it was recorded with, for the legend */
    group: string;
    /** set = the point is marked: what the others say about its place */
    conflict?: string;
    /** with floor and place it decides which points are one mark */
    room?: string;
    floor?: string;
}

/** How well a room of the floor plan is found again */
export interface CanvasRoomQuality {
    /** 0..1 */
    share: number;
    /** tooltip */
    info: string;
}

/** Way of the device in a guided walk: from the anchor over the waypoints and back */
export interface CanvasRoute {
    anchor: { x: number; y: number };
    points: [number, number][];
    selected?: number;
    /** set = the route is edited: a tap on the plan adds a waypoint at this index */
    onAdd?: (index: number, x: number, y: number) => void;
    onMove?: (index: number, x: number, y: number) => void;
    onSelect?: (index: number) => void;
}

export interface FloorplanCanvasProps {
    route?: CanvasRoute;
    /** set = the view is fitted to these places, again when the key changes; zoomed and moved freely in between */
    focus?: { key: string; points: [number, number][] };
    points?: CanvasPoint[];
    /** set = a walk is recorded: the marked places are numbered, a tap reaches the plan also on points and nodes */
    walkMarks?: [number, number][];
    /** learned point a guided walk starts at */
    anchor?: { x: number; y: number };
    onSelectPoint?: (id: string) => void;
    /** set = a learned point can be dragged to another place */
    onMovePoint?: (id: string, x: number, y: number) => void;
    /** floor plan of home3d, already placed */
    house?: House;
    /** per room of the plan, rooms without are not coloured */
    roomQuality?: Partial<Record<string, CanvasRoomQuality>>;
    /** language of the page, for numbers */
    lang?: string;
    /** set = the plan is being placed; called with the distance to its place at the start of the movement */
    onMoveHouse?: (dx: number, dy: number, start: boolean) => void;
    /** good places for the next points */
    suggestions?: [number, number][];
    /** points of other devices: a tap puts the marker exactly there, a recording there is a base (see extrapolate.ts) */
    basePlaces?: { id: string; x: number; y: number; color: string; label: string }[];
    /** nodes, devices and sketch cannot be touched, a tap sets the marker */
    locked?: boolean;
    /** place of the next recording */
    marker?: { x: number; y: number };
    /** set = the marker may be moved */
    onMoveMarker?: (x: number, y: number) => void;
    /** calculated position of the device, radius = expected error in metres */
    live?: { x: number; y: number; r: number; label: string; color: string; icon: string };
    /** background image */
    sketch?: Sketch;
    /** set = the sketch is being edited; nodes and devices cannot be touched meanwhile */
    onChangeSketch?: (placement: SketchPlacement) => void;
    nodes: CanvasNode[];
    devices: CanvasDevice[];
    /** measured node-to-node distance (both directions averaged) */
    measuredBetween: (a: string, b: string) => number | undefined;
    /** set = the lines show the signal level (sender, receiver) instead of the measured distance */
    levelBetween?: (from: string, to: string) => number | undefined;
    selectedNode?: string;
    selectedDevice?: string;
    /** outlines of the area in which the selected device most likely lies, instead of its circle */
    area?: [number, number][][];
    placingNode?: string;
    /** lines between all receivers, otherwise only those of the selected one */
    showPairs: boolean;
    dark: boolean;
    /** used until the user chose another height */
    height: number;
    /** the height cannot be changed, e.g. in a dialog */
    fixedHeight?: boolean;
    /** without the explanation of the symbols */
    plain?: boolean;
    onSelectNode: (id: string | undefined) => void;
    onSelectDevice: (id: string | undefined) => void;
    /** set = a placed receiver can be dragged */
    onMoveNode?: (id: string, x: number, y: number) => void;
    onPlaceNode: (id: string, x: number, y: number) => void;
    t: Translate;
}

interface View {
    scale: number; // px per metre
    ox: number; // screen x of world origin
    oy: number; // screen y of world origin
}

type Interaction =
    | { kind: 'pinch'; distance: number; mx: number; my: number; view: View }
    | { kind: 'house'; pointerId: number; sx: number; sy: number }
    | { kind: 'marker'; pointerId: number; dx: number; dy: number }
    | {
          kind: 'waypoint';
          pointerId: number;
          index: number;
          sx: number;
          sy: number;
          /** from the finger to the waypoint */
          dx: number;
          dy: number;
          moved: boolean;
          x: number;
          y: number;
      }
    | {
          kind: 'point';
          pointerId: number;
          id: string;
          sx: number;
          sy: number;
          /** from the finger to the point */
          dx: number;
          dy: number;
          moved: boolean;
          x: number;
          y: number;
      }
    | { kind: 'pan'; pointerId: number; sx: number; sy: number; view: View; moved: boolean }
    | { kind: 'node'; pointerId: number; id: string; sx: number; sy: number; moved: boolean; x: number; y: number }
    | {
          kind: 'sketch';
          pointerId: number;
          sx: number;
          sy: number;
          moved: boolean;
          start: SketchPlacement;
          /** corner (±1, ±1) = resize */
          grip: 'move' | 'rotate' | [number, number];
      };

/** Radius of the pie of several points at one place, and from how many on it is simply a rainbow */
const PIE_RADIUS = 7;
const PIE_RAINBOW_FROM = 10;
const MARKER_COLOR = PLAN_COLORS.marker;
/** A finger trembles more than a mouse: up to this many pixels it is a tap. */
const slop = (e: React.PointerEvent): number => (e.pointerType === 'touch' ? 8 : 3);
const clampScale = (scale: number): number => Math.min(Math.max(scale, 5), 2000);

/** Margin around what the view is focused on (m) */
const FOCUS_MARGIN = 0.7;

/** A tap this close to a line of the route adds the waypoint there (px). */
const ON_LINE = 14;

/** Height of the plan chosen by the user, the same for every view with a plan */
const HEIGHT_KEY = 'espresense.floorplanHeight';
const MIN_HEIGHT = 200;
const MAX_HEIGHT = 4000;

function storedHeight(): number | undefined {
    try {
        const value = Number(window.localStorage.getItem(HEIGHT_KEY));
        return value >= MIN_HEIGHT && value <= MAX_HEIGHT ? value : undefined;
    } catch {
        return undefined;
    }
}

function storeHeight(height: number): void {
    try {
        window.localStorage.setItem(HEIGHT_KEY, String(Math.round(height)));
    } catch {
        // private mode or storage disabled: the height is kept until the page is reloaded
    }
}

/** Pinching on a trackpad in Safari, which sends no wheel events for it */
interface GestureEvent extends UIEvent {
    scale: number;
    clientX: number;
    clientY: number;
}

export const NODE_PALETTE = ['#1976d2', '#9c27b0', '#00897b', '#ef6c00', '#5d4037', '#c2185b', '#455a64', '#7cb342'];

export default function FloorplanCanvas(props: FloorplanCanvasProps): React.JSX.Element {
    const { nodes, devices, measuredBetween, dark, sketch, onChangeSketch, t } = props;
    const metres = (value: number): string => formatNumber(value, props.lang ?? 'en', 2, 2);
    const svgRef = useRef<SVGSVGElement>(null);
    const [chosenHeight, setHeight] = useState(() => storedHeight() ?? props.height);
    const height = props.fixedHeight ? props.height : chosenHeight;
    const resizing = useRef<{ pointerId: number; y: number; height: number } | null>(null);
    /** how to move and zoom the plan, shown for a moment when the wheel or a finger scrolls the page over it */
    const [zoomHint, setZoomHint] = useState<'fpZoomHint' | 'fpTouchHint' | undefined>();
    const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const showHint = useCallback((hint: 'fpZoomHint' | 'fpTouchHint'): void => {
        setZoomHint(hint);
        clearTimeout(hintTimer.current);
        hintTimer.current = setTimeout(() => setZoomHint(undefined), 1500);
    }, []);
    useEffect(() => () => clearTimeout(hintTimer.current), []);
    const [width, setWidth] = useState(800);
    const [view, setView] = useState<View | null>(null);
    const [interaction, setInteraction] = useState<Interaction | null>(null);
    /** width the element was measured with; fitting before the state has it would use the default width */
    const measured = useRef(0);
    /** pressed fingers / buttons, for zooming with two fingers */
    const pointers = useRef(new Map<number, [number, number]>());

    const fg = dark ? '#e0e0e0' : '#212121';
    const bg = dark ? '#1e1e1e' : '#fafafa';
    const gridColor = dark ? '#333' : '#e4e4e4';
    const axisColor = dark ? '#777' : '#999';
    const wallColor = dark ? '#9aa4ad' : '#546e7a';

    useLayoutEffect(() => {
        const el = svgRef.current;
        if (!el) {
            return;
        }
        const ro = new ResizeObserver(entries => {
            const w = Math.round(entries[0].contentRect.width);
            if (w > 0) {
                measured.current = w;
                setWidth(w);
            }
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const positioned = useMemo(() => nodes.filter(n => n.pos), [nodes]);

    // "show everything": nodes, the sketch and the shown devices including their uncertainty circle
    const fit = useCallback((): void => {
        const show = (b: ReturnType<typeof bounds>): void => {
            const scale = Math.min(width / (b.maxX - b.minX), height / (b.maxY - b.minY));
            const ox = (width - (b.maxX - b.minX) * scale) / 2 - b.minX * scale;
            const oy = height - (height - (b.maxY - b.minY) * scale) / 2 + b.minY * scale;
            setView({ scale, ox, oy });
        };
        // with a focus only that is "everything"
        if (props.focus?.points.length) {
            show(
                bounds(
                    props.focus.points.map(([x, y]): Vec3 => [x, y, 0]),
                    FOCUS_MARGIN,
                ),
            );
            return;
        }
        const points: Vec3[] = positioned.map(n => n.pos as Vec3);
        points.push(...(props.points ?? []).map((p): Vec3 => [p.x, p.y, 0]));
        for (const d of props.devices) {
            if (d.pos && d.pos.every(v => Number.isFinite(v))) {
                const r = Math.min(Math.max(d.quality ?? 0, 0), 10);
                points.push([d.pos[0] - r, d.pos[1] - r, 0], [d.pos[0] + r, d.pos[1] + r, 0]);
            }
        }
        points.push(...(props.house?.rooms ?? []).flatMap(r => r.points.map(([x, y]): Vec3 => [x, y, 0])));
        if (sketch) {
            points.push(...sketchCorners(sketch, sketch.aspect).map(([x, y]): Vec3 => [x, y, 0]));
        }
        show(bounds(points));
    }, [positioned, props.devices, props.points, props.house, props.focus, sketch, width, height]);

    // fit once, as soon as there is something to show; with a focus again when it is another one
    const fitted = useRef(false);
    const focused = useRef<string | undefined>(undefined);
    const focusKey = props.focus?.points.length ? props.focus.key : undefined;
    useEffect(() => {
        if (focusKey !== undefined) {
            if (focused.current !== focusKey) {
                fit();
                focused.current = measured.current === width ? focusKey : undefined;
                fitted.current = true;
            }
        } else if (!fitted.current) {
            fit();
            fitted.current = (positioned.length > 0 || !!sketch || !!props.house) && measured.current === width;
        }
    }, [fit, positioned.length, sketch, props.house, focusKey]);

    const v = view ?? { scale: 50, ox: 40, oy: height - 40 };
    const toScreen = (x: number, y: number): [number, number] => [v.ox + x * v.scale, v.oy - y * v.scale];
    const toWorld = (sx: number, sy: number): [number, number] => [(sx - v.ox) / v.scale, (v.oy - sy) / v.scale];

    const localPoint = (e: { clientX: number; clientY: number }): [number, number] => {
        const r = svgRef.current?.getBoundingClientRect();
        return r ? [e.clientX - r.left, e.clientY - r.top] : [0, 0];
    };

    // Ctrl + wheel (and pinching on a trackpad) zooms around the cursor; the wheel alone scrolls the page
    useEffect(() => {
        const el = svgRef.current;
        if (!el) {
            return;
        }
        let gesture: number | undefined;
        const zoomAt = (clientX: number, clientY: number, factor: number): void => {
            const r = el.getBoundingClientRect();
            const sx = clientX - r.left;
            const sy = clientY - r.top;
            setView(old => {
                const cur = old ?? { scale: 50, ox: 40, oy: height - 40 };
                const scale = clampScale(cur.scale * factor);
                const k = scale / cur.scale;
                return { scale, ox: sx - (sx - cur.ox) * k, oy: sy - (sy - cur.oy) * k };
            });
        };
        const onWheel = (e: WheelEvent): void => {
            if (!e.ctrlKey && !e.metaKey) {
                if (e.deltaY) {
                    showHint('fpZoomHint');
                }
                return;
            }
            e.preventDefault();
            if (gesture === undefined) {
                zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
            }
        };
        const onGestureStart = (e: Event): void => {
            e.preventDefault();
            gesture = 1;
        };
        const onGestureChange = (e: Event): void => {
            const g = e as GestureEvent;
            e.preventDefault();
            if (gesture !== undefined && g.scale > 0) {
                zoomAt(g.clientX, g.clientY, g.scale / gesture);
                gesture = g.scale;
            }
        };
        const onGestureEnd = (e: Event): void => {
            e.preventDefault();
            gesture = undefined;
        };
        // one finger scrolls the page, except on something that can be dragged; two fingers belong to the plan
        const onTouch = (e: TouchEvent): void => {
            const dragged = e.target instanceof Element && e.target.closest('[data-drag]');
            if (e.cancelable && (e.touches.length > 1 || dragged)) {
                e.preventDefault();
            }
        };
        el.addEventListener('touchstart', onTouch, { passive: false });
        el.addEventListener('touchmove', onTouch, { passive: false });
        el.addEventListener('wheel', onWheel, { passive: false });
        el.addEventListener('gesturestart', onGestureStart);
        el.addEventListener('gesturechange', onGestureChange);
        el.addEventListener('gestureend', onGestureEnd);
        return () => {
            el.removeEventListener('touchstart', onTouch);
            el.removeEventListener('touchmove', onTouch);
            el.removeEventListener('wheel', onWheel);
            el.removeEventListener('gesturestart', onGestureStart);
            el.removeEventListener('gesturechange', onGestureChange);
            el.removeEventListener('gestureend', onGestureEnd);
        };
    }, [height, showHint]);

    // drag the bar below the plan to change its height
    const onResizeDown = (e: React.PointerEvent<HTMLDivElement>): void => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        resizing.current = { pointerId: e.pointerId, y: e.clientY, height };
    };
    const onResizeMove = (e: React.PointerEvent<HTMLDivElement>): void => {
        const r = resizing.current;
        if (r?.pointerId === e.pointerId) {
            const max = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, window.innerHeight - 20));
            setHeight(Math.round(Math.min(Math.max(r.height + e.clientY - r.y, MIN_HEIGHT), max)));
        }
    };
    const onResizeUp = (e: React.PointerEvent<HTMLDivElement>): void => {
        if (resizing.current?.pointerId === e.pointerId) {
            resizing.current = null;
            storeHeight(height);
        }
    };

    const zoomBy = (factor: number): void => {
        const scale = clampScale(v.scale * factor);
        const k = scale / v.scale;
        setView({ scale, ox: width / 2 - (width / 2 - v.ox) * k, oy: height / 2 - (height / 2 - v.oy) * k });
    };

    /** Runs before all other handlers: a second finger turns every interaction into zooming. */
    const onAnyDown = (e: React.PointerEvent): void => {
        // an empty plan is fitted again with every change, but not under the finger of the user
        fitted.current = true;
        if (e.isPrimary) {
            pointers.current.clear();
        }
        pointers.current.set(e.pointerId, localPoint(e));
        if (pointers.current.size === 2) {
            e.stopPropagation();
            svgRef.current?.setPointerCapture(e.pointerId);
            const [a, b] = [...pointers.current.values()];
            setInteraction({
                kind: 'pinch',
                distance: Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), 10),
                mx: (a[0] + b[0]) / 2,
                my: (a[1] + b[1]) / 2,
                view: v,
            });
        } else if (pointers.current.size > 2) {
            e.stopPropagation();
        }
    };

    const onMarkerDown = (e: React.PointerEvent): void => {
        if (e.button !== 0 || !props.marker || !props.onMoveMarker) {
            return;
        }
        e.stopPropagation();
        const [sx, sy] = localPoint(e);
        const [mx, my] = toScreen(props.marker.x, props.marker.y);
        svgRef.current?.setPointerCapture(e.pointerId);
        setInteraction({ kind: 'marker', pointerId: e.pointerId, dx: mx - sx, dy: my - sy });
    };

    const onWaypointDown = (e: React.PointerEvent, index: number): void => {
        if (e.button !== 0 || !props.route) {
            return;
        }
        e.stopPropagation();
        const [sx, sy] = localPoint(e);
        const [x, y] = props.route.points[index];
        const [px, py] = toScreen(x, y);
        svgRef.current?.setPointerCapture(e.pointerId);
        setInteraction({
            kind: 'waypoint',
            pointerId: e.pointerId,
            index,
            sx,
            sy,
            dx: px - sx,
            dy: py - sy,
            moved: false,
            x,
            y,
        });
    };

    /** Where a waypoint tapped at this place of the screen belongs: between the ends of the line it hits, else last. */
    const routeIndex = (route: CanvasRoute, at: [number, number]): number => {
        const path = [[route.anchor.x, route.anchor.y], ...route.points, [route.anchor.x, route.anchor.y]].map(
            ([x, y]) => toScreen(x, y),
        );
        let best = { index: route.points.length, distance: ON_LINE };
        for (let i = 0; i + 1 < path.length; i++) {
            const [x, y] = nearestOnLine(at, path[i], path[i + 1]);
            const distance = Math.hypot(at[0] - x, at[1] - y);
            if (distance < best.distance) {
                best = { index: i, distance };
            }
        }
        return best.index;
    };

    // points recorded at the same place with several devices are one mark: a pie with the colour of each device
    const marks = groupMarks(props.points ?? []);
    // the one with a warning answers the click
    const markPoint = (members: CanvasPoint[]): CanvasPoint => members.find(m => m.conflict) ?? members[0];

    const onPointDown = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        e.stopPropagation();
        const [sx, sy] = localPoint(e);
        // marks overlap: the one next to the finger answers, not the one drawn last
        const distance = (m: CanvasPoint): number => {
            const [x, y] = toScreen(m.x, m.y);
            return Math.hypot(x - sx, y - sy);
        };
        const p = marks.map(markPoint).reduce((best, m) => (distance(m) < distance(best) ? m : best));
        const [px, py] = toScreen(p.x, p.y);
        svgRef.current?.setPointerCapture(e.pointerId);
        setInteraction({
            kind: 'point',
            pointerId: e.pointerId,
            id: p.id,
            sx,
            sy,
            dx: px - sx,
            dy: py - sy,
            moved: false,
            x: p.x,
            y: p.y,
        });
    };

    const onBackgroundDown = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        const [sx, sy] = localPoint(e);
        svgRef.current?.setPointerCapture(e.pointerId);
        if (props.onMoveHouse && props.house?.rooms.some(r => insidePolygon(toWorld(sx, sy), r.points))) {
            props.onMoveHouse(0, 0, true);
            setInteraction({ kind: 'house', pointerId: e.pointerId, sx, sy });
            return;
        }
        setInteraction({ kind: 'pan', pointerId: e.pointerId, sx, sy, view: v, moved: false });
    };

    const onNodeDown = (e: React.PointerEvent, node: CanvasNode): void => {
        if (e.button !== 0 || !node.pos) {
            return;
        }
        e.stopPropagation();
        const [sx, sy] = localPoint(e);
        svgRef.current?.setPointerCapture(e.pointerId);
        setInteraction({
            kind: 'node',
            pointerId: e.pointerId,
            id: node.id,
            sx,
            sy,
            moved: false,
            x: node.pos[0],
            y: node.pos[1],
        });
    };

    const onSketchDown = (e: React.PointerEvent, grip: 'move' | 'rotate' | [number, number]): void => {
        if (e.button !== 0 || !sketch || !onChangeSketch) {
            return;
        }
        e.stopPropagation();
        const [sx, sy] = localPoint(e);
        svgRef.current?.setPointerCapture(e.pointerId);
        setInteraction({ kind: 'sketch', pointerId: e.pointerId, sx, sy, moved: false, start: sketch, grip });
    };

    const onMove = (e: React.PointerEvent): void => {
        const [sx, sy] = localPoint(e);
        if (pointers.current.has(e.pointerId)) {
            pointers.current.set(e.pointerId, [sx, sy]);
        }
        if (interaction?.kind === 'pinch') {
            const [a, b] = [...pointers.current.values()];
            if (a && b) {
                const { view: start, mx, my } = interaction;
                const scale = clampScale((start.scale * Math.hypot(a[0] - b[0], a[1] - b[1])) / interaction.distance);
                const k = scale / start.scale;
                setView({
                    scale,
                    ox: (a[0] + b[0]) / 2 - (mx - start.ox) * k,
                    oy: (a[1] + b[1]) / 2 - (my - start.oy) * k,
                });
            }
            return;
        }
        if (!interaction || interaction.pointerId !== e.pointerId) {
            return;
        }
        if (interaction.kind === 'marker') {
            const [x, y] = toWorld(sx + interaction.dx, sy + interaction.dy);
            props.onMoveMarker?.(roundCm(x), roundCm(y));
            return;
        }
        if (interaction.kind === 'house') {
            props.onMoveHouse?.((sx - interaction.sx) / v.scale, (interaction.sy - sy) / v.scale, false);
            return;
        }
        const moved = interaction.moved || Math.hypot(sx - interaction.sx, sy - interaction.sy) > slop(e);
        if (interaction.kind === 'node' && !props.onMoveNode) {
            // a receiver that is fixed: swiping there moves the plan
            if (moved) {
                setInteraction({ kind: 'pan', pointerId: e.pointerId, sx, sy, view: v, moved });
            }
        } else if (interaction.kind === 'pan') {
            setView({
                ...interaction.view,
                ox: interaction.view.ox + sx - interaction.sx,
                oy: interaction.view.oy + sy - interaction.sy,
            });
            setInteraction({ ...interaction, moved });
        } else if (interaction.kind === 'waypoint') {
            if (moved) {
                const [x, y] = toWorld(sx + interaction.dx, sy + interaction.dy);
                setInteraction({ ...interaction, moved, x: roundCm(x), y: roundCm(y) });
            }
        } else if (interaction.kind === 'point') {
            if (moved && props.onMovePoint) {
                const [x, y] = toWorld(sx + interaction.dx, sy + interaction.dy);
                setInteraction({ ...interaction, moved, x: roundCm(x), y: roundCm(y) });
            }
        } else if (interaction.kind === 'sketch') {
            if (moved && sketch) {
                const { start, grip } = interaction;
                const dx = (sx - interaction.sx) / v.scale;
                const dy = (interaction.sy - sy) / v.scale;
                if (grip === 'move') {
                    onChangeSketch?.({ ...start, x: start.x + dx, y: start.y + dy });
                } else if (grip === 'rotate') {
                    onChangeSketch?.({ ...start, rotation: rotationTo(start, ...toWorld(sx, sy)) });
                } else {
                    onChangeSketch?.(scaleSketch(start, sketch.aspect, grip, dx, dy));
                }
            }
            setInteraction({ ...interaction, moved });
        } else {
            const [x, y] = toWorld(sx, sy);
            setInteraction({ ...interaction, moved, x: roundCm(x), y: roundCm(y) });
        }
    };

    const onUp = (e: React.PointerEvent): void => {
        pointers.current.delete(e.pointerId);
        if (interaction?.kind === 'pinch') {
            setInteraction(null);
            return;
        }
        if (!interaction || interaction.pointerId !== e.pointerId) {
            return;
        }
        svgRef.current?.releasePointerCapture(e.pointerId);
        if (interaction.kind === 'node') {
            if (interaction.moved) {
                props.onMoveNode?.(interaction.id, interaction.x, interaction.y);
            }
            props.onSelectNode(interaction.id);
        } else if (interaction.kind === 'waypoint') {
            if (interaction.moved) {
                props.route?.onMove?.(interaction.index, interaction.x, interaction.y);
            } else {
                props.route?.onSelect?.(interaction.index);
            }
        } else if (interaction.kind === 'point') {
            if (interaction.moved) {
                props.onMovePoint?.(interaction.id, interaction.x, interaction.y);
            } else {
                // the browser still sends the click of this tap: it must not hit the dialog that opens here
                const { id } = interaction;
                setTimeout(() => props.onSelectPoint?.(id), 80);
            }
        } else if (interaction.kind === 'pan' && !interaction.moved) {
            const [sx, sy] = localPoint(e);
            const [x, y] = toWorld(sx, sy);
            if (props.route?.onAdd) {
                props.route.onAdd(routeIndex(props.route, [sx, sy]), roundCm(x), roundCm(y));
            } else if (props.locked) {
                props.onMoveMarker?.(roundCm(x), roundCm(y));
            } else if (props.placingNode) {
                props.onPlaceNode(props.placingNode, roundCm(x), roundCm(y));
            } else {
                props.onSelectNode(undefined);
                props.onSelectDevice(undefined);
            }
        }
        setInteraction(null);
    };

    // node positions incl. the one being dragged
    const nodePos = (n: CanvasNode): Vec3 | undefined =>
        interaction?.kind === 'node' && interaction.id === n.id && n.pos
            ? [interaction.x, interaction.y, n.pos[2]]
            : n.pos;
    const nodeColor = (id: string): string => {
        const index = Math.max(
            nodes.findIndex(n => n.id === id),
            0,
        );
        return NODE_PALETTE[(nodes[index]?.color ?? index) % NODE_PALETTE.length];
    };

    // ---- grid ----
    const step = gridStep(v.scale);
    const [wx0, wy1] = toWorld(0, 0);
    const [wx1, wy0] = toWorld(width, height);
    const grid: React.JSX.Element[] = [];
    const decimals = step < 1 ? 2 : 0;
    const every = labelEvery(step * v.scale);
    const numbered = (value: number): boolean => Math.round(value / step) % every === 0;
    for (let x = Math.ceil(wx0 / step) * step; x <= wx1; x += step) {
        const [sx] = toScreen(x, 0);
        const isAxis = Math.abs(x) < step / 1000;
        grid.push(
            <line
                key={`gx${x.toFixed(3)}`}
                x1={sx}
                x2={sx}
                y1={0}
                y2={height}
                stroke={isAxis ? axisColor : gridColor}
                strokeWidth={isAxis ? 1.5 : 1}
            />,
        );
        if (numbered(x)) {
            grid.push(
                <text
                    key={`tx${x.toFixed(3)}`}
                    x={sx + 2}
                    y={height - 4}
                    fontSize={10}
                    fill={axisColor}
                >
                    {x.toFixed(decimals)}
                </text>,
            );
        }
    }
    for (let y = Math.ceil(wy0 / step) * step; y <= wy1; y += step) {
        const [, sy] = toScreen(0, y);
        const isAxis = Math.abs(y) < step / 1000;
        grid.push(
            <line
                key={`gy${y.toFixed(3)}`}
                x1={0}
                x2={width}
                y1={sy}
                y2={sy}
                stroke={isAxis ? axisColor : gridColor}
                strokeWidth={isAxis ? 1.5 : 1}
            />,
        );
        if (numbered(y)) {
            grid.push(
                <text
                    key={`ty${y.toFixed(3)}`}
                    x={3}
                    y={sy - 3}
                    fontSize={10}
                    fill={axisColor}
                >
                    {y.toFixed(decimals)}
                </text>,
            );
        }
    }
    const [osx, osy] = toScreen(0, 0);

    const halo = { stroke: bg, strokeWidth: 3, paintOrder: 'stroke' as const, strokeLinejoin: 'round' as const };

    // ---- node pairs ----
    const pairs: React.JSX.Element[] = [];
    // without all lines at least those of the chosen receiver
    if (props.showPairs || props.selectedNode) {
        const list = nodes.filter(n => n.pos);
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                const a = list[i];
                const b = list[j];
                if (!props.showPairs && props.selectedNode !== a.id && props.selectedNode !== b.id) {
                    continue;
                }
                const pa = nodePos(a) as Vec3;
                const pb = nodePos(b) as Vec3;
                // with levels nothing is compared: neutral colour, no rating, the length as it is on the plan
                const { levelBetween } = props;
                const geo = levelBetween ? Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) : distance3(pa, pb);
                const measured = levelBetween ? undefined : measuredBetween(a.id, b.id);
                const cls = classifyDeviation(geo, measured);
                const ab = levelBetween?.(a.id, b.id);
                const ba = levelBetween?.(b.id, a.id);
                const noValue = measured === undefined && ab === undefined && ba === undefined;
                const [x1, y1] = toScreen(pa[0], pa[1]);
                const [x2, y2] = toScreen(pb[0], pb[1]);
                const highlight = props.selectedNode === a.id || props.selectedNode === b.id;
                const dev = measured !== undefined && geo > 0 ? Math.round(((measured - geo) / geo) * 100) : undefined;
                pairs.push(
                    <g
                        key={`p_${a.id}_${b.id}`}
                        data-pair={`${a.id}|${b.id}`}
                    >
                        <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={deviationColor[cls]}
                            strokeWidth={highlight ? 2 : 1.25}
                            strokeLinecap="round"
                            strokeDasharray={noValue ? '5 4' : undefined}
                            opacity={props.selectedNode && !highlight ? 0.35 : 0.9}
                        />
                        {(() => {
                            // label along the line, kept readable (never upside down)
                            let angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
                            const flipped = Math.abs(angle) > 90;
                            if (flipped) {
                                angle -= Math.sign(angle) * 180;
                            }
                            // in reading direction: the first level is sent by the receiver where the text starts
                            const levels = flipped ? formatLevels(ba, ab) : formatLevels(ab, ba);
                            const mx = (x1 + x2) / 2;
                            const my = (y1 + y2) / 2;
                            return (
                                <text
                                    x={mx}
                                    y={my - 5}
                                    transform={`rotate(${angle.toFixed(1)} ${mx} ${my})`}
                                    fontSize={10}
                                    textAnchor="middle"
                                    fill={deviationColor[cls]}
                                    fontWeight={400}
                                    {...halo}
                                    strokeWidth={2.5}
                                >
                                    {`${metres(geo)} m`}
                                    {measured !== undefined
                                        ? ` · ${t('fpMeasured')} ${metres(measured)} m (${dev! > 0 ? '+' : ''}${dev}%)`
                                        : ''}
                                    {levels ? ` · ${levels}` : ''}
                                </text>
                            );
                        })()}
                    </g>,
                );
            }
        }
    }

    // ---- devices ----
    const selDev = devices.find(d => d.id === props.selectedDevice);
    const placedDevices = devices.filter(d => d.pos);
    // with many devices only the selected one gets its uncertainty circle and label, else it gets unreadable
    const crowded = placedDevices.length > 8;
    // below the receivers, otherwise nobody could tap those inside a circle
    const deviceCircles: React.JSX.Element[] = [];
    const deviceEls = placedDevices
        // selected device last = on top
        .sort((a, b) => Number(a.id === props.selectedDevice) - Number(b.id === props.selectedDevice))
        .map(d => {
            const [x, y] = toScreen(d.pos![0], d.pos![1]);
            const selected = d.id === props.selectedDevice;
            const dimmed = !!selDev && !selected;
            const tap = {
                opacity: dimmed ? 0.35 : 1,
                style: { cursor: 'pointer' },
                onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
                onClick: () => props.onSelectDevice(selected ? undefined : d.id),
            };
            if (d.quality !== undefined && (selected ? !props.area : !crowded)) {
                deviceCircles.push(
                    <circle
                        key={`q_${d.id}`}
                        {...tap}
                        cx={x}
                        cy={y}
                        r={Math.max(d.quality * v.scale, 4)}
                        fill={d.color}
                        fillOpacity={selected ? 0.18 : 0.08}
                        stroke={d.color}
                        strokeOpacity={0.5}
                    />,
                );
            }
            return (
                <g
                    key={`d_${d.id}`}
                    data-device={d.id}
                    {...tap}
                >
                    <circle
                        cx={x}
                        cy={y}
                        r={selected ? 13 : 10}
                        fill={d.color}
                        stroke={fg}
                        strokeWidth={selected ? 2 : 1}
                    />
                    <image
                        href={d.icon}
                        x={x - (selected ? 13 : 10)}
                        y={y - (selected ? 13 : 10)}
                        width={selected ? 26 : 20}
                        height={selected ? 26 : 20}
                    />
                    {(selected || !crowded || !selDev) && (
                        <text
                            x={x + (selected ? 17 : 14)}
                            y={y + 4}
                            fontSize={selected ? 12 : 11}
                            fontWeight={selected ? 700 : 400}
                            fill={fg}
                            {...halo}
                        >
                            {d.name}
                            {d.room ? ` (${d.room})` : ''}
                        </text>
                    )}
                    {d.outside && (
                        // like the warning at a point, at the upper right of the device
                        <g
                            data-testid={`device-outside-${d.id}`}
                            transform={`translate(${x + (selected ? 12 : 10)} ${y - (selected ? 12 : 10)})`}
                        >
                            <OutsideIcon />
                        </g>
                    )}
                    <title>{`${d.name}${d.room ? ` (${d.room})` : ''}${d.outside ? `\n${t('lgOutside')}` : ''}`}</title>
                </g>
            );
        });

    const areaEl = selDev?.pos && props.area && (
        <path
            data-testid="device-area"
            d={props.area.map(loop => smoothPath(loop.map(([x, y]) => toScreen(x, y)))).join(' ')}
            fill="none"
            stroke={selDev.color}
            strokeWidth={2}
            strokeDasharray="5 4"
            pointerEvents="none"
        />
    );

    const distanceCircles: React.JSX.Element[] = [];
    if (selDev) {
        for (const n of nodes) {
            const p = nodePos(n);
            const dist = selDev.distances[n.id];
            if (!p || dist === undefined) {
                continue;
            }
            const [x, y] = toScreen(p[0], p[1]);
            const c = nodeColor(n.id);
            distanceCircles.push(
                <g key={`dc_${n.id}`}>
                    <circle
                        cx={x}
                        cy={y}
                        r={dist * v.scale}
                        fill="none"
                        stroke={c}
                        strokeWidth={1.5}
                        strokeDasharray="5 4"
                    />
                    <text
                        x={x}
                        y={y - dist * v.scale - 4}
                        fontSize={10}
                        textAnchor="middle"
                        fill={c}
                        {...halo}
                    >
                        {`${n.name}: ${metres(dist)} m`}
                    </text>
                </g>,
            );
        }
    }

    // ---- nodes ----
    // the devices lie on top of the receivers, except on the one the user works with
    const isFront = (n: CanvasNode): boolean =>
        props.selectedNode === n.id || (interaction?.kind === 'node' && interaction.id === n.id);
    const nodeElsOf = (front: boolean): React.JSX.Element[] =>
        nodes
            .filter(n => n.pos && isFront(n) === front)
            .map(n => {
                const p = nodePos(n) as Vec3;
                const [x, y] = toScreen(p[0], p[1]);
                const selected = props.selectedNode === n.id;
                const dragging = interaction?.kind === 'node' && interaction.id === n.id;
                return (
                    <g
                        key={`n_${n.id}`}
                        data-node={n.id}
                        data-drag={props.onMoveNode ? '' : undefined}
                        style={{ cursor: !props.onMoveNode ? 'pointer' : dragging ? 'grabbing' : 'grab' }}
                        pointerEvents={props.walkMarks ? 'none' : undefined}
                        onPointerDown={e => onNodeDown(e, n)}
                    >
                        <circle
                            cx={x}
                            cy={y}
                            r={14}
                            fill="transparent"
                        />
                        {selected && (
                            <circle
                                cx={x}
                                cy={y}
                                r={15}
                                fill="none"
                                stroke={nodeColor(n.id)}
                                strokeWidth={1.5}
                                opacity={0.6}
                            />
                        )}
                        {/* beacon marker: coloured disc with a white broadcast symbol */}
                        <circle
                            cx={x}
                            cy={y}
                            r={11}
                            fill={nodeColor(n.id)}
                            stroke={bg}
                            strokeWidth={2}
                            opacity={n.online ? 1 : 0.55}
                        />
                        <g
                            fill="none"
                            stroke="#fff"
                            strokeWidth={1.4}
                            strokeLinecap="round"
                            pointerEvents="none"
                        >
                            <circle
                                cx={x}
                                cy={y + 2.5}
                                r={1.6}
                                fill="#fff"
                                stroke="none"
                            />
                            <path d={`M ${x - 3.6} ${y - 1.1} A 5 5 0 0 1 ${x + 3.6} ${y - 1.1}`} />
                            <path d={`M ${x - 6.2} ${y - 3.4} A 8.5 8.5 0 0 1 ${x + 6.2} ${y - 3.4}`} />
                        </g>
                        <circle
                            cx={x + 8}
                            cy={y - 8}
                            r={3.2}
                            fill={n.online ? '#4caf50' : '#f44336'}
                            stroke={bg}
                            strokeWidth={1.2}
                        />
                        <text
                            x={x}
                            y={y + 24}
                            fontSize={11}
                            fontWeight={500}
                            textAnchor="middle"
                            fill={fg}
                            {...halo}
                        >
                            {n.name}
                        </text>
                        {dragging && (
                            <text
                                x={x}
                                y={y - 14}
                                fontSize={11}
                                textAnchor="middle"
                                fill={fg}
                                {...halo}
                            >
                                {`x ${metres(p[0])} · y ${metres(p[1])}`}
                            </text>
                        )}
                    </g>
                );
            });

    // ---- floor plan of home3d ----
    let houseEl: React.JSX.Element | null = null;
    if (props.house) {
        const { rooms, walls, openings, obstacles } = props.house;
        const outlines = rooms.map(r => r.points);
        const path = (points: [number, number][]): string => points.map(([x, y]) => toScreen(x, y).join(',')).join(' ');
        houseEl = (
            <g
                data-testid="house-plan"
                pointerEvents="none"
            >
                {rooms.map(r => {
                    const quality = props.roomQuality?.[r.id];
                    return (
                        <polygon
                            key={r.id}
                            data-quality={quality && r.id}
                            points={path(r.points)}
                            fill={quality ? qualityColor(quality.share) : dark ? '#2a2a2a' : '#fff'}
                            fillOpacity={quality ? (dark ? 0.3 : 0.25) : 0.6}
                            // only for the tooltip, taps and dragging still reach the plan
                            pointerEvents={quality ? 'auto' : undefined}
                        >
                            {quality && <title>{quality.info}</title>}
                        </polygon>
                    );
                })}
                {obstacles.map(o => (
                    <polygon
                        key={o.id}
                        points={path(o.points)}
                        fill={wallColor}
                        fillOpacity={0.25}
                        stroke={wallColor}
                    />
                ))}
                {(props.house.furniture ?? []).map(f => {
                    const corners = f.points.map(([x, y]) => toScreen(x, y));
                    const [xs, ys] = [corners.map(c => c[0]), corners.map(c => c[1])];
                    const name = f.name || f.type.replace(/_/g, ' ');
                    const fits =
                        Math.max(...xs) - Math.min(...xs) > name.length * 5.5 && Math.max(...ys) - Math.min(...ys) > 12;
                    const [x, y] = toScreen(...roomCentre(f.points));
                    return (
                        <g
                            key={f.id}
                            data-testid="house-furniture"
                        >
                            <polygon
                                points={path(f.points)}
                                fill="none"
                                stroke={wallColor}
                                strokeWidth={1}
                                strokeOpacity={0.7}
                            />
                            {fits && (
                                <text
                                    x={x}
                                    y={y + 3}
                                    fontSize={10}
                                    textAnchor="middle"
                                    fill={axisColor}
                                >
                                    {name}
                                </text>
                            )}
                        </g>
                    );
                })}
                {walls.map((w, i) => {
                    const [[x1, y1], [x2, y2]] = middleOfWall(w, outlines).map(p => toScreen(...p));
                    return (
                        <line
                            key={i}
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={wallColor}
                            strokeWidth={Math.max(w.thickness * v.scale, 2)}
                            strokeLinecap={w.exterior ? 'butt' : 'round'}
                        />
                    );
                })}
                {openings.map((o, i) => {
                    const [[x1, y1], [x2, y2]] = middleOfOpening(o, walls, outlines).map(p => toScreen(...p));
                    return (
                        <line
                            key={i}
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={o.kind === 'door' ? PLAN_COLORS.door : PLAN_COLORS.window}
                            strokeWidth={Math.max(0.12 * v.scale, 3)}
                        />
                    );
                })}
                {rooms
                    .filter(r => r.area * v.scale ** 2 > 2500)
                    .map(r => {
                        const [x, y] = toScreen(...roomCentre(r.points));
                        const quality = props.roomQuality?.[r.id];
                        // rounded down: the number must not contradict the colour
                        const share =
                            quality &&
                            (Math.floor(quality.share * 100 + 1e-9) / 100).toLocaleString(props.lang, {
                                style: 'percent',
                            });
                        return (
                            <text
                                key={r.id}
                                x={x}
                                y={y}
                                fontSize={12}
                                textAnchor="middle"
                                fill={quality ? fg : axisColor}
                                pointerEvents={quality ? 'auto' : undefined}
                                {...halo}
                            >
                                {share ? `${r.name} ${share}` : r.name}
                                {quality && <title>{quality.info}</title>}
                            </text>
                        );
                    })}
            </g>
        );
    }
    const suggestionEls = (props.marker ? [] : (props.suggestions ?? [])).map(([wx, wy], i) => {
        const [x, y] = toScreen(wx, wy);
        return (
            <circle
                key={`sg_${i}`}
                data-testid="learn-suggested"
                cx={x}
                cy={y}
                r={i ? 8 : 12}
                fill={MARKER_COLOR}
                fillOpacity={0.08}
                stroke={MARKER_COLOR}
                strokeWidth={i ? 1 : 2}
                strokeDasharray="4 3"
                pointerEvents="none"
            />
        );
    });

    const basePlaceEls = (props.basePlaces ?? []).map(p => {
        const [x, y] = toScreen(p.x, p.y);
        const on = !!props.marker && Math.abs(props.marker.x - p.x) < 0.011 && Math.abs(props.marker.y - p.y) < 0.011;
        const r = on ? 11 : 9;
        return (
            <g
                key={`bp_${p.id}`}
                data-base={p.id}
                style={{ cursor: props.onMoveMarker ? 'pointer' : 'default' }}
                pointerEvents={props.onMoveMarker ? undefined : 'none'}
                onPointerDown={e => {
                    if (e.button === 0 && props.onMoveMarker) {
                        e.stopPropagation();
                        props.onMoveMarker(p.x, p.y);
                    }
                }}
            >
                <title>{p.label}</title>
                <path
                    d={`M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`}
                    fill={p.color}
                    fillOpacity={on ? 0.35 : 0.12}
                    stroke={p.color}
                    strokeWidth={on ? 2.5 : 1.5}
                    strokeDasharray={on ? undefined : '3 2'}
                />
            </g>
        );
    });

    // ---- learned points and the place of the next recording ----
    const pointEls = marks.map(members => {
        const p = markPoint(members);
        const held =
            interaction?.kind === 'point' && members.some(m => m.id === interaction.id) ? interaction : undefined;
        const [x, y] = held ? toScreen(held.x, held.y) : toScreen(p.x, p.y);
        const colors =
            members.length >= PIE_RAINBOW_FROM
                ? Array.from({ length: 24 }, (_, i) => `hsl(${i * 15} 85% 50%)`)
                : members.map(m => m.color);
        const conflicts = members.filter(m => m.conflict);
        return (
            <g
                key={`lp_${p.id}`}
                data-point={p.id}
                data-points={members.length}
                data-drag={props.onMovePoint ? '' : undefined}
                style={{ cursor: held?.moved ? 'grabbing' : 'pointer' }}
                pointerEvents={props.onSelectPoint ? undefined : 'none'}
                onPointerDown={onPointDown}
            >
                <circle
                    cx={x}
                    cy={y}
                    r={held ? 26 : 16}
                    fill={held ? p.color : 'transparent'}
                    fillOpacity={0.25}
                />
                {members.length === 1 ? (
                    <rect
                        x={x - 5}
                        y={y - 5}
                        width={10}
                        height={10}
                        rx={1.5}
                        transform={`rotate(45 ${x} ${y})`}
                        fill={p.color}
                        stroke={bg}
                        strokeWidth={1.5}
                    />
                ) : (
                    <>
                        {colors.map((color, i) => {
                            const angle = (k: number): [number, number] => {
                                const a = (k / colors.length) * 2 * Math.PI - Math.PI / 2;
                                return [x + PIE_RADIUS * Math.cos(a), y + PIE_RADIUS * Math.sin(a)];
                            };
                            const [x1, y1] = angle(i);
                            const [x2, y2] = angle(i + 1);
                            return (
                                <path
                                    key={i}
                                    d={`M ${x} ${y} L ${x1} ${y1} A ${PIE_RADIUS} ${PIE_RADIUS} 0 0 1 ${x2} ${y2} Z`}
                                    fill={color}
                                />
                            );
                        })}
                        <circle
                            cx={x}
                            cy={y}
                            r={PIE_RADIUS}
                            fill="none"
                            stroke={bg}
                            strokeWidth={1.5}
                        />
                    </>
                )}
                {conflicts.length > 0 && (
                    // a warning triangle at the upper right of the point
                    <g
                        data-testid="learn-conflict"
                        transform={`translate(${x + 7} ${y - 7})`}
                    >
                        <path
                            d="M 0 -7 L 7 5 H -7 Z"
                            fill="#ffca28"
                            stroke="#212121"
                            strokeWidth={1.2}
                            strokeLinejoin="round"
                        />
                        <path
                            d="M 0 -3 V 1 M 0 3 V 3.2"
                            stroke="#212121"
                            strokeWidth={1.6}
                            strokeLinecap="round"
                        />
                    </g>
                )}
                <title>{members.map(m => (m.conflict ? `${m.label}\n${m.conflict}` : m.label)).join('\n')}</title>
            </g>
        );
    });
    // ---- places marked during a walk ----
    const markEls = (props.walkMarks ?? []).map(([wx, wy], i) => {
        const [x, y] = toScreen(wx, wy);
        return (
            <g
                key={`wm_${i}`}
                data-testid="learn-walk-mark"
                pointerEvents="none"
            >
                <circle
                    cx={x}
                    cy={y}
                    r={8}
                    fill={MARKER_COLOR}
                    stroke={bg}
                    strokeWidth={1.5}
                />
                <text
                    x={x}
                    y={y + 3}
                    fontSize={9}
                    fontWeight={700}
                    textAnchor="middle"
                    fill="#fff"
                >
                    {i + 1}
                </text>
            </g>
        );
    });
    // ---- point a guided walk starts at ----
    const anchorEl = props.anchor ? (
        <g
            data-testid="learn-walk-anchor"
            pointerEvents="none"
            fill="none"
            stroke={MARKER_COLOR}
        >
            <circle
                cx={toScreen(props.anchor.x, props.anchor.y)[0]}
                cy={toScreen(props.anchor.x, props.anchor.y)[1]}
                r={13}
                strokeWidth={3}
            />
            <circle
                cx={toScreen(props.anchor.x, props.anchor.y)[0]}
                cy={toScreen(props.anchor.x, props.anchor.y)[1]}
                r={22}
                strokeWidth={1.5}
                strokeDasharray="5 4"
            />
        </g>
    ) : null;
    // ---- route of a guided walk ----
    let routeEl: React.JSX.Element | null = null;
    if (props.route) {
        const { route } = props;
        const held = interaction?.kind === 'waypoint' && interaction.moved ? interaction : undefined;
        const waypoints = route.points.map(([x, y], i) =>
            held?.index === i ? toScreen(held.x, held.y) : toScreen(x, y),
        );
        const start = toScreen(route.anchor.x, route.anchor.y);
        const path = [start, ...waypoints, start];
        routeEl = (
            <g data-testid="learn-route">
                {waypoints.length > 0 &&
                    path.slice(1).map(([x1, y1], i) => {
                        const [x0, y0] = path[i];
                        const angle = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
                        return (
                            <g
                                key={`rs_${i}`}
                                pointerEvents="none"
                            >
                                <line
                                    x1={x0}
                                    y1={y0}
                                    x2={x1}
                                    y2={y1}
                                    stroke={MARKER_COLOR}
                                    strokeWidth={2}
                                    strokeOpacity={0.7}
                                />
                                {Math.hypot(x1 - x0, y1 - y0) > 24 && (
                                    <path
                                        d="M -6 -5 L 6 0 L -6 5 Z"
                                        fill={MARKER_COLOR}
                                        transform={`translate(${(x0 + x1) / 2} ${(y0 + y1) / 2}) rotate(${angle.toFixed(1)})`}
                                    />
                                )}
                            </g>
                        );
                    })}
                {waypoints.map(([x, y], i) => (
                    <g
                        key={`rw_${i}`}
                        data-testid={`learn-waypoint-${i}`}
                        data-drag={route.onAdd ? '' : undefined}
                        style={{ cursor: route.onAdd ? 'grab' : 'default' }}
                        pointerEvents={route.onAdd ? undefined : 'none'}
                        onPointerDown={e => onWaypointDown(e, i)}
                    >
                        <circle
                            cx={x}
                            cy={y}
                            r={15}
                            fill="transparent"
                        />
                        <circle
                            cx={x}
                            cy={y}
                            r={route.selected === i ? 11 : 8}
                            fill={route.selected === i ? MARKER_COLOR : bg}
                            stroke={MARKER_COLOR}
                            strokeWidth={2}
                        />
                        <text
                            x={x}
                            y={y + 3}
                            fontSize={9}
                            fontWeight={700}
                            textAnchor="middle"
                            fill={route.selected === i ? '#fff' : fg}
                        >
                            {i + 1}
                        </text>
                    </g>
                ))}
            </g>
        );
    }
    // ---- distances from the place being chosen to the nearest walls, one across and one upright ----
    // also at a fixed marker, e.g. before recording a point again: the place can be measured once more
    const tape: { x: number; y: number } | undefined =
        (interaction?.kind === 'point' || interaction?.kind === 'node') && interaction.moved
            ? interaction
            : props.marker;
    const tapeEls: React.JSX.Element[] = [];
    if (
        tape &&
        props.house &&
        // a node hangs on the wall and may be drawn inside of it
        (interaction?.kind === 'node' || props.house.rooms.some(r => insidePolygon([tape.x, tape.y], r.points)))
    ) {
        const { walls } = props.house;
        const axes: [number, number][][] = [
            [
                [-1, 0],
                [1, 0],
            ],
            [
                [0, -1],
                [0, 1],
            ],
        ];
        const [x, y] = toScreen(tape.x, tape.y);
        for (const directions of axes) {
            const [best] = directions
                .map(d => ({ d, free: wallDistance(walls, [tape.x, tape.y], d) ?? Infinity }))
                .sort((a, b) => a.free - b.free);
            if (!Number.isFinite(best.free)) {
                continue;
            }
            const [dx, dy] = best.d;
            const [ex, ey] = toScreen(tape.x + dx * best.free, tape.y + dy * best.free);
            // next to the line, not below the finger: short lines get their number behind the marker's circle
            const at = Math.max((best.free * v.scale) / 2, 42);
            tapeEls.push(
                <g
                    key={dx ? 'across' : 'upright'}
                    data-testid={dx ? 'tape-across' : 'tape-upright'}
                    pointerEvents="none"
                >
                    <line
                        x1={x}
                        y1={y}
                        x2={ex}
                        y2={ey}
                        stroke={MARKER_COLOR}
                        strokeWidth={1.25}
                        strokeDasharray="4 3"
                    />
                    <line
                        x1={ex - (dy ? 5 : 0)}
                        y1={ey - (dx ? 5 : 0)}
                        x2={ex + (dy ? 5 : 0)}
                        y2={ey + (dx ? 5 : 0)}
                        stroke={MARKER_COLOR}
                        strokeWidth={1.5}
                    />
                    <text
                        x={dx ? x + dx * at : x + 5}
                        y={dx ? y - 5 : y - dy * at + 4}
                        fontSize={11}
                        fontWeight={600}
                        textAnchor={dx ? 'middle' : 'start'}
                        fill={MARKER_COLOR}
                        {...halo}
                    >
                        {`${metres(best.free)} m`}
                    </text>
                </g>,
            );
        }
    }
    let markerEl: React.JSX.Element | null = null;
    if (props.marker) {
        const [x, y] = toScreen(props.marker.x, props.marker.y);
        markerEl = (
            <g
                data-testid="learn-marker"
                data-drag={props.onMoveMarker ? '' : undefined}
                style={{ cursor: props.onMoveMarker ? 'grab' : 'default' }}
                onPointerDown={onMarkerDown}
            >
                <circle
                    cx={x}
                    cy={y}
                    r={30}
                    fill={MARKER_COLOR}
                    fillOpacity={props.onMoveMarker ? 0.15 : 0.05}
                />
                <path
                    d={`M ${x - 18} ${y} H ${x + 18} M ${x} ${y - 18} V ${y + 18}`}
                    stroke={MARKER_COLOR}
                    strokeWidth={1.5}
                />
                <circle
                    cx={x}
                    cy={y}
                    r={7}
                    fill={MARKER_COLOR}
                    stroke="#fff"
                    strokeWidth={2}
                />
            </g>
        );
    }
    let liveEl: React.JSX.Element | null = null;
    if (props.live) {
        const [x, y] = toScreen(props.live.x, props.live.y);
        liveEl = (
            <g
                data-testid="learn-live"
                pointerEvents="none"
            >
                <circle
                    cx={x}
                    cy={y}
                    r={Math.max(props.live.r * v.scale, 8)}
                    fill={props.live.color}
                    fillOpacity={0.15}
                    stroke={props.live.color}
                    strokeOpacity={0.6}
                />
                <circle
                    cx={x}
                    cy={y}
                    r={13}
                    fill={props.live.color}
                    stroke="#fff"
                    strokeWidth={2.5}
                />
                <image
                    href={props.live.icon}
                    x={x - 13}
                    y={y - 13}
                    width={26}
                    height={26}
                />
                <text
                    x={x}
                    y={y - 19}
                    fontSize={13}
                    fontWeight={700}
                    textAnchor="middle"
                    fill={fg}
                    {...halo}
                >
                    {props.live.label}
                </text>
            </g>
        );
    }

    // ---- background sketch ----
    let sketchImage: React.JSX.Element | null = null;
    let sketchGrips: React.JSX.Element | null = null;
    if (sketch) {
        const [cx, cy] = toScreen(sketch.x, sketch.y);
        const w = sketch.width * v.scale;
        const h = w * sketch.aspect;
        const transform = `rotate(${sketch.rotation} ${cx} ${cy})`;
        sketchImage = (
            <image
                data-testid="sketch-image"
                href={sketch.url}
                x={cx - w / 2}
                y={cy - h / 2}
                width={w}
                height={h}
                preserveAspectRatio="none"
                opacity={sketch.opacity}
                transform={transform}
                pointerEvents="none"
            />
        );
        if (onChangeSketch) {
            const accent = '#2196f3';
            sketchGrips = (
                <g transform={transform}>
                    <rect
                        data-testid="sketch-move"
                        x={cx - w / 2}
                        y={cy - h / 2}
                        width={w}
                        height={h}
                        fill="transparent"
                        stroke={accent}
                        strokeWidth={1.5}
                        strokeDasharray="6 4"
                        style={{ cursor: 'move' }}
                        onPointerDown={e => onSketchDown(e, 'move')}
                    />
                    <line
                        x1={cx}
                        y1={cy - h / 2}
                        x2={cx}
                        y2={cy - h / 2 - 28}
                        stroke={accent}
                        strokeWidth={1.5}
                    />
                    <circle
                        data-testid="sketch-rotate"
                        cx={cx}
                        cy={cy - h / 2 - 28}
                        r={8}
                        fill={accent}
                        stroke={bg}
                        strokeWidth={2}
                        style={{ cursor: 'grab' }}
                        onPointerDown={e => onSketchDown(e, 'rotate')}
                    />
                    {([-1, 1] as const).flatMap(gx =>
                        ([-1, 1] as const).map(gy => (
                            <rect
                                key={`${gx}${gy}`}
                                data-testid={`sketch-corner-${gx}-${gy}`}
                                x={cx + (gx * w) / 2 - 7}
                                y={cy - (gy * h) / 2 - 7}
                                width={14}
                                height={14}
                                fill={accent}
                                stroke={bg}
                                strokeWidth={2}
                                style={{ cursor: 'pointer' }}
                                onPointerDown={e => onSketchDown(e, [gx, gy])}
                            />
                        )),
                    )}
                </g>
            );
        }
    }

    const mapButton: React.CSSProperties = {
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 36,
        height: 36,
        padding: 0,
        borderRadius: '50%',
        border: `1px solid ${axisColor}`,
        background: bg,
        color: fg,
        boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
    };
    return (
        <div style={{ position: 'relative' }}>
            <svg
                ref={svgRef}
                data-testid="espresense-floorplan"
                width="100%"
                height={height}
                // the whole plan or the sketch is being dragged
                data-drag={onChangeSketch || props.onMoveHouse ? '' : undefined}
                style={{
                    display: 'block',
                    background: bg,
                    border: `1px solid ${gridColor}`,
                    borderRadius: 4,
                    touchAction: onChangeSketch || props.onMoveHouse ? 'none' : 'pan-y',
                    userSelect: 'none',
                    cursor:
                        props.placingNode || (props.locked && props.onMoveMarker)
                            ? 'crosshair'
                            : interaction?.kind === 'pan' && interaction.moved
                              ? 'grabbing'
                              : 'default',
                }}
                onPointerDownCapture={onAnyDown}
                onPointerDown={onBackgroundDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={e => {
                    pointers.current.delete(e.pointerId);
                    if (interaction?.kind === 'pan' && e.pointerType === 'touch') {
                        // the browser took over: the page is scrolled
                        showHint('fpTouchHint');
                    }
                    setInteraction(null);
                }}
            >
                {sketchImage}
                {houseEl}
                {grid}
                <circle
                    cx={osx}
                    cy={osy}
                    r={3}
                    fill={axisColor}
                />
                <text
                    x={osx + 4}
                    y={osy + 12}
                    fontSize={10}
                    fill={axisColor}
                >
                    0
                </text>
                <text
                    x={width - 14}
                    y={osy - 4}
                    fontSize={12}
                    fontWeight={700}
                    fill={axisColor}
                >
                    x
                </text>
                <text
                    x={osx + 5}
                    y={12}
                    fontSize={12}
                    fontWeight={700}
                    fill={axisColor}
                >
                    y
                </text>
                <g
                    pointerEvents={
                        onChangeSketch || props.onMoveHouse || props.locked || props.placingNode ? 'none' : undefined
                    }
                    opacity={onChangeSketch || props.onMoveHouse || props.locked ? 0.6 : 1}
                >
                    {areaEl}
                    {pairs}
                    {distanceCircles}
                    {deviceCircles}
                    {nodeElsOf(false)}
                    {deviceEls}
                    {nodeElsOf(true)}
                </g>
                {!onChangeSketch && !props.onMoveHouse && (
                    // while a receiver is being placed a tap on a point means the place, not the point
                    <g pointerEvents={props.placingNode ? 'none' : undefined}>{pointEls}</g>
                )}
                {suggestionEls}
                {basePlaceEls}
                {anchorEl}
                {routeEl}
                {markEls}
                {liveEl}
                {markerEl}
                {tapeEls}
                {sketchGrips}
            </svg>
            <div style={{ position: 'absolute', right: 8, top: 8, display: 'flex', gap: 4 }}>
                {(
                    [
                        ['+', 1.4, 'fpZoomIn'],
                        ['−', 1 / 1.4, 'fpZoomOut'],
                    ] as const
                ).map(([label, factor, title]) => (
                    <button
                        key={label}
                        type="button"
                        onClick={() => zoomBy(factor)}
                        title={t(title)}
                        aria-label={t(title)}
                        style={{ ...mapButton, fontSize: 20 }}
                    >
                        {label}
                    </button>
                ))}
                <button
                    type="button"
                    onClick={fit}
                    title={`${t('fpFit')}: ${t('fpFitHint')}`}
                    aria-label={t('fpFit')}
                    style={mapButton}
                >
                    <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        aria-hidden="true"
                    >
                        <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                        <circle
                            cx="12"
                            cy="12"
                            r="2.5"
                            fill="currentColor"
                            stroke="none"
                        />
                    </svg>
                </button>
            </div>
            <div
                style={{
                    position: 'absolute',
                    left: 28,
                    top: 6,
                    fontSize: 11,
                    color: axisColor,
                    pointerEvents: 'none',
                }}
            >
                {`${t('fpGrid')}: ${step} m`}
            </div>
            {zoomHint && (
                <div
                    data-testid="floorplan-zoom-hint"
                    style={{
                        position: 'absolute',
                        left: '50%',
                        top: Math.round(height / 2),
                        transform: 'translate(-50%, -50%)',
                        padding: '8px 14px',
                        borderRadius: 4,
                        background: 'rgba(0,0,0,0.7)',
                        color: '#fff',
                        fontSize: 14,
                        pointerEvents: 'none',
                        width: 'max-content',
                        maxWidth: '80%',
                        textAlign: 'center',
                    }}
                >
                    {t(zoomHint)}
                </div>
            )}
            {!props.fixedHeight && (
                <div
                    data-testid="floorplan-resize"
                    title={t('fpResize')}
                    aria-label={t('fpResize')}
                    role="separator"
                    aria-orientation="horizontal"
                    onPointerDown={onResizeDown}
                    onPointerMove={onResizeMove}
                    onPointerUp={onResizeUp}
                    onPointerCancel={onResizeUp}
                    style={{
                        height: 12,
                        cursor: 'ns-resize',
                        touchAction: 'none',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    <div style={{ width: 48, height: 4, borderRadius: 2, background: axisColor, opacity: 0.6 }} />
                </div>
            )}
            {!props.plain && (
                <PlanLegend
                    canvas={props}
                    t={t}
                />
            )}
        </div>
    );
}
