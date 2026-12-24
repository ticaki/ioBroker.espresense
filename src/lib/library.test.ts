import { expect } from 'chai';
import { Library, type AdapterClassDefinition } from './library';
import { writeRule } from './write-throttle';

const ID = 'devices.node_a.b.rssi';
const number = (): ioBroker.StateObject => ({
    _id: '',
    type: 'state',
    common: { name: 'x', type: 'number', role: 'value', read: true, write: false },
    native: {},
});

function setup(): { library: Library; written: [string, ioBroker.StateValue][] } {
    const written: [string, ioBroker.StateValue][] = [];
    const adapter = {
        name: 'espresense',
        instance: 0,
        FORBIDDEN_CHARS: /[\][*,;'"`<>\\?]/g,
        log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
        extendObject: () => Promise.resolve(),
        delObjectAsync: () => Promise.resolve(),
        setState: (id: string, state: ioBroker.SettableState) => {
            written.push([id, (state as ioBroker.State).val]);
            return Promise.resolve();
        },
    };
    const library = new Library(adapter as unknown as AdapterClassDefinition);
    library.defaults.updateStateOnChangeOnly = false;
    library.writeRule = writeRule;
    return { library, written };
}

describe('library: throttled states', () => {
    it('keeps the memory current, writes less, resets at once', async () => {
        const { library, written } = setup();
        await library.writedp(ID, -60, number());
        await library.writedp(ID, -61, number());
        expect(library.readdb(ID)?.val).to.equal(-61);
        expect(written).to.deep.equal([[ID, -60]]);
        await new Promise(resolve => setTimeout(resolve, 5));
        await library.garbageColleting('devices.', 1);
        await library.writedp(ID, -62, number());
        expect(written.map(w => w[1])).to.deep.equal([-60, -1, -62]);
    });

    it('does not write what the database holds from before the start', async () => {
        const { library, written } = setup();
        library.setdb(ID, 'state', -60, 'number');
        await library.writedp(ID, -60);
        expect(written).to.deep.equal([]);
        await library.writedp(ID, -61);
        expect(written).to.deep.equal([[ID, -61]]);
    });

    it('writes other states with every change and forgets deleted ones', async () => {
        const { library, written } = setup();
        const id = 'devices.phone.b.convertFactor';
        await library.writedp(id, -60, number());
        await library.writedp(id, -61, number());
        await library.writedp(id, -61, number());
        expect(written.map(w => w[1])).to.deep.equal([-60, -61]);
        await library.writedp(ID, -60, number());
        await library.deleteTree('devices.node_a');
        expect(library.throttle.has(ID)).to.equal(false);
    });
    it('switched off: a state is neither created nor written, the value stays in memory, old ones are removed', async () => {
        const created: string[] = [];
        const deleted: string[] = [];
        const { library, written } = setup();
        const adapter = (library as unknown as { adapter: Record<string, unknown> }).adapter;
        adapter.extendObject = (id: string) => {
            created.push(id);
            return Promise.resolve();
        };
        adapter.delObjectAsync = (id: string) => {
            deleted.push(id);
            return Promise.resolve();
        };
        // written as long as the values are wanted
        await library.writedp(ID, -60, number());
        await library.writedp('devices.node_a.b.rssiHour', -61.5, number());
        expect(created).to.deep.equal([ID, 'devices.node_a.b.rssiHour']);
        library.writeRule = id => writeRule(id, false, true, undefined, 'off');
        expect(await library.removeUnwritten()).to.equal(1);
        expect(deleted).to.deep.equal([ID]);
        await library.writedp(ID, -70, number());
        await library.writedp('devices.phone.b.distance', 3.2, number());
        await library.writedp('devices.node_a.b.rssiHour', -62, number());
        expect(created, 'no new object').to.deep.equal([ID, 'devices.node_a.b.rssiHour']);
        expect(written.map(w => w[0])).to.deep.equal([ID, 'devices.node_a.b.rssiHour', 'devices.node_a.b.rssiHour']);
        // the adapter itself still calculates with the values
        expect(library.readdb(ID)?.val).to.equal(-70);
        expect(library.readdb('devices.phone.b.distance')?.val).to.equal(3.2);
    });
});
