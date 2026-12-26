import { expect } from 'chai';
import { isRenamed, newName, newRole } from './state-names';

const ID = 'devices.phone.presense';
const NEW = { en: 'Received', de: 'Empfangen' };

describe('names of states that changed', () => {
    it('an old name is replaced, in every form it was written', () => {
        for (const old of [{ en: 'Presense', de: 'Anwesenheit' }, 'Presense', 'genericStateObjects.presense', '']) {
            expect(newName(ID, old, NEW)).to.equal(NEW);
        }
        expect(newName(ID, undefined, NEW)).to.equal(NEW);
        // a language was added
        expect(newName(ID, { en: 'Received' }, NEW)).to.equal(NEW);
    });

    it('the new one and one of the user stay', () => {
        for (const name of [
            { ...NEW },
            'Mein Handy',
            { en: 'Presense', de: 'Mein Handy' },
            { ...NEW, de: 'Mein Handy' },
        ]) {
            expect(newName(ID, name, NEW)).to.equal(undefined);
        }
    });

    it('other states are left alone', () => {
        expect(isRenamed(ID)).to.equal(true);
        expect(isRenamed('presense')).to.equal(true);
        expect(isRenamed('devices.phone.room')).to.equal(false);
        expect(isRenamed('devices.phone.toString')).to.equal(false);
        expect(newName('devices.phone.room', 'x', NEW)).to.equal(undefined);
    });
});

describe('roles of states that changed', () => {
    it('only the old role is replaced, one of the user and other states stay', () => {
        const role = 'sensor.presence';
        expect(newRole(ID, 'indicator.reachable', role)).to.equal(role);
        expect(newRole(ID, role, role)).to.equal(undefined);
        expect(newRole(ID, 'indicator', role)).to.equal(undefined);
        expect(newRole(ID, undefined, role)).to.equal(undefined);
        expect(newRole('panels.a0b1.online', 'indicator.reachable', role)).to.equal(undefined);
    });
});
