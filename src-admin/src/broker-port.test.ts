import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mayProposePort } from './broker-port.ts';

const fresh = { MQTTUseServer: false, MQTTServerPort: 1883 };
const chosen = { MQTTUseServer: true, MQTTServerPort: 1883 };

void describe('proposal for the port of the built-in broker', () => {
    void it('is made for whoever just chose the built-in broker', () => {
        assert.equal(mayProposePort(chosen, fresh, false), true);
        assert.equal(mayProposePort({ MQTTUseServer: true }, {}, false), true);
        assert.equal(mayProposePort(chosen, undefined, false), true);
    });
    void it('never replaces a stored port, also not while the adapter restarts after saving', () => {
        const saved = { MQTTUseServer: true, MQTTServerPort: 18810 };
        assert.equal(mayProposePort(saved, saved, false), false);
        // 1883 on purpose
        assert.equal(mayProposePort(chosen, chosen, false), false);
        // switched to the other broker and back without saving
        assert.equal(mayProposePort(chosen, saved, false), false);
    });
    void it('never replaces a typed port', () => {
        assert.equal(mayProposePort({ ...chosen, MQTTServerPort: 1884 }, fresh, true), false);
        assert.equal(mayProposePort(chosen, fresh, true), false);
        // left over from the other broker or typed before the page was opened again
        assert.equal(mayProposePort({ ...chosen, MQTTServerPort: 1884 }, fresh, false), false);
        assert.equal(mayProposePort({ ...chosen, MQTTServerPort: '1884' }, fresh, false), false);
    });
    void it('is not made for a broker of the user', () => {
        assert.equal(mayProposePort(fresh, fresh, false), false);
    });
});
