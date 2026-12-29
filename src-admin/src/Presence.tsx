import type React from 'react';
import { Box } from '@mui/material';
import { DialogSelectID } from '@iobroker/gui-components';
import { coordinates, gpsStates, isCoordinate } from '../../src/lib/home-gps';
import { cleanId } from './geometry';
import { ask } from './learn';
import PlanBase from './PlanBase';
import { exitRooms, type HomeInfo } from './presence-state';
import type { PresenceModel } from './PresenceModel';
import PresencePage from './PresencePage';

/** Who is at home: the entrances, what else tells it, and how it is right now */
export default class Presence extends PlanBase {
    /** Learned rooms that are recognised without a recording, by means of the floor plan */
    private get computedRooms(): Set<string> {
        const { house, learn } = this.state;
        return new Set(
            house?.placement && !house.onlyPoints
                ? (learn?.planRooms ?? []).flatMap(p => (p.room ? [p.room] : []))
                : [],
        );
    }

    private button = (key: string, home: boolean): string | undefined =>
        // as in the adapter: without a room it was never received
        this.values[`${this.ns}.devices.${key}.room`] === undefined
            ? undefined
            : `${this.ns}.devices.${key}.${home ? 'setHome' : 'setAway'}`;

    private press = (key: string, home: boolean): void => {
        const id = this.button(key, home);
        if (id) {
            this.socket
                .setState(id, { val: true, ack: false })
                .then(() => this.setState({ error: undefined }))
                .catch((e: unknown) => this.setState({ error: `${id}: ${String(e)}` }));
        }
    };

    private watch: PresenceModel['watch'] = (id, onValue) => {
        const handler = (_id: string, state: ioBroker.State | null | undefined): void => onValue(state?.val);
        // the handler gets the value right away, but not if there is no such state
        this.socket
            .getState(id)
            .then(state => onValue(state?.val))
            .catch(() => onValue(undefined));
        void this.socket.subscribeState(id, handler);
        return () => this.socket.unsubscribeState(id, handler);
    };

    private stateName = async (id: string): Promise<string> => {
        try {
            return this.nameOf((await this.socket.getObject(id)) ?? undefined, id);
        } catch {
            return id;
        }
    };

    private gpsStates: PresenceModel['gpsStates'] = async id => {
        const folder = id.slice(0, id.lastIndexOf('.') + 1);
        return gpsStates(id, Object.values(await this.socket.getObjectViewSystem('state', folder, `${folder}\u9999`)));
    };

    private homePosition: PresenceModel['homePosition'] = async () => {
        const system = await this.socket.getObject('system.config');
        return coordinates(system?.common?.latitude, system?.common?.longitude);
    };

    private renderPicker: PresenceModel['renderPicker'] = (title, onPick, onClose, only) => {
        const { oContext } = this.props;
        return (
            <DialogSelectID
                imagePrefix={oContext.imagePrefix ?? '../..'}
                title={title}
                // the dialog remembers its search by this name: that for a door hides every position
                dialogName={`admin.${oContext.adapterName}.${only ?? 'state'}`}
                themeType={oContext.themeType}
                theme={oContext.theme}
                socket={this.socket}
                // the dialog takes either of them
                {...(only
                    ? {
                          filterFunc: (obj: ioBroker.Object) =>
                              obj?.type === 'state' &&
                              (only === 'gps' ? isCoordinate(obj) : obj.common?.type === 'boolean'),
                      }
                    : { types: 'state' as const })}
                onClose={onClose}
                onOk={value => {
                    const id = Array.isArray(value) ? value[0] : value;
                    if (id) {
                        onPick(id);
                    }
                    onClose();
                }}
            />
        );
    };

    private get model(): PresenceModel {
        const { learn } = this.state;
        const { openTab } = this;
        return {
            t: this.tr,
            lang: this.language,
            alive: this.props.alive,
            settings: (this.props.data ?? {}) as Record<string, unknown>,
            saved: (this.props.originalData ?? {}) as Record<string, unknown>,
            change: (name, value) => void this.onChange(name, value),
            save: this.saveSettings,
            devices: this.selectedDevices.map(d => ({
                id: d.id,
                key: cleanId(d.id),
                name: this.deviceName(cleanId(d.id)),
            })),
            look: this.look,
            rooms: learn && exitRooms(learn, this.receiverName, this.computedRooms),
            outside: learn?.notHome.reduce((sum, w) => sum + w.seconds, 0),
            whereIs: this.whereIs,
            ask: () => ask<HomeInfo>(this.socket, this.ns, 'presenceGet'),
            button: this.button,
            press: this.press,
            error: this.state.error,
            watch: this.watch,
            stateName: this.stateName,
            renderPicker: this.renderPicker,
            gpsStates: this.gpsStates,
            homePosition: this.homePosition,
            openSetup: openTab && (() => openTab('_setup', { step: 'rooms', notHome: true })),
        };
    }

    renderItem(): React.JSX.Element {
        return (
            <Box
                sx={{ width: '100%', maxWidth: 900 }}
                data-testid="espresense-presence"
            >
                <PresencePage model={this.model} />
            </Box>
        );
    }
}
