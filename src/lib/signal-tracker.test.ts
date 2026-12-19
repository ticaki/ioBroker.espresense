import { expect } from 'chai';
import { SignalTracker } from './signal-tracker';

describe('signal-tracker', () => {
    let now: number;
    let scanning: boolean;
    let tracker: SignalTracker;
    const run = (seconds: number, report: (t: number) => void = () => {}): void => {
        for (let i = 0; i < seconds; i++) {
            now += 1000;
            for (const r of ['a', 'b', 'c']) {
                tracker.seen(r);
            }
            report(i);
        }
    };
    const add = (receiver: string, rssi: number): void => tracker.add('phone', receiver, { rssi, n: 2, t: now }, false);

    beforeEach(() => {
        now = 1e12;
        scanning = true;
        tracker = new SignalTracker(
            30_000,
            15_000,
            r => r !== 'c' || scanning,
            () => now,
        );
        for (const r of ['a', 'b', 'c']) {
            tracker.setOnline(r, true);
        }
    });

    it('heard, not heard and not known yet are three different things', () => {
        run(5, () => add('a', -60));
        expect(tracker.signals('phone')).to.deep.equal({ a: { heard: true, rssi: -60, sd: 0, n: 1 } });
        run(30, () => add('a', -60));
        expect(tracker.signals('phone')).to.deep.equal({
            a: { heard: true, rssi: -60, sd: 0, n: 1 },
            b: { heard: false },
            c: { heard: false },
        });
    });

    it('offline is not the same as not heard, also some time after the return', () => {
        run(40, () => add('a', -60));
        tracker.setOnline('b', false);
        expect(tracker.signals('phone')).to.not.have.property('b');
        run(10, () => add('a', -60));
        tracker.setOnline('b', true);
        run(20, () => add('a', -60));
        expect(tracker.signals('phone')).to.not.have.property('b');
        run(15, () => add('a', -60));
        expect(tracker.signals('phone').b).to.deep.equal({ heard: false });
    });

    it('a panel with its scanner switched off or without any message says nothing', () => {
        run(40, () => add('a', -60));
        scanning = false;
        expect(tracker.signals('phone')).to.not.have.property('c');
        now += 6 * 60_000;
        tracker.seen('b');
        add('a', -60);
        expect(tracker.signals('phone')).to.not.have.property('b');
    });

    it('a stored message does not make a receiver online', () => {
        tracker.setOnline('b', false);
        tracker.seen('b');
        tracker.seen('unknown');
        expect(tracker.isOnline('b')).to.equal(false);
        expect(tracker.receiverIds).to.not.include('unknown');
    });

    it('follows a change of the place quickly', () => {
        run(60, () => add('a', -60));
        run(10, () => add('a', -80));
        const s = tracker.signals('phone').a;
        expect(s.heard && s.rssi).to.be.closeTo(-80, 3);
    });

    it('does not grow over weeks', () => {
        for (let i = 0; i < 5000; i++) {
            now += 60_000;
            tracker.setOnline('a', true);
            tracker.add(`random${i}`, 'a', { rssi: -70, n: 1, t: now }, true);
            tracker.setOnline(`old${i}`, true);
            tracker.prune();
        }
        expect(tracker.sizes.devices).to.be.lessThan(5);
        expect(tracker.sizes.receivers).to.be.lessThan(1500);
    });
});
