import { expect } from 'chai';
import {
    DISTANCE_DELTA_SHARE,
    FAST_WRITE_MS,
    OCCASIONAL_WRITE_MS,
    LEVEL_DELTA_DB,
    planeDistance,
    SLOW_WRITE_MS,
    WriteThrottle,
    writeRule,
    type WriteRule,
} from './write-throttle';

const slow: WriteRule = { everyMs: 60_000 };
const delta: WriteRule = { everyMs: 60_000, delta: 0.3 };
const position: WriteRule = { everyMs: 60_000, delta: 0.25, distance: planeDistance };

describe('write throttle', () => {
    it('writes a new state at once, then changes after the interval only', () => {
        const t = new WriteThrottle();
        expect(t.offer('a', 1, 0, slow)).to.equal(true);
        expect(t.offer('a', 2, 1000, slow)).to.equal(false);
        expect(t.offer('a', 100, 59_999, slow)).to.equal(false);
        expect(t.offer('a', 3, 60_000, slow)).to.equal(true);
        expect(t.offer('a', 3, 200_000, slow), 'unchanged').to.equal(false);
    });

    it('compares with the value written last', () => {
        const t = new WriteThrottle();
        t.offer('q', 1, 0, delta);
        expect(t.offer('q', 1.2, 1, delta)).to.equal(false);
        // 0.3 from the written value, only 0.1 from the one before
        expect(t.offer('q', 1.3, 2, delta)).to.equal(true);
    });

    it('delta 0 writes every change, without a delta a text waits', () => {
        const t = new WriteThrottle();
        t.offer('a', 'x', 0, { everyMs: 60_000, delta: 0 });
        expect(t.offer('a', 'y', 1, { everyMs: 60_000, delta: 0 })).to.equal(true);
        t.offer('b', 'x', 0, slow);
        expect(t.offer('b', 'y', 1, slow)).to.equal(false);
    });

    it('writes reset values and the first value after them at once', () => {
        for (const reset of [-1, false, '', '[]']) {
            const t = new WriteThrottle();
            t.offer('a', 5, 0, slow);
            expect(t.offer('a', reset, 1, slow), String(reset)).to.equal(true);
            expect(t.offer('a', reset, 2, slow), 'again').to.equal(false);
            expect(t.offer('a', 5, 3, slow), 'first value after it').to.equal(true);
            expect(t.offer('a', 6, 4, slow)).to.equal(false);
        }
    });

    it('takes a reset with another value', () => {
        const t = new WriteThrottle();
        t.offer('a', 5, 0, slow);
        expect(t.offer('a', 100, 1, slow, { reset: true })).to.equal(true);
        expect(t.offer('a', 101, 2, slow)).to.equal(true);
    });

    it('writes held back values when they are due, without a new value', () => {
        const t = new WriteThrottle();
        t.offer('a', 1, 0, slow);
        t.offer('b', 1, 0, slow);
        t.offer('a', 2, 10, slow);
        t.offer('a', 3, 20, slow);
        t.offer('b', 2, 30, slow);
        t.offer('b', 1, 40, slow);
        expect(t.due(59_999)).to.deep.equal([]);
        expect(t.due(60_000), 'b is back at the written value').to.deep.equal([['a', 3]]);
        expect(t.due(200_000)).to.deep.equal([]);
        expect(t.offer('a', 4, 60_001, slow)).to.equal(false);
    });

    it('expired: the next change is written at once', () => {
        const t = new WriteThrottle();
        t.offer('a', 1, 0, slow);
        t.expire('a');
        expect(t.due(1)).to.deep.equal([]);
        expect(t.offer('a', 2, 2, slow)).to.equal(true);
        expect(t.offer('a', 3, 3, slow)).to.equal(false);
    });

    it('force writes an unchanged value, seed does not write', () => {
        const t = new WriteThrottle();
        t.seed('a', 1, slow);
        expect(t.offer('a', 1, 5, slow)).to.equal(false);
        expect(t.offer('a', 1, 6, slow, { force: true })).to.equal(true);
        t.seed('b', 1, slow);
        expect(t.offer('b', 2, 100_000, slow)).to.equal(true);
    });

    it('forgets a tree, not states that only begin alike', () => {
        const t = new WriteThrottle();
        for (const id of ['devices.a.x', 'devices.ab.x']) {
            t.offer(id, 1, 0, slow);
            t.offer(id, 2, 1, slow);
        }
        t.forget('devices.a');
        expect(t.has('devices.a.x')).to.equal(false);
        expect(t.due(100_000)).to.deep.equal([['devices.ab.x', 2]]);
    });

    it('position: from 0.25 m in the plane, height does not count', () => {
        const t = new WriteThrottle();
        t.offer('p', '[1,1,1]', 0, position);
        expect(t.offer('p', '[1.2,1,2]', 1, position)).to.equal(false);
        expect(t.offer('p', '[1.25,1,1]', 2, position)).to.equal(true);
    });

    it('position for home3d: plane is x/z, another plan counts as a move', () => {
        const at = (x: number, y: number, z: number, reference = 'a'): string => JSON.stringify({ x, y, z, reference });
        expect(planeDistance(at(0, 0, 0), at(0.3, 5, 0.4))).to.be.closeTo(0.5, 1e-9);
        expect(planeDistance(at(0, 0, 0), at(0, 0, 0, 'b'))).to.equal(Infinity);
        expect(planeDistance('[]', '[1,1,0]')).to.equal(Infinity);
    });
});

