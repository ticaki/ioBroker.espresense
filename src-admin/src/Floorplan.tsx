import React from 'react';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';
import {
    Alert,
    Box,
    Button,
    Chip,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    IconButton,
    Link,
    MenuItem,
    Paper,
    Select,
    Switch,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Tooltip,
    Typography,
} from '@mui/material';
import DeleteOutlined from '@mui/icons-material/DeleteOutlined';
import CalibrateDialog from './CalibrateDialog';
import FloorplanCanvas, {
    NODE_PALETTE,
    type CanvasDevice,
    type CanvasNode,
    type CanvasPoint,
    type FloorplanCanvasProps,
} from './FloorplanCanvas';
import {
    cleanId,
    deviationColor,
    distance3,
    formatLevels,
    formatPosition,
    linkLevel,
    mean,
    parsePosition,
    roundCm,
    type Vec3,
} from './geometry';
import {
    ask,
    progress,
    learnDevice,
    formatNumber,
    type CalibrationInfo,
    type EnumInfo,
    type HouseChoice,
    type HouseStatus,
    type LearnCheck,
    type LearnPoint,
    type LearnStatus,
    type Translate,
} from './learn';
import FloorSelect from './FloorSelect';
import HouseBar from './HouseBar';
import {
    elevationOf,
    floorView,
    placeHouse,
    roomAt,
    type House,
    type HouseFloor,
    type HousePlacement,
    insidePolygon,
} from '../../src/lib/house-plan';
import { groupMarks } from '../../src/lib/same-mark';
import { PointHeight } from './HeightField';
import LearnWizard, { qualityText, toCanvasPoints, toRoomQuality, type LearnCanvas } from './LearnWizard';
import { qualityColor } from './PlanLegend';
import NumberInput from './NumberInput';
import RoomSelect from './RoomSelect';
import SketchBar from './SketchBar';
import { deleteSketch, loadSketch, normalizePlacement, prepareImage, saveSketch, type Sketch } from './sketch';

interface FloorplanState extends ConfigGenericState {
    /** bumped whenever cached state values changed, to re-render */
    revision: number;
    nodeNames: Record<string, string>;
    deviceNames: Record<string, string>;
    selectedNode?: string;
    selectedDevice?: string;
    placingNode?: string;
    showAllDevices: boolean;
    /** undefined = never chosen, see pairsShown */
    showPairs?: boolean;
    /** receiver with its fine tuning unfolded */
    tuneNode?: string;
    error?: string;
    /** stored background sketch, always fixed */
    sketch?: Sketch;
    /** copy being edited, only stored by "fix" */
    sketchDraft?: Sketch;
    sketchVisible: boolean;
    sketchBusy: boolean;
    /** rooms that exist only because of learned points: no nodes */
    learnedRooms: Record<string, string>;
    /** undefined = the adapter did not answer yet */
    learn?: LearnStatus;
    learnOpen: boolean;
    learnBusy: boolean;
    learnPointsVisible: boolean;
    /** rooms coloured by how well they are recognised */
    roomColors: boolean;
    /** placed receivers can be dragged */
    moveNodes: boolean;
    learnPoint?: string;
    /** point that is recorded again */
    learnRepeat?: LearnPoint;
    /** the user wants to delete: one point or all */
    learnConfirm?: 'point' | 'all';
    /** floor plan of home3d */
    house?: HouseStatus;
    /** floor shown in all views, undefined = the base floor */
    floor?: string;
    houseVisible: boolean;
    houseBusy: boolean;
    /** placement being edited, only stored by "fix" */
    houseDraft?: HousePlacement;
    enums?: EnumInfo;
    calibrations: CalibrationInfo[];
    /** rooms of NSPanels */
    panelRooms: string[];
    calibrate?: { device: string; room: string; error?: string };
    /** receiver the user wants to remove */
    removeNode?: string;
}

const POLL_MS = 1000;

/** Switches of the view, kept by the browser for all instances */
const VIEW_KEY = 'espresense.floorplanView';
const VIEW_SWITCHES = [
    'showPairs',
    'showAllDevices',
    'sketchVisible',
    'houseVisible',
    'learnPointsVisible',
    'roomColors',
] as const;
type ViewSwitches = Partial<Pick<FloorplanState, (typeof VIEW_SWITCHES)[number]>>;

function storedView(): ViewSwitches {
    try {
        const stored: unknown = JSON.parse(window.localStorage.getItem(VIEW_KEY) ?? '{}');
        return Object.fromEntries(
            VIEW_SWITCHES.flatMap(key => {
                const value = (stored as Record<string, unknown> | null)?.[key];
                return typeof value === 'boolean' ? [[key, value]] : [];
            }),
        );
    } catch {
        return {};
    }
}
/** While the learning bar is closed the state of learning is only asked for with every so many polls */
const CLOSED_POLL_EVERY = 5;
const NODE_STATES = ['roomEnum', 'positionsArray', 'status', 'absorption', 'rx_offset_rssi', 'max_distance'];
const DEVICE_STATES = ['position', 'positionQuality', 'room', 'roomId', 'roomName'];

/** Small colour square, same colour as the node marker / distance circle in the floorplan. */
function NodeSwatch(props: { index: number }): React.JSX.Element {
    return (
        <Box
            component="span"
            sx={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: '2px',
                mr: 1,
                verticalAlign: 'middle',
                bgcolor: NODE_PALETTE[props.index % NODE_PALETTE.length],
            }}
        />
    );
}

/** Middle of the range, a default for an empty plan. */
function center(values: number[]): number {
    return values.length ? (Math.min(...values) + Math.max(...values)) / 2 : 2.5;
}

export default class Floorplan extends ConfigGeneric<ConfigGenericProps, FloorplanState> {
    private values: Record<string, ioBroker.StateValue> = {};
    private flushTimer: ReturnType<typeof setTimeout> | null = null;
    private subscribed: string[] = [];
    private deviceSubscription: string[] = [];
    private mounted = false;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private polling = false;
    private pollCount = 0;
    /** number of the last command, older answers are out of date */
    private learnCount = 0;
    private readonly planRef = React.createRef<HTMLDivElement>();

    constructor(props: ConfigGenericProps) {
        super(props);
        this.state = {
            ...this.state,
            revision: 0,
            nodeNames: {},
            deviceNames: {},
            showAllDevices: false,
            sketchVisible: true,
            sketchBusy: false,
            learnedRooms: {},
            learnOpen: false,
            learnBusy: false,
            learnPointsVisible: true,
            roomColors: true,
            moveNodes: false,
            houseVisible: true,
            houseBusy: false,
            calibrations: [],
            panelRooms: [],
            ...storedView(),
        };
    }

    /**
     * Change switches of the view, the browser keeps them.
     *
     * @param change the switches
     */
    private setView(change: ViewSwitches): void {
        this.setState(change as FloorplanState);
        try {
            window.localStorage.setItem(VIEW_KEY, JSON.stringify({ ...storedView(), ...change }));
        } catch {
            // private mode or storage disabled: kept until the page is reloaded
        }
    }

    /** Lines between all receivers: they help to calibrate distances, with learned points they only cover the plan. */
    private get pairsShown(): boolean {
        const { showPairs, learn } = this.state;
        return showPairs ?? (!!learn && !learn.enabled);
    }

    /**
     * Name of a receiver, the same everywhere.
     *
     * @param id its id
     * @returns its name
     */
    private readonly receiverName = (id: string): string => this.state.nodeNames[id] ?? id;

    private get ns(): string {
        return `${this.props.oContext.adapterName}.${this.props.oContext.instance}`;
    }

    private get socket(): ConfigGenericProps['oContext']['socket'] {
        return this.props.oContext.socket;
    }

    async componentDidMount(): Promise<void> {
        await super.componentDidMount();
        this.mounted = true;
        // a recording may be running: it belongs to the adapter, not to this page
        void this.pollLearn(true);
        void this.pollCalibrations(true);
        this.pollTimer = setInterval(() => this.poll(), POLL_MS);
        document.addEventListener('visibilitychange', this.poll);
        await this.load();
    }

    componentWillUnmount(): void {
        this.mounted = false;
        document.removeEventListener('visibilitychange', this.poll);
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        this.unsubscribe();
        if (this.flushTimer) {
            clearTimeout(this.flushTimer);
            this.flushTimer = null;
        }
        super.componentWillUnmount();
    }

    private unsubscribe(): void {
        if (this.subscribed.length) {
            this.socket.unsubscribeState(this.subscribed, this.onStateChange);
            this.subscribed = [];
        }
        if (this.deviceSubscription.length) {
            this.socket.unsubscribeState(this.deviceSubscription, this.onStateChange);
            this.deviceSubscription = [];
        }
    }

    private nameOf(obj: ioBroker.Object | undefined, fallback: string): string {
        const name = obj?.common?.name;
        if (!name) {
            return fallback;
        }
        if (typeof name === 'string') {
            return name;
        }
        // translated object: pick the language directly, getText would try to translate the name again
        const lang = this.props.oContext.systemConfig?.language ?? 'en';
        return name[lang] ?? name.en ?? Object.values(name)[0] ?? fallback;
    }

