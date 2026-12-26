import React from 'react';
import {
    Alert,
    Box,
    Button,
    CircularProgress,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Typography,
} from '@mui/material';
import { roundCm } from './geometry';
import HouseBar from './HouseBar';
import { formatNumber, type HouseChoice } from './learn';
import NumberInput from './NumberInput';
import { BIG, ChoiceCard, ConfirmButton } from './parts';
import type { SetupModel } from './SetupModel';
import { SKETCH_ACCEPT, type Sketch } from './sketch';

/** Enough of the plan on a phone, and the text above it stays visible */
const planHeight = (): number => Math.round(Math.min(Math.max(window.innerHeight * 0.45, 260), 460));

/**
 * What to do next stands above the plan and may be scrolled out of sight.
 *
 * @param on the text changes with it
 * @returns for the element with the text
 */
function useInView(on: unknown): React.RefObject<HTMLDivElement | null> {
    const ref = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        // no short form: newer browsers return a promise here, which is no cleanup for React
        void ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, [on]);
    return ref;
}

/** Metres typed by the user, undefined if it is no usable length */
function metres(value: string): number | undefined {
    const n = Number(value.trim().replace(',', '.'));
    return value.trim() && n >= 0.2 && n <= 500 ? n : undefined;
}

/** The scale of the image: two places and how far they are apart, or the width of the whole image. */
function ImageScale(props: { model: SetupModel; draft: Sketch }): React.JSX.Element {
    const { model: m, draft } = props;
    const { t } = m;
    const [way, setWay] = React.useState<'points' | 'width'>('points');
    const [marks, setMarks] = React.useState<[number, number][]>([]);
    const [length, setLength] = React.useState('');
    /** the receivers were placed on this image, so they belong to it */
    const again = m.sketch?.url === draft.url;
    const apart = marks.length === 2 ? Math.hypot(marks[0][0] - marks[1][0], marks[0][1] - marks[1][1]) : 0;
    const wanted = metres(length);
    const factor =
        wanted === undefined
            ? undefined
            : way === 'width'
              ? wanted / draft.width
              : apart > 0
                ? wanted / apart
                : undefined;
    const store = async (): Promise<void> => {
        if (factor === undefined) {
            return;
        }
        const width = draft.width * factor;
        const placed = m.nodes.some(n => n.pos);
        await m.fixSketch({
            width,
            ...(again
                ? { x: draft.x * factor, y: draft.y * factor }
                : // the lower left corner is the zero point as long as nothing else says where that is
                  placed
                  ? {}
                  : { x: width / 2, y: (width * draft.aspect) / 2 }),
        });
        if (again && placed) {
            m.scaleReceivers(factor);
        }
    };
    const hints = way === 'width' ? ['suScaleWidthHint'] : ['suScaleFirst', 'suScaleSecond', 'suScaleLength'];
    return (
        <>
            <ToggleButtonGroup
                exclusive
                value={way}
                onChange={(_e, value: 'points' | 'width' | null) => {
                    if (value) {
                        setWay(value);
                        setLength('');
                    }
                }}
                sx={{ mb: 1 }}
            >
                <ToggleButton
                    value="points"
                    sx={{ minHeight: 44, textTransform: 'none' }}
                >
                    {t('suScalePoints')}
                </ToggleButton>
                <ToggleButton
                    value="width"
                    sx={{ minHeight: 44, textTransform: 'none' }}
                    data-testid="setup-scale-width"
                >
                    {t('suScaleWidth')}
                </ToggleButton>
            </ToggleButtonGroup>
            {/* the place for the longest text: the plan must not move away under the finger, nor what to do out of sight */}
            <Box
                sx={{
                    display: 'grid',
                    position: 'sticky',
                    top: 0,
                    zIndex: 1,
                    bgcolor: 'background.paper',
                    py: 0.5,
                    mb: 0.5,
                }}
            >
                {hints.map((key, i) => {
                    const shown = way === 'width' || i === marks.length;
                    return (
                        <Typography
                            key={key}
                            sx={{ gridArea: '1 / 1', visibility: shown ? undefined : 'hidden' }}
                            data-testid={shown ? 'setup-scale-hint' : undefined}
                        >
                            {t(key)}
                        </Typography>
                    );
                })}
            </Box>
            {m.renderPlacing(planHeight(), {
                locked: true,
                walkMarks: way === 'points' ? marks : [],
                onMoveMarker:
                    way === 'points'
                        ? (x, y) => setMarks(marks.length === 2 ? [[x, y]] : [...marks, [x, y]])
                        : undefined,
            })}
            <Box sx={{ display: 'flex', alignItems: 'flex-start', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
                <TextField
                    size="small"
                    label={t(way === 'width' ? 'suImageWidth' : 'suDistance')}
                    value={length}
                    disabled={way === 'points' && marks.length < 2}
                    error={!!length && wanted === undefined}
                    onChange={e => setLength(e.target.value)}
                    slotProps={{
                        htmlInput: {
                            inputMode: 'decimal',
                            'data-testid': 'setup-scale-length',
                            style: { fontSize: 16 },
                        },
                    }}
                    sx={{ width: 220 }}
                />
                <Button
                    variant="contained"
                    sx={BIG}
                    disabled={factor === undefined || m.sketchBusy}
                    onClick={() => void store()}
                    data-testid="setup-scale-save"
                >
                    {t('suScaleSave')}
                </Button>
                <Button
                    sx={BIG}
                    disabled={m.sketchBusy}
                    onClick={m.cancelSketch}
                >
                    {t('fpSketchCancel')}
                </Button>
            </Box>
        </>
    );
}

/** The receivers on the plan, one after the other */
function PlaceReceivers(props: { model: SetupModel }): React.JSX.Element {
    const { model: m } = props;
    const { t, nodes, placingNode } = m;
    const off = new Set(m.facts.receivers.filter(r => r.offMap).map(r => r.id));
    const open = nodes.filter(n => !n.pos && !off.has(n.id));
    /** the user wants to look at the plan or to move receivers */
    const [paused, setPaused] = React.useState(false);
    /** the one that was asked for by itself */
    const asked = React.useRef<string | undefined>(undefined);
    const wrong = !!placingNode && placingNode === asked.current && !open.some(n => n.id === placingNode);
    React.useEffect(() => {
        if (wrong || (!placingNode && open.length && !paused)) {
            // it got its place meanwhile: a tap on the plan must not move it
            asked.current = open[0]?.id;
            m.setPlacing(asked.current);
        }
    }, [placingNode, open.length, paused, wrong]);
    React.useEffect(() => () => m.setPlacing(undefined), []);
    const hint = useInView(placingNode);
    return (
        <>
            {placingNode ? (
                <Alert
                    ref={hint}
                    severity="info"
                    sx={{ mb: 1, alignItems: 'center' }}
                    data-testid="setup-placing"
                >
                    {t('fpPlaceHint', { name: m.receiverName(placingNode) })}{' '}
                    {open.length > 1 && t('suPlaceLeft', { n: open.length })}
                    {open.some(n => n.id === placingNode) && (
                        <Box>
                            <Button
                                variant="outlined"
                                color="inherit"
                                sx={{ minHeight: 44, textTransform: 'none', mt: 1 }}
                                disabled={m.busy}
                                onClick={() =>
                                    void m
                                        .command('receiverOffMap', { id: placingNode, off: true })
                                        .then(ok => ok && m.setPlacing(undefined))
                                }
                                data-testid="setup-off-map"
                            >
                                {t('suOffMap')}
                            </Button>
                        </Box>
                    )}
                </Alert>
            ) : (
                <Typography
                    variant="body2"
                    sx={{ mb: 1 }}
                >
                    {t(open.length ? 'suPlacePaused' : 'suPlaced')}
                </Typography>
            )}
            {m.floorSelect}
            {m.renderPlacing(planHeight())}
            <Typography
                variant="subtitle2"
                sx={{ mt: 1 }}
            >
                {t('suReceiverHeights')}
            </Typography>
            <Typography
                variant="body2"
                color="text.secondary"
            >
                {t('suReceiverHeightsHint')}
            </Typography>
            {nodes.map(n => (
                <Box
                    key={n.id}
                    sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, minHeight: 48 }}
                    data-testid={`setup-receiver-${n.id}`}
                >
                    <Typography sx={{ flex: '1 1 120px', fontWeight: 600 }}>
                        {n.name}
                        {m.floorName(n.floor) && n.pos ? ` (${m.floorName(n.floor)})` : ''}
                    </Typography>
                    {!n.pos && off.has(n.id) && (
                        <Typography
                            variant="body2"
                            color="text.secondary"
                            data-testid={`setup-off-${n.id}`}
                        >
                            {t('suIsOffMap')}
                        </Typography>
                    )}
                    {n.pos && (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                            <Typography variant="body2">{t('suHeight')}</Typography>
                            <NumberInput
                                value={n.pos[2]}
                                lang={m.lang}
                                onCommit={z => z >= 0 && z <= 5 && m.setHeight(n.id, z)}
                                testId={`setup-height-${n.id}`}
                            />
                        </Box>
                    )}
                    <Button
                        size="small"
                        variant={n.id === placingNode ? 'contained' : 'text'}
                        sx={{ minHeight: 44, textTransform: 'none' }}
                        onClick={() => {
                            const cancel = n.id === placingNode;
                            asked.current = undefined;
                            setPaused(cancel);
                            if (off.has(n.id)) {
                                void m.command('receiverOffMap', { id: n.id, off: false });
                            }
                            m.setPlacing(cancel ? undefined : n.id);
                        }}
                        data-testid={`setup-place-${n.id}`}
                    >
                        {t(n.id === placingNode ? 'fpSketchCancel' : n.pos ? 'suPlaceAgain' : 'fpPlace')}
                    </Button>
                </Box>
            ))}
        </>
    );
}

