/**
 * Adversarial (black-box) tests for room-assignment.ts.
 *
 * Expectations derive from the spec (hysteresis with relative AND absolute margin, dwell time,
 * stale/maxDistance filtering, changed flag), not from the implementation.
 */
import { expect } from 'chai';
import { NOT_HOME, RoomAssignment, type RoomReading, type RoomAssignmentOptions } from './room-assignment';

const opts: RoomAssignmentOptions = { relativeMargin: 0.2, absoluteMargin: 0.3, minDwellMs: 5000, staleMs: 30_000 };

function r(room: string, distance: number, ts: number, maxDistance?: number): RoomReading {
    return { room, distance, ts, maxDistance };
}

/**
 * Create an assignment that is already settled in `room` at t=0.
 *
 * @param room the room the device is in
 * @param d its distance to the node of that room, in metres
 * @param o options of the assignment
 */
function settled(room: string, d = 2, o: RoomAssignmentOptions = opts): RoomAssignment {
    const a = new RoomAssignment(o);
    const res = a.update([r(room, d, 0)], 0);
    expect(res.room).to.equal(room);
    return a;
}

describe('ADVERSARIAL room-assignment => validity filter', () => {
    it('NaN / Infinity / negative distances are ignored -> not_home with distance null', () => {
        const a = new RoomAssignment(opts);
        const res = a.update([r('a', NaN, 0), r('b', Infinity, 0), r('c', -1, 0), r('d', -Infinity, 0)], 0);
        expect(res.room).to.equal(NOT_HOME);
        expect(res.distance).to.equal(null);
        expect(res.changed).to.equal(false); // was not_home before
    });

    it('empty readings -> not_home, distance null, changed false initially', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([], 0)).to.deep.equal({ room: NOT_HOME, distance: null, changed: false });
    });

    it('a negative distance must not beat a valid one', () => {
        const a = new RoomAssignment(opts);
        const res = a.update([r('ghost', -5, 0), r('office', 3, 0)], 0);
        expect(res.room).to.equal('office');
        expect(res.distance).to.equal(3);
    });

    it('distance 0 is valid', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([r('office', 0, 0)], 0).room).to.equal('office');
    });

    it('staleMs boundary: now - ts == staleMs is valid, staleMs + 1 is not', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([r('office', 1, 0)], 30_000).room).to.equal('office');
        const res = a.update([r('office', 1, 0)], 30_001);
        expect(res.room).to.equal(NOT_HOME);
        expect(res.changed).to.equal(true);
        expect(res.distance).to.equal(null);
    });

    it('maxDistance = 0 only accepts distance 0', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([r('office', 0.1, 0, 0)], 0).room).to.equal(NOT_HOME);
        expect(a.update([r('office', 0, 0, 0)], 0).room).to.equal('office');
    });

    it('maxDistance negative (-1) means no limit', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([r('office', 50, 0, -1)], 0).room).to.equal('office');
    });

    it('distance exactly maxDistance is valid', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([r('office', 4, 0, 4)], 0).room).to.equal('office');
    });

    it('NaN maxDistance does not reject everything silently into crash (no exception)', () => {
        // UNSURE: spec says maxDistance undefined or <0 = no limit; NaN is neither. Only require no crash.
        const a = new RoomAssignment(opts);
        expect(() => a.update([r('office', 1, 0, NaN)], 0)).to.not.throw();
    });

    it('reading with future timestamp (clock skew) is treated as fresh', () => {
        const a = new RoomAssignment(opts);
        expect(a.update([r('office', 1, 10_000)], 0).room).to.equal('office');
    });

    it('does not mutate the readings array (order)', () => {
        const a = new RoomAssignment(opts);
        const readings = [r('far', 9, 0), r('near', 1, 0), r('mid', 4, 0)];
        const copy = readings.map(x => ({ ...x }));
        a.update(readings, 0);
        expect(readings).to.deep.equal(copy);
    });
});

