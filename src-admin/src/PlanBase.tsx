import type React from 'react';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';
import {
    floorView,
    insidePolygon,
    placeHouse,
    roomAt,
    type House,
    type HouseFloor,
    type HousePlacement,
} from '../../src/lib/house-plan';
import { iconUri } from '../../src/lib/device-looks';
import { NOT_HOME } from '../../src/lib/room-assignment';
import FloorplanCanvas, {
    type CanvasDevice,
    type CanvasNode,
    type CanvasPoint,
    type FloorplanCanvasProps,
} from './FloorplanCanvas';
import FloorSelect from './FloorSelect';
import { cleanId, formatPosition, parsePosition, roundCm, type Vec3 } from './geometry';
import {
    ask,
    learnDevice,
    NO_LOOK,
    type CalibrationInfo,
    type EnumInfo,
    type HouseChoice,
    type HouseStatus,
    type LearnPoint,
    type LearnStatus,
    type Look,
    type Looks,
    type Translate,
} from './learn';
import { toCanvasPoints, toRoomQuality, type LearnCanvas } from './plan-data';
import { setupTarget } from './setup-state';
import { deleteSketch, loadSketch, normalizePlacement, prepareImage, saveSketch, type Sketch } from './sketch';

/** Device chosen in the settings (native.selectedDevices) */
export interface SelectedDevice {
    /** as the receivers send it, e.g. phone:tim */
    id: string;
    name: string;
    entryRoom?: string;
}

/** Device heard lately, id as the receivers send it */
/** So far around its receiver a room is shown if nothing else is known of it (m) */
const AROUND_M = 3.5;

export interface KnownDevice {
    id: string;
    name: string;
    /** heard just now; there are no states that tell it of devices that are not chosen */
    received?: boolean;
}

export interface PlanState extends ConfigGenericState {
    /** bumped whenever cached state values changed, to re-render */
    revision: number;
    /** receivers and devices are read; before that some of them are known already, but not their places */
    loaded?: boolean;
    /** false = the adapter of the NSPanels is not installed, so there is no tab for them */
    panelsTab?: boolean;
    /** connected with the MQTT broker, undefined = the adapter did not answer yet */
    connected?: boolean;
    /** devices the adapter knows, chosen or not */
    known: KnownDevice[];
    /** icon and colour per device */
    looks?: Looks;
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
    /** where the selected device most likely lies, only if its position comes from what was learned */
    area?: { device: string; floor?: string; outlines: [number, number][][] };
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
type ViewSwitches = Partial<Pick<PlanState, (typeof VIEW_SWITCHES)[number]>>;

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
const NODE_STATES = [
    'roomEnum',
    'positionsArray',
    'status',
    'absorption',
    'rx_offset_rssi',
    'max_distance',
    'telemetry.firm',
];
const DEVICE_STATES = ['position', 'positionQuality', 'room', 'roomId', 'roomName'];

/** Middle of the range, a default for an empty plan. */
function center(values: number[]): number {
    return values.length ? (Math.min(...values) + Math.max(...values)) / 2 : 2.5;
}

/** Everything the floorplan and the setup have in common: what the adapter knows, its commands, the plan. */
export default abstract class PlanBase extends ConfigGeneric<ConfigGenericProps, PlanState> {
    protected values: Record<string, ioBroker.StateValue> = {};
    protected flushTimer: ReturnType<typeof setTimeout> | null = null;
    protected subscribed: string[] = [];
    protected deviceSubscription: string[] = [];
    protected mounted = false;
    protected pollTimer: ReturnType<typeof setInterval> | null = null;
    protected polling = false;
    protected pollCount = 0;
    /** number of the last command, older answers are out of date */
    protected learnCount = 0;

