import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { homeReason, type Status } from './presence-reason.ts';

const keys = (d: Partial<Status>, outside = false): string[] =>
    homeReason({ device: 'phone', name: 'Phone', home: true, own: true, marker: 'none', ...d } as Status, outside).map(
        r => r.key,
    );

describe('the sentence for a device that is at home', () => {
    it('silent just after the door was closed: it counts as away soon, whatever the room', () => {
        assert.deepEqual(keys({ heard: 25, atDoor: true }), ['prDoorSilent']);
        assert.deepEqual(keys({ heard: 25, atDoor: true, marker: 'paused', markerLeft: 12 }), ['prDoorSilent']);
    });

    it('says nothing more while it is still received', () => {
        assert.deepEqual(keys({ heard: 2, atDoor: true }), []);
        assert.deepEqual(keys({ heard: 19, atDoor: true }), []);
    });

    it('does not promise that it stayed while falling silent still counts as leaving', () => {
        assert.deepEqual(keys({ heard: 2, atDoor: true, marker: 'running', markerLeft: 12 }), ['prRunning']);
        assert.deepEqual(keys({ heard: 2, atDoor: true, marker: 'paused', markerLeft: 12 }), ['prPaused']);
    });

    it('was at the entrance and is silent: that sentence stays', () => {
        assert.deepEqual(keys({ heard: 25, atDoor: true, marker: 'running' }), ['prLeaving']);
        assert.deepEqual(keys({ heard: 25, marker: 'running' }), ['prLeaving']);
    });

    it('without atDoor nothing changes', () => {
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
