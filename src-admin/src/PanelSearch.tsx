import type React from 'react';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';
import {
    Alert,
    Box,
    Button,
    Checkbox,
    Chip,
    Paper,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Typography,
} from '@mui/material';

/** Answer of the adapter, see SearchResult in src/lib/panel-manager.ts */
interface SearchHit {
    id: string;
    name: string;
    kind: string;
    ambiguous: boolean;
    selectable: boolean;
    selected: boolean;
    panel: string;
    rssi: number;
    age: number;
}
interface SearchResult {
    active: boolean;
    remaining: number;
    hits: SearchHit[];
    unknown: number;
    panels: string[];
}
interface SelectedDevice {
    id: string;
    name: string;
    entryRoom?: string;
}
interface PanelSearchState extends ConfigGenericState {
    result?: SearchResult;
    marked: string[];
    /** number of devices added to the form */
    added: number;
    busy: boolean;
    error?: string;
}

const SEARCH_SECONDS = 300;
const POLL_MS = 2000;

/** Names that are the same in every language */
const PRODUCTS: Record<string, string> = {
    iBeacon: 'iBeacon',
    altBeacon: 'AltBeacon',
    eddy: 'Eddystone Beacon',
    onekey: 'OneKey',
    tile: 'Tile',
    itag: 'iTag',
    iTrack: 'iTrack',
    trackr: 'TrackR',
    tractive: 'Tractive',
    vanmoof: 'VanMoof',
    meater: 'Meater',
    nut: 'Nut',
    flora: 'Mi Flora',
    miTherm: 'Mi Thermometer',
    mifit: 'Mi Fit / Amazfit',
    dexa: 'Dexcom',
    garmin: 'Garmin',
    sonos: 'Sonos',
    samsung: 'Samsung',
    smarttag: 'Samsung SmartTag',
    mikrotik: 'MikroTik',
    bthome: 'BTHome',
    msft: 'Microsoft / Windows',
};
const TRANSLATED = ['irk', 'known', 'mac', 'name', 'apple', 'exp'];

/** Search for devices on the NSPanels and take several of them over into the device table at once. */
export default class PanelSearch extends ConfigGeneric<ConfigGenericProps, PanelSearchState> {
    private timer: ReturnType<typeof setInterval> | null = null;
    private mounted = false;
    private polling = false;

    constructor(props: ConfigGenericProps) {
        super(props);
        this.state = { ...this.state, marked: [], added: 0, busy: false };
    }

    async componentDidMount(): Promise<void> {
        await super.componentDidMount();
        this.mounted = true;
        // a search may already be running, e.g. after changing the tab
        await this.poll(true);
        if (this.mounted) {
            this.timer = setInterval(() => void this.poll(), POLL_MS);
        }
    }

    componentWillUnmount(): void {
        this.mounted = false;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        super.componentWillUnmount();
    }

    private async send(command: string, data: Record<string, unknown> = {}): Promise<SearchResult | string> {
        const { adapterName, instance, socket } = this.props.oContext;
        try {
            const answer: unknown = await socket.sendTo(`${adapterName}.${instance}`, command, data);
            if (answer && typeof answer === 'object') {
                if ('error' in answer) {
                    return String(answer.error);
                }
                if ('hits' in answer) {
                    return answer as SearchResult;
                }
            }
        } catch {
            // reported below
        }
        return 'panelError_noAnswer';
    }

    private async poll(always = false): Promise<void> {
        if (this.polling || this.state.busy || !this.props.alive || (!always && !this.state.result?.active)) {
            return;
        }
        this.polling = true;
        const result = await this.send('panelSearchGet');
        this.polling = false;
        // a message is only useful after pressing a button
        if (this.mounted && !this.state.busy && typeof result !== 'string') {
            this.setState({ result });
        }
    }

    private async command(command: string): Promise<void> {
        this.setState({ busy: true, error: undefined });
        const result = await this.send(command, { seconds: SEARCH_SECONDS });
        if (!this.mounted) {
            return;
        }
        if (typeof result === 'string') {
            this.setState({ busy: false, error: result });
        } else {
            this.setState({ busy: false, result, added: 0 });
        }
    }

    private get selected(): SelectedDevice[] {
        const value: unknown = (this.props.data as Record<string, unknown>).selectedDevices;
        return Array.isArray(value) ? (value as SelectedDevice[]) : [];
    }

    private async takeOver(): Promise<void> {
        const known = new Set(this.selected.map(d => d.id));
        const hits = (this.state.result?.hits ?? []).filter(h => this.state.marked.includes(h.id) && !known.has(h.id));
        await this.onChange('selectedDevices', [
            ...this.selected,
            ...hits.map(h => ({ id: h.id, name: h.name || h.id })),
        ]);
        this.setState({ marked: [], added: this.state.added + hits.length });
    }

