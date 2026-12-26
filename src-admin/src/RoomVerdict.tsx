import type React from 'react';
import { Box, Button, Typography } from '@mui/material';
import CheckCircle from '@mui/icons-material/CheckCircle';
import ErrorOutlined from '@mui/icons-material/ErrorOutlined';
import RadioButtonUnchecked from '@mui/icons-material/RadioButtonUnchecked';
import { roomFits } from './setup-state';
import type { SetupModel } from './SetupModel';
import type { Run } from './SetupRun';
import { percent, sharesText, weakPart, worsePart, worseText } from './test-text';

interface Verdict {
    mark: 'good' | 'unsure' | 'open';
    title: string;
    text?: string;
    /** the first one is what makes sense next */
    actions: { label: string; run?: Run }[];
}

/**
 * What the final test says about a room and what makes sense next.
 *
 * @param m the setup
 * @param room id of the room
 */
export function verdictOf(m: SetupModel, room: string): Verdict {
    const { t, facts, lang } = m;
    const state = facts.use?.rooms.find(r => r.room === room)?.state;
    const test = facts.tests.find(r => r.room === room);
    const walk = (id: string): Verdict['actions'][number] => ({
        label: t('suWalkInAgain', { room: m.roomName(id) }),
        run: { kind: 'walk', room: id },
    });
    const again = { label: t('suTestAgain'), run: { kind: 'test', room } as Run };
    if (state === 'record') {
        return { mark: 'open', title: t('suVerdictRecord'), actions: [walk(room)] };
    }
    if (!test || state === 'test') {
        return {
            mark: 'open',
            title: t('suVerdictTest'),
            actions: [{ label: t('suTest'), run: { kind: 'test', room } }],
        };
    }
    if (test.outdated || state === 'retest') {
        return { mark: 'open', title: t('suVerdictRetest'), actions: [again] };
    }
    const share = sharesText(test, t, lang);
    const weak = weakPart(test);
    const mistaken = (weak && test[weak]?.confused) ?? test.confused;
    const confused = mistaken !== room ? mistaken : undefined;
    const partner = confused ? t('suConfused', { room: m.roomName(confused) }) : '';
    if (roomFits(facts, room)) {
        return { mark: 'good', title: t('suVerdictPass'), text: share, actions: [again] };
    }
    if (test.verdict === 'inseparable') {
        return {
            mark: 'unsure',
            title: t('suVerdictInseparable'),
            text: `${share} ${partner} ${t('suInseparableHelp')}`,
            actions: [{ label: t('suOpenRooms') }, walk(room)],
        };
    }
    if (test.verdict === 'pass') {
        return {
            mark: 'unsure',
            title: t('suVerdictWorse'),
            text: `${worsePart(test) ? share : t('suShare', { share: percent(test.learned, lang) })} ${worseText(test, t, lang)}`,
            actions: [walk(room), again],
        };
    }
    const other = confused && facts.rooms.some(r => r.key === confused) ? [walk(confused)] : [];
    return {
        mark: 'unsure',
        title: t('suVerdictAgain'),
        text: [
            share,
            partner,
            state === 'worse' && worseText(test, t, lang),
            weak && t(weak === 'still' ? 'suTipStill' : 'suTipCarried'),
        ]
            .filter(Boolean)
            .join(' '),
        actions: [walk(room), ...other, again],
    };
}

export function VerdictMark(props: { mark: Verdict['mark'] }): React.JSX.Element {
    return props.mark === 'good' ? (
        <CheckCircle sx={{ color: 'success.main' }} />
    ) : props.mark === 'unsure' ? (
        <ErrorOutlined sx={{ color: 'warning.main' }} />
    ) : (
        <RadioButtonUnchecked sx={{ color: 'text.disabled' }} />
    );
}

/** Buttons for what a verdict proposes */
export function VerdictActions(props: {
    model: SetupModel;
    verdict: Verdict;
    onRun: (run: Run) => void;
    onRooms: () => void;
    /** the proposal stands out */
    strong?: boolean;
}): React.JSX.Element {
    return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {props.verdict.actions.map(({ label, run }, i) => (
                <Button
                    key={label}
                    variant={i || props.verdict.mark === 'good' ? 'text' : props.strong ? 'contained' : 'outlined'}
                    sx={{ minHeight: 44, textTransform: 'none' }}
                    disabled={props.model.busy}
                    onClick={() => (run ? props.onRun(run) : props.onRooms())}
                    data-testid={`verdict-action-${run ? `${run.kind}-${run.room}` : 'rooms'}`}
                >
                    {label}
                </Button>
            ))}
        </Box>
    );
}

export function VerdictRow(props: {
    model: SetupModel;
    room: string;
    onRun: (run: Run) => void;
    onRooms: () => void;
}): React.JSX.Element {
    const { model: m, room } = props;
    const verdict = verdictOf(m, room);
    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 1,
                py: 1,
                borderBottom: '1px solid',
                borderColor: 'divider',
            }}
            data-testid={`setup-verdict-${room}`}
            data-mark={verdict.mark}
        >
            <VerdictMark mark={verdict.mark} />
            <Box sx={{ flex: '1 1 200px', minWidth: 0 }}>
                <Typography>
                    <b>{m.roomName(room)}</b>: {verdict.title}
                </Typography>
                {verdict.text && (
                    <Typography
                        variant="body2"
                        color="text.secondary"
                    >
                        {verdict.text}
                    </Typography>
                )}
            </Box>
            <VerdictActions
                {...props}
                verdict={verdict}
            />
        </Box>
    );
}
