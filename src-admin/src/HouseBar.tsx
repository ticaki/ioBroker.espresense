import React from 'react';
import {
    Alert,
    Box,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogContentText,
    DialogTitle,
    FormControlLabel,
    Switch,
    ToggleButton,
    ToggleButtonGroup,
    Typography,
} from '@mui/material';
import { roomAt, type HousePlacement, type Point } from '../../src/lib/house-plan';
import { defaultLevel, type ObstacleLevel } from '../../src/lib/wall-model';
import type { HouseChoice, HouseStatus, Translate } from './learn';
import NumberInput from './NumberInput';

interface HouseBarProps {
    status?: HouseStatus;
    /** placement being edited, only stored by "fix" */
    draft?: HousePlacement;
    visible: boolean;
    busy: boolean;
    loadChoices: () => Promise<HouseChoice[] | undefined>;
    onSelect: (choice: HouseChoice) => void;
    onVisible: (visible: boolean) => void;
    onDraft: (draft: HousePlacement | undefined) => void;
    onFix: () => void;
    onRemove: () => void;
    onOptions: (change: Pick<HouseStatus, 'onlyPoints' | 'walls' | 'withoutPoints' | 'levels'>) => void;
    /** enough was learned, the plan alone is not needed */
    learned: boolean;
    t: Translate;
}

/** Room in which a piece of furniture stands */
function roomName(status: HouseStatus, points: Point[], floor: string | undefined): string | undefined {
    const centre = [0, 1].map(k => points.reduce((s, p) => s + p[k], 0) / points.length) as Point;
    return status.house && roomAt(status.house, centre, floor)?.name;
}