    private async load(): Promise<void> {
        const ns = this.ns;
        void this.loadEnums();
        if (!this.state.houseDraft) {
            void this.houseCommand('houseGet', { get: true });
        }
        // before the nodes, so that the first "show all" knows the sketch; a broken sketch must not hide the plan
        let sketchError: string | undefined;
        try {
            const sketch = await loadSketch(this.socket, ns);
            if (this.mounted) {
                this.setState({ sketch });
            }
        } catch (e) {
            sketchError = `${this.getText('fpSketch')}: ${String(e)}`;
        }
        try {
            const [roomObjs, deviceObjs] = await Promise.all([
                this.socket.getObjectViewSystem('device', `${ns}.rooms.`, `${ns}.rooms.\u9999`),
                this.socket.getObjectViewSystem('device', `${ns}.devices.`, `${ns}.devices.\u9999`),
            ]);
            const nodeNames: Record<string, string> = {};
            const learnedRooms: Record<string, string> = {};
            for (const [id, obj] of Object.entries(roomObjs)) {
                const node = id.slice(`${ns}.rooms.`.length);
                if (!node.includes('.')) {
                    (obj?.native?.learnedRoom ? learnedRooms : nodeNames)[node] = this.nameOf(obj, node);
                }
            }
            const deviceNames: Record<string, string> = {};
            for (const [id, obj] of Object.entries(deviceObjs)) {
                const dev = id.slice(`${ns}.devices.`.length);
                if (!dev.includes('.') && !dev.startsWith('node_')) {
                    deviceNames[dev] = this.nameOf(obj, dev);
                }
            }
            this.unsubscribe();
            const patterns = [
                ...NODE_STATES.map(s => `${ns}.rooms.*.${s}`),
                ...DEVICE_STATES.map(s => `${ns}.devices.*.${s}`),
                `${ns}.devices.node_*.distance`,
                `${ns}.devices.node_*.rawRssi`,
                `${ns}.devices.node_*.rssiHour`,
            ];
            const states = await this.socket.getStates(patterns);
            this.values = {};
            for (const [id, st] of Object.entries(states)) {
                if (st) {
                    this.values[id] = st.val;
                }
            }
            if (!this.mounted) {
                return;
            }
            this.subscribed = patterns;
            await this.socket.subscribeState(patterns, this.onStateChange);
            this.setState({
                nodeNames,
                learnedRooms,
                deviceNames,
                revision: this.state.revision + 1,
                error: sketchError,
            });
            if (this.state.selectedDevice) {
                await this.selectDevice(this.state.selectedDevice);
            }
        } catch (e) {
            this.setState({ error: String(e) });
        }
    }

    private onStateChange = (id: string, state: ioBroker.State | null | undefined): void => {
        this.values[id] = state ? state.val : null;
        if (id.endsWith('.roomEnum')) {
            void this.loadEnums();
        }
        // batch updates: devices may report many times per second
        this.flushTimer ??= setTimeout(() => {
            this.flushTimer = null;
            if (this.mounted) {
                this.setState({ revision: this.state.revision + 1 });
            }
        }, 300);
    };

    private async selectDevice(dev: string | undefined): Promise<void> {
        if (this.deviceSubscription.length) {
            this.socket.unsubscribeState(this.deviceSubscription, this.onStateChange);
            this.deviceSubscription = [];
        }
        this.setState({ selectedDevice: dev });
        if (!dev) {
            return;
        }
        const patterns = [`${this.ns}.devices.${dev}.*.distanceConverted`, `${this.ns}.devices.${dev}.*.rssi`];
        try {
            const states = await this.socket.getStates(patterns);
            for (const [id, st] of Object.entries(states)) {
                this.values[id] = st ? st.val : null;
            }
            this.deviceSubscription = patterns;
            await this.socket.subscribeState(patterns, this.onStateChange);
            this.setState({ revision: this.state.revision + 1 });
        } catch (e) {
            this.setState({ error: String(e) });
        }
    }

    private num(id: string): number | undefined {
        const v = this.values[`${this.ns}.${id}`];
        const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
        return Number.isFinite(n) ? n : undefined;
    }

    private async write(id: string, val: ioBroker.StateValue): Promise<void> {
        const full = `${this.ns}.${id}`;
        try {
            await this.socket.setState(full, { val, ack: false });
            this.values[full] = val;
            this.setState({ revision: this.state.revision + 1 });
        } catch (e) {
            this.setState({ error: `${full}: ${String(e)}` });
        }
    }

    private editSketch = async (file: File): Promise<void> => {
        this.setState({ sketchBusy: true });
        try {
            const image = await prepareImage(file);
            const old = this.state.sketchDraft;
            const nodes = this.nodes().filter(n => n.pos);
            this.setState({
                error: undefined,
                sketchDraft: {
                    // another image for the same place keeps the placement
                    ...(old ?? {
                        x: center(nodes.map(n => n.pos![0])),
                        y: center(nodes.map(n => n.pos![1])),
                        width: 10,
                        rotation: 0,
                        opacity: 0.5,
                    }),
                    ...image,
                    file: undefined,
                },
            });
        } catch (e) {
            this.setState({ error: `${this.getText('fpSketchInvalid')} (${String(e)})` });
        }
        this.setState({ sketchBusy: false });
    };

    private changeSketch = (change: Partial<Sketch>): void => {
        this.setState(state =>
            state.sketchDraft
                ? {
                      sketchDraft: {
                          ...state.sketchDraft,
                          ...normalizePlacement({ ...state.sketchDraft, ...change }),
                      },
                  }
                : null,
        );
    };

    private fixSketch = async (): Promise<void> => {
        const { sketch, sketchDraft } = this.state;
        if (!sketchDraft) {
            return;
        }
        this.setState({ sketchBusy: true });
        try {
            const saved = await saveSketch(this.socket, this.ns, sketchDraft, sketch?.file);
            this.setState({ sketch: saved, sketchDraft: undefined, sketchVisible: true, error: undefined });
        } catch (e) {
            this.setState({ error: `${this.getText('fpSketch')}: ${String(e)}` });
        }
        this.setState({ sketchBusy: false });
    };

    private removeSketch = async (): Promise<void> => {
        this.setState({ sketchBusy: true });
        try {
            await deleteSketch(this.socket, this.ns, this.state.sketch?.file);
            this.setState({ sketch: undefined, sketchDraft: undefined, error: undefined });
        } catch (e) {
            this.setState({ error: `${this.getText('fpSketch')}: ${String(e)}` });
        }
        this.setState({ sketchBusy: false });
    };

    private writePosition(node: string, pos: Vec3): void {
        void this.write(`rooms.${node}.positionsArray`, formatPosition(pos));
    }

    /** node ids: from objects and from states (a node may exist before its object is reloaded) */
    private nodeIds(): string[] {
        const ids = new Set(Object.keys(this.state.nodeNames));
        const prefix = `${this.ns}.rooms.`;
        for (const id of Object.keys(this.values)) {
            if (id.startsWith(prefix)) {
                ids.add(id.slice(prefix.length).split('.')[0]);
            }
        }
        for (const id of Object.keys(this.state.learnedRooms)) {
            ids.delete(id);
        }
        return [...ids].sort();
    }

    private nodes(): (CanvasNode & { absorption?: number; rxOffset?: number; maxDistance?: number; floor?: string })[] {
        return this.nodeIds().map((id, color) => ({
            color,
            floor: this.floorOfNode(id),
            id,
            name: this.state.nodeNames[id] ?? id,
            pos: parsePosition(this.values[`${this.ns}.rooms.${id}.positionsArray`]),
            online: this.values[`${this.ns}.rooms.${id}.status`] === 'online',
            absorption: this.num(`rooms.${id}.absorption`),
            rxOffset: this.num(`rooms.${id}.rx_offset_rssi`),
            maxDistance: this.num(`rooms.${id}.max_distance`),
        }));
    }

    private devices(nodeIds: string[]): (CanvasDevice & { named: boolean; floor?: string })[] {
        const prefix = `${this.ns}.devices.`;
        const ids = new Set(Object.keys(this.state.deviceNames));
        for (const id of Object.keys(this.values)) {
            if (id.startsWith(prefix) && id.endsWith('.position')) {
                const dev = id.slice(prefix.length).split('.')[0];
                if (!dev.startsWith('node_')) {
                    ids.add(dev);
                }
            }
        }
        const configured = new Set(
            ((this.props.data.selectedDevices as { id: string }[] | undefined) ?? [])
                .filter(d => d && typeof d.id === 'string')
                .map(d => cleanId(d.id)),
        );
        return [...ids].sort().map(id => {
            const name = this.state.deviceNames[id] ?? id;
            const distances: Record<string, number> = {};
            for (const n of nodeIds) {
                const d = this.num(`devices.${id}.${n}.distanceConverted`);
                if (d !== undefined && d >= 0) {
                    distances[n] = d;
                }
            }
            const text = (state: string): string | undefined => {
                const val = this.values[`${prefix}${id}.${state}`];
                return typeof val === 'string' && val ? val : undefined;
            };
            // room is the nearest receiver by distance, roomName what was recognised
            const room = text('room');
            const roomName = text('roomName');
            return {
                id,
                name,
                named: configured.has(id) || (name !== id && cleanId(name) !== id),
                pos: parsePosition(this.values[`${prefix}${id}.position`]),
                quality: this.num(`devices.${id}.positionQuality`),
                room: roomName ?? room,
                floor: this.floorOfDevice(text('roomId'), roomName, room),
                distances,
            };
        });
    }