describe('ADVERSARIAL room-assignment => immediate switches', () => {
    it('from not_home takes the nearest valid room immediately, changed true', () => {
        const a = new RoomAssignment(opts);
        const res = a.update([r('far', 9, 0), r('near', 1, 0), r('mid', 4, 0)], 0);
        expect(res).to.deep.equal({ room: 'near', distance: 1, changed: true });
    });

    it('current room exceeding its maxDistance counts as no valid reading -> immediate switch', () => {
        const a = settled('office', 2);
        const res = a.update([r('office', 6, 100, 5), r('kitchen', 5.9, 100)], 100);
        // office is invalid (6 > 5) -> switch immediately to the nearest valid one even though kitchen is not clearly closer
        expect(res.room).to.equal('kitchen');
        expect(res.changed).to.equal(true);
    });

    it('current room stale -> immediate switch to nearest valid, NOT to a closer-looking stale room', () => {
        const a = settled('office', 2);
        const res = a.update(
            [r('office', 2, 0), r('bath', 0.1, 0), r('kitchen', 5, 40_000), r('hall', 3, 40_000)],
            40_000,
        );
        expect(res.room).to.equal('hall');
        expect(res.distance).to.equal(3);
    });

    it('back to not_home and changed flag sequence', () => {
        const a = settled('office');
        expect(a.update([], 1000)).to.deep.equal({ room: NOT_HOME, distance: null, changed: true });
        expect(a.update([], 2000)).to.deep.equal({ room: NOT_HOME, distance: null, changed: false });
        const back = a.update([r('office', 1, 3000)], 3000);
        expect(back).to.deep.equal({ room: 'office', distance: 1, changed: true });
    });
});

describe('ADVERSARIAL room-assignment => hysteresis margins', () => {
    it('relative margin met but absolute margin not -> never switches (0.5 m vs 0.3 m: 40 %, 0.2 m)', () => {
        const a = settled('office', 0.5);
        for (let t = 1000; t <= 60_000; t += 1000) {
            const res = a.update([r('office', 0.5, t), r('kitchen', 0.3, t)], t);
            expect(res.room, `t=${t}`).to.equal('office');
            expect(res.changed).to.equal(false);
        }
    });

    it('absolute margin met but relative not -> never switches (10 m vs 8.5 m: 15 %, 1.5 m)', () => {
        const a = settled('office', 10);
        for (let t = 1000; t <= 60_000; t += 1000) {
            expect(a.update([r('office', 10, t), r('kitchen', 8.5, t)], t).room, `t=${t}`).to.equal('office');
        }
    });

    it('both margins met -> switches after dwell (0.5 m vs 0.1 m)', () => {
        const a = settled('office', 0.5);
        expect(a.update([r('office', 0.5, 1000), r('kitchen', 0.1, 1000)], 1000).room).to.equal('office');
        expect(a.update([r('office', 0.5, 7000), r('kitchen', 0.1, 7000)], 7000).room).to.equal('kitchen');
    });

    it('current distance 0: nothing can be closer, stays, no NaN distance', () => {
        const a = settled('office', 0);
        for (let t = 1000; t <= 20_000; t += 1000) {
            const res = a.update([r('office', 0, t), r('kitchen', 0, t)], t);
            expect(res.room).to.equal('office');
            expect(res.distance).to.equal(0);
        }
    });

    it('tie never switches away from the current room', () => {
        const a = settled('office', 2);
        for (let t = 1000; t <= 20_000; t += 1000) {
            expect(a.update([r('kitchen', 2, t), r('office', 2, t)], t).room).to.equal('office');
        }
    });

    it('returned distance follows the current room reading even when not switching', () => {
        const a = settled('office', 2);
        const res = a.update([r('office', 2.4, 1000), r('kitchen', 2.3, 1000)], 1000);
        expect(res.room).to.equal('office');
        expect(res.distance).to.equal(2.4);
    });
});

