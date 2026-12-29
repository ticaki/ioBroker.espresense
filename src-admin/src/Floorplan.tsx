import React from 'react';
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
import FloorplanCanvas, { NODE_PALETTE, type CanvasDevice, type CanvasNode } from './FloorplanCanvas';
import { cleanId, deviationColor, distance3, formatLevels, linkLevel, mean, roundCm, type Vec3 } from './geometry';
import {
    ask,
    formatNumber,
    learnDevice,
    learnedUsed,
    type CalibrationInfo,
    type LearnCheck,
    type LearnStatus,
} from './learn';
import HouseBar from './HouseBar';
import { elevationOf } from '../../src/lib/house-plan';
import { groupMarks } from '../../src/lib/same-mark';
import { PointHeight } from './HeightField';
import { learnGaps } from './learn-gaps';
import LearnWizard from './LearnWizard';
import { rateRoom, toRoomQuality } from './plan-data';
import PlanBase from './PlanBase';
import { qualityColor } from './PlanLegend';
import NumberInput from './NumberInput';
import RoomSelect from './RoomSelect';
import SketchBar from './SketchBar';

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

export default class Floorplan extends PlanBase {
    private readonly planRef = React.createRef<HTMLDivElement>();
    private areaBusy = false;

    protected pollMore(): void {
        void this.pollArea();
        if (this.state.calibrate || this.state.calibrations.some(c => c.status === 'running')) {
            void this.pollCalibrations();
        }
    }

    async componentDidMount(): Promise<void> {
        const mounted = super.componentDidMount();
        void this.pollCalibrations(true);
        await mounted;
    }

    /** The position of this device comes from what was learned, distances have no part in it. */
    private learnedFor(device: string | undefined): boolean {
        const { learn } = this.state;
        return !!learn && !!device && (learn.enabled || learn.devices.some(d => d.on && d.device === device));
    }

    private async pollArea(): Promise<void> {
        const device = this.state.selectedDevice;
        if (!device || !this.props.alive || !this.learnedFor(device)) {
            if (this.state.area) {
                this.setState({ area: undefined });
            }
            return;
        }
        if (this.areaBusy) {
            return;
        }
        this.areaBusy = true;
        try {
            const { area } = await ask<{ area?: { floor?: string; outlines: [number, number][][] } }>(
                this.socket,
                this.ns,
                'learnArea',
                { device },
            );
            if (this.mounted && this.state.selectedDevice === device) {
                this.setState({ area: area && { ...area, device } });
            }
        } catch {
            // the next request follows in a second
        }
        this.areaBusy = false;
    }

    /** What kind of receiver it is: an ESPresense node, an NSPanel or the model another firmware tells */
    private modelOf(id: string): string | undefined {
        const value = this.values[`${this.ns}.rooms.${id}.telemetry.firm`];
        const firm = typeof value === 'string' ? value : '';
        if (firm === 'nspanel') {
            return 'NSPanel';
        }
        if (this.state.panelRooms.includes(id)) {
            return !firm || firm === 'scanner' ? 'BLE-Scanner' : firm;
        }
        return firm ? `ESPresense · ${firm}` : undefined;
    }