    /**
     * Measured node-to-node distance: node b sees node a as device node:a (and vice versa); averaged.
     * A panel as sender does not count: its packet only carries a placeholder as level at 1 m.
     */
    private measuredBetween = (a: string, b: string): number | undefined => {
        const sent = (from: string, to: string): number | undefined =>
            this.state.panelRooms.includes(from) ? undefined : this.num(`devices.node_${from}.${to}.distance`);
        return mean([sent(a, b), sent(b, a)]);
    };

    /** Signal level with which receiver "to" hears receiver "from". */
    private levelBetween = (from: string, to: string): number | undefined =>
        linkLevel(this.num(`devices.node_${from}.${to}.rssiHour`), this.num(`devices.node_${from}.${to}.rawRssi`));

    // ---------------------------------------------------------------- learned points and calibration

    /** Translation with {placeholders} */
    private tr: Translate = (key, values = {}) =>
        Object.entries(values).reduce(
            (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
            this.getText(key),
        );

    private roomName = (id: string): string =>
        this.state.learn?.rooms.find(r => r.id === id)?.name ??
        this.state.learnedRooms[id] ??
        this.state.nodeNames[id] ??
        id;

    private poll = (): void => {
        if (document.visibilityState === 'hidden') {
            return;
        }
        this.pollCount++;
        // closed: now and then, the adapter checks the rooms again some seconds after every change (colours, marks)
        if (this.state.learnOpen || !this.state.learn || this.pollCount % CLOSED_POLL_EVERY === 0) {
            void this.pollLearn();
        }
        if (this.state.calibrate || this.state.calibrations.some(c => c.status === 'running')) {
            void this.pollCalibrations();
        }
    };

    private takeLearn(answer: LearnStatus & { panels?: string[] }): void {
        this.setState(state => ({
            // points, routes and walks are only sent if they changed
            learn: {
                ...answer,
                points: answer.points ?? state.learn?.points ?? [],
                walks: answer.walks ?? state.learn?.walks ?? [],
                routes: answer.routes ?? state.learn?.routes ?? [],
            },
            panelRooms: answer.panels ?? [],
            learnedRooms: {
                ...state.learnedRooms,
                ...Object.fromEntries(answer.rooms.filter(r => !r.receiver).map(r => [r.id, r.name])),
            },
        }));
    }

    private learnRequest(data: Record<string, unknown> = {}): Record<string, unknown> {
        const { learn } = this.state;
        return {
            rev: learn?.rev,
            live: learn?.session?.step === 'check' || learn?.session?.step === 'enable',
            ...data,
            device: data.device ?? learn?.session?.device,
        };
    }

    private async pollLearn(first = false): Promise<void> {
        if (this.polling || !this.props.alive || this.state.learnBusy) {
            return;
        }
        this.polling = true;
        const count = this.learnCount;
        try {
            const answer = await ask<LearnStatus>(this.socket, this.ns, 'learnGet', this.learnRequest());
            if (this.mounted && count === this.learnCount) {
                this.takeLearn(answer);
                if (first && (answer.recording || answer.walking || answer.pending || answer.interrupted)) {
                    this.setState({ learnOpen: true });
                }
            }
        } catch {
            // the next request follows in a second
        }
        this.polling = false;
    }

    private learnCommand = async (command: string, data: Record<string, unknown> = {}): Promise<boolean> => {
        if (data.x !== undefined) {
            data = { floor: this.floor, ...data };
        }
        this.learnCount++;
        this.setState({ learnBusy: true });
        let ok = false;
        try {
            const answer = await ask<LearnStatus>(this.socket, this.ns, command, this.learnRequest(data));
            if (this.mounted) {
                this.takeLearn(answer);
                this.setState({ error: undefined });
            }
            ok = true;
        } catch (e) {
            if (this.mounted) {
                this.setState({ error: this.getText((e as Error).message) });
            }
        }
        if (this.mounted) {
            this.setState({ learnBusy: false });
        }
        return ok;
    };

    /** Proposal of the adapter for the route of a room, nothing is stored. */
    private suggestRoute = async (room: string, anchor: string): Promise<[number, number][] | undefined> => {
        try {
            const answer = await ask<{ suggestion: { points: [number, number][] } }>(
                this.socket,
                this.ns,
                'routeSuggest',
                this.learnRequest({ room, anchor }),
            );
            return answer.suggestion.points;
        } catch (e) {
            if (this.mounted) {
                this.setState({ error: this.getText((e as Error).message) });
            }
            return undefined;
        }
    };

    private learnCheck = async (): Promise<LearnCheck | undefined> => {
        try {
            return (await ask<{ check: LearnCheck }>(this.socket, this.ns, 'learnCheck', { get: true })).check;
        } catch (e) {
            this.setState({ error: this.getText((e as Error).message) });
            return undefined;
        }
    };

    private async pollCalibrations(first = false): Promise<void> {
        if (!this.props.alive) {
            return;
        }
        try {
            const answer = await ask<{ calibrations: CalibrationInfo[]; panels: string[] }>(
                this.socket,
                this.ns,
                'calibrateGet',
                { first },
            );
            if (this.mounted) {
                this.setState({ calibrations: answer.calibrations, panelRooms: answer.panels });
            }
        } catch {
            // shown as soon as the adapter answers
        }
    }

    private async startCalibration(target: 'device' | 'offset'): Promise<void> {
        const { calibrate } = this.state;
        if (!calibrate) {
            return;
        }
        const { device, room } = calibrate;
        let error: string | undefined;
        try {
            const answer = await ask<{ calibrations: CalibrationInfo[] }>(this.socket, this.ns, 'calibrateStart', {
                device,
                room,
                target,
            });
            this.setState({ calibrations: answer.calibrations });
        } catch (e) {
            error = (e as Error).message;
            error = error.startsWith('learnError') ? error : `calError_${error}`;
        }
        this.setState({ calibrate: { device, room, error } });
    }

    private async loadEnums(): Promise<void> {
        if (!this.props.alive) {
            return;
        }
        try {
            const enums = await ask<EnumInfo>(this.socket, this.ns, 'roomEnums', { get: true });
            if (this.mounted) {
                this.setState({ enums });
            }
        } catch {
            // the column stays empty
        }
    }

    private chooseEnum = (id: string, value: string): void => {
        void this.write(`rooms.${id}.roomEnum`, value).then(() => setTimeout(() => void this.loadEnums(), 600));
    };

    private houseCommand = async (command: string, data: Record<string, unknown>): Promise<boolean> => {
        if (!this.props.alive) {
            return false;
        }
        this.setState({ houseBusy: true });
        try {
            const answer = await ask<HouseStatus>(this.socket, this.ns, command, data);
            if (this.mounted) {
                this.setState({
                    house: answer,
                    houseBusy: false,
                    error: undefined,
                    // chosen but never placed: the plan waits for its place
                    houseDraft: answer.house && !answer.placement ? { x: 0, y: 0, turns: 0 } : undefined,
                });
            }
            return true;
        } catch (e) {
            if (this.mounted) {
                this.setState({
                    houseBusy: false,
                    // an older adapter or a page opened too early: no message without a click
                    ...(command === 'houseGet' ? {} : { error: this.getText((e as Error).message) }),
                });
            }
            return false;
        }
    };

    private houseChoices = async (): Promise<HouseChoice[] | undefined> => {
        try {
            const { choices } = await ask<{ choices: HouseChoice[] }>(this.socket, this.ns, 'houseChoices', {
                get: true,
            });
            return choices;
        } catch (e) {
            this.setState({ error: this.getText((e as Error).message) });
            return undefined;
        }
    };

    private moveToFloor = async (receiver: string, floor: string): Promise<void> => {
        if (await this.houseCommand('houseReceiver', { receiver, floor })) {
            this.setState({ floor, selectedNode: receiver });
            // learned rooms may have got another receiver
            await this.load();
            await this.pollLearn();
        }
    };

    private removeReceiver = async (id: string): Promise<void> => {
        this.setState({ removeNode: undefined });
        try {
            await ask(this.socket, this.ns, 'receiverRemove', { id });
            if (this.mounted) {
                this.setState({
                    error: undefined,
                    selectedNode: this.state.selectedNode === id ? undefined : this.state.selectedNode,
                    placingNode: this.state.placingNode === id ? undefined : this.state.placingNode,
                });
            }
        } catch (e) {
            if (this.mounted) {
                this.setState({ error: this.getText((e as Error).message) });
            }
            return;
        }
        // it may stay as a learned room without receiver
        await this.load();
        await this.pollLearn();
    };

    private renderRemoveDialog(): React.JSX.Element | null {
        const id = this.state.removeNode;
        if (!id) {
            return null;
        }
        const close = (): void => this.setState({ removeNode: undefined });
        return (
            <Dialog
                open
                onClose={close}
            >
                <DialogContent>{this.tr('fpRemoveConfirm', { name: this.state.nodeNames[id] ?? id })}</DialogContent>
                <DialogActions>
                    <Button
                        autoFocus
                        onClick={close}
                    >
                        {this.tr('fpSketchCancel')}
                    </Button>
                    <Button
                        color="error"
                        data-testid="remove-node-confirm"
                        onClick={() => void this.removeReceiver(id)}
                    >
                        {this.tr('fpRemove')}
                    </Button>
                </DialogActions>
            </Dialog>
        );
    }

    private placedHouse: { key: string; house: House } | undefined;

    /** Floors of the plan, empty if there is only one. */
    private get floors(): HouseFloor[] {
        const { house, houseDraft } = this.state;
        const floors = house?.placement || houseDraft ? house?.house?.floors : undefined;
        return floors && floors.length > 1 ? floors : [];
    }

    /** The floor that is shown. */
    private get floor(): string | undefined {
        const { house, floor } = this.state;
        return this.floors.some(f => f.id === floor) ? floor : house?.house?.base;
    }

    private floorOfNode(id: string): string | undefined {
        const { house } = this.state;
        const floor = house?.receivers?.[id];
        return this.floors.some(f => f.id === floor) ? floor : house?.house?.base;
    }

    /**
     * Floor of the room in which a device is; undefined while it is away
     *
     * @param room id below rooms.
     */
    private floorOfRoom(room: string): string | undefined {
        const learned = this.state.learn?.rooms.find(r => r.id === room);
        return learned ? learned.floor : this.state.nodeNames[room] ? this.floorOfNode(room) : undefined;
    }

    /**
     * Floor of the recognised room, else of the nearest receiver
     *
     * @param area id of the ioBroker room
     * @param name name of the recognised room
     * @param room nearest receiver
     */
    private floorOfDevice(area?: string, name?: string, room?: string): string | undefined {
        const rooms = this.state.learn?.rooms ?? [];
        const learned = rooms.find(r => r.enumId && r.enumId === area) ?? rooms.find(r => r.name === name);
        if (learned) {
            return learned.floor;
        }
        const receivers = this.state.enums?.receivers ?? {};
        const node = Object.keys(this.state.nodeNames).find(
            id => (area && receivers[id]?.value === area) || this.state.nodeNames[id] === name,
        );
        return node ? this.floorOfNode(node) : room ? this.floorOfRoom(room) : undefined;
    }

    private showFloor = (floor: string | undefined): void => {
        if (floor && floor !== this.floor) {
            this.setState({ floor });
        }
    };

    private floorName = (floor: string | undefined): string => this.floors.find(f => f.id === floor)?.name ?? '';

    private renderFloorSelect(devices: { floor?: string }[] = [], disabled = false): React.JSX.Element | null {
        const { floors } = this;
        const count: Record<string, number> = {};
        for (const { floor } of devices) {
            if (floor) {
                count[floor] = (count[floor] ?? 0) + 1;
            }
        }
        return floors.length ? (
            <FloorSelect
                floors={floors}
                value={this.floor}
                devices={count}
                disabled={disabled}
                onChange={this.showFloor}
                t={this.tr}
            />
        ) : null;
    }

    /** Height above the zero level: only with it distances between floors are right. */
    private absolute(pos: Vec3, floor: string | undefined): Vec3 {
        return [pos[0], pos[1], pos[2] + elevationOf(this.state.house?.house, floor)];
    }

    /** The shown floor of the plan at its place, or where it is being moved to. The same object as long as nothing changes. */
    private shownHouse(): House | undefined {
        const { house, houseDraft } = this.state;
        const placement = houseDraft ?? house?.placement;
        if (!house?.house || !placement) {
            return undefined;
        }
        const key = `${house.rev} ${JSON.stringify(placement)} ${this.floor}`;
        if (this.placedHouse?.key !== key) {
            this.placedHouse = { key, house: floorView(placeHouse(house.house, placement), this.floor) };
        }
        return this.placedHouse.house;
    }

    private houseMoveStart: HousePlacement | undefined;
    private moveHouse = (dx: number, dy: number, start: boolean): void => {
        if (start) {
            this.houseMoveStart = this.state.houseDraft;
        }
        const from = this.houseMoveStart;
        if (from) {
            this.setState({ houseDraft: { ...from, x: roundCm(from.x + dx), y: roundCm(from.y + dy) } });
        }
    };

    private renderLearnBar(): React.JSX.Element | null {
        const { learn } = this.state;
        if (!learn) {
            return null;
        }
        // the same counts as in learning: those of the device that is being learned
        const { done, total } = progress(learn, learnDevice(learn));
        const count = learn.points.length;
        return (
            <Paper
                variant="outlined"
                sx={{ p: 1, mb: 1, display: 'flex', alignItems: 'center', columnGap: 2, rowGap: 1, flexWrap: 'wrap' }}
            >
                <Button
                    variant="contained"
                    sx={{ minHeight: 48, textTransform: 'none', fontSize: 16 }}
                    onClick={() => this.setState({ learnOpen: true, placingNode: undefined, selectedNode: undefined })}
                    data-testid="learn-open"
                >
                    {count || learn.rooms.length ? this.tr('flContinue', { done, total }) : this.getText('flTitle')}
                </Button>
                {count === 0 ? (
                    <Typography
                        variant="body2"
                        sx={{ flex: '1 1 260px' }}
                    >
                        {this.getText('flIntro')}
                    </Typography>
                ) : (
                    <>
                        <FormControlLabel
                            control={
                                <Switch
                                    checked={learn.enabled}
                                    disabled={this.state.learnBusy || (!learn.usable && !learn.enabled)}
                                    onChange={e => void this.learnCommand('learnEnable', { enabled: e.target.checked })}
                                />
                            }
                            label={this.getText('flUse')}
                            data-testid="learn-use"
                        />
                        {learn.walks.length > 0 && (
                            <Tooltip title={this.getText('flUseWalksHelp')}>
                                <FormControlLabel
                                    control={
                                        <Switch
                                            checked={learn.useWalks}
                                            disabled={this.state.learnBusy}
                                            onChange={e =>
                                                void this.learnCommand('learnUseWalks', { on: e.target.checked })
                                            }
                                        />
                                    }
                                    label={
                                        learn.useWalks
                                            ? `${this.getText('flUseWalks')} ${this.tr('flWalkPlaces', { n: learn.walkPlaces })}`
                                            : this.getText('flUseWalks')
                                    }
                                    data-testid="learn-use-walks"
                                />
                            </Tooltip>
                        )}
                        {learn.usable && !learn.enabled && (
                            <Alert
                                severity="warning"
                                data-testid="learn-unused"
                            >
                                {this.getText('flDisabled')}
                            </Alert>
                        )}
                        <FormControlLabel
                            control={
                                <Switch
                                    checked={this.state.learnPointsVisible}
                                    onChange={e => this.setView({ learnPointsVisible: e.target.checked })}
                                />
                            }
                            label={`${this.getText('flShowPoints')} (${count})`}
                        />
                        <FormControlLabel
                            control={
                                <Switch
                                    checked={this.state.roomColors}
                                    onChange={e => this.setView({ roomColors: e.target.checked })}
                                />
                            }
                            label={this.getText('flRoomColors')}
                            data-testid="learn-room-colors"
                        />
                        <Button
                            color="error"
                            sx={{ textTransform: 'none' }}
                            onClick={() => this.setState({ learnConfirm: 'all' })}
                            data-testid="learn-reset"
                        >
                            {this.getText('flDeleteAll')}
                        </Button>
                    </>
                )}
            </Paper>
        );
    }

    /** A learned point can be looked at, deleted or recorded again at the same place, nothing else. */
    private renderPointDialog(): React.JSX.Element | null {
        const { learn, learnConfirm } = this.state;
        const point = learn?.points.find(p => p.id === this.state.learnPoint);
        const t = this.tr;
        const close = (): void => this.setState({ learnPoint: undefined, learnConfirm: undefined });
        if (learnConfirm === 'all' && learn) {
            return (
                <Dialog
                    open
                    onClose={close}
                >
                    <DialogContent>
                        {t('flDeleteAllConfirm', {
                            n: learn.points.length,
                            walks: learn.walks.length,
                            routes: learn.routes.length,
                        })}
                    </DialogContent>
                    <DialogActions>
                        <Button
                            autoFocus
                            onClick={close}
                        >
                            {t('fpSketchCancel')}
                        </Button>
                        <Button
                            color="error"
                            data-testid="learn-reset-confirm"
                            onClick={() => {
                                close();
                                void this.learnCommand('learnReset');
                            }}
                        >
                            {t('flDeleteAll')}
                        </Button>
                    </DialogActions>
                </Dialog>
            );
        }
        if (!point || !learn) {
            return null;
        }
        const lang = this.props.oContext.systemConfig?.language ?? 'en';
        return (
            <Dialog
                open
                fullWidth
                maxWidth="xs"
                onClose={close}
                data-testid="learn-point"
            >
                <DialogTitle>{this.roomName(point.room)}</DialogTitle>
                <DialogContent>
                    {learnConfirm === 'point' ? (
                        <Alert severity="warning">{t('flDeletePointConfirm')}</Alert>
                    ) : (
                        <>
                            <Typography>
                                {t('flPointInfo', {
                                    device: this.state.deviceNames[point.device] ?? point.device,
                                    time: new Date(point.time).toLocaleString(lang),
                                })}
                            </Typography>
                            <Typography>
                                {t(`flPointQuality_${point.quality}`)} · x {formatNumber(point.x, lang, 2, 2)} m, y{' '}
                                {formatNumber(point.y, lang, 2, 2)} m
                            </Typography>
                            {point.conflict && (
                                <Alert
                                    severity="warning"
                                    sx={{ my: 1 }}
                                    data-testid="learn-point-conflict"
                                >
                                    {t('flPointConflictAdvice', { room: this.roomName(point.conflict) })}
                                </Alert>
                            )}
                            {groupMarks(learn.points)
                                .find(mark => mark.includes(point))
                                ?.filter(o => o !== point)
                                .map(o => (
                                    // recorded at the same place with another device: on the plan they cover each other
                                    <Typography
                                        key={o.id}
                                        variant="body2"
                                        sx={{ mt: 1, cursor: 'pointer', textDecoration: 'underline' }}
                                        onClick={() => this.setState({ learnPoint: o.id, learnConfirm: undefined })}
                                        data-testid={`learn-point-same-${o.id}`}
                                    >
                                        {t('flPointSamePlace', {
                                            device: this.state.deviceNames[o.device] ?? o.device,
                                        })}
                                        {o.conflict
                                            ? ` ▲ ${t('flPointConflict', { room: this.roomName(o.conflict) })}`
                                            : ''}
                                    </Typography>
                                ))}
                            <PointHeight
                                key={point.id}
                                lang={lang}
                                z={point.z}
                                busy={this.state.learnBusy}
                                onSave={z => void this.learnCommand('learnPointHeight', { id: point.id, z })}
                                t={t}
                            />
                            <Table size="small">
                                <TableBody>
                                    {Object.entries(point.signals).map(([id, s]) => (
                                        <TableRow key={id}>
                                            <TableCell>{this.receiverName(id)}</TableCell>
                                            <TableCell>
                                                {s.heard
                                                    ? `${Math.round(s.rssi)} dBm (${t('flValues', { n: s.n })})`
                                                    : t('flSilent')}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button
                        color="error"
                        data-testid="learn-point-delete"
                        onClick={() => {
                            if (learnConfirm === 'point') {
                                close();
                                void this.learnCommand('learnPointDelete', { id: point.id });
                            } else {
                                this.setState({ learnConfirm: 'point' });
                            }
                        }}
                    >
                        {t('flDeletePoint')}
                    </Button>
                    {learnConfirm !== 'point' && (
                        <Button
                            disabled={!!learn.recording || !!learn.walking || !!learn.pending}
                            data-testid="learn-point-repeat"
                            onClick={() => {
                                close();
                                this.setState({ learnOpen: true, learnRepeat: point });
                                // with the device of the point: with another one its values would be replaced
                                void this.learnCommand('learnSession', {
                                    step: 'record',
                                    room: point.room,
                                    device: point.device,
                                });
                            }}
                        >
                            {t('flRecordAgainWith', { device: this.deviceName(point.device) })}
                        </Button>
                    )}
                    <Button onClick={close}>{t(learnConfirm === 'point' ? 'fpSketchCancel' : 'fpClose')}</Button>
                </DialogActions>
            </Dialog>
        );
    }

    private deviceName = (id: string): string => this.state.deviceNames[id] ?? id;

    /**
     * Learned points on the shown floor; the colours stay the same on all floors.
     *
     * @param learn state of learning
     * @param device only the points recorded with this device
     */
    private shownPoints(learn: LearnStatus | undefined, device?: string): CanvasPoint[] {
        const on = new Set(
            learn?.points
                .filter(p => p.floor === undefined || p.floor === this.floor)
                .filter(p => !device || p.device === device)
                .map(p => p.id),
        );
        return learn
            ? toCanvasPoints(learn, this.tr, this.roomName, this.deviceName, this.language).filter(p => on.has(p.id))
            : [];
    }

    private get language(): string {
        return this.props.oContext.systemConfig?.language ?? 'en';
    }

    /**
     * What the plan shows while a walk is prepared or running: the room, without its outline what is known of it.
     *
     * @param room learned room
     * @param canvas what else is drawn
     */
    private focusOf(room: string, canvas: LearnCanvas): FloorplanCanvasProps['focus'] {
        const { learn } = this.state;
        const ids = new Set(learn?.planRooms?.filter(p => p.room === room).map(p => p.id));
        const outline =
            this.shownHouse()
                ?.rooms.filter(r => ids.has(r.id))
                .flatMap(r => r.points) ?? [];
        if (outline.length) {
            return { key: `${room} outline`, points: outline };
        }
        const points: [number, number][] = [
            ...(learn?.points.filter(p => p.room === room).map((p): [number, number] => [p.x, p.y]) ?? []),
            ...(canvas.anchor ? [[canvas.anchor.x, canvas.anchor.y] as [number, number]] : []),
            ...(canvas.route?.points ?? []),
        ];
        return { key: `${room} points`, points };
    }

    private renderLearnPlan(nodes: CanvasNode[], { focusRoom, ...canvas }: LearnCanvas): React.JSX.Element {
        const { learn } = this.state;
        return (
            <FloorplanCanvas
                // the plan shows the same, only more exactly
                sketch={this.shownHouse() ? undefined : this.state.sketch}
                house={this.shownHouse()}
                nodes={nodes}
                devices={[]}
                // while learning only the points of the device in use, the others would only confuse
                points={this.shownPoints(learn, learnDevice(learn))}
                roomQuality={learn && toRoomQuality(learn, this.tr, this.roomName, this.language)}
                lang={this.language}
                // also while the next place is chosen, but not during a recording or while a point is being changed
                onSelectPoint={
                    learn?.recording || learn?.walking || learn?.pending || learn?.interrupted || this.state.learnRepeat
                        ? undefined
                        : id => this.setState({ learnPoint: id })
                }
                measuredBetween={() => undefined}
                showPairs={false}
                dark={this.props.oContext.themeType === 'dark'}
                height={Math.round(Math.min(Math.max(window.innerHeight * 0.5, 280), 520))}
                onSelectNode={() => {}}
                onSelectDevice={() => {}}
                onPlaceNode={() => {}}
                t={this.tr}
                {...canvas}
                focus={focusRoom ? this.focusOf(focusRoom, canvas) : undefined}
            />
        );
    }

    /** Learned room at a place of the floor plan. */
    private learnRoomAt = (x: number, y: number): { id?: string; name: string } | undefined => {
        const house = this.shownHouse();
        const room = house && roomAt(house, [x, y], this.floor);
        return room && { id: this.state.learn?.planRooms?.find(r => r.id === room.id)?.room, name: room.name };
    };

    /** The highest furniture of the floor plan at a place, e.g. the bed a point lies on. */
    private furnitureAt = (x: number, y: number): { name: string; height: number } | undefined => {
        const found = this.shownHouse()
            ?.furniture?.filter(f => insidePolygon([x, y], f.points))
            .sort((a, b) => b.height - a.height)[0];
        return found && { name: found.name || found.type.replace(/_/g, ' '), height: found.height };
    };

    private renderWizard(
        learn: LearnStatus,
        nodes: (CanvasNode & { floor?: string })[],
        devices: CanvasDevice[],
    ): React.JSX.Element {
        const device = learn.session?.device;
        return (
            <LearnWizard
                lang={this.language}
                status={learn}
                step={
                    learn.recording || learn.walking || learn.pending || learn.interrupted
                        ? 'record'
                        : (learn.session?.step ?? 'prepare')
                }
                device={device}
                devices={devices.map(d => ({ id: d.id, name: d.name }))}
                receiverName={this.receiverName}
                roomName={this.roomName}
                roomAtPlace={this.learnRoomAt}
                repeat={this.state.learnRepeat}
                planReady={!!this.state.sketch || !!this.shownHouse() || nodes.some(n => n.pos)}
                walls={!!this.state.house?.walls}
                floor={this.floor}
                floorSelect={this.renderFloorSelect([], !!learn.recording || !!learn.pending)}
                onFloor={this.showFloor}
                floorName={this.floorName}
                onWalls={walls => this.houseCommand('houseOptions', { walls })}
                enums={this.state.enums}
                onEnum={this.chooseEnum}
                busy={this.state.learnBusy}
                error={this.state.error}
                furnitureAt={this.furnitureAt}
                suggestRoute={this.suggestRoute}
                onRepeat={learnRepeat => this.setState({ learnRepeat })}
                onSession={change => void this.learnCommand('learnSession', change)}
                command={this.learnCommand}
                check={this.learnCheck}
                onClose={() => {
                    this.setState({ learnOpen: false, learnRepeat: undefined });
                    void this.load();
                }}
                renderPlan={canvas => this.renderLearnPlan(this.onFloor(nodes), canvas)}
                t={this.tr}
            />
        );
    }

    /** What is on the shown floor; without a known floor it is shown on all of them. */
    private onFloor<T extends { floor?: string }>(items: T[]): T[] {
        return items.filter(i => i.floor === undefined || i.floor === this.floor);
    }

    /**
     * What the colours of the rooms and the marks at the points say, as text: a tooltip cannot be opened by touch and
     * is easily missed.
     *
     * @param learn state of learning
     */
    private renderRoomQuality(learn: LearnStatus): React.JSX.Element | null {
        const t = this.tr;
        const rooms = learn.rooms
            .flatMap(r => (r.quality ? [{ id: r.id, name: this.roomName(r.id), quality: r.quality }] : []))
            .sort((a, b) => a.quality.share - b.quality.share);
        const conflicts = (learn.points ?? []).filter(p => p.conflict);
        const points = learn.points ?? [];
        const untrained = points.length
            ? learn.rooms.filter(r => !r.quality && !points.some(p => p.room === r.id)).map(r => this.roomName(r.id))
            : [];
        if (!rooms.length && !conflicts.length && !untrained.length) {
            return null;
        }
        return (
            <Paper
                variant="outlined"
                sx={{ p: 1.5, mt: 1 }}
                data-testid="room-quality"
            >
                <Typography variant="subtitle2">{t('flRoomQualityTitle')}</Typography>
                {rooms.map(r => (
                    <Typography
                        key={r.id}
                        variant="body2"
                        sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}
                    >
                        <span style={{ color: r.quality.few ? '#9e9e9e' : qualityColor(r.quality.share) }}>■</span>
                        <span>
                            <b>{r.name}</b>: {qualityText(r.quality, t, this.roomName, this.language)}
                        </span>
                    </Typography>
                ))}
                {conflicts.map(p => (
                    <Typography
                        key={p.id}
                        variant="body2"
                        sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}
                    >
                        <span style={{ color: '#f9a825' }}>▲</span>
                        <Link
                            component="button"
                            variant="body2"
                            underline="always"
                            sx={{ textAlign: 'left', py: 0.5 }}
                            onClick={() => {
                                this.showFloor(p.floor);
                                this.setState({ learnPoint: p.id });
                            }}
                            data-testid={`room-quality-point-${p.id}`}
                        >
                            <b>
                                {this.roomName(p.room)} ({formatNumber(p.x, this.language, 1, 1)} /{' '}
                                {formatNumber(p.y, this.language, 1, 1)})
                            </b>
                            : {t('flPointConflict', { room: this.roomName(p.conflict as string) })}
                        </Link>
                    </Typography>
                ))}
                {untrained.length > 0 && (
                    <Typography
                        variant="body2"
                        sx={{ mt: 0.5 }}
                        data-testid="room-quality-untrained"
                    >
                        {t('flUntrained', { rooms: untrained.join(', ') })}
                    </Typography>
                )}
            </Paper>
        );
    }

    private renderNodeTable(nodes: ReturnType<Floorplan['nodes']>): React.JSX.Element {
        const t = (k: string): string => this.getText(k);
        const { floors } = this;
        // with learned points the distances between receivers do not matter, the levels are shown unrated
        const levels = !!this.state.learn?.enabled;
        const weakestLabel = t(levels ? 'fpWeakestLink' : 'fpWorstPair');
        // a ceiling makes the measured distance too long, that says nothing about the node
        const others = (node: (typeof nodes)[number]): string[] =>
            nodes.filter(n => n.id !== node.id && n.pos && n.floor === node.floor).map(n => n.id);
        return (
            <Paper
                variant="outlined"
                sx={{ p: 1, overflowX: 'auto' }}
            >
                <Typography variant="subtitle1">{t('fpNodes')}</Typography>
                <Table
                    size="small"
                    sx={theme => ({
                        // not enough room for a table: every receiver is a card, each value with its name
                        [theme.breakpoints.down('lg')]: {
                            '&, & > tbody': { display: 'block' },
                            '& > thead': { display: 'none' },
                            '& > tbody > tr': {
                                display: 'flex',
                                flexWrap: 'wrap',
                                alignItems: 'center',
                                columnGap: 2,
                                py: 0.5,
                                borderTop: `1px solid ${theme.palette.divider}`,
                            },
                            '& > tbody > tr > td': {
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1,
                                minHeight: 40,
                                p: 0,
                                border: 0,
                            },
                            // the name, and on a phone room and floor, in a line of their own
                            '& > tbody > tr > td:first-of-type': { width: '100%' },
                            [theme.breakpoints.down('sm')]: {
                                [`& > tbody > tr > td:nth-of-type(-n+${floors.length ? 3 : 2})`]: { width: '100%' },
                            },
                            '& > tbody > tr > td[data-label]::before': {
                                content: 'attr(data-label)',
                                color: theme.palette.text.secondary,
                                whiteSpace: 'nowrap',
                            },
                        },
                    })}
                >
                    <TableHead>
                        <TableRow>
                            <TableCell>{t('fpNode')}</TableCell>
                            <TableCell>{t('frRoom')}</TableCell>
                            {floors.length > 0 && <TableCell>{t('fhFloor')}</TableCell>}
                            <TableCell>x (m)</TableCell>
                            <TableCell>y (m)</TableCell>
                            <TableCell>z (m)</TableCell>
                            <TableCell>{weakestLabel}</TableCell>
                            <TableCell />
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {nodes.map((n, index) => {
                            const selected = this.state.selectedNode === n.id;
                            // worst deviation of this node against all other placed nodes
                            let worst: { other: string; rel: number } | undefined;
                            if (n.pos) {
                                for (const o of others(n)) {
                                    const m = this.measuredBetween(n.id, o);
                                    const op = nodes.find(x => x.id === o)?.pos;
                                    if (m === undefined || !op) {
                                        continue;
                                    }
                                    const geo = distance3(n.pos, op);
                                    const rel = geo > 0 ? (m - geo) / geo : 0;
                                    if (!worst || Math.abs(rel) > Math.abs(worst.rel)) {
                                        worst = { other: o, rel };
                                    }
                                }
                            }
                            const absRel = worst ? Math.abs(worst.rel) : 0;
                            const color = !worst
                                ? undefined
                                : absRel < 0.15
                                  ? deviationColor.good
                                  : absRel < 0.35
                                    ? deviationColor.warn
                                    : deviationColor.bad;
                            // with levels: the neighbour with the lowest mean level of both directions
                            let weakest: { other: string; level: number; text: string } | undefined;
                            if (levels && n.pos) {
                                for (const o of others(n)) {
                                    const there = this.levelBetween(n.id, o);
                                    const back = this.levelBetween(o, n.id);
                                    const level = [there, back].filter(v => v !== undefined);
                                    const text = formatLevels(there, back);
                                    const avg = level.reduce((s, v) => s + v, 0) / level.length;
                                    if (text && (!weakest || avg < weakest.level)) {
                                        weakest = { other: o, level: avg, text };
                                    }
                                }
                            }
                            const setAxis = (axis: 0 | 1 | 2, v: number): void => {
                                const p: Vec3 = n.pos ? [...n.pos] : [0, 0, 0];
                                p[axis] = roundCm(v);
                                this.writePosition(n.id, p);
                            };
                            const tuning = this.state.tuneNode === n.id;
                            const fine = [
                                {
                                    key: 'fpMaxDistance',
                                    unit: 'max-distance',
                                    value: n.maxDistance,
                                    save: (v: number) => void this.write(`rooms.${n.id}.max_distance`, Math.max(0, v)),
                                },
                                {
                                    key: 'fpAbsorption',
                                    unit: 'absorption',
                                    value: n.absorption,
                                    save: (v: number) => void this.write(`rooms.${n.id}.absorption`, v),
                                },
                                {
                                    key: 'fpRxOffset',
                                    unit: 'rx-offset',
                                    value: n.rxOffset,
                                    save: (v: number) => void this.write(`rooms.${n.id}.rx_offset_rssi`, Math.round(v)),
                                },
                            ];
                            return (
                                <React.Fragment key={n.id}>
                                    <TableRow
                                        selected={selected}
                                        hover
                                        onClick={() => {
                                            this.showFloor(n.floor);
                                            this.setState({ selectedNode: n.id });
                                        }}
                                        data-testid={`node-row-${n.id}`}
                                    >
                                        <TableCell sx={{ whiteSpace: 'nowrap' }}>
                                            <NodeSwatch index={index} />
                                            <Box
                                                component="span"
                                                sx={{
                                                    display: 'inline-block',
                                                    width: 8,
                                                    height: 8,
                                                    borderRadius: '50%',
                                                    mr: 1,
                                                    bgcolor: n.online ? '#4caf50' : '#f44336',
                                                }}
                                            />
                                            {n.name}
                                            {!n.online && (
                                                <Typography
                                                    component="span"
                                                    variant="body2"
                                                    color="error"
                                                    sx={{ ml: 1 }}
                                                >
                                                    offline
                                                </Typography>
                                            )}
                                            {!n.online && !this.state.panelRooms.includes(n.id) && (
                                                <Tooltip title={t('fpRemove')}>
                                                    <span>
                                                        <IconButton
                                                            size="small"
                                                            sx={{ ml: 0.5 }}
                                                            aria-label={t('fpRemove')}
                                                            disabled={!this.props.alive}
                                                            data-testid={`remove-node-${n.id}`}
                                                            onClick={e => {
                                                                e.stopPropagation();
                                                                this.setState({ removeNode: n.id });
                                                            }}
                                                        >
                                                            <DeleteOutlined fontSize="small" />
                                                        </IconButton>
                                                    </span>
                                                </Tooltip>
                                            )}
                                            {!n.pos && (
                                                <Button
                                                    size="small"
                                                    sx={{ ml: 1 }}
                                                    variant={this.state.placingNode === n.id ? 'contained' : 'outlined'}
                                                    onClick={e => {
                                                        e.stopPropagation();
                                                        this.showFloor(n.floor);
                                                        const placing = this.state.placingNode !== n.id;
                                                        this.setState(
                                                            {
                                                                placingNode: placing ? n.id : undefined,
                                                                selectedNode: undefined,
                                                            },
                                                            () => {
                                                                if (placing) {
                                                                    this.planRef.current?.scrollIntoView({
                                                                        block: 'start',
                                                                    });
                                                                }
                                                            },
                                                        );
                                                    }}
                                                >
                                                    {t('fpPlace')}
                                                </Button>
                                            )}
                                        </TableCell>
                                        <TableCell data-label={t('frRoom')}>
                                            <RoomSelect
                                                id={n.id}
                                                enums={this.state.enums}
                                                disabled={!this.props.alive}
                                                onChoose={this.chooseEnum}
                                                t={this.tr}
                                            />
                                        </TableCell>
                                        {floors.length > 0 && (
                                            <TableCell
                                                data-label={t('fhFloor')}
                                                onClick={e => e.stopPropagation()}
                                            >
                                                <Select
                                                    variant="standard"
                                                    value={n.floor ?? ''}
                                                    disabled={!this.props.alive || this.state.houseBusy}
                                                    onChange={e => void this.moveToFloor(n.id, e.target.value)}
                                                    SelectDisplayProps={
                                                        {
                                                            'data-testid': `floor-of-${n.id}`,
                                                        } as React.HTMLAttributes<HTMLDivElement>
                                                    }
                                                >
                                                    {floors.map(f => (
                                                        <MenuItem
                                                            key={f.id}
                                                            value={f.id}
                                                            sx={{ minHeight: 44 }}
                                                        >
                                                            {f.name}
                                                        </MenuItem>
                                                    ))}
                                                </Select>
                                            </TableCell>
                                        )}
                                        {([0, 1, 2] as const).map(axis => (
                                            <TableCell
                                                key={axis}
                                                data-label={['x (m)', 'y', 'z'][axis]}
                                            >
                                                <NumberInput
                                                    value={n.pos?.[axis]}
                                                    lang={this.language}
                                                    onCommit={v => setAxis(axis, v)}
                                                    testId={`pos-${n.id}-${axis}`}
                                                />
                                            </TableCell>
                                        ))}
                                        <TableCell
                                            data-label={weakestLabel}
                                            sx={{ color: levels ? undefined : color }}
                                        >
                                            {levels
                                                ? weakest
                                                    ? `${this.state.nodeNames[weakest.other] ?? weakest.other}: ${weakest.text}`
                                                    : '–'
                                                : worst
                                                  ? `${this.state.nodeNames[worst.other] ?? worst.other}: ${worst.rel > 0 ? '+' : ''}${Math.round(worst.rel * 100)}%`
                                                  : '–'}
                                        </TableCell>
                                        <TableCell>
                                            <Button
                                                size="small"
                                                aria-expanded={tuning}
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    this.setState({ tuneNode: tuning ? undefined : n.id });
                                                }}
                                                data-testid={`tune-${n.id}`}
                                            >
                                                {t('fpFineTuning')} {tuning ? '▴' : '▾'}
                                            </Button>
                                        </TableCell>
                                    </TableRow>
                                    {tuning && (
                                        <TableRow data-testid={`tuning-${n.id}`}>
                                            <TableCell colSpan={8}>
                                                <Box
                                                    sx={{
                                                        display: 'grid',
                                                        width: '100%',
                                                        gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' },
                                                        gap: 2,
                                                        py: 1,
                                                    }}
                                                >
                                                    {fine.map(({ key, value, unit, save }) => (
                                                        <Box key={key}>
                                                            <Box
                                                                sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}
                                                            >
                                                                <Typography variant="subtitle2">{t(key)}</Typography>
                                                                <NumberInput
                                                                    value={value}
                                                                    lang={this.language}
                                                                    onCommit={save}
                                                                    width={56}
                                                                    testId={`${unit}-${n.id}`}
                                                                />
                                                            </Box>
                                                            <Typography
                                                                variant="body2"
                                                                color="text.secondary"
                                                            >
                                                                {t(`${key}Hint`)}
                                                            </Typography>
                                                        </Box>
                                                    ))}
                                                </Box>
                                            </TableCell>
                                        </TableRow>
                                    )}
                                </React.Fragment>
                            );
                        })}
                        {!nodes.length && (
                            <TableRow>
                                <TableCell colSpan={8}>{t('fpNoNodes')}</TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>
                <Typography
                    variant="caption"
                    component="div"
                    sx={{ mt: 1 }}
                >
                    {t(levels ? 'fpCalibrationHintLevels' : 'fpCalibrationHint')} {t('frHint')} z: {t('fhHeightHint')}
                </Typography>
            </Paper>
        );
    }

    private renderDevicePanel(
        devices: (CanvasDevice & { floor?: string })[],
        allCount: number,
        nodes: (CanvasNode & { floor?: string })[],
    ): React.JSX.Element {
        const t = (k: string): string => this.getText(k);
        const sel = devices.find(d => d.id === this.state.selectedDevice);
        const lang = this.language;
        const metres = (v: number | undefined): string => (v === undefined ? '–' : `${formatNumber(v, lang, 2, 2)} m`);
        // off: there are no states with single values, seldom: they may be some minutes old
        const details = (this.props.data?.stateDetails as string | undefined) ?? 'slow';
        const values = details !== 'off';
        return (
            <Paper
                variant="outlined"
                sx={{ p: 1, overflowX: 'auto' }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <Typography variant="subtitle1">{t('fpDevices')}</Typography>
                    <FormControlLabel
                        control={
                            <Switch
                                size="small"
                                checked={this.state.showAllDevices}
                                onChange={e => this.setView({ showAllDevices: e.target.checked })}
                            />
                        }
                        label={`${t('fpShowAllDevices')} (${allCount})`}
                    />
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, maxHeight: 160, overflowY: 'auto' }}>
                    {devices.map(d => (
                        <Chip
                            key={d.id}
                            size="small"
                            label={[d.name, d.room, this.floorName(d.floor)].filter(Boolean).join(' · ')}
                            color={d.id === this.state.selectedDevice ? 'primary' : 'default'}
                            variant={d.pos ? 'filled' : 'outlined'}
                            onClick={() => {
                                this.showFloor(d.floor);
                                void this.selectDevice(d.id === this.state.selectedDevice ? undefined : d.id);
                            }}
                            data-testid={`device-${d.id}`}
                        />
                    ))}
                    {!devices.length && <Typography variant="body2">{t('fpNoDevices')}</Typography>}
                </Box>
                {sel && (
                    <Box sx={{ mt: 1 }}>
                        <Typography variant="subtitle2">
                            {sel.name} ({sel.id}){' '}
                            {sel.pos
                                ? `· ${sel.pos.map((v, i) => `${'xyz'[i]} ${formatNumber(v, lang, 2, 2)}`).join(' · ')} · ±${sel.quality === undefined ? '? m' : metres(sel.quality)}`
                                : `· ${t('fpNoPosition')}`}
                        </Typography>
                        <Table size="small">
                            <TableHead>
                                <TableRow>
                                    <TableCell>{t('fpNode')}</TableCell>
                                    {values && <TableCell>{t('fpMeasured')}</TableCell>}
                                    <TableCell>{t('fpFromPosition')}</TableCell>
                                    {values && <TableCell>RSSI (dBm)</TableCell>}
                                    <TableCell />
                                </TableRow>
                            </TableHead>
                            <TableBody>
                                {nodes.map((n, index) => {
                                    const m = sel.distances[n.id];
                                    const fromPos =
                                        sel.pos && n.pos
                                            ? distance3(
                                                  this.absolute(sel.pos, sel.floor ?? n.floor),
                                                  this.absolute(n.pos, n.floor),
                                              )
                                            : undefined;
                                    const rssi = this.num(`devices.${sel.id}.${n.id}.rssi`);
                                    const running = this.state.calibrations.find(
                                        c => c.device === sel.id && c.room === n.id && c.status === 'running',
                                    );
                                    return (
                                        <TableRow key={n.id}>
                                            <TableCell sx={{ whiteSpace: 'nowrap' }}>
                                                <NodeSwatch index={index} />
                                                {n.name}
                                            </TableCell>
                                            {values && <TableCell>{metres(m)}</TableCell>}
                                            <TableCell>{metres(fromPos)}</TableCell>
                                            {values && <TableCell>{rssi?.toFixed(0) ?? '–'}</TableCell>}
                                            <TableCell>
                                                <Tooltip title={t('fpCalibrate2mHint')}>
                                                    <span>
                                                        <Button
                                                            size="small"
                                                            variant="outlined"
                                                            disabled={
                                                                (values && m === undefined && !running) ||
                                                                !this.props.alive
                                                            }
                                                            onClick={() =>
                                                                this.setState({
                                                                    calibrate: { device: sel.id, room: n.id },
                                                                })
                                                            }
                                                            data-testid={`calibrate-${n.id}`}
                                                        >
                                                            {running ? `${running.remaining} s` : t('fpCalibrate2m')}
                                                        </Button>
                                                    </span>
                                                </Tooltip>
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                        <Typography
                            variant="caption"
                            component="div"
                            sx={{ mt: 1 }}
                        >
                            {t('fpFromPositionHint')} {t('fpCalibrate2mHint')}
                            {details === 'live' ? '' : ` ${t(values ? 'fpValuesSlow' : 'fpValuesOff')}`}
                        </Typography>
                    </Box>
                )}
            </Paper>
        );
    }

    renderItem(): React.JSX.Element {
        const t = (k: string): string => this.getText(k);
        const nodes = this.nodes();
        const allDevices = this.devices(nodes.map(n => n.id));
        const devices = this.state.showAllDevices ? allDevices : allDevices.filter(d => d.named);
        const dark = this.props.oContext.themeType === 'dark';
        const { learn, calibrate } = this.state;
        return (
            <Box
                sx={{ width: '100%' }}
                data-testid="espresense-floorplan-root"
            >
                {!this.props.alive && (
                    <Alert
                        severity="warning"
                        sx={{ mb: 1 }}
                    >
                        {t('fpNotAlive')}
                    </Alert>
                )}
                {this.state.error && (
                    <Alert
                        severity="error"
                        sx={{ mb: 1 }}
                        onClose={() => this.setState({ error: undefined })}
                    >
                        {this.state.error}
                    </Alert>
                )}
                <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mb: 1 }}
                    data-testid="instant-changes"
                >
                    {t('fpInstant')}
                </Typography>
                {this.renderPointDialog()}
                {this.renderRemoveDialog()}
                {calibrate && (
                    <CalibrateDialog
                        key={`${calibrate.device}.${calibrate.room}`}
                        deviceName={this.state.deviceNames[calibrate.device] ?? calibrate.device}
                        roomName={this.state.nodeNames[calibrate.room] ?? calibrate.room}
                        panel={this.state.panelRooms.includes(calibrate.room)}
                        info={this.state.calibrations.find(
                            c => c.device === calibrate.device && c.room === calibrate.room,
                        )}
                        error={calibrate.error}
                        onStart={target => void this.startCalibration(target)}
                        onClose={() => this.setState({ calibrate: undefined })}
                        t={this.tr}
                    />
                )}
                {learn && this.state.learnOpen ? (
                    this.renderWizard(
                        learn,
                        nodes,
                        allDevices.filter(d => d.named),
                    )
                ) : (
                    <>
                        {this.props.alive && !this.state.sketchDraft && this.renderLearnBar()}
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 1 }}>
                            <Typography variant="body2">{t(learn?.enabled ? 'fpIntroLevels' : 'fpIntro')}</Typography>
                            <FormControlLabel
                                control={
                                    <Switch
                                        size="small"
                                        checked={this.pairsShown}
                                        onChange={e => this.setView({ showPairs: e.target.checked })}
                                    />
                                }
                                label={t('fpShowPairs')}
                            />
                            <FormControlLabel
                                control={
                                    <Switch
                                        size="small"
                                        checked={this.state.moveNodes}
                                        onChange={e => this.setState({ moveNodes: e.target.checked })}
                                    />
                                }
                                label={t('fpMoveNodes')}
                                data-testid="move-nodes"
                            />
                            <Button
                                size="small"
                                onClick={() => void this.load()}
                            >
                                {t('fpReload')}
                            </Button>
                            <Box sx={{ display: 'flex', gap: 1, fontSize: 12 }}>
                                {!learn?.enabled && (
                                    <>
                                        <span style={{ color: deviationColor.good }}>■ &lt;15%</span>
                                        <span style={{ color: deviationColor.warn }}>■ &lt;35%</span>
                                        <span style={{ color: deviationColor.bad }}>■ ≥35%</span>
                                    </>
                                )}
                                <span style={{ color: deviationColor.none }}>┄ {t('fpNoMeasurement')}</span>
                            </Box>
                        </Box>
                        {!this.state.houseDraft && (
                            <SketchBar
                                sketch={this.state.sketch}
                                draft={this.state.sketchDraft}
                                visible={this.state.sketchVisible}
                                busy={this.state.sketchBusy}
                                onVisible={sketchVisible => this.setView({ sketchVisible })}
                                onFile={file => void this.editSketch(file)}
                                onEdit={() => this.setState({ sketchDraft: this.state.sketch, placingNode: undefined })}
                                onChange={this.changeSketch}
                                onFix={() => void this.fixSketch()}
                                onCancel={() => this.setState({ sketchDraft: undefined })}
                                onRemove={() => void this.removeSketch()}
                                t={t}
                            />
                        )}
                        {!this.state.sketchDraft && (
                            <HouseBar
                                status={this.state.house}
                                draft={this.state.houseDraft}
                                visible={this.state.houseVisible}
                                busy={this.state.houseBusy}
                                loadChoices={this.houseChoices}
                                onSelect={choice => void this.houseCommand('houseSelect', { ...choice })}
                                onVisible={houseVisible => this.setView({ houseVisible })}
                                onDraft={houseDraft => this.setState({ houseDraft, placingNode: undefined })}
                                onFix={() => void this.houseCommand('housePlace', { ...this.state.houseDraft })}
                                onRemove={() => void this.houseCommand('houseRemove', { remove: true })}
                                onOptions={change => void this.houseCommand('houseOptions', { ...change })}
                                learned={!!learn?.usable}
                                t={this.tr}
                            />
                        )}
                        {/* "Place" in the table below scrolls up to here */}
                        <div ref={this.planRef} />
                        {this.renderFloorSelect(devices.filter(d => d.pos))}
                        {this.state.placingNode && (
                            <Alert
                                severity="info"
                                sx={{ mb: 1, alignItems: 'center' }}
                                action={
                                    <Button
                                        color="inherit"
                                        onClick={() => this.setState({ placingNode: undefined })}
                                    >
                                        {t('fpSketchCancel')}
                                    </Button>
                                }
                                data-testid="placing"
                            >
                                {this.tr('fpPlaceHint', { name: this.receiverName(this.state.placingNode) })}
                            </Alert>
                        )}
                        <FloorplanCanvas
                            house={this.state.houseDraft || this.state.houseVisible ? this.shownHouse() : undefined}
                            onMoveHouse={this.state.houseDraft ? this.moveHouse : undefined}
                            sketch={
                                this.state.sketchDraft ?? (this.state.sketchVisible ? this.state.sketch : undefined)
                            }
                            onChangeSketch={this.state.sketchDraft ? this.changeSketch : undefined}
                            nodes={this.onFloor(nodes)}
                            devices={this.onFloor(devices)}
                            points={this.state.learnPointsVisible ? this.shownPoints(learn) : []}
                            roomQuality={
                                learn && this.state.roomColors
                                    ? toRoomQuality(learn, this.tr, this.roomName, this.language)
                                    : undefined
                            }
                            lang={this.language}
                            onSelectPoint={id => this.setState({ learnPoint: id })}
                            measuredBetween={this.measuredBetween}
                            levelBetween={learn?.enabled ? this.levelBetween : undefined}
                            selectedNode={this.state.selectedNode}
                            selectedDevice={this.state.selectedDevice}
                            placingNode={this.state.placingNode}
                            showPairs={this.pairsShown}
                            dark={dark}
                            height={520}
                            onSelectNode={id => this.setState({ selectedNode: id })}
                            onSelectDevice={id => void this.selectDevice(id)}
                            onMoveNode={
                                this.state.moveNodes
                                    ? (id, x, y) => {
                                          const z = nodes.find(n => n.id === id)?.pos?.[2] ?? 0;
                                          this.writePosition(id, [x, y, z]);
                                      }
                                    : undefined
                            }
                            onPlaceNode={(id, x, y) => {
                                if (this.floors.length && this.floorOfNode(id) !== this.floor) {
                                    void this.moveToFloor(id, this.floor as string);
                                }
                                this.writePosition(id, [x, y, 0]);
                                this.setState({ placingNode: undefined, selectedNode: id });
                            }}
                            t={this.tr}
                        />
                        {learn && this.renderRoomQuality(learn)}
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1 }}>
                            {this.renderNodeTable(nodes)}
                            {this.renderDevicePanel(devices, allDevices.length, nodes)}
                        </Box>
                    </>
                )}
            </Box>
        );
    }
}