describe('ADVERSARIAL room-assignment => dwell timer', () => {
    it('a third room taking over as candidate restarts the dwell timer', () => {
        const a = settled('office', 4);
        // kitchen clearly closer from t=1000
        a.update([r('office', 4, 1000), r('kitchen', 1, 1000), r('bath', 5, 1000)], 1000);
        a.update([r('office', 4, 3000), r('kitchen', 1, 3000), r('bath', 5, 3000)], 3000);
        // bath becomes the best candidate at t=4000
        a.update([r('office', 4, 4000), r('kitchen', 1, 4000), r('bath', 0.5, 4000)], 4000);
        // t=6500: kitchen's original timer (1000) would be over, bath's (4000) is not.
        const res = a.update([r('office', 4, 6500), r('kitchen', 1, 6500), r('bath', 0.5, 6500)], 6500);
        expect(res.room).to.equal('office');
        const res2 = a.update([r('office', 4, 9100), r('kitchen', 1, 9100), r('bath', 0.5, 9100)], 9100);
        expect(res2.room).to.equal('bath');
    });

    it('candidate disappears (no reading) mid-dwell -> timer restarts when it returns', () => {
        const a = settled('office', 4);
        a.update([r('office', 4, 1000), r('kitchen', 1, 1000)], 1000);
        a.update([r('office', 4, 3000)], 3000); // kitchen not seen -> not clearly closer
        const res = a.update([r('office', 4, 6100), r('kitchen', 1, 6100)], 6100);
        // dwell restarted at 6100 -> must not switch yet
        expect(res.room).to.equal('office');
        expect(a.update([r('office', 4, 11_200), r('kitchen', 1, 11_200)], 11_200).room).to.equal('kitchen');
    });

    it('candidate stale mid-dwell -> timer restarts', () => {
        const a = settled('office', 4);
        a.update([r('office', 4, 1000), r('kitchen', 1, 1000)], 1000);
        // kitchen reading from t=1000 is now stale (staleMs 30 s) but office is fresh
        a.update([r('office', 4, 32_000), r('kitchen', 1, 1000)], 32_000);
        const res = a.update([r('office', 4, 33_000), r('kitchen', 1, 33_000)], 33_000);
        expect(res.room).to.equal('office');
    });

    it('after a switch the old dwell state is cleared (switch back needs a fresh dwell)', () => {
        const a = settled('office', 4);
        a.update([r('office', 4, 1000), r('kitchen', 1, 1000)], 1000);
        expect(a.update([r('office', 4, 6000), r('kitchen', 1, 6000)], 6000).room).to.equal('kitchen');
        // immediately office clearly closer
        const res = a.update([r('office', 0.2, 6100), r('kitchen', 3, 6100)], 6100);
        expect(res.room).to.equal('kitchen');
        expect(res.changed).to.equal(false);
    });

    it('dwell accumulated against old current room does not carry over after an immediate (stale) switch', () => {
        const a = settled('office', 4);
        // kitchen candidate from 1000
        a.update([r('office', 4, 1000), r('kitchen', 1, 1000), r('hall', 2, 1000)], 1000);
        // office goes stale -> immediate switch to nearest valid (kitchen, 1)... use a case where hall is nearest
        a.update([r('office', 4, 1000), r('kitchen', 1.2, 40_000), r('hall', 1, 40_000)], 40_000);
        expect(a.room).to.equal('hall');
        // now kitchen (old candidate since t=1000) is clearly closer than hall; must wait a fresh dwell
        const res = a.update([r('hall', 1.5, 40_100), r('kitchen', 0.2, 40_100)], 40_100);
        expect(res.room).to.equal('hall');
    });

    it('now going backwards does not trigger a premature switch', () => {
        const a = settled('office', 4);
        a.update([r('office', 4, 10_000), r('kitchen', 1, 10_000)], 10_000);
        const res = a.update([r('office', 4, 2000), r('kitchen', 1, 2000)], 2000);
        expect(res.room).to.equal('office');
    });

    it('now going far backwards and forwards again does not switch before the dwell has really elapsed', () => {
        // candidate seen at 100_000; clock jumps back to 0 (e.g. NTP correction) and readings are continuously
        // "clearly closer". The switch must not happen at t=100 just because the timer logic got confused.
        const a = new RoomAssignment(opts);
        a.update([r('office', 4, 99_000)], 99_000);
        a.update([r('office', 4, 100_000), r('kitchen', 1, 100_000)], 100_000);
        const res = a.update([r('office', 4, 100), r('kitchen', 1, 100)], 100);
        expect(res.room).to.equal('office');
        expect(Number.isFinite(res.distance)).to.equal(true);
    });

    it('after a backwards clock jump the switch is not blocked for the size of the jump', () => {
        // Clock jumps back by ~100 s while kitchen is continuously clearly closer. After 5 s + 1 tick of
        // (new) clock time the dwell condition has been met for well over minDwellMs. A device must not be
        // stuck in the wrong room until the clock catches up with the old timestamp (100 s later).
        // UNSURE: spec only says "now going backwards" must be handled, not how exactly.
        const a = new RoomAssignment(opts);
        a.update([r('office', 4, 99_000)], 99_000);
        a.update([r('office', 4, 100_000), r('kitchen', 1, 100_000)], 100_000);
        let res = a.update([r('office', 4, 100), r('kitchen', 1, 100)], 100);
        for (let t = 1100; t <= 12_100; t += 1000) {
            res = a.update([r('office', 4, t), r('kitchen', 1, t)], t);
        }
        expect(res.room).to.equal('kitchen');
    });

    it('exactly minDwellMs after the candidate appeared switches (or at latest next tick)', () => {
        const a = settled('office', 4);
        a.update([r('office', 4, 1000), r('kitchen', 1, 1000)], 1000);
        const res = a.update([r('office', 4, 6001), r('kitchen', 1, 6001)], 6001);
        expect(res.room).to.equal('kitchen');
    });
});

