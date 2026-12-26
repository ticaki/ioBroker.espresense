import { expect } from 'chai';
import { nodeNames, receiverTopics } from './receiver-remove';

describe('receiver-remove', () => {
    it('one topic per top level state of the node, none for states of the adapter', () => {
        const states = [
            'status',
            'telemetry.ip',
            'telemetry.ver',
            'max_distance',
            'led_1.color.r',
            'max_distance_ioBroker',
            'positionsArray',
            'roomEnum',
            'devices',
            'occupancy',
            'restart',
            'unreach',
        ].map(s => `rooms.bath.${s}`);
        expect(receiverTopics('bath', [...states, 'rooms.bathroom.absorption'])).to.deep.equal(
            ['led_1', 'max_distance', 'status', 'telemetry'].map(s => `espresense/rooms/bath/${s}`),
        );
    });

    it('uses the name of the node as received, also for topics without a state', () => {
        const seen = ['espresense/rooms/Gäste Bad/status', 'espresense/rooms/Gäste Bad/absorption/set'];
        expect(nodeNames('G_ste_Bad', seen)).to.deep.equal(['Gäste Bad']);
        expect(
            receiverTopics('G_ste_Bad', ['rooms.G_ste_Bad.status', 'rooms.G_ste_Bad.telemetry.ip'], seen),
        ).to.deep.equal(['absorption/set', 'status', 'telemetry'].map(s => `espresense/rooms/Gäste Bad/${s}`));
        expect(nodeNames('bath', [])).to.deep.equal(['bath']);
    });
});
