import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'chai';
import { Library, type AdapterClassDefinition } from './library';
import { writeRule } from './write-throttle';

// not the whole adapter-core, it needs a js-controller
// eslint-disable-next-line @typescript-eslint/no-require-imports
const I18n = require('@iobroker/adapter-core/i18n');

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
        getForeignObjectAsync: () => Promise.resolve({ common: { language: 'de' } }),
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

describe('library: a state got a new name', () => {
    it('objects from before get it once, a name of the user stays', async () => {
        const { library } = setup();
        const objects: Record<string, ioBroker.StateObject> = {};
        const renamed: string[] = [];
        const add = (id: string, name: ioBroker.StringOrTranslated): void => {
            objects[id] = { ...number(), common: { ...number().common, type: 'boolean', name } };
        };
        add('devices.phone.presense', { en: 'Presense', de: 'Anwesenheit' });
        add('devices.phone.flur.presense', 'My phone');
        add('devices.phone.room', 'Presense');
        const adapter = (library as unknown as { adapter: Record<string, unknown> }).adapter;
        adapter.getObjectAsync = (id: string) => Promise.resolve(objects[id]);
        adapter.extendObject = (id: string, change: ioBroker.Object) => {
            if (change.common.name) {
                renamed.push(id);
                objects[id].common.name = change.common.name;
            }
            return Promise.resolve();
        };
        const state = { val: true, ts: 1, ack: true };
        const start = (): Promise<void> =>
            library.initStates(Object.fromEntries(Object.keys(objects).map(id => [`espresense.0.${id}`, state])));
        await library.init(I18n);
        await start();
        const name = library.getTranslationObj('genericStateObjects.presense');
        const definition = (): ioBroker.StateObject => ({ ...number(), common: { ...number().common, name } });
        await library.writedp('devices.phone.presense', true, definition());
        await library.writedp('devices.phone.flur.presense', true, definition());
        await start();
        expect(objects['devices.phone.presense'].common.name).to.deep.equal(name);
        expect(objects['devices.phone.flur.presense'].common.name).to.equal('My phone');
        expect(renamed).to.deep.equal(['devices.phone.presense']);
        // all others as before
        await library.writedp('devices.phone.room', 'x', number());
        expect(objects['devices.phone.room'].common.name).to.equal('x');
    });
});

describe('library: a state got a new role', () => {
    it('at the start, also for a device that is away; one of the user stays', async () => {
        const { library } = setup();
        const objects: Record<string, ioBroker.StateObject> = {};
        for (const [id, role] of [
            ['devices.phone.presense', 'indicator.reachable'],
            ['devices.phone.flur.presense', 'indicator.reachable'],
            ['devices.tag.presense', 'indicator'],
            ['panels.a0b1.online', 'indicator.reachable'],
        ]) {
            objects[id] = { ...number(), common: { ...number().common, type: 'boolean', role, name: 'My name' } };
        }
        const changes: string[] = [];
        const adapter = (library as unknown as { adapter: Record<string, unknown> }).adapter;
        adapter.getObjectAsync = (id: string) => Promise.resolve(objects[id]);
        adapter.extendObject = (id: string, change: ioBroker.Object) => {
            changes.push(id);
            Object.assign(objects[id].common, change.common);
            return Promise.resolve();
        };
        const start = (): Promise<void> =>
            library.initStates(
                Object.fromEntries(
                    Object.keys(objects).map(id => [`espresense.0.${id}`, { val: false, ts: 1, ack: true }]),
                ),
            );
        await library.init(I18n);
        // nothing is written: the device does not report
        await start();
        await start();
        expect(Object.values(objects).map(o => o.common.role)).to.deep.equal([
            'sensor.presence',
            'sensor.presence',
            'indicator',
            'indicator.reachable',
        ]);
        expect(Object.values(objects).every(o => o.common.name === 'My name')).to.equal(true);
        expect(changes).to.deep.equal(['devices.phone.presense', 'devices.phone.flur.presense']);
    });
});

describe('library: states are loaded twice at the start', () => {
    it('the objects are read once, the values are up to date, what was removed or written meanwhile is not kept', async () => {
        const { library } = setup();
        const read: string[] = [];
        const adapter = (library as unknown as { adapter: Record<string, unknown> }).adapter;
        adapter.getObjectAsync = (id: string) => {
            read.push(id);
            return Promise.resolve(id.endsWith('missing') ? null : number());
        };
        const load = (values: Record<string, number>): Promise<void> =>
            library.initStates(
                Object.fromEntries(
                    Object.entries(values).map(([id, val]) => [`espresense.0.${id}`, { val, ts: 1, ack: true }]),
                ),
            );
        await load({ 'rooms.a.x': 1, 'rooms.b.x': 2, 'rooms.c.x': 3, 'rooms.d.missing': 4 });
        expect(read).to.deep.equal(['rooms.a.x', 'rooms.b.x', 'rooms.c.x', 'rooms.d.missing']);
        await library.writedp('rooms.b.x', 5, number());
        read.length = 0;
        // changed by the user while the adapter was starting, one removed, one new
        await load({ 'rooms.a.x': 7, 'rooms.b.x': 5, 'rooms.d.missing': 4, 'rooms.e.x': 9 });
        expect(read).to.deep.equal(['rooms.b.x', 'rooms.d.missing', 'rooms.e.x']);
        expect(library.readdb('rooms.a.x')).to.include({ val: 7, init: true, stateTyp: 'number' });
        expect(library.readdb('rooms.a.x')?.obj?.common.name).to.equal(number().common.name);
        expect(library.readdb('rooms.c.x')).to.equal(undefined);
        expect(library.readdb('rooms.e.x')?.val).to.equal(9);
    });
});

describe('library: names in all languages', () => {
    const LANGUAGES = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];
    const key = 'genericStateObjects.presense';
    const textOf = (language: string): string =>
        JSON.parse(readFileSync(join(__dirname, `../../admin/i18n/${language}.json`), 'utf8'))[key];

    it('has the text of every language', async () => {
        const { library } = setup();
        await library.init(I18n);
        expect(library.getTranslationObj(key)).to.deep.equal(
            Object.fromEntries(LANGUAGES.map(language => [language, textOf(language)])),
        );
        expect(library.getTranslationObj('no such text')).to.equal('no such text');
        expect(library.getTranslation(key)).to.equal(textOf('de'));
    });

    it('gives every state its own name', async () => {
        const { library } = setup();
        await library.init(I18n);
        const first = library.getTranslationObj(key) as Record<string, string>;
        first.en = 'changed';
        expect((library.getTranslationObj(key) as Record<string, string>).en).to.equal(textOf('en'));
    });
});
