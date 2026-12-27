import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handReason, homeReason, type Status } from './presence-reason.ts';

const keys = (d: Partial<Status>, outside = false): string[] =>
    homeReason({ device: 'phone', name: 'Phone', home: true, own: true, marker: 'none', ...d } as Status, outside).map(
        r => r.key,
    );

void describe('the sentence for a device that is at home', () => {
    void it('silent just after the door was closed: it counts as away soon, whatever the room', () => {
        assert.deepEqual(keys({ heard: 25, atDoor: true }), ['prDoorSilent']);
        assert.deepEqual(keys({ heard: 25, atDoor: true, marker: 'paused', markerLeft: 12 }), ['prDoorSilent']);
    });

    void it('says nothing more while it is still received', () => {
        assert.deepEqual(keys({ heard: 2, atDoor: true }), []);
        assert.deepEqual(keys({ heard: 19, atDoor: true }), []);
    });

    void it('does not promise that it stayed while falling silent still counts as leaving', () => {
        assert.deepEqual(keys({ heard: 2, atDoor: true, marker: 'running', markerLeft: 12 }), ['prRunning']);
        assert.deepEqual(keys({ heard: 2, atDoor: true, marker: 'paused', markerLeft: 12 }), ['prPaused']);
    });

    void it('was at the entrance and is silent: that sentence stays', () => {
        assert.deepEqual(keys({ heard: 25, atDoor: true, marker: 'running' }), ['prLeaving']);
        assert.deepEqual(keys({ heard: 25, marker: 'running' }), ['prLeaving']);
    });

    void it('without atDoor nothing changes', () => {
        assert.deepEqual(keys({ heard: 25 }), ['prSilent']);
        assert.deepEqual(keys({ heard: 25, marker: 'paused', markerLeft: 12 }), ['prSilent']);
        assert.deepEqual(keys({ heard: 2 }), []);
        assert.deepEqual(keys({ heard: 2, marker: 'running', markerLeft: 12 }), ['prRunning', 'prStaysIn']);
        assert.deepEqual(keys({ heard: 2, marker: 'running' }), ['prRunning']);
        assert.deepEqual(keys({ heard: 2, marker: 'running', markerLeft: 12 }, true), ['prStillOutside']);
        assert.deepEqual(keys({ heard: 2, marker: 'paused', markerLeft: 12 }), ['prPaused', 'prStaysIn']);
        // not received since the start of the adapter
        assert.deepEqual(keys({}), []);
        assert.deepEqual(keys({ marker: 'paused', markerLeft: 1 }), ['prSilent']);
    });
});

void describe('the sentence after a button was pressed', () => {
    const hand = (d: Partial<Status>): string[] => handReason({ home: true, own: true, reason: '', ...d } as Status);
    const state = (value: boolean): Status['state'] => ({ id: 'x.0.home', value });

    void it('set by hand against the state', () => {
        assert.deepEqual(hand({ reason: 'button setHome', overridden: true, state: state(false) }), [
            'prByHand',
            'prOverridden',
        ]);
        assert.deepEqual(hand({ home: false, reason: 'button setAway', overridden: true, untilGone: true }), [
            'prByHand',
            'prUntilGone',
        ]);
    });

    void it('left by itself since then: not by hand, but the state is still ignored', () => {
        assert.deepEqual(hand({ home: false, reason: 'not received for 33 s', overridden: true, state: state(true) }), [
            'prOverridden',
        ]);
    });

    void it('nothing if the state agrees or there is none', () => {
        assert.deepEqual(hand({ reason: 'button setHome', overridden: true, state: state(true) }), []);
        assert.deepEqual(hand({ reason: 'button setHome', overridden: true }), []);
        assert.deepEqual(hand({}), []);
    });
});
