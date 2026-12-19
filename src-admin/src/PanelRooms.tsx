import type React from 'react';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';
import { Alert, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { ask, type EnumInfo } from './learn';
import RoomSelect from './RoomSelect';

interface PanelRoomsState extends ConfigGenericState {
    enums?: EnumInfo;
    panels: string[];
    error?: string;
}

/** ioBroker room of every NSPanel, the same states as in the floorplan. */
export default class PanelRooms extends ConfigGeneric<ConfigGenericProps, PanelRoomsState> {
    private timer: ReturnType<typeof setInterval> | null = null;
    private mounted = false;
    private loading = false;

    constructor(props: ConfigGenericProps) {
        super(props);
        this.state = { ...this.state, panels: [] };
    }

    private get ns(): string {
        return `${this.props.oContext.adapterName}.${this.props.oContext.instance}`;
    }

    async componentDidMount(): Promise<void> {
        await super.componentDidMount();
        this.mounted = true;
        await this.load();
        // the floorplan and scripts can change it too
        this.timer = setInterval(() => void this.load(), 5000);
    }

    componentWillUnmount(): void {
        this.mounted = false;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        super.componentWillUnmount();
    }

    private async load(): Promise<void> {
        if (!this.props.alive || this.loading) {
            return;
        }
        this.loading = true;
        try {
            const { socket } = this.props.oContext;
            const enums = await ask<EnumInfo>(socket, this.ns, 'roomEnums', { get: true });
            const { panels } = await ask<{ panels: string[] }>(socket, this.ns, 'calibrateGet', { get: true });
            if (this.mounted) {
                this.setState({ enums, panels });
            }
        } catch {
            // the next attempt follows
        }
        this.loading = false;
    }

    private async choose(id: string, value: string): Promise<void> {
        try {
            await this.props.oContext.socket.setState(`${this.ns}.rooms.${id}.roomEnum`, { val: value, ack: false });
            this.setState({ error: undefined });
            setTimeout(() => void this.load(), 600);
        } catch (e) {
            this.setState({ error: String(e) });
        }
    }

    renderItem(): React.JSX.Element {
        const t = (k: string): string => this.getText(k);
        const { enums, panels, error } = this.state;
        return (
            <div data-testid="panel-rooms">
                <Typography variant="body2">{t('frHint')}</Typography>
                {error && <Alert severity="error">{error}</Alert>}
                {!this.props.alive && <Alert severity="warning">{t('fpNotAlive')}</Alert>}
                {this.props.alive && !panels.length && <Alert severity="info">{t('frNoPanels')}</Alert>}
                {panels.length > 0 && (
                    <Table size="small">
                        <TableHead>
                            <TableRow>
                                <TableCell>{t('panelsRoomName')}</TableCell>
                                <TableCell>{t('frRoom')}</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {panels.map(id => (
                                <TableRow key={id}>
                                    <TableCell>{id}</TableCell>
                                    <TableCell>
                                        <RoomSelect
                                            id={id}
                                            enums={enums}
                                            onChoose={(receiver, value) => void this.choose(receiver, value)}
                                            t={t}
                                        />
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
            </div>
        );
    }
}