/** Controls for the floor plan of home3d. Like the sketch, a fixed plan can only be changed after a confirmation. */
export default function HouseBar(props: HouseBarProps): React.JSX.Element | null {
    const { status, draft, busy, t } = props;
    const [choices, setChoices] = React.useState<HouseChoice[] | undefined>();
    const [furniture, setFurniture] = React.useState(false);
    const [confirm, setConfirm] = React.useState<'edit' | 'remove' | undefined>();
    if (!status) {
        return null;
    }
    const choose = (): void => void props.loadChoices().then(setChoices);
    const field = (label: string, key: 'x' | 'y'): React.JSX.Element => (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="body2">{label}</Typography>
            <NumberInput
                value={draft?.[key]}
                onCommit={v => draft && props.onDraft({ ...draft, [key]: v })}
                testId={`house-${key}`}
            />
        </Box>
    );
    return (
        <Box sx={{ mb: 1 }}>
            {status.problem && (
                <Alert
                    severity="warning"
                    sx={{ mb: 1 }}
                >
                    {t(`fhProblem_${status.problem}`)}
                </Alert>
            )}
            {draft ? (
                <Alert
                    severity="info"
                    icon={false}
                    data-testid="house-editor"
                >
                    <Typography variant="body2">{t('fhHint')}</Typography>
                    <Box
                        sx={{ display: 'flex', alignItems: 'center', columnGap: 3, rowGap: 1, flexWrap: 'wrap', mt: 1 }}
                    >
                        {field(`${t('fhCorner')} x (m)`, 'x')}
                        {field('y (m)', 'y')}
                        <Button
                            variant="outlined"
                            sx={{ minHeight: 44, textTransform: 'none' }}
                            onClick={() => props.onDraft({ ...draft, turns: (draft.turns + 1) % 4 })}
                            data-testid="house-turn"
                        >
                            {t('fhTurn')}
                        </Button>
                    </Box>
                    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 1 }}>
                        <Button
                            variant="contained"
                            disabled={busy}
                            onClick={props.onFix}
                            data-testid="house-fix"
                        >
                            {t('fpSketchFix')}
                        </Button>
                        {status.placement && (
                            <Button
                                disabled={busy}
                                onClick={() => props.onDraft(undefined)}
                            >
                                {t('fpSketchCancel')}
                            </Button>
                        )}
                        <Button
                            disabled={busy}
                            onClick={choose}
                        >
                            {t('fhOther')}
                        </Button>
                        <Button
                            color="error"
                            disabled={busy}
                            onClick={() => setConfirm('remove')}
                        >
                            {t('fhRemove')}
                        </Button>
                    </Box>
                </Alert>
            ) : status.house ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <FormControlLabel
                        control={
                            <Switch
                                size="small"
                                checked={props.visible}
                                onChange={e => props.onVisible(e.target.checked)}
                            />
                        }
                        label={t('fhShow')}
                    />
                    <Button
                        size="small"
                        onClick={() => setConfirm('edit')}
                        data-testid="house-edit"
                    >
                        {t('fhEdit')}
                    </Button>
                    <Button
                        size="small"
                        onClick={() => setFurniture(true)}
                        data-testid="house-settings"
                    >
                        {t('fhWalls')}
                    </Button>
                </Box>
            ) : (
                <Button
                    size="small"
                    variant="outlined"
                    disabled={busy}
                    onClick={choose}
                    data-testid="house-choose"
                >
                    {t('fhChoose')}
                </Button>
            )}
            <Dialog
                open={!!choices}
                fullWidth
                maxWidth="xs"
                onClose={() => setChoices(undefined)}
            >
                <DialogTitle>{t('fhChoose')}</DialogTitle>
                <DialogContent>
                    {choices?.length ? (
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                            {choices.map(c => (
                                <Button
                                    key={`${c.instance}/${c.project}/${c.plan}/${c.floor}`}
                                    variant="outlined"
                                    sx={{ minHeight: 48, textTransform: 'none' }}
                                    onClick={() => {
                                        setChoices(undefined);
                                        props.onSelect(c);
                                    }}
                                    data-testid={`house-choice-${c.floor}`}
                                >
                                    {c.name} ({c.instance})
                                </Button>
                            ))}
                        </Box>
                    ) : (
                        <DialogContentText>{t('fhNone')}</DialogContentText>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setChoices(undefined)}>{t('fpSketchCancel')}</Button>
                </DialogActions>
            </Dialog>
            <Dialog
                open={furniture}
                fullWidth
                maxWidth="sm"
                onClose={() => setFurniture(false)}
                data-testid="house-walls-dialog"
            >
                <DialogTitle>{t('fhWalls')}</DialogTitle>
                <DialogContent>
                    <FormControlLabel
                        control={
                            <Switch
                                checked={!status.onlyPoints}
                                disabled={busy}
                                onChange={e => props.onOptions({ onlyPoints: !e.target.checked })}
                            />
                        }
                        label={t('fhPlacesBetween')}
                        data-testid="house-places"
                    />
                    <Typography
                        variant="body2"
                        color="text.secondary"
                    >
                        {t('fhPlacesBetweenHint')}
                    </Typography>
                    <FormControlLabel
                        sx={{ mt: 2 }}
                        control={
                            <Switch
                                checked={!!status.walls && !status.onlyPoints}
                                disabled={busy || status.onlyPoints}
                                onChange={e => props.onOptions({ walls: e.target.checked })}
                            />
                        }
                        label={t('fhUseWalls')}
                        data-testid="house-use-walls"
                    />
                    <Typography
                        variant="body2"
                        color="text.secondary"
                    >
                        {t('fhUseWallsHint')}
                    </Typography>
                    <FormControlLabel
                        sx={{ mt: 2 }}
                        control={
                            <Switch
                                checked={!!status.withoutPoints}
                                disabled={busy}
                                onChange={e => props.onOptions({ withoutPoints: e.target.checked })}
                            />
                        }
                        label={t('fhWithoutPoints')}
                        data-testid="house-without-points"
                    />
                    <Typography
                        variant="body2"
                        color="text.secondary"
                    >
                        {t(props.learned ? 'fhWithoutPointsLearned' : 'fhWithoutPointsHint')}
                    </Typography>
                    <Typography
                        variant="subtitle1"
                        sx={{ mt: 2, fontWeight: 600 }}
                    >
                        {t('fhFurniture')}
                    </Typography>
                    <Typography variant="body2">
                        {t(status.house?.obstacles.length ? 'fhFurnitureHint' : 'fhNoFurniture')}
                    </Typography>
                    {status.house?.obstacles.map(o => (
                        <Box
                            key={o.id}
                            sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mt: 1 }}
                            data-testid={`house-obstacle-${o.id}`}
                        >
                            <Typography sx={{ flex: '1 1 140px' }}>
                                {o.name || o.type.replace(/_/g, ' ')}
                                {roomName(status, o.points, o.floor) && ` (${roomName(status, o.points, o.floor)})`}
                            </Typography>
                            <ToggleButtonGroup
                                exclusive
                                disabled={busy}
                                value={status.levels?.[o.id] ?? defaultLevel(o.type)}
                                onChange={(_e, level: ObstacleLevel | null) =>
                                    level && props.onOptions({ levels: { ...status.levels, [o.id]: level } })
                                }
                            >
                                {(['empty', 'normal', 'full'] as const).map(level => (
                                    <ToggleButton
                                        key={level}
                                        value={level}
                                        sx={{ minHeight: 44, textTransform: 'none' }}
                                    >
                                        {t(`fhLevel_${level}`)}
                                    </ToggleButton>
                                ))}
                            </ToggleButtonGroup>
                        </Box>
                    ))}
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setFurniture(false)}>{t('fpClose')}</Button>
                </DialogActions>
            </Dialog>
            <Dialog
                open={!!confirm}
                onClose={() => setConfirm(undefined)}
            >
                <DialogContent>
                    <DialogContentText>
                        {t(confirm === 'remove' ? 'fhRemoveConfirm' : 'fhEditConfirm')}
                    </DialogContentText>
                </DialogContent>
                <DialogActions>
                    <Button
                        autoFocus
                        onClick={() => setConfirm(undefined)}
                    >
                        {t('fpSketchCancel')}
                    </Button>
                    <Button
                        color={confirm === 'remove' ? 'error' : 'primary'}
                        data-testid="house-confirm"
                        onClick={() => {
                            setConfirm(undefined);
                            if (confirm === 'remove') {
                                props.onRemove();
                            } else {
                                props.onDraft(status.placement);
                            }
                        }}
                    >
                        {t(confirm === 'remove' ? 'fhRemove' : 'fhEdit')}
                    </Button>
                </DialogActions>
            </Dialog>
        </Box>
    );
}
