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
