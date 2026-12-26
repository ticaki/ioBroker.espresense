import { expect } from 'chai';
import { nodeSettings, tuningOf } from './tuning';

describe('tuning', () => {
    it('not managed: nothing is sent and the single settings count', () => {
        expect(tuningOf({ nodeTuning: '', MQTTHandleInterval: 7 })).to.equal(undefined);
        expect(tuningOf({})).to.equal(undefined);
        expect(nodeSettings({ nodeTuning: '' })).to.equal(undefined);
        expect(tuningOf({ nodeTuning: 'unknown' as never })).to.equal(undefined);
    });

    it('profiles contain the collecting interval, whatever the single setting says', () => {
        expect(tuningOf({ nodeTuning: 'default', MQTTHandleInterval: 99 })?.handleS).to.equal(10);
        expect(tuningOf({ nodeTuning: 'balanced', MQTTHandleInterval: 99 })).to.deep.equal({
            skipMs: 3000,
            windowMs: 9000,
            distance: 0.5,
            handleS: 6,
        });
        expect(tuningOf({ nodeTuning: 'fast' })?.handleS).to.equal(4);
        // as with the values of the firmware: three reports in a window, calculated after every second report
        for (const profile of ['default', 'balanced', 'fast'] as const) {
            const t = tuningOf({ nodeTuning: profile })!;
            expect(t.windowMs, profile).to.equal(3 * t.skipMs);
            expect(t.handleS * 1000, profile).to.equal(2 * t.skipMs);
        }
    });

    it('the firmware default removes the values from the nodes, other profiles send them', () => {
        expect(nodeSettings({ nodeTuning: 'default' })).to.deep.equal({
            skip_ms: '',
            rssi_window_ms: '',
            skip_distance: '',
        });
        expect(nodeSettings({ nodeTuning: 'fast' })).to.deep.equal({
            skip_ms: '2000',
            rssi_window_ms: '6000',
            skip_distance: '0.3',
        });
    });

    it('custom values are limited', () => {
        const custom = { nodeTuning: 'custom' as const };
        expect(
            tuningOf({
                ...custom,
                nodeSkipMs: -5,
                nodeRssiWindowMs: 999_999,
                nodeSkipDistance: 99,
                MQTTHandleInterval: -1,
            }),
        ).to.deep.equal({ skipMs: 0, windowMs: 60_000, distance: 10, handleS: 0 });
        expect(tuningOf({ ...custom, nodeRssiWindowMs: 'x' as never })?.windowMs).to.equal(15_000);
    });
});
