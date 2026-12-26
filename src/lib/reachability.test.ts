import { expect } from 'chai';
import { Reachability, RECEIVER_TIMEOUT_MS } from './reachability';

describe('reachability', () => {
    let now = 0;
    const create = (): Reachability => {
        now = 1_000_000;
        return new Reachability(() => now);
    };

    it('follows the status of the receiver at once', () => {
        const r = create();
        r.status('bath', true);
        expect(r.unreachable('bath')).to.equal(false);
        r.status('bath', false);
        expect(r.unreachable('bath')).to.equal(true);
        r.status('bath', true);
        expect(r.unreachable('bath')).to.equal(false);
    });

    it('a stored message does not make an offline receiver reachable, a report does', () => {
        const r = create();
        r.seen('bath');
        expect(r.unreachable('bath')).to.equal(undefined);
        r.status('bath', false);
        r.seen('bath');
        expect(r.unreachable('bath')).to.equal(true);
        r.status('bath', true);
        expect(r.unreachable('bath')).to.equal(false);
    });

    it('silence counts after a while only, every message starts it anew', () => {
        const r = create();
        r.status('bath', true);
        now += RECEIVER_TIMEOUT_MS;
        expect(r.unreachable('bath')).to.equal(false);
        r.seen('bath');
        now += RECEIVER_TIMEOUT_MS;
        expect(r.unreachable('bath')).to.equal(false);
        now += 1;
        expect(r.unreachable('bath')).to.equal(true);
        r.seen('bath');
        expect(r.unreachable('bath')).to.equal(false);
    });

    it('a receiver that never reported since the start is unknown first and unreachable after a while', () => {
        const r = create();
        r.expect('cellar');
        r.seen('cellar');
        expect(r.unreachable('cellar')).to.equal(undefined);
        now += RECEIVER_TIMEOUT_MS + 1;
        expect(r.unreachable('cellar')).to.equal(true);
        r.status('cellar', true);
        r.expect('cellar');
        expect(r.unreachable('cellar')).to.equal(false);
        expect(r.receiverIds).to.deep.equal(['cellar']);
        r.forget('cellar');
        expect(r.receiverIds).to.deep.equal([]);
        expect(r.unreachable('cellar')).to.equal(undefined);
    });
});