/** Step 3: a plan of 3D Home, an image or none of them. None is as good for the rooms, only the position is missing. */
export default function SetupMap(props: { model: SetupModel; onNext: () => void }): React.JSX.Element {
    const { model: m } = props;
    const { t, facts, learn } = m;
    const [choices, setChoices] = React.useState<HouseChoice[] | undefined>();
    const [changing, setChanging] = React.useState(false);
    const input = React.useRef<HTMLInputElement>(null);
    const busy = m.houseBusy || m.sketchBusy;
    const placed = m.nodes.some(n => n.pos);
    const asking = !m.sketchDraft && !m.houseDraft && (facts.map === undefined || facts.map === 'none' || changing);
    React.useEffect(() => {
        if (asking && facts.alive && !choices) {
            void m.houseChoices().then(found => setChoices(found ?? []));
        }
    }, [asking, facts.alive]);
    /** who had no place on the old map may have one on the new one */
    const askAgain = async (): Promise<void> => {
        for (const { id, offMap } of facts.receivers) {
            if (offMap) {
                await m.command('receiverOffMap', { id, off: false });
            }
        }
    };
    const takeHouse = async (choice: HouseChoice): Promise<void> => {
        if (await m.houseCommand('houseSelect', { ...choice })) {
            setChanging(false);
            await askAgain();
            if (!placed) {
                // nothing to fit it to: the plan says where everything is
                await m.houseCommand('housePlace', { x: 0, y: 0, turns: 0 });
            }
        }
    };
    const takeImage = async (file: File): Promise<void> => {
        // only one of them is the plan
        if (m.house?.house && !(await m.houseCommand('houseRemove', { remove: true }))) {
            return;
        }
        setChanging(false);
        await askAgain();
        await m.editSketch(file);
    };
    const without = async (): Promise<void> => {
        if (await m.command('learnSession', { step: 'rooms', device: m.device })) {
            props.onNext();
        }
    };
    const remove = async (): Promise<void> => {
        if (m.house?.house) {
            await m.houseCommand('houseRemove', { remove: true });
        }
        if (m.sketch) {
            await m.removeSketch();
        }
        await askAgain();
        // the question is answered with "none"
        await m.command('learnSession', { step: 'rooms', device: m.device });
        setChanging(false);
    };
    // places in the plan would be wrong with another scale
    const located =
        !!learn && (learn.points.length > 0 || learn.routes.length > 0 || learn.walks.some(w => w.anchored || w.marks));
    const instances = new Set(choices?.map(c => c.instance)).size;
    return (
        <>
            <input
                ref={input}
                type="file"
                accept={SKETCH_ACCEPT}
                style={{ display: 'none' }}
                data-testid="setup-image-file"
                onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = ''; // so that the same file can be chosen again
                    if (file) {
                        void takeImage(file);
                    }
                }}
            />
            {asking && (
                <>
                    <Typography sx={{ mb: 1 }}>{t('suMapText')}</Typography>
                    {!choices ? (
                        <CircularProgress size={28} />
                    ) : (
                        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
                            {!changing && (
                                <ChoiceCard
                                    title={t('suMapNone')}
                                    text={t('suMapNoneText')}
                                    selected={facts.map === 'none'}
                                    disabled={m.busy}
                                    onClick={() => void without()}
                                    testId="setup-map-none"
                                />
                            )}
                            <ChoiceCard
                                title={t('suMapImage')}
                                text={t('suMapImageText')}
                                selected={facts.map === 'image'}
                                disabled={busy}
                                onClick={() => input.current?.click()}
                                testId="setup-map-image"
                            />
                            {choices.map(c => (
                                <ChoiceCard
                                    key={`${c.instance}/${c.project}/${c.plan}/${c.floor}`}
                                    title={t('suMapHouse', {
                                        name: instances > 1 ? `${c.name} (${c.instance})` : c.name,
                                    })}
                                    text={t('suMapHouseText')}
                                    disabled={busy}
                                    onClick={() => void takeHouse(c)}
                                    testId="setup-map-house"
                                />
                            ))}
                        </Box>
                    )}
                    {choices?.length === 0 && (
                        <Typography
                            variant="body2"
                            color="text.secondary"
                            sx={{ mt: 1 }}
                        >
                            {t('suMapHouseMissing')}
                        </Typography>
                    )}
                    {changing && (
                        <Button
                            sx={{ ...BIG, mt: 1 }}
                            onClick={() => setChanging(false)}
                        >
                            {t('fpSketchCancel')}
                        </Button>
                    )}
                </>
            )}
            {m.sketchDraft && (
                <ImageScale
                    model={m}
                    draft={m.sketchDraft}
                />
            )}
            {m.houseDraft && (
                <>
                    <HouseBar
                        status={m.house}
                        draft={m.houseDraft}
                        visible
                        busy={m.houseBusy}
                        loadChoices={m.houseChoices}
                        onSelect={choice => void m.houseCommand('houseSelect', { ...choice })}
                        onVisible={() => {}}
                        onDraft={m.setHouseDraft}
                        onFix={() => void m.houseCommand('housePlace', { ...m.houseDraft })}
                        onRemove={() => void m.houseCommand('houseRemove', { remove: true })}
                        onOptions={() => {}}
                        learned={!!learn?.usable}
                        t={t}
                    />
                    {m.floorSelect}
                    {m.renderPlacing(planHeight())}
                </>
            )}
            {!asking && !m.sketchDraft && !m.houseDraft && (
                <>
                    <PlaceReceivers model={m} />
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 2 }}>
                        {facts.map === 'image' && !located && m.sketch && (
                            <Button
                                variant="outlined"
                                sx={{ minHeight: 44, textTransform: 'none' }}
                                onClick={m.openSketch}
                                data-testid="setup-scale-again"
                            >
                                {t('suScaleAgain', { m: formatNumber(roundCm(m.sketch.width), m.lang) })}
                            </Button>
                        )}
                        <Button
                            variant="outlined"
                            sx={{ minHeight: 44, textTransform: 'none' }}
                            onClick={() => setChanging(true)}
                        >
                            {t('suMapOther')}
                        </Button>
                        <ConfirmButton
                            label={t('suMapRemove')}
                            confirm={t('suMapRemoveConfirm')}
                            disabled={busy}
                            onConfirm={() => void remove()}
                            testId="setup-map-remove"
                        />
                    </Box>
                </>
            )}
        </>
    );
}