describe('ADVERSARIAL room-assignment => degenerate options', () => {
    const zero: RoomAssignmentOptions = { relativeMargin: 0, absoluteMargin: 0, minDwellMs: 0, staleMs: 30_000 };

    it('0 margins and 0 dwell: a strictly closer room wins on the same update', () => {
        // minDwellMs = 0 (allowed: admin roomMinDwell min 0) means no waiting time at all.
        const a = settled('office', 2, zero);
        const res = a.update([r('office', 2, 1000), r('kitchen', 1.9, 1000)], 1000);
        expect(res.room).to.equal('kitchen');
        expect(res.changed).to.equal(true);
    });

    it('0 margins and 0 dwell: an equally distant room does not cause flapping', () => {
        const a = settled('office', 2, zero);
        for (let t = 1000; t <= 5000; t += 1000) {
            const res = a.update([r('kitchen', 2, t), r('office', 2, t)], t);
            expect(res.room).to.equal('office');
            expect(res.changed).to.equal(false);
        }
    });

    it('staleMs = 0 accepts readings with ts == now only', () => {
        const a = new RoomAssignment({ ...opts, staleMs: 0 });
        expect(a.update([r('office', 1, 1000)], 1000).room).to.equal('office');
        expect(a.update([r('office', 1, 1000)], 1001).room).to.equal(NOT_HOME);
    });

    it('relativeMargin 0.9 (admin max 90 %) still switches for a very clear win after dwell', () => {
        const a = settled('office', 10, { ...opts, relativeMargin: 0.9 });
        a.update([r('office', 10, 1000), r('kitchen', 0.5, 1000)], 1000);
        expect(a.update([r('office', 10, 7000), r('kitchen', 0.5, 7000)], 7000).room).to.equal('kitchen');
    });
});

describe('ADVERSARIAL room-assignment => duplicate readings for one room', () => {
    it('two readings for the current room: no crash, room stays, changed false', () => {
        const a = settled('office', 2);
        const res = a.update([r('office', 5, 1000), r('office', 1, 1000), r('kitchen', 3, 1000)], 1000);
        expect(res.room).to.equal('office');
        expect(res.changed).to.equal(false);
        expect([1, 5]).to.include(res.distance);
    });

    it('two readings for the current room over dwell: never switches to itself with changed=true', () => {
        const a = settled('office', 2);
        for (let t = 1000; t <= 20_000; t += 1000) {
            const res = a.update([r('office', 5, t), r('office', 0.5, t)], t);
            expect(res.room).to.equal('office');
            expect(res.changed).to.equal(false);
        }
    });

    it('duplicate readings where the stale one is closer: the fresh one counts', () => {
        const a = settled('office', 2);
        const res = a.update([r('kitchen', 0.1, 0), r('kitchen', 5, 40_000), r('office', 4, 40_000)], 40_000);
        expect(res.room).to.equal('office');
    });
});

describe('ADVERSARIAL room-assignment => instances', () => {
    it('default options are not shared/mutated across instances', () => {
        const a = new RoomAssignment();
        const b = new RoomAssignment();
        a.update([r('office', 1, 0)], 0);
        expect(b.room).to.equal(NOT_HOME);
    });

    it('room ids that look special ("not_home", "", "__proto__") do not break the logic', () => {
        const a = new RoomAssignment(opts);
        expect(() => a.update([r('__proto__', 1, 0), r('', 2, 0)], 0)).to.not.throw();
        expect(a.room).to.equal('__proto__');
    });
});
