import { expect } from 'chai';
import { DEVICE_LIST_INTERVAL_MS, DEVICE_LIST_KEEP_MS, DeviceList } from './device-list';

describe('device list', () => {
    it('has to be written for a new device or name only', () => {
        const list = new DeviceList(0);
        expect(list.see('a', 'A', 1)).to.equal(true);
        expect(list.see('a', 'A', 2)).to.equal(false);
        expect(list.devices.a.lc).to.equal(2);
        expect(list.see('a', 'B', 3)).to.equal(true);
    });

    it('tells whether a device is received at the moment', () => {
        const list = new DeviceList(0);
        list.see('a', 'A', 1000);
        expect(list.isReceived('a', 30_000, 31_000)).to.equal(true);
        expect(list.isReceived('a', 30_000, 31_001)).to.equal(false);
        expect(list.isReceived('b', 30_000, 1000)).to.equal(false);
    });

    it('is cleaned up and written every 10 minutes', () => {
        const list = new DeviceList(0);
        list.see('old', 'old', 0);
        list.see('new', 'new', DEVICE_LIST_INTERVAL_MS - DEVICE_LIST_KEEP_MS);
        expect(list.maintain(DEVICE_LIST_INTERVAL_MS - 1)).to.equal(false);
        expect(Object.keys(list.devices)).to.have.length(2);
        expect(list.maintain(DEVICE_LIST_INTERVAL_MS)).to.equal(true);
        expect(Object.keys(list.devices)).to.deep.equal(['new']);
        expect(list.maintain(DEVICE_LIST_INTERVAL_MS + 1)).to.equal(false);
    });

    it('takes over the stored list', () => {
        const list = new DeviceList(0);
        list.load('{"a":{"name":"A","lc":5}}', 10);
        expect(list.see('a', 'A', 11)).to.equal(false);
    });
});
