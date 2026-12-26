import { expect } from 'chai';
import { CALIBRATION_MS, Calibrations } from './calibration';

describe('calibration', () => {
    let now: number;
    let timers: { at: number; run: () => void }[];
    let applied: unknown[];
    let connected: boolean;
    let calibrations: Calibrations;
    const advance = async (ms: number): Promise<void> => {
        now += ms;
        for (const timer of timers.splice(0)) {
            if (timer.at <= now) {
                timer.run();
            } else {
                timers.push(timer);
            }
        }
        await new Promise(resolve => setImmediate(resolve));
    };

    beforeEach(() => {
        now = 1e12;
        timers = [];
        applied = [];
        connected = true;
        calibrations = new Calibrations(
            {
                log: { info: () => {}, warn: () => {} },
                later: (run, ms) => timers.push({ at: now + ms, run }),
                absorption: () => 2.7,
                panelOffset: room => (room === 'panel' ? 3 : undefined),
                deviceRssi1m: () => undefined,
                connected: () => connected,
                applyDevice: (device, value) => {
                    applied.push([device, value]);
                    return Promise.resolve();
                },
                applyOffset: (room, value) => {
                    applied.push([room, value]);
                    return Promise.resolve();
                },
            },
            () => now,
        );
    });

    it('device: countdown, number of values and result', async () => {
        expect(calibrations.start('phone', 'node')).to.equal(undefined);
        expect(calibrations.start('phone', 'node')).to.equal('running');
        for (let i = 0; i < 10; i++) {
            calibrations.add('phone', 'node', -70, 1, -65);
            calibrations.add('phone', 'other', -40, 1, -65);
        }
        await advance(15_000);
        expect(calibrations.list[0]).to.include({ status: 'running', remaining: 30, total: 45, readings: 10 });
        await advance(CALIBRATION_MS);
        // -70 + 10 * 2.7 * log10(2)
        expect(applied).to.deep.equal([['phone', -62]]);
        expect(calibrations.list[0]).to.include({ status: 'done', before: -65, after: -62, remaining: 0 });
    });

    it('offset of a panel: the device value stays', async () => {
        expect(calibrations.start('phone', 'node', 'offset')).to.equal('notPanel');
        expect(calibrations.start('phone', 'panel', 'offset')).to.equal(undefined);
        for (let i = 0; i < 10; i++) {
            // already corrected by the old offset of 3 dB; expected in 2 m are -59 - 8.1 = -67.1
            calibrations.add('phone', 'panel', -72, 1, -59);
        }
        await advance(CALIBRATION_MS);
        expect(applied).to.deep.equal([['panel', 8]]);
        expect(calibrations.list[0]).to.include({ status: 'done', before: 3, after: 8 });
    });

    it('reasons for a failure', async () => {
        calibrations.start('phone', 'node');
        calibrations.start('phone', 'panel', 'offset');
        for (let i = 0; i < 10; i++) {
            calibrations.add('phone', 'panel', -100, 1, -59);
        }
        await advance(CALIBRATION_MS);
        expect(calibrations.list.map(c => c.error)).to.deep.equal(['few', 'implausible']);
        connected = false;
        calibrations.start('phone', 'node');
        for (let i = 0; i < 5; i++) {
            calibrations.add('phone', 'node', -70, 1);
        }
        await advance(CALIBRATION_MS);
        expect(calibrations.list.find(c => c.room === 'node')?.error).to.equal('notConnected');
        expect(applied).to.deep.equal([]);
        await advance(11 * 60_000);
        expect(calibrations.list).to.deep.equal([]);
    });
});
