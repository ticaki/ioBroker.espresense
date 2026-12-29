import type { Translate, Look } from './learn';
import type { Coordinates, GpsStates } from '../../src/lib/home-gps';
import type { ExitRoom, HomeInfo } from './presence-state';

/** Fields of the settings about who is at home */
export type PresenceSetting = 'entrances' | 'homeStates' | 'insideSeconds';

/** How a device tells that its user is at home */
export type StateKind = 'boolean' | 'gps';

/** What the page about who is at home gets to know and may do */
export interface PresenceModel {
    t: Translate;
    lang: string;
    alive: boolean;
    /** fields of the settings, saved or not */
    settings: Record<string, unknown>;
    /** what the adapter uses */
    saved: Record<string, unknown>;
    change: (name: PresenceSetting, value: unknown) => void;
    save: () => void;
    /** ids as the receivers send them and as in ioBroker */
    devices: { id: string; key: string; name: string }[];
    look: (key: string) => Look;
    /** undefined = the adapter did not answer yet */
    rooms?: ExitRoom[];
    /** seconds recorded outside; undefined = the adapter did not answer yet */
    outside?: number;
    /** room a device is shown in */
    whereIs: (key: string) => string | undefined;
    ask: () => Promise<HomeInfo>;
    /** the buttons in ioBroker, missing as long as the device was never received */
    button: (key: string, home: boolean) => string | undefined;
    press: (key: string, home: boolean) => void;
    error?: string;
    /** state of any adapter: calls back at once and with every change, the result ends that */
    watch: (id: string, onValue: (value: ioBroker.StateValue | undefined) => void) => () => void;
    stateName: (id: string) => Promise<string>;
    /** dialog to choose a state, only those that fit if they are limited */
    renderPicker: (
        title: string,
        onPick: (id: string) => void,
        onClose: () => void,
        only?: StateKind,
    ) => React.JSX.Element;
    /** the position a chosen state belongs to, undefined if a part is missing */
    gpsStates: (id: string) => Promise<GpsStates | undefined>;
    /** where home is by the settings of ioBroker, undefined if that is not set */
    homePosition: () => Promise<Coordinates | undefined>;
    /** missing if the page cannot do that */
    openSetup?: () => void;
}
