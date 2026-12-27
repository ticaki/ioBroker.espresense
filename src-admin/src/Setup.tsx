import type React from 'react';
import { Box } from '@mui/material';
import { mayProposePort } from './broker-port';
import FloorplanCanvas from './FloorplanCanvas';
import { cleanId, roundCm } from './geometry';
import { ask, type DeviceUse } from './learn';
import type { LearnCanvas } from './plan-data';
import PlanBase from './PlanBase';
import { entranceBegun } from './presence-state';
import { setupRooms, type MapKind, type SetupFacts } from './setup-state';
import type { SetupModel } from './SetupModel';
import SetupSteps from './SetupSteps';

/** The nearest receiver of a device is shown even if nothing else asks for the devices */
const DEVICES_EVERY = 5;

/** Adapter that brings the NSPanels, without it their tab is hidden */
const PANEL_ADAPTER = 'nspanel-lovelace-ui';

/** Guided setup: from the connection to the final test. What is done is seen from what the adapter knows. */
export default class Setup extends PlanBase {
    async componentDidMount(): Promise<void> {
        await super.componentDidMount();
        try {
            // the tab of the NSPanels is only shown with their adapter, see showByAdapters in jsonConfig.json
            const adapter = await this.socket.getObject(`system.adapter.${PANEL_ADAPTER}`);
            this.setState({ panelsTab: !!adapter });
        } catch {
            // not known: the hint stays
        }
    }

    protected get watching(): boolean {
        return true;
    }

    protected pollMore(): void {
        // devices and receivers appear while this is open
        if (this.pollCount % DEVICES_EVERY === 0) {
            void this.loadKnown();
            const { learn } = this.state;
            if (learn && learn.receivers.some(r => !this.state.nodeNames[r.id])) {
                void this.load();
            }
        }
    }

    /** Devices that can be learned: the chosen ones, without a choice those that have a name */
    private get learnDevices(): { id: string; name: string }[] {
        const saved = (this.props.originalData as Record<string, unknown> | undefined)?.selectedDevices;
        const chosen = Array.isArray(saved) ? (saved as { id?: unknown }[]).filter(d => typeof d?.id === 'string') : [];
        const ids = chosen.length
            ? chosen.map(d => cleanId(d.id as string))
            : this.devices([])
                  .filter(d => d.named)
                  .map(d => d.id);
        return [...new Set(ids)].map(id => ({ id, name: this.deviceName(id) }));
    }

    /** The device that is being learned */
    private get device(): string | undefined {
        const { learn } = this.state;
        const running = learn?.walking?.device ?? learn?.testing?.device;
        const devices = this.learnDevices;
        const last = learn?.session?.device;
        return running ?? (devices.some(d => d.id === last) ? last : (devices[0]?.id ?? last));
    }

    protected learnRequest(data: Record<string, unknown> = {}): Record<string, unknown> {
        return { ...super.learnRequest(data), device: data.device ?? this.device, live: false };
    }

    private get map(): MapKind | undefined {
        const { house, houseDraft, sketch, sketchDraft, learn } = this.state;
        if (house?.house && (house.placement || houseDraft)) {
            return 'house';
        }
        if (sketch || sketchDraft) {
            return 'image';
        }
        // the question was answered, or there are recordings from before
        const answered = !!learn?.session && learn.session.step !== 'prepare';
        return answered || learn?.walks.length || learn?.points.length ? 'none' : undefined;
    }

    private facts(use: DeviceUse | undefined): SetupFacts {
        const { learn, connected } = this.state;
        const saved = (this.props.originalData as Record<string, unknown> | undefined)?.selectedDevices;
        const chosen = Array.isArray(saved) && saved.length > 0;
        return {
            alive: this.props.alive,
            connected,
            receivers: this.nodes().map(n => ({
                id: n.id,
                name: n.name,
                online: n.online,
                placed: !!n.pos,
                offMap: learn?.receivers.some(r => r.id === n.id && r.offMap),
            })),
            // an installation from before the setup may go on without a choice
            chosen: chosen || !!learn?.walks.length || !!learn?.points.length,
            map: this.map,
            learn,
            rooms: learn ? setupRooms(learn, use, this.receiverName) : [],
            use,
            tests: learn?.tests.filter(test => test.device === use?.device) ?? [],
            devices: chosen ? this.learnDevices.map(d => d.id) : use ? [use.device] : [],
        };
    }

    private change = (name: string, value: unknown): void => void this.onChange(name, value);

    private suggestPort = async (): Promise<number | undefined> => {
        try {
            const { MQTTServerPort: port } = this.props.data as Record<string, unknown>;
            const options = await ask<{ value: number }[]>(this.socket, this.ns, 'suggestPort', {
                useServer: true,
                port,
            });
            return Array.isArray(options) ? options[0]?.value : undefined;
        } catch {
            return undefined;
        }
    };

    private setHeight = (id: string, z: number): void => {
        const pos = this.nodes().find(n => n.id === id)?.pos;
        if (pos) {
            void this.writePosition(id, [pos[0], pos[1], roundCm(z)]);
        }
    };

