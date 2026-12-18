import { expect } from 'chai';
import { NOT_HOME } from './room-assignment';
import { Presence, type PresenceOptions } from './presence';

const opts: PresenceOptions = {
    entryRoom: 'hall',
    leaveTimeoutMs: 15 * 60_000,
    doorWindowMs: 120_000,
    fallbackHomeMs: 10 * 60_000,
};
const MIN = 60_000;

describe('presence => coming home (issue #74)', () => {
    it('ignores the garden / parking lot while away and arrives only via the entry room', () => {
        const p = new Presence(opts, false);
        expect(p.update('living', 0).home).to.equal(false); // seen through the window from the garden
        expect(p.update('kitchen', 2 * MIN).home).to.equal(false);
        const res = p.update('hall', 3 * MIN);
        expect(res).to.deep.include({ home: true, event: 'arrived' });
        expect(p.update('living', 4 * MIN)).to.deep.equal({ home: true });
    });

    it('leaves when the device disappears right after the entry room', () => {
        const p = new Presence(opts, true);
        p.update('living', 0);
        p.update('hall', MIN);
        const res = p.update(NOT_HOME, 2 * MIN);
        expect(res).to.deep.include({ home: false, event: 'left' });
    });

    it('stays home when the device vanishes inside (phone asleep) until the long timeout', () => {
        const p = new Presence(opts, true);
        p.update('bedroom', 0);
        expect(p.update(NOT_HOME, 10 * MIN).home).to.equal(true);
        const res = p.update(NOT_HOME, 15 * MIN);
        expect(res).to.deep.include({ home: false, event: 'left' });
    });

    it('door closed and device gone -> left after the door window', () => {
        const p = new Presence(opts, true);
        p.update('living', 0);
        p.doorClosed(MIN);
        expect(p.update(NOT_HOME, MIN + 30_000).home).to.equal(true); // window still open
        expect(p.update(NOT_HOME, MIN + 120_000)).to.deep.include({ home: false, event: 'left' });
    });

    it('door closed, device only at the entry node (standing outside) -> left after the window', () => {
        const p = new Presence(opts, true);
        p.update('living', 0);
        p.update('hall', 30_000);
        p.doorClosed(MIN);
        expect(p.update('hall', MIN + 60_000).home).to.equal(true);
        expect(p.update('hall', MIN + 120_000)).to.deep.include({ home: false, event: 'left' });
    });

    it('door closed but device seen inside again -> stays home (only went to the door)', () => {
        const p = new Presence(opts, true);
        p.update('hall', 0);
        p.doorClosed(10_000);
        p.update('kitchen', 40_000);
        expect(p.update('kitchen', 200_000)).to.deep.equal({ home: true });
    });

    it('fallback: seen inside without interruption long enough -> home without entry detection', () => {
        const p = new Presence(opts, false);
        expect(p.update('living', 0).home).to.equal(false);
        expect(p.update('living', 9 * MIN).home).to.equal(false);
        expect(p.update('kitchen', 10 * MIN)).to.deep.include({ home: true, event: 'arrived' });
    });

    it('fallback timer restarts when the device is not seen in between', () => {
        const p = new Presence(opts, false);
        p.update('living', 0);
        p.update(NOT_HOME, 5 * MIN);
        expect(p.update('living', 12 * MIN).home).to.equal(false);
        expect(p.update('living', 22 * MIN).home).to.equal(true);
    });

    it('a door event while away is ignored', () => {
        const p = new Presence(opts, false);
        p.doorClosed(0);
        expect(p.update('hall', 1000)).to.deep.include({ home: true, event: 'arrived' });
        expect(p.update('living', 200_000)).to.deep.equal({ home: true });
    });
});