    constructor(props: ConfigGenericProps) {
        super(props);
        this.state = {
            ...this.state,
            revision: 0,
            known: [],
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
    protected setView(change: ViewSwitches): void {
        this.setState(change as PlanState);
        try {
            window.localStorage.setItem(VIEW_KEY, JSON.stringify({ ...storedView(), ...change }));
        } catch {
            // private mode or storage disabled: kept until the page is reloaded
        }
    }

    /**
     * Name of a receiver, the same everywhere. Its room may have got another name while learning: then both are called
     * the same.
     *
     * @param id its id
     * @returns its name
     */
    protected readonly receiverName = (id: string): string =>
        this.state.learn?.rooms.find(r => r.id === id)?.name ?? this.state.nodeNames[id] ?? id;

    protected get ns(): string {
        return `${this.props.oContext.adapterName}.${this.props.oContext.instance}`;
    }

    protected get socket(): ConfigGenericProps['oContext']['socket'] {
        return this.props.oContext.socket;
    }

    async componentDidMount(): Promise<void> {
        await super.componentDidMount();
        this.mounted = true;
        // a recording may be running: it belongs to the adapter, not to this page
        void this.pollLearn(true);
        this.pollTimer = setInterval(() => this.poll(), POLL_MS);
        document.addEventListener('visibilitychange', this.poll);
        await this.load();
    }

    componentDidUpdate(before: ConfigGenericProps): void {
        if (before.alive !== this.props.alive) {
            if (this.props.alive) {
                // e.g. restarted after saving: everything may be different
                void this.pollLearn();
                void this.load();
            } else {
                this.learnCount++;
                this.setState({ learn: undefined, connected: undefined });
            }
        }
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

    protected unsubscribe(): void {
        if (this.subscribed.length) {
            this.socket.unsubscribeState(this.subscribed, this.onStateChange);
            this.subscribed = [];
        }
        if (this.deviceSubscription.length) {
            this.socket.unsubscribeState(this.deviceSubscription, this.onStateChange);
            this.deviceSubscription = [];
        }
    }

    protected nameOf(obj: ioBroker.Object | undefined, fallback: string): string {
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

    protected async load(): Promise<void> {
        const ns = this.ns;
        void this.loadEnums();
        void this.loadKnown();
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
                loaded: true,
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

    protected onStateChange = (id: string, state: ioBroker.State | null | undefined): void => {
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

    protected async selectDevice(dev: string | undefined): Promise<void> {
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

    protected num(id: string): number | undefined {
        const v = this.values[`${this.ns}.${id}`];
        const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
        return Number.isFinite(n) ? n : undefined;
    }

    protected async write(id: string, val: ioBroker.StateValue): Promise<void> {
        const full = `${this.ns}.${id}`;
        try {
            await this.socket.setState(full, { val, ack: false });
            this.values[full] = val;
            this.setState({ revision: this.state.revision + 1 });
        } catch (e) {
            this.setState({ error: `${full}: ${String(e)}` });
        }
    }

    protected editSketch = async (file: File): Promise<void> => {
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

    protected changeSketch = (change: Partial<Sketch>): void => {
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

    /** Stores the sketch being edited, with a last change if there is one. */
    protected fixSketch = async (change?: Partial<Sketch>): Promise<void> => {
        const { sketch } = this.state;
        const draft = this.state.sketchDraft;
        const sketchDraft = draft && { ...draft, ...normalizePlacement({ ...draft, ...change }) };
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

    protected removeSketch = async (): Promise<void> => {
        this.setState({ sketchBusy: true });
        try {
            await deleteSketch(this.socket, this.ns, this.state.sketch?.file);
            this.setState({ sketch: undefined, sketchDraft: undefined, error: undefined });
        } catch (e) {
            this.setState({ error: `${this.getText('fpSketch')}: ${String(e)}` });
        }
        this.setState({ sketchBusy: false });
    };

    /** A receiver was put on the shown floor of the plan. */
    protected placeNode = (id: string, x: number, y: number): void => {
        if (this.floors.length && this.floorOfNode(id) !== this.floor) {
            void this.moveToFloor(id, this.floor as string);
        }
        this.setState({ selectedNode: id });
        // only with its place stored it is the turn of the next one
        void this.writePosition(id, [x, y, this.nodes().find(n => n.id === id)?.pos?.[2] ?? 0]).then(() =>
            this.setState({ placingNode: undefined }),
        );
    };

    protected writePosition(node: string, pos: Vec3): Promise<void> {
        return this.write(`rooms.${node}.positionsArray`, formatPosition(pos));
    }

    /** node ids: from objects and from states (a node may exist before its object is reloaded) */
    protected nodeIds(): string[] {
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

    protected nodes(): (CanvasNode & {
        absorption?: number;
        rxOffset?: number;
        maxDistance?: number;
        floor?: string;
    })[] {
        return this.nodeIds().map((id, color) => ({
            color,
            floor: this.floorOfNode(id),
            id,
            name: this.receiverName(id),
            pos: parsePosition(this.values[`${this.ns}.rooms.${id}.positionsArray`]),
            online: this.values[`${this.ns}.rooms.${id}.status`] === 'online',
            absorption: this.num(`rooms.${id}.absorption`),
            rxOffset: this.num(`rooms.${id}.rx_offset_rssi`),
            maxDistance: this.num(`rooms.${id}.max_distance`),
        }));
    }

    protected devices(nodeIds: string[]): (CanvasDevice & { named: boolean; floor?: string })[] {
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
        const configured = new Set(this.selectedDevices.map(d => cleanId(d.id)));
        return [...ids].sort().map(id => {
            const name = this.deviceName(id);
            const look = this.look(id);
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
            const shown = roomName ?? room;
            const quality = this.num(`devices.${id}.positionQuality`);
            return {
                id,
                name,
                color: look.color,
                icon: iconUri(look.icon, look.color),
                named: configured.has(id) || (name !== id && cleanId(name) !== id),
                // below 0 there is no position, the state keeps the last one
                pos:
                    quality !== undefined && quality < 0
                        ? undefined
                        : parsePosition(this.values[`${prefix}${id}.position`]),
                quality,
                room: shown === NOT_HOME ? this.tr('prAway') : shown,
                floor: this.floorOfDevice(text('roomId'), roomName, room),
                distances,
                outside: this.state.learn?.outside?.includes(id),
            };
        });
    }

    // ---------------------------------------------------------------- learned points and calibration

    /** Translation with {placeholders} */
    protected tr: Translate = (key, values = {}) =>
        Object.entries(values).reduce(
            (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
            this.getText(key),
        );

    protected roomName = (id: string): string =>
        this.state.learn?.rooms.find(r => r.id === id)?.name ??
        this.state.learnedRooms[id] ??
        this.state.nodeNames[id] ??
        id;

    protected poll = (): void => {
        if (document.visibilityState === 'hidden') {
            return;
        }
        this.pollCount++;
        // closed: now and then, the adapter checks the rooms again some seconds after every change (colours, marks)
        if (this.watching || !this.state.learn || this.pollCount % CLOSED_POLL_EVERY === 0) {
            void this.pollLearn();
        }
        this.pollMore();
    };

    /** The state of learning is shown: ask for it every second. */
    protected get watching(): boolean {
        return this.state.learnOpen;
    }

    /** What else has to be asked for regularly */
    protected pollMore(): void {}

    protected takeLearn(answer: LearnStatus & { panels?: string[] }): void {
        this.setState(state => ({
            // points, routes and walks are only sent if they changed
            learn: {
                ...answer,
                points: answer.points ?? state.learn?.points ?? [],
                walks: answer.walks ?? state.learn?.walks ?? [],
                notHome: answer.notHome ?? state.learn?.notHome ?? [],
                routes: answer.routes ?? state.learn?.routes ?? [],
                devices: answer.devices ?? [],
                tests: answer.tests ?? [],
            },
            connected: answer.connected,
            panelRooms: answer.panels ?? [],
            learnedRooms: {
                ...state.learnedRooms,
                ...Object.fromEntries(answer.rooms.filter(r => !r.receiver).map(r => [r.id, r.name])),
            },
        }));
    }

    protected learnRequest(data: Record<string, unknown> = {}): Record<string, unknown> {
        const { learn } = this.state;
        return {
            rev: learn?.rev,
            live: learn?.session?.step === 'check' || learn?.session?.step === 'enable',
            ...data,
            device: data.device ?? learn?.session?.device,
        };
    }

    protected async pollLearn(first = false): Promise<void> {
        if (this.polling || !this.props.alive || this.state.learnBusy) {
            return;
        }
        this.polling = true;
        const count = this.learnCount;
        try {
            const answer = await ask<LearnStatus>(this.socket, this.ns, 'learnGet', this.learnRequest());
            if (this.mounted && count === this.learnCount) {
                this.takeLearn(answer);
                if (first && (answer.recording || answer.pending || answer.interrupted)) {
                    this.setState({ learnOpen: true });
                }
            }
        } catch (e) {
            // the next request follows in a second; without a valid broker only the connection is known
            const { connected } = e as { connected?: boolean };
            if (this.mounted && connected !== undefined && connected !== this.state.connected) {
                this.setState({ connected });
            }
        }
        this.polling = false;
    }

    protected learnCommand = async (command: string, data: Record<string, unknown> = {}): Promise<boolean> => {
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
    protected suggestRoute = async (
        room: string,
        start: { x: number; y: number },
    ): Promise<[number, number][] | undefined> => {
        try {
            const answer = await ask<{ suggestion: { points: [number, number][] } }>(
                this.socket,
                this.ns,
                'routeSuggest',
                this.learnRequest({ room, floor: this.floor, x: start.x, y: start.y }),
            );
            return answer.suggestion.points;
        } catch (e) {
            if (this.mounted) {
                this.setState({ error: this.getText((e as Error).message) });
            }
            return undefined;
        }
    };

    /** The page asks whether to save, as with its own button. */
    protected saveSettings = (): void => this.props.onChange(undefined, null, undefined, true);

    /** Room or nearest receiver a device is at */
    protected whereIs = (device: string): string | undefined => {
        const { learn } = this.state;
        const value = (state: string): string | undefined => {
            const val = this.values[`${this.ns}.devices.${device}.${state}`];
            return typeof val === 'string' && val ? val : undefined;
        };
        const nearest = value('room');
        if (!nearest || nearest === NOT_HOME) {
            return undefined;
        }
        return (learn?.devices.some(d => d.device === device && d.on) && value('roomName')) || this.roomName(nearest);
    };

    /**
     * Shows another tab of the settings, the setup with one of its steps. The tabs follow the address of the page; if
     * it does not name them there is no way to do that.
     */
    protected get openTab(): ((tab: string, target?: typeof setupTarget) => void) | undefined {
        const parts = window.location.hash.split('/');
        return parts.length >= 3 && parts[1] === 'config'
            ? (tab, target) => {
                  setupTarget.step = target?.step;
                  setupTarget.notHome = target?.notHome;
                  parts[3] = tab;
                  window.location.hash = parts.join('/');
              }
            : undefined;
    }

    protected async loadEnums(): Promise<void> {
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

    protected chooseEnum = (id: string, value: string): void => {
        void this.write(`rooms.${id}.roomEnum`, value).then(() => setTimeout(() => void this.loadEnums(), 600));
    };

    protected houseCommand = async (command: string, data: Record<string, unknown>): Promise<boolean> => {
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

    protected houseChoices = async (): Promise<HouseChoice[] | undefined> => {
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

    protected moveToFloor = async (receiver: string, floor: string): Promise<void> => {
        if (await this.houseCommand('houseReceiver', { receiver, floor })) {
            this.setState({ floor, selectedNode: receiver });
            // learned rooms may have got another receiver
            await this.load();
            await this.pollLearn();
        }
    };

    protected placedHouse: { key: string; house: House } | undefined;

    /** Floors of the plan, empty if there is only one. */
    protected get floors(): HouseFloor[] {
        const { house, houseDraft } = this.state;
        const floors = house?.placement || houseDraft ? house?.house?.floors : undefined;
        return floors && floors.length > 1 ? floors : [];
    }

    /** The floor that is shown. */
    protected get floor(): string | undefined {
        const { house, floor } = this.state;
        return this.floors.some(f => f.id === floor) ? floor : house?.house?.base;
    }

    protected floorOfNode(id: string): string | undefined {
        const { house } = this.state;
        const floor = house?.receivers?.[id];
        return this.floors.some(f => f.id === floor) ? floor : house?.house?.base;
    }

    /**
     * Floor of the room in which a device is; undefined while it is away
     *
     * @param room id below rooms.
     */
    protected floorOfRoom(room: string): string | undefined {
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
    protected floorOfDevice(area?: string, name?: string, room?: string): string | undefined {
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

    protected showFloor = (floor: string | undefined): void => {
        if (floor && floor !== this.floor) {
            this.setState({ floor });
        }
    };

    protected floorName = (floor: string | undefined): string => this.floors.find(f => f.id === floor)?.name ?? '';

    protected renderFloorSelect(devices: { floor?: string }[] = [], disabled = false): React.JSX.Element | null {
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

    /** The shown floor of the plan at its place, or where it is being moved to. The same object as long as nothing changes. */
    protected shownHouse(): House | undefined {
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

    protected houseMoveStart: HousePlacement | undefined;
    protected moveHouse = (dx: number, dy: number, start: boolean): void => {
        if (start) {
            this.houseMoveStart = this.state.houseDraft;
        }
        const from = this.houseMoveStart;
        if (from) {
            this.setState({ houseDraft: { ...from, x: roundCm(from.x + dx), y: roundCm(from.y + dy) } });
        }
    };

    /** Devices chosen in the settings, also if they are not saved yet */
    protected get selectedDevices(): SelectedDevice[] {
        const value: unknown = (this.props.data as Record<string, unknown> | undefined)?.selectedDevices;
        return Array.isArray(value)
            ? (value as SelectedDevice[]).filter(d => d && typeof d.id === 'string' && !!d.id)
            : [];
    }

    /** The same name everywhere: the chosen one, else the one the receivers send. */
    protected deviceName = (id: string): string => {
        const own = (devices: KnownDevice[]): string | undefined => devices.find(d => cleanId(d.id) === id)?.name;
        return own(this.selectedDevices) || own(this.state.known) || this.state.deviceNames[id] || id;
    };

    /** The same icon and colour everywhere */
    protected look = (id: string): Look => {
        const { looks } = this.state;
        return looks?.looks.find(l => l.device === id) ?? looks?.proposals.find(l => l.device === id) ?? NO_LOOK;
    };

    /** Devices that were heard lately and their icons and colours. */
    protected async loadKnown(): Promise<void> {
        if (!this.props.alive) {
            return;
        }
        try {
            const list = await ask<{ label: string; value: string; received?: boolean }[]>(
                this.socket,
                this.ns,
                'getDevices',
                {
                    get: true,
                },
            );
            const known = (Array.isArray(list) ? list : [])
                .filter((d, i, all) => all.findIndex(o => o.value === d.value) === i)
                .map(d => ({ id: d.value, name: d.label || d.value, received: d.received }));
            const selected = this.selectedDevices;
            const looks = await ask<Looks>(this.socket, this.ns, 'lookGet', {
                // colours are proposed in this order: the chosen devices get the ones that are easiest to tell apart
                devices: [...selected, ...known.filter(k => !selected.some(d => d.id === k.id))].map(d => ({
                    device: d.id,
                    name: d.name,
                })),
            });
            if (this.mounted) {
                this.setState({ known, looks });
            }
        } catch {
            // not connected yet, the next attempt follows
        }
    }

    protected saveLook = async (id: string, change: Partial<Look>): Promise<void> => {
        try {
            const looks = await ask<Looks>(this.socket, this.ns, 'lookSave', {
                device: id,
                name: this.deviceName(cleanId(id)),
                ...change,
            });
            if (this.mounted) {
                this.setState(state => ({
                    looks: { ...looks, proposals: state.looks?.proposals ?? [] },
                    error: undefined,
                }));
            }
        } catch (e) {
            if (this.mounted) {
                this.setState({ error: this.getText((e as Error).message) });
            }
        }
    };

    /**
     * Learned points on the shown floor; the colours stay the same on all floors.
     *
     * @param learn state of learning
     * @param device only the points recorded with this device
     */
    protected shownPoints(learn: LearnStatus | undefined, device?: string): CanvasPoint[] {
        const on = new Set(
            learn?.points
                .filter(p => p.floor === undefined || p.floor === this.floor)
                .filter(p => !device || p.device === device)
                .map(p => p.id),
        );
        return learn
            ? toCanvasPoints(learn, this.tr, this.roomName, this.deviceName, this.look, this.language).filter(p =>
                  on.has(p.id),
              )
            : [];
    }

    protected get language(): string {
        return this.props.oContext.systemConfig?.language ?? 'en';
    }

    /**
     * What the plan shows while a walk is prepared or running: the room, without its outline what is known of it.
     *
     * @param room learned room
     * @param canvas what else is drawn
     */
    protected focusOf(room: string, canvas: LearnCanvas): FloorplanCanvasProps['focus'] {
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
        if (points.length < 3) {
            // nothing drawn yet: the room is around its receiver
            const own = learn?.rooms.find(r => r.id === room)?.enumId;
            const here = (id: string): boolean =>
                id === room || (!!own && !!learn?.receivers.some(r => r.id === id && r.enumId === own));
            for (const { id, pos } of this.nodes()) {
                if (pos && here(id)) {
                    points.push([pos[0] - AROUND_M, pos[1] - AROUND_M], [pos[0] + AROUND_M, pos[1] + AROUND_M]);
                }
            }
        }
        return { key: `${room} points`, points };
    }

    protected renderLearnPlan(nodes: CanvasNode[], { focusRoom, ...canvas }: LearnCanvas): React.JSX.Element {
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
                    learn?.recording || learn?.pending || learn?.interrupted || this.state.learnRepeat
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
    protected learnRoomAt = (x: number, y: number): { id?: string; name: string } | undefined => {
        const house = this.shownHouse();
        const room = house && roomAt(house, [x, y], this.floor);
        return room && { id: this.state.learn?.planRooms?.find(r => r.id === room.id)?.room, name: room.name };
    };

    /** What is on the shown floor; without a known floor it is shown on all of them. */
    protected onFloor<T extends { floor?: string }>(items: T[]): T[] {
        return items.filter(i => i.floor === undefined || i.floor === this.floor);
    }

    /** The highest furniture of the floor plan at a place, e.g. the bed a point lies on. */
    protected furnitureAt = (x: number, y: number): { name: string; height: number } | undefined => {
        const found = this.shownHouse()
            ?.furniture?.filter(f => insidePolygon([x, y], f.points))
            .sort((a, b) => b.height - a.height)[0];
        return found && { name: found.name || found.type.replace(/_/g, ' '), height: found.height };
    };
}