    private renderPlacing = (height: number, canvas: LearnCanvas = {}): React.JSX.Element => {
        const { focusRoom: _none, ...rest } = canvas;
        return (
            <FloorplanCanvas
                sketch={this.state.sketchDraft ?? (this.shownHouse() ? undefined : this.state.sketch)}
                house={this.shownHouse()}
                onMoveHouse={this.state.houseDraft ? this.moveHouse : undefined}
                nodes={this.onFloor(this.nodes())}
                devices={[]}
                lang={this.language}
                measuredBetween={() => undefined}
                showPairs={false}
                dark={this.props.oContext.themeType === 'dark'}
                height={height}
                fixedHeight
                plain
                selectedNode={this.state.selectedNode}
                placingNode={this.state.placingNode}
                onSelectNode={selectedNode => this.setState({ selectedNode })}
                onSelectDevice={() => {}}
                onMoveNode={(id, x, y) =>
                    this.writePosition(id, [x, y, this.nodes().find(n => n.id === id)?.pos?.[2] ?? 0])
                }
                onPlaceNode={this.placeNode}
                t={this.tr}
                {...rest}
            />
        );
    };

    private get model(): SetupModel {
        const { state } = this;
        const { learn } = state;
        const device = this.device;
        const use = learn?.devices.find(d => d.device === device);
        const nodes = this.nodes();
        const { openTab } = this;
        return {
            t: this.tr,
            lang: this.language,
            facts: this.facts(use),
            learn,
            loaded: !!state.loaded,
            panelsTab: state.panelsTab !== false,
            busy: state.learnBusy,
            error: state.error,
            clearError: () => this.setState({ error: undefined }),
            setting: name => (this.props.data as Record<string, unknown>)[name],
            change: this.change,
            unsaved: (...names) => {
                // the page does not take back its own mark after saving
                const [now, saved] = [this.props.data, this.props.originalData] as (
                    Record<string, unknown> | undefined
                )[];
                return names.some(name => JSON.stringify(now?.[name]) !== JSON.stringify(saved?.[name]));
            },
            save: this.saveSettings,
            suggestPort: this.suggestPort,
            mayProposePort: typed =>
                mayProposePort(
                    this.props.data as Record<string, unknown> | undefined,
                    this.props.originalData as Record<string, unknown> | undefined,
                    typed,
                ),
            selected: this.selectedDevices,
            select: async devices => {
                const before = this.selectedDevices.length;
                await this.onChange('selectedDevices', devices);
                if (devices.length !== before) {
                    void this.loadKnown();
                }
            },
            known: state.known,
            looks: state.looks,
            look: this.look,
            saveLook: this.saveLook,
            deviceName: this.deviceName,
            whereIs: this.whereIs,
            devices: this.learnDevices,
            device,
            use,
            nodes,
            receiverName: this.receiverName,
            roomName: this.roomName,
            enums: state.enums,
            chooseEnum: this.chooseEnum,
            command: this.learnCommand,
            suggestRoute: this.suggestRoute,
            house: state.house,
            houseDraft: state.houseDraft,
            houseBusy: state.houseBusy,
            houseChoices: this.houseChoices,
            houseCommand: this.houseCommand,
            setHouseDraft: houseDraft => this.setState({ houseDraft }),
            floor: this.floor,
            floorName: this.floorName,
            floorSelect: this.renderFloorSelect(),
            showFloor: this.showFloor,
            planRoomOf: room => learn?.planRooms?.find(p => p.room === room),
            sketch: state.sketch,
            sketchDraft: state.sketchDraft,
            sketchBusy: state.sketchBusy,
            editSketch: this.editSketch,
            openSketch: () => this.setState({ sketchDraft: state.sketch, placingNode: undefined }),
            fixSketch: this.fixSketch,
            cancelSketch: () => this.setState({ sketchDraft: undefined }),
            scaleReceivers: factor => {
                for (const { id, pos } of nodes) {
                    if (pos) {
                        void this.writePosition(id, [roundCm(pos[0] * factor), roundCm(pos[1] * factor), pos[2]]);
                    }
                }
            },
            removeSketch: this.removeSketch,
            placingNode: state.placingNode,
            setPlacing: placingNode => {
                if (nodes.some(n => n.id === placingNode && n.pos)) {
                    this.showFloor(this.floorOfNode(placingNode as string));
                }
                this.setState({ placingNode, selectedNode: undefined });
            },
            setHeight: this.setHeight,
            renderPlacing: this.renderPlacing,
            renderPlan: canvas => this.renderLearnPlan(this.onFloor(nodes), canvas),
            entrances: [this.props.data, this.props.originalData].some(d =>
                entranceBegun(d as Record<string, unknown> | undefined),
            ),
            openPresence: openTab && (() => openTab('_presence')),
            openPlan: openTab && (() => openTab('_floorplan')),
        };
    }

    renderItem(): React.JSX.Element {
        return (
            <Box
                sx={{ width: '100%', maxWidth: 900 }}
                data-testid="espresense-setup"
            >
                <SetupSteps model={this.model} />
            </Box>
        );
    }
}
