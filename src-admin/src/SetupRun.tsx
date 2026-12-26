import type React from 'react';
import { Dialog, useMediaQuery } from '@mui/material';
import type { LearnStatus } from './learn';
import type { SetupModel } from './SetupModel';
import type { StepId } from './setup-state';
import TestRun from './TestRun';
import WalkRun from './WalkRun';

/** A walk or a test in a room, from its preparation to its result */
export interface Run {
    kind: 'walk' | 'test';
    room: string;
}

export interface RunProps {
    model: SetupModel;
    learn: LearnStatus;
    room: string;
    onRun: (run: Run) => void;
    /** closes the window, with the step of the setup that is shown next */
    onClose: (step?: StepId) => void;
}

/**
 * Time, state and the button to stop have to be seen together while somebody walks around with a phone in the hand.
 * So a recording has the screen for itself: head and buttons stay, only what is between them scrolls.
 */
export default function SetupRun(props: Omit<RunProps, 'room'> & { run: Run }): React.JSX.Element {
    const { run, learn, ...rest } = props;
    const small = useMediaQuery('(max-width:700px), (max-height:700px)');
    const running = !!learn.walking || !!learn.testing;
    // what runs decides, also if another page started it
    const kind = learn.walking ? 'walk' : learn.testing ? 'test' : run.kind;
    const room = (learn.walking ?? learn.testing)?.room ?? run.room;
    const View = kind === 'walk' ? WalkRun : TestRun;
    return (
        <Dialog
            open
            fullScreen={small}
            fullWidth
            maxWidth="md"
            // a tap beside it must not hide something that runs
            onClose={running ? undefined : () => props.onClose()}
            data-testid="setup-run"
            slotProps={{
                paper: { sx: small ? undefined : { minHeight: 420, maxHeight: 'min(860px, calc(100% - 64px))' } },
            }}
        >
            <View
                key={`${kind} ${room}`}
                {...rest}
                learn={learn}
                room={room}
            />
        </Dialog>
    );
}
