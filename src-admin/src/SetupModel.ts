import type React from 'react';
import type { HousePlacement } from '../../src/lib/house-plan';
import type { CanvasNode } from './FloorplanCanvas';
import type {
    DeviceUse,
    EnumInfo,
    HouseChoice,
    HouseStatus,
    LearnStatus,
    Look,
    Looks,
    PlanRoom,
    Translate,
} from './learn';
import type { LearnCanvas } from './plan-data';
import type { KnownDevice, SelectedDevice } from './PlanBase';
import type { SetupFacts } from './setup-state';
import type { Sketch } from './sketch';

export type SetupNode = CanvasNode & { floor?: string };

/** Fields of the settings the setup shows */
export type SettingName = 'MQTTUseServer' | 'MQTTServerIp' | 'MQTTServerPort' | 'MQTTUsername' | 'MQTTPassword';

/** What the steps of the setup get to know and may do */
export interface SetupModel {
    t: Translate;
    lang: string;
    facts: SetupFacts;
    learn?: LearnStatus;
    /** receivers and their places are read */
    loaded: boolean;
    /** the tab of the NSPanels is there, it needs their adapter */
    panelsTab: boolean;
    busy: boolean;
    /** why the last command failed */
    error?: string;
    clearError: () => void;

    /** fields of the settings, stored with "Save" */
    setting: (name: SettingName) => unknown;
    change: (name: SettingName, value: unknown) => void;
    /** one of these settings is changed and not saved yet */
    unsaved: (...names: (SettingName | 'selectedDevices')[]) => boolean;
    save: () => void;
    /** a free port for the built-in broker */
    suggestPort: () => Promise<number | undefined>;
    /** the port in the settings may be replaced by a free one, see broker-port.ts */
    mayProposePort: (typed: boolean) => boolean;

    /** devices in the settings, saved or not */
    selected: SelectedDevice[];
    select: (devices: SelectedDevice[]) => Promise<void>;
    known: KnownDevice[];
    looks?: Looks;
    look: (device: string) => Look;
    saveLook: (device: string, change: Partial<Look>) => Promise<void>;
    deviceName: (id: string) => string;
    /** room or nearest receiver a device is at */
    whereIs: (device: string) => string | undefined;

    /** devices that can be learned, cleaned ids */
    devices: { id: string; name: string }[];
    /** the one that is being learned */
    device?: string;
    use?: DeviceUse;

    nodes: SetupNode[];
    receiverName: (id: string) => string;
    roomName: (id: string) => string;
    enums?: EnumInfo;
    chooseEnum: (id: string, value: string) => void;
    command: (command: string, data?: Record<string, unknown>) => Promise<boolean>;
    suggestRoute: (room: string, start: { x: number; y: number }) => Promise<[number, number][] | undefined>;

    house?: HouseStatus;
    houseDraft?: HousePlacement;
    houseBusy: boolean;
    houseChoices: () => Promise<HouseChoice[] | undefined>;
    houseCommand: (command: string, data: Record<string, unknown>) => Promise<boolean>;
    setHouseDraft: (draft: HousePlacement | undefined) => void;
    floor?: string;
    floorName: (floor: string | undefined) => string;
    floorSelect: React.JSX.Element | null;
    showFloor: (floor: string | undefined) => void;
    planRoomOf: (room: string) => PlanRoom | undefined;

    sketch?: Sketch;
    sketchDraft?: Sketch;
    sketchBusy: boolean;
    editSketch: (file: File) => Promise<void>;
    /** the stored image once more, to set its scale */
    openSketch: () => void;
    fixSketch: (change: Partial<Sketch>) => Promise<void>;
    cancelSketch: () => void;
    /** all placed receivers move along when the scale changes */
    scaleReceivers: (factor: number) => void;
    removeSketch: () => Promise<void>;

    placingNode?: string;
    setPlacing: (id: string | undefined) => void;
    setHeight: (id: string, z: number) => void;
    /** plan on which the receivers are placed */
    renderPlacing: (height: number, canvas?: LearnCanvas) => React.JSX.Element;
    /** plan for a walk */
    renderPlan: (canvas: LearnCanvas) => React.JSX.Element;

    /** an entrance is set up, saved or not: it matters who is at home */
    entrances: boolean;
    /** shows the tab about who is at home, missing if the page cannot do that */
    openPresence?: () => void;
    /** shows the tab with the position of the devices */
    openPlan?: () => void;
}
