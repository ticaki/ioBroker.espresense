import { BaseClass, type AdapterClassDefinition } from './library';

/** JSON file of the instance, part of the ioBroker backup. The version before the last change is kept as backup. */
export class JsonFile extends BaseClass {
    private next: string | undefined;
    private last: string | undefined;
    private busy = false;

    /**
     * @param adapter the adapter
     * @param path path without extension
     */
    constructor(
        adapter: AdapterClassDefinition,
        private readonly path: string,
    ) {
        super(adapter, path);
    }

    /**
     * Read the file, or its backup if it is unusable.
     *
     * @param parse turns the parsed JSON into data, undefined if it is unusable
     * @returns the data, undefined if there is none; throws if the storage cannot be read
     */
    async load<T>(parse: (raw: unknown) => T | undefined): Promise<T | undefined> {
        const { namespace } = this.adapter;
        let broken: string | undefined;
        let data: T | undefined;
        for (const file of [`${this.path}.json`, `${this.path}.bak.json`]) {
            if (!(await this.adapter.fileExistsAsync(namespace, file))) {
                continue;
            }
            const text = (await this.adapter.readFileAsync(namespace, file))?.file?.toString() ?? '';
            try {
                data = parse(JSON.parse(text));
            } catch {
                data = undefined;
            }
            if (data !== undefined) {
                this.last = text;
                break;
            }
            broken ??= text;
            this.log.warn(`${file} cannot be read`);
        }
        if (broken !== undefined) {
            await this.adapter.writeFileAsync(namespace, `${this.path}.broken.json`, broken);
        }
        return data;
    }

    /**
     * Store the data, one write after the other.
     *
     * @param data the data
     */
    save(data: unknown): void {
        this.next = JSON.stringify(data);
        if (this.busy) {
            return;
        }
        this.busy = true;
        this.write()
            .catch(e => this.log.error(`Storing ${this.path}.json failed: ${e}`))
            .finally(() => {
                this.busy = false;
            });
    }

    private async write(): Promise<void> {
        const { namespace } = this.adapter;
        while (this.next !== undefined) {
            const text = this.next;
            this.next = undefined;
            if (this.last !== undefined) {
                await this.adapter.writeFileAsync(namespace, `${this.path}.bak.json`, this.last);
            }
            await this.adapter.writeFileAsync(namespace, `${this.path}.json`, text);
            this.last = text;
        }
    }
}

/** An entry with its own file, the id names it */
type Entry = { id: string };

/** One JSON file per entry in a folder of the instance, without backups. Nothing throws, problems are logged. */
export class WalkFiles extends BaseClass {
    /** one change after the other: a file must not come back after it was deleted */
    private queue: Promise<unknown> = Promise.resolve();

    /**
     * @param adapter the adapter
     * @param path folder
     */
    constructor(
        adapter: AdapterClassDefinition,
        private readonly path: string,
    ) {
        super(adapter, path);
    }

    /**
     * Read all files, unusable ones are skipped.
     *
     * @param parse turns the parsed JSON into data, undefined if it is unusable
     * @returns the data of all usable files
     */
    async load<T extends Entry>(parse: (raw: unknown) => T | undefined): Promise<T[]> {
        const { namespace } = this.adapter;
        let files: string[] = [];
        try {
            files = (await this.adapter.readDirAsync(namespace, this.path))
                .filter(e => !e.isDir && e.file.endsWith('.json'))
                .map(e => e.file);
        } catch (e: any) {
            // there is no folder before the first walk
            if (!String(e?.message || e).includes('Not exists')) {
                this.log.warn(`${this.path} cannot be read: ${e?.message || e}`);
            }
        }
        const result: T[] = [];
        for (const file of files) {
            try {
                const data = parse(await this.read(`${this.path}/${file}`));
                // the name belongs to the id, otherwise another file would be changed later
                if (data && `${data.id}.json` === file) {
                    result.push(data);
                    continue;
                }
                this.log.warn(`${this.path}/${file} cannot be used`);
            } catch (e: any) {
                this.log.warn(`${this.path}/${file} cannot be read: ${e?.message || e}`);
            }
        }
        return result;
    }

    /**
     * Store an entry.
     *
     * @param data the entry, taken as it is now
     */
    save(data: Entry): void {
        const file = `${this.path}/${data.id}.json`;
        const content = JSON.stringify(data);
        this.enqueue(`Storing ${file}`, () => this.adapter.writeFileAsync(this.adapter.namespace, file, content));
    }

    /**
     * Change a stored entry that is not in memory.
     *
     * @param id its id
     * @param parse see load()
     * @param change the change
     * @param done gets the entry as it is stored now, undefined if it could not be changed
     */
    change<T extends Entry>(
        id: string,
        parse: (raw: unknown) => T | undefined,
        change: (data: T) => void,
        done: (data: T | undefined) => void,
    ): void {
        const file = `${this.path}/${id}.json`;
        let stored: T | undefined;
        this.enqueue(`Changing ${file}`, async () => {
            const data = parse(await this.read(file));
            if (!data) {
                throw new Error('it cannot be used');
            }
            change(data);
            await this.adapter.writeFileAsync(this.adapter.namespace, file, JSON.stringify(data));
            stored = data;
        });
        this.enqueue(`After changing ${file}`, () => Promise.resolve(done(stored)));
    }

    private async read(file: string): Promise<unknown> {
        const content = await this.adapter.readFileAsync(this.adapter.namespace, file);
        return JSON.parse(content?.file?.toString() ?? '');
    }

    /**
     * Delete an entry.
     *
     * @param id its id
     */
    remove(id: string): void {
        const file = `${this.path}/${id}.json`;
        this.enqueue(`Deleting ${file}`, () => this.adapter.delFileAsync(this.adapter.namespace, file));
    }

    private enqueue(what: string, change: () => Promise<unknown>): void {
        this.queue = this.queue.then(change).catch(e => this.log.error(`${what} failed: ${e}`));
    }
}
