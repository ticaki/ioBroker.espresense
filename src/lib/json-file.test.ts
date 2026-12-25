import { expect } from 'chai';
import { WalkFiles } from './json-file';
import type { AdapterClassDefinition } from './library';

type Entry = { id: string; room: string; reports: number[] };
const parse = (raw: unknown): Entry | undefined => ((raw as Entry)?.room ? (raw as Entry) : undefined);

function storage(): { files: Map<string, string>; log: string[]; reading: () => number; walks: WalkFiles } {
    const files = new Map<string, string>();
    const log: string[] = [];
    const note = (text: string): unknown => log.push(text);
    let [open, most] = [0, 0];
    const adapter = {
        namespace: 'espresense.0',
        log: { debug: note, info: note, warn: note, error: note },
        readDirAsync: () => Promise.resolve([...files.keys()].map(f => ({ file: f.replace('walks/', '') }))),
        readFileAsync: async (_: string, name: string) => {
            most = Math.max(most, ++open);
            await new Promise(resolve => setImmediate(resolve));
            open--;
            if (!files.has(name)) {
                throw new Error('Not exists');
            }
            return { file: Buffer.from(files.get(name)!) };
        },
        writeFileAsync: (_: string, name: string, text: string) => Promise.resolve(files.set(name, text)),
        delFileAsync: (_: string, name: string) => Promise.resolve(files.delete(name)),
    };
    const walks = new WalkFiles(adapter as unknown as AdapterClassDefinition, 'walks');
    return { files, log, reading: () => most, walks };
}

describe('files of the walks', () => {
    const walk = (id: string): Entry => ({ id, room: 'bad', reports: [1, 2] });

    it('read one after the other, unusable ones are skipped and stay', async () => {
        const { files, log, reading, walks } = storage();
        for (const id of ['w1', 'w2', 'w3']) {
            files.set(`walks/${id}.json`, JSON.stringify(walk(id)));
        }
        files.set('walks/other.json', JSON.stringify(walk('w1')));
        files.set('walks/broken.json', '{');
        expect((await walks.load(parse)).map(w => w.id)).to.deep.equal(['w1', 'w2', 'w3']);
        expect(reading()).to.equal(1);
        expect(log).to.have.length(2);
        expect(files.size).to.equal(5);
    });

    it('changed one after the other as asked for, the rest of the file stays', async () => {
        const { files, walks } = storage();
        const steps: string[] = [];
        walks.save(walk('w1'));
        for (const room of ['wc', 'dusche']) {
            walks.change(
                'w1',
                parse,
                w => {
                    steps.push(`${w.room} > ${room}`);
                    w.room = room;
                },
                w => steps.push(`stored ${w?.room}`),
            );
        }
        expect(steps).to.deep.equal([]);
        await new Promise<void>(resolve =>
            walks.change(
                'w1',
                parse,
                () => {},
                () => resolve(),
            ),
        );
        expect(steps).to.deep.equal(['bad > wc', 'stored wc', 'wc > dusche', 'stored dusche']);
        expect(JSON.parse(files.get('walks/w1.json')!)).to.deep.equal({ ...walk('w1'), room: 'dusche' });
    });

    it('not changed: nothing is written, the next one works', async () => {
        const { files, log, walks } = storage();
        files.set('walks/w1.json', '{"id":"w1"}');
        const change = (id: string): Promise<Entry | undefined> =>
            new Promise(resolve => walks.change(id, parse, w => (w.room = 'wc'), resolve));
        expect(await change('w1')).to.equal(undefined);
        expect(await change('missing')).to.equal(undefined);
        expect([...files]).to.deep.equal([['walks/w1.json', '{"id":"w1"}']]);
        expect(log).to.have.length(2);
        files.set('walks/w2.json', JSON.stringify(walk('w2')));
        expect(await change('w2')).to.include({ room: 'wc' });
        // deleted afterwards: it does not come back
        walks.change(
            'w2',
            parse,
            w => (w.room = 'x'),
            () => {},
        );
        walks.remove('w2');
        expect(await change('w2')).to.equal(undefined);
        expect(files.has('walks/w2.json')).to.equal(false);
    });
});