describe('write rules', () => {
    it('statistics and links between receivers are slow', () => {
        for (const id of [
            'devices.phone.kitchen.rssiVar',
            'devices.phone.kitchen.var',
            'devices.phone.kitchen.int',
            'devices.node_a.b.int',
            'devices.node_a.b.rssi',
            'devices.node_a.b.distanceConverted',
            'devices.node_a.b.friendlyRoomName',
        ]) {
            expect(writeRule(id)?.everyMs, id).to.equal(SLOW_WRITE_MS);
        }
    });

    it('values of a device at a receiver: by their change, but never faster than every 5 s', () => {
        for (const id of ['devices.phone.kitchen.rssi', 'devices.phone.kitchen.rawRssi']) {
            expect(writeRule(id), id).to.deep.include({
                everyMs: SLOW_WRITE_MS,
                delta: LEVEL_DELTA_DB,
                minMs: FAST_WRITE_MS,
            });
        }
        for (const id of ['devices.phone.kitchen.distance', 'devices.phone.kitchen.distanceConverted']) {
            expect(writeRule(id), id).to.deep.include({ delta: DISTANCE_DELTA_SHARE, minMs: FAST_WRITE_MS });
        }
        // a share of the distance: 1.5 m more are much at 3 m and nothing at 12 m
        const far = writeRule('devices.phone.kitchen.distance')!;
        const d = new WriteThrottle();
        d.offer('near', 3, 0, far);
        d.offer('far', 12, 0, far);
        expect(d.offer('near', 4.5, 10_000, far)).to.equal(true);
        expect(d.offer('far', 13.5, 10_000, far)).to.equal(false);
        expect(d.offer('far', 14.5, 10_000, far)).to.equal(true);
        // beside the receiver centimetres do not count
        d.offer('close', 0.2, 0, far);
        expect(d.offer('close', 0.3, 10_000, far)).to.equal(false);
        expect(writeRule('devices.phone.position')?.minMs).to.equal(FAST_WRITE_MS);
        // live, that is what the adapter is started with: by a quarter of the expected error, at least 0.1 m
        expect(writeRule('devices.phone.position', false, true)).to.deep.include({ delta: 0.1 });
        expect(writeRule('devices.phone.position', false, true)).to.not.have.property('minMs');
        expect(writeRule('devices.phone.position', false, true, () => 1.6)?.delta).to.be.closeTo(0.4, 1e-9);
        expect(writeRule('devices.phone.positionHome3d', false, true, () => 0.2)?.delta).to.equal(0.1);
        expect(writeRule('devices.phone.position', false, true, () => -1)?.delta).to.equal(0.1);
        expect(writeRule('devices.phone.positionQuality', false, true)).to.deep.include({ delta: 0.3 });
        expect(writeRule('devices.phone.positionQuality', false, true)).to.not.have.property('minMs');
        // a device lying still jitters: nothing is written, a walking one is
        const live = writeRule('devices.phone.position', false, true, () => 1.6)!;
        const p = new WriteThrottle();
        expect(p.offer('p', '[4,2,0]', 0, live)).to.equal(true);
        expect(p.offer('p', '[4.2,2.1,0]', 1000, live)).to.equal(false);
        expect(p.offer('p', '[3.9,1.8,0]', 2000, live)).to.equal(false);
        expect(p.offer('p', '[4.5,2,0]', 3000, live)).to.equal(true);
        expect(writeRule('devices.phone.kitchen.rssi', false, true)?.minMs).to.equal(FAST_WRITE_MS);
        // only if the user asks for it they are written with every report; statistics and links stay slow
        for (const id of ['devices.phone.kitchen.rssi', 'devices.phone.kitchen.distance', 'devices.phone.position']) {
            expect(writeRule(id, true), id).to.equal(undefined);
        }
        expect(writeRule('devices.phone.kitchen.var', true)?.everyMs).to.equal(SLOW_WRITE_MS);
        expect(writeRule('devices.node_a.b.rssi', true)?.everyMs).to.equal(SLOW_WRITE_MS);

        const rule = writeRule('devices.phone.kitchen.rssi')!;
        const t = new WriteThrottle();
        expect(t.offer('r', -60, 0, rule)).to.equal(true);
        // a clear change, but too early: held back, written as soon as 5 s are over
        expect(t.offer('r', -70, 1000, rule)).to.equal(false);
        expect(t.due(FAST_WRITE_MS - 1)).to.deep.equal([]);
        expect(t.due(FAST_WRITE_MS)).to.deep.equal([['r', -70]]);
        // a small change waits for the slow interval
        expect(t.offer('r', -71, 20_000, rule)).to.equal(false);
        expect(t.due(30_000)).to.deep.equal([]);
        expect(t.due(FAST_WRITE_MS + SLOW_WRITE_MS)).to.deep.equal([['r', -71]]);
        // late enough: at once
        expect(t.offer('r', -60, 200_000, rule)).to.equal(true);
    });

    it('single values per receiver: off, now and then, or by their change', () => {
        const ids = [
            'devices.phone.kitchen.rssi',
            'devices.phone.kitchen.distance',
            'devices.phone.kitchen.var',
            'devices.node_a.b.rawRssi',
            'devices.node_a.b.int',
        ];
        for (const id of ids) {
            expect(writeRule(id, false, true, undefined, 'off'), id).to.deep.include({ never: true });
            expect(writeRule(id, false, true, undefined, 'slow'), id).to.deep.equal({ everyMs: OCCASIONAL_WRITE_MS });
            expect(writeRule(id, false, true, undefined, 'live')?.everyMs, id).to.equal(SLOW_WRITE_MS);
            // the full rate needs the values to be written at all
            expect(writeRule(id, true, true, undefined, 'off'), id).to.deep.include({ never: true });
        }
        // what tells something stays as it is; of a link only the hourly value is left
        for (const id of ['devices.phone.kitchen.presense', 'devices.node_a.b.rssiHour', 'devices.phone.position']) {
            expect(writeRule(id, false, true, undefined, 'off')?.never, id).to.equal(undefined);
        }
        for (const id of ['devices.node_a.b.presense', 'devices.node_a.b.calibrate2m', 'devices.node_a.b.mac']) {
            expect(writeRule(id, false, true, undefined, 'off')?.never, id).to.equal(true);
            expect(writeRule(id, false, true, undefined, 'slow')?.never, id).to.equal(undefined);
        }
        expect(writeRule('devices.node_a.b', false, true, undefined, 'off'), 'the channel').to.equal(undefined);
        const off = writeRule('devices.phone.kitchen.rssi', false, true, undefined, 'off')!;
        const t = new WriteThrottle();
        expect(t.offer('r', -60, 0, off)).to.equal(false);
        expect(t.offer('r', -90, 1e9, off)).to.equal(false);
        expect(t.offer('r', -1, 2e9, off, { reset: true })).to.equal(false);
        expect(t.offer('r', -50, 3e9, off, { force: true })).to.equal(false);
        expect(t.due(4e9)).to.deep.equal([]);
        const slowly = writeRule('devices.phone.kitchen.rssi', false, true, undefined, 'slow')!;
        expect(t.offer('s', -60, 0, slowly)).to.equal(true);
        expect(t.offer('s', -90, 599_000, slowly)).to.equal(false);
        expect(t.due(600_000)).to.deep.equal([['s', -90]]);
    });

    it('leaves everything else alone', () => {
        for (const id of [
            'devices.phone.kitchen.presense',
            'devices.phone.presense',
            'devices.phone.room',
            'devices.phone.home',
            'devices.node_a.b.presense',
            'devices.node_a.b.rssiHour',
            'devices.node_a.b.rssiHourCount',
            'devices.node_a.b.calibrate2m',
            'devices.node_a.presense',
            'rooms.kitchen.telemetry.var',
            'panels.abc.scanning',
            'deviceDB',
        ]) {
            expect(writeRule(id), id).to.equal(undefined);
        }
    });
});