    /** Lines between all receivers: they help to calibrate distances, with learned points they only cover the plan. */
    private get pairsShown(): boolean {
        const { showPairs, learn } = this.state;
        return showPairs ?? (!!learn && !learnedUsed(learn));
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

    /** Height above the zero level: only with it distances between floors are right. */
    private absolute(pos: Vec3, floor: string | undefined): Vec3 {
        return [pos[0], pos[1], pos[2] + elevationOf(this.state.house?.house, floor)];
    }

    /** Single points refine what was learned in the setup. What is switched on is only said here, not changed. */
    private renderLearnBar(): React.JSX.Element | null {
        const { learn } = this.state;
        if (!learn) {
            return null;
        }
        const count = learn.points.length;
        const recorded = count > 0 || learn.walks.length > 0;
        const used = learn.devices.filter(d => d.on).map(d => this.deviceName(d.device));
        return (
            <Paper
                variant="outlined"
                sx={{ p: 1, mb: 1, display: 'flex', alignItems: 'center', columnGap: 2, rowGap: 1, flexWrap: 'wrap' }}
            >
                <Button
                    variant="outlined"
                    sx={{ minHeight: 44, textTransform: 'none' }}
                    disabled={!learn.rooms.length || !!learn.walking || !!learn.testing}
                    onClick={() => {
                        this.setState({ learnOpen: true, placingNode: undefined, selectedNode: undefined });
                        void this.learnCommand('learnSession', {
                            step: 'record',
                            device: learnDevice(learn) ?? this.pointDevices[0]?.id,
                        });
                    }}
                    data-testid="learn-open"
                >
                    {this.getText('flTitle')}
                </Button>
                <Typography
                    variant="body2"
                    sx={{ flex: '1 1 260px' }}
                    data-testid="learn-state"
                >
                    {this.getText('flIntro')}{' '}
                    {recorded &&
                        (used.length || learn.enabled
                            ? this.tr('flUsedFor', { devices: used.join(', ') || this.getText('flAllDevices') })
                            : this.getText('flDisabled'))}
                </Typography>
                {recorded && (
                    <>
                        {count > 0 && (
                            <FormControlLabel
                                control={
                                    <Switch
                                        checked={this.state.learnPointsVisible}
                                        onChange={e => this.setView({ learnPointsVisible: e.target.checked })}
                                    />
                                }
                                label={`${this.getText('flShowPoints')} (${count})`}
                            />
                        )}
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
                                    device: this.deviceName(point.device),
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
                                            device: this.deviceName(o.device),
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

    /** Devices points can be recorded with: the chosen ones and those that have recordings */
    private get pointDevices(): { id: string; name: string }[] {
        const { learn } = this.state;
        const ids = new Set([
            ...this.selectedDevices.map(d => cleanId(d.id)),
            ...(learn?.devices.map(d => d.device) ?? []),
            ...(learn?.session ? [learn.session.device] : []),
        ]);
        if (!ids.size) {
            this.devices([])
                .filter(d => d.named)
                .forEach(d => ids.add(d.id));
        }
        return [...ids].map(id => ({ id, name: this.deviceName(id) }));
    }

    private renderWizard(learn: LearnStatus, nodes: (CanvasNode & { floor?: string })[]): React.JSX.Element {
        const t = this.tr;
        return (
            <LearnWizard
                lang={this.language}
                status={learn}
                devices={this.pointDevices}
                receiverName={this.receiverName}
                roomName={this.roomName}
                look={this.look}
                roomAtPlace={this.learnRoomAt}
                repeat={this.state.learnRepeat}
                walls={!!this.state.house?.walls}
                floor={this.floor}
                floorSelect={this.renderFloorSelect([], !!learn.recording || !!learn.pending)}
                onFloor={this.showFloor}
                floorName={this.floorName}
                onWalls={walls => this.houseCommand('houseOptions', { walls })}
                busy={this.state.learnBusy}
                furnitureAt={this.furnitureAt}
                onRepeat={learnRepeat => this.setState({ learnRepeat })}
                onSession={change => void this.learnCommand('learnSession', change)}
                command={this.learnCommand}
                check={this.learnCheck}
                onClose={() => {
                    this.setState({ learnOpen: false, learnRepeat: undefined });
                    void this.load();
                }}
                renderPlan={canvas => this.renderLearnPlan(this.onFloor(nodes), canvas)}
                t={t}
            />
        );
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
            .flatMap(r => {
                const rating = rateRoom(learn, r.id, t, this.roomName, this.language);
                return rating ? [{ id: r.id, name: this.roomName(r.id), rating }] : [];
            })
            .sort((a, b) => a.rating.share - b.rating.share);
        const conflicts = (learn.points ?? []).filter(p => p.conflict);
        const gaps = learnGaps(learn, id => rooms.find(r => r.id === id)?.rating);
        if (!rooms.length && !conflicts.length && !gaps.none.length && !gaps.thin.length) {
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
                        data-testid={`room-quality-${r.id}`}
                    >
                        <span style={{ color: r.rating.few ? '#9e9e9e' : qualityColor(r.rating.share) }}>■</span>
                        <span>
                            <b>{r.name}</b>: {r.rating.text}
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
                {(
                    [
                        ['untrained', 'flUntrained', gaps.none],
                        ['thin', 'flThin', gaps.thin],
                    ] as const
                )
                    .filter(([, , ids]) => ids.length)
                    .map(([id, text, ids]) => (
                        <Typography
                            key={id}
                            variant="body2"
                            sx={{ mt: 0.5 }}
                            data-testid={`room-quality-${id}`}
                        >
                            {t(text, { rooms: ids.map(this.roomName).join(', ') })}
                        </Typography>
                    ))}
            </Paper>
        );
    }

    private renderNodeTable(nodes: ReturnType<Floorplan['nodes']>): React.JSX.Element {
        const t = (k: string): string => this.getText(k);
        const { floors } = this;
        // with learned points the distances between receivers do not matter, the levels are shown unrated
        const levels = learnedUsed(this.state.learn);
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
                                void this.writePosition(n.id, p);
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
                                            {this.modelOf(n.id) && (
                                                <Typography
                                                    variant="caption"
                                                    color="text.secondary"
                                                    component="div"
                                                    data-testid={`node-model-${n.id}`}
                                                >
                                                    {this.modelOf(n.id)}
                                                </Typography>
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
        const learned = this.learnedFor(sel?.id);
        const distances = values && !learned;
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
                            avatar={
                                <img
                                    alt=""
                                    src={d.icon}
                                />
                            }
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
                            {sel.name}{' '}
                            {sel.pos
                                ? `· ${sel.pos.map((v, i) => `${'xyz'[i]} ${formatNumber(v, lang, 2, 2)}`).join(' · ')} · ±${sel.quality === undefined ? '? m' : metres(sel.quality)}`
                                : `· ${t('fpNoPosition')}`}
                        </Typography>
                        <Table size="small">
                            <TableHead>
                                <TableRow>
                                    <TableCell>{t('fpNode')}</TableCell>
                                    {distances && <TableCell>{t('fpMeasured')}</TableCell>}
                                    <TableCell>{t('fpFromPosition')}</TableCell>
                                    {values && <TableCell>RSSI (dBm)</TableCell>}
                                    {!learned && <TableCell />}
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
                                            {distances && <TableCell>{metres(m)}</TableCell>}
                                            <TableCell>{metres(fromPos)}</TableCell>
                                            {values && <TableCell>{rssi?.toFixed(0) ?? '–'}</TableCell>}
                                            {!learned && (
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
                                                                {running
                                                                    ? `${running.remaining} s`
                                                                    : t('fpCalibrate2m')}
                                                            </Button>
                                                        </span>
                                                    </Tooltip>
                                                </TableCell>
                                            )}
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
                            {learned ? t('fpAreaHint') : `${t('fpFromPositionHint')} ${t('fpCalibrate2mHint')}`}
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
        const used = learnedUsed(learn);
        const { area, selectedDevice } = this.state;
        const shownArea =
            area && area.device === selectedDevice && this.onFloor([area]).length ? area.outlines : undefined;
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
                        deviceName={this.deviceName(calibrate.device)}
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
                    this.renderWizard(learn, nodes)
                ) : (
                    <>
                        {this.props.alive && !this.state.sketchDraft && this.renderLearnBar()}
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 1 }}>
                            <Typography variant="body2">{t(used ? 'fpIntroLevels' : 'fpIntro')}</Typography>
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
                                {!used && (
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
                            devices={this.onFloor(devices).map(d =>
                                this.learnedFor(d.id) ? { ...d, distances: {}, quality: undefined } : d,
                            )}
                            area={shownArea}
                            points={this.state.learnPointsVisible ? this.shownPoints(learn) : []}
                            roomQuality={
                                learn && this.state.roomColors
                                    ? toRoomQuality(learn, this.tr, this.roomName, this.language)
                                    : undefined
                            }
                            lang={this.language}
                            onSelectPoint={id => this.setState({ learnPoint: id })}
                            measuredBetween={this.measuredBetween}
                            levelBetween={used ? this.levelBetween : undefined}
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
                                          void this.writePosition(id, [x, y, z]);
                                      }
                                    : undefined
                            }
                            onPlaceNode={this.placeNode}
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