    private toggle(id: string): void {
        const { marked } = this.state;
        this.setState({ marked: marked.includes(id) ? marked.filter(m => m !== id) : [...marked, id] });
    }

    private kindText(kind: string): string {
        return PRODUCTS[kind] ?? this.getText(TRANSLATED.includes(kind) ? `panelKind_${kind}` : 'panelKind_other');
    }

    private renderHit(hit: SearchHit, inForm: boolean): React.JSX.Element {
        const t = (k: string): string => this.getText(k);
        const usable = hit.selectable && !inForm;
        return (
            <TableRow
                key={hit.id || '-'}
                hover
                sx={{ opacity: hit.age > 15 ? 0.5 : 1 }}
                data-testid={`panel-hit-${hit.id}`}
            >
                <TableCell padding="checkbox">
                    <Checkbox
                        size="small"
                        disabled={!usable}
                        checked={inForm || this.state.marked.includes(hit.id)}
                        onChange={() => this.toggle(hit.id)}
                    />
                </TableCell>
                <TableCell sx={{ wordBreak: 'break-all' }}>
                    <div>{hit.name || hit.id || '-'}</div>
                    {hit.name ? (
                        <Typography
                            variant="caption"
                            color="text.secondary"
                        >
                            {hit.id}
                        </Typography>
                    ) : null}
                </TableCell>
                <TableCell>{this.kindText(hit.kind)}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {hit.panel}: {hit.rssi} dBm
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{hit.age} s</TableCell>
                <TableCell>
                    {inForm ? (
                        <Chip
                            size="small"
                            color="success"
                            label={t('panelSearchSelected')}
                        />
                    ) : null}
                    {hit.ambiguous ? (
                        <Chip
                            size="small"
                            color="warning"
                            label={t('panelSearchAmbiguous')}
                        />
                    ) : null}
                    {!hit.selectable ? t('panelSearchNoAlias') : null}
                </TableCell>
            </TableRow>
        );
    }

    renderItem(): React.JSX.Element {
        const t = (k: string): string => this.getText(k);
        const { result, error, busy, marked, added } = this.state;
        const known = new Set(this.selected.map(d => d.id));
        const usableMarks = marked.filter(m => !known.has(m));
        return (
            <Box sx={{ width: '100%' }}>
                <Typography
                    variant="body2"
                    sx={{ mb: 1 }}
                >
                    {t('panelSearchIntro')}
                </Typography>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
                    <Button
                        variant="contained"
                        size="small"
                        disabled={busy || !this.props.alive || !!result?.active}
                        onClick={() => void this.command('panelSearchStart')}
                    >
                        {t('panelSearchStart')}
                    </Button>
                    <Button
                        variant="outlined"
                        size="small"
                        disabled={busy || !this.props.alive || !result?.active}
                        onClick={() => void this.command('panelSearchStop')}
                    >
                        {t('panelSearchStop')}
                    </Button>
                    <Button
                        variant="contained"
                        color="secondary"
                        size="small"
                        disabled={!usableMarks.length}
                        onClick={() => void this.takeOver()}
                    >
                        {t('panelSearchAdd')} ({usableMarks.length})
                    </Button>
                    {result?.active ? (
                        <Typography variant="body2">
                            {t('panelSearchRunning')
                                .replace('%s', String(result.remaining))
                                .replace('%s', result.panels.join(', ') || '-')}
                        </Typography>
                    ) : null}
                </Box>
                {!this.props.alive ? <Alert severity="info">{t('fpNotAlive')}</Alert> : null}
                {error ? <Alert severity="warning">{t(error)}</Alert> : null}
                {added ? <Alert severity="success">{t('panelSearchAdded').replace('%s', String(added))}</Alert> : null}
                {result && (result.active || result.hits.length) ? (
                    <Paper
                        variant="outlined"
                        sx={{ overflowX: 'auto', mt: 1 }}
                    >
                        <Table size="small">
                            <TableHead>
                                <TableRow>
                                    <TableCell />
                                    <TableCell>{t('panelSearchDevice')}</TableCell>
                                    <TableCell>{t('panelSearchType')}</TableCell>
                                    <TableCell>{t('panelSearchPanel')}</TableCell>
                                    <TableCell>{t('panelSearchSeen')}</TableCell>
                                    <TableCell />
                                </TableRow>
                            </TableHead>
                            <TableBody>{result.hits.map(hit => this.renderHit(hit, known.has(hit.id)))}</TableBody>
                        </Table>
                        <Typography
                            variant="body2"
                            sx={{ p: 1 }}
                        >
                            {t('panelSearchUnknown').replace('%s', String(result.unknown))}
                        </Typography>
                    </Paper>
                ) : null}
            </Box>
        );
    }
}
