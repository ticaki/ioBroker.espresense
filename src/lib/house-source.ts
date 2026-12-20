/**
 * Keeps the floor plan of home3d up to date: choice, placement, last valid version. home3d is only read.
 *
 * Everything that touches ioBroker goes through HouseHost, so the logic can be tested without it.
 */

import {
    houseChoices,
    originOf,
    placeHouse,
    readHouse,
    toHome3d,
    type House,
    type HouseChoice,
    type HousePlacement,
    type Point,
} from './house-plan';
import type { ObstacleLevel } from './wall-model';

export type HouseSelection = { instance: string; project: string; plan: string; floor: string };

/** How a fixed plan takes part in the calculation. */
export type HouseOptions = {
    /** switched off: only compare with the learned points, not with the places between and beside them */
    onlyPoints?: boolean;
    /** estimate the loss of walls, doors and furniture */
    walls?: boolean;
    /** use the plan even if nothing was learned */
    withoutPoints?: boolean;
    /** furniture classified by the user */
    levels?: { [obstacle: string]: ObstacleLevel };
};

export type HouseData = {
    version: 1;
    source?: HouseSelection;
    /** undefined = not fixed yet, the plan is not used */
    placement?: HousePlacement;
    /** last valid plan, lower left corner at 0,0 */
    house?: House;
} & HouseOptions;

export type HouseHost = {
    log: Pick<ioBroker.Logger, 'debug' | 'info' | 'warn'>;
    /** all home3d instances and their projects */
    projects(): Promise<{ instance: string; project: string }[]>;
    /** content of data.json; undefined if it does not exist */
    read(instance: string, project: string): Promise<string | undefined>;
    /** get informed about changes of this project, undefined = no longer */
    watch(source: HouseSelection | undefined): void;
    save(data: HouseData): void;
    /** the plan or its place changed */
    changed(): void;
};

const LEVELS: ObstacleLevel[] = ['empty', 'normal', 'full'];

export type HouseProblem = 'missing' | 'unreadable';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPoint = (v: unknown): v is Point => Array.isArray(v) && v.length === 2 && v.every(n => Number.isFinite(n));

/**
 * Read stored data.
 *
 * @param raw parsed file
 * @returns the data; an unusable plan is left out and read again from home3d
 */
export function parseHouseData(raw: unknown): HouseData {
    const data: HouseData = { version: 1 };
    if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.source)) {
        return data;
    }
    const { instance, project, plan, floor } = raw.source;
    if (![instance, project, plan, floor].every(v => typeof v === 'string' && v)) {
        return data;
    }
    data.source = { instance, project, plan, floor } as HouseSelection;
    data.placement = parsePlacement(raw.placement);
    Object.assign(data, parseOptions(raw));
    const house = raw.house as House;
    if (
        isRecord(house) &&
        [house.rooms, house.walls, house.openings, house.obstacles].every(l => Array.isArray(l)) &&
        house.rooms.every(r => isRecord(r) && Array.isArray(r.points) && r.points.every(isPoint)) &&
        [...house.walls, ...house.openings].every(w => isRecord(w) && isPoint(w.a) && isPoint(w.b)) &&
        house.obstacles.every(o => isRecord(o) && Array.isArray(o.points) && o.points.every(isPoint))
    ) {
        if (!isPoint(house.corner)) {
            delete house.corner;
        }
        if (!Number.isFinite(house.elevation)) {
            delete house.elevation;
        }
        data.house = house;
    }
    return data;
}

function parseOptions(raw: Record<string, unknown>): HouseOptions {
    const levels = isRecord(raw.levels)
        ? Object.entries(raw.levels).filter(([, level]) => LEVELS.includes(level as ObstacleLevel))
        : [];
    return {
        ...(raw.onlyPoints === true ? { onlyPoints: true } : {}),
        ...(raw.walls === true ? { walls: true } : {}),
        ...(raw.withoutPoints === true ? { withoutPoints: true } : {}),
        ...(levels.length ? { levels: Object.fromEntries(levels.slice(0, 500)) as HouseOptions['levels'] } : {}),
    };
}

function parsePlacement(v: unknown): HousePlacement | undefined {
    if (!isRecord(v) || ![v.x, v.y, v.turns].every(n => typeof n === 'number' && Number.isFinite(n))) {
        return undefined;
    }
    const round = (n: unknown): number => Math.round(Math.min(Math.max(n as number, -1000), 1000) * 1000) / 1000;
    return { x: round(v.x), y: round(v.y), turns: ((((v.turns as number) % 4) + 4) % 4) | 0 };
}

export class HouseSource {
    private data: HouseData = { version: 1 };
    private placedHouse: House | undefined;
    private problem: HouseProblem | undefined;
    private revision = 1;
    private ready = false;

    constructor(private readonly host: HouseHost) {}

    /**
     * Take over the stored data and read the current plan.
     *
     * @param data stored data
     */
    async load(data: HouseData): Promise<void> {
        this.data = data;
        this.ready = true;
        this.place();
        if (data.source) {
            this.host.watch(data.source);
            await this.refresh();
        }
    }

    /** The plan in the coordinates of the nodes; undefined as long as there is none or it is not fixed. */
    get house(): House | undefined {
        return this.placedHouse;
    }

    /**
     * Position in the coordinates of home3d.
     *
     * @param p position in the coordinates of the nodes
     * @param height height above the floor (m)
     * @returns metres, y is the height; undefined as long as no plan is fixed
     */
    toHome3d(p: Point, height = 0): { x: number; y: number; z: number; reference: string } | undefined {
        const { house, placement } = this.data;
        const origin = house && placement && originOf(house, placement);
        if (!origin) {
            return undefined;
        }
        const [x, z] = toHome3d(p, origin, placement.turns);
        return { x, y: Math.round(((house.elevation ?? 0) + height) * 100) / 100, z, reference: this.reference };
    }

    /** Coordinate system of toHome3d: instance, project and plan. All floors of a plan share it. */
    private get reference(): string {
        const { source } = this.data;
        return source ? `${source.instance}/${source.project}/${source.plan}` : '';
    }

    get options(): HouseOptions {
        const { onlyPoints, walls, withoutPoints, levels } = this.data;
        return { onlyPoints, walls, withoutPoints, levels };
    }

    private place(): void {
        const { house, placement } = this.data;
        this.placedHouse = house && placement ? placeHouse(house, placement) : undefined;
        this.revision++;
    }

    /** Read the plan again. An unusable one leaves the last valid plan in use. */
    async refresh(): Promise<void> {
        const { source } = this.data;
        if (!source) {
            return;
        }
        let house: House;
        try {
            const text = await this.host.read(source.instance, source.project);
            if (text === undefined) {
                this.report('missing', `${source.instance}/${source.project} no longer exists`);
                return;
            }
            house = readHouse(JSON.parse(text), source.plan, source.floor);
        } catch (e) {
            this.report('unreadable', (e as Error)?.message ?? String(e));
            return;
        }
        if (this.data.source !== source) {
            return; // another one was chosen in the meantime
        }
        this.problem = undefined;
        if (JSON.stringify(house) === JSON.stringify(this.data.house)) {
            return;
        }
        this.host.log.info(
            `Floor plan ${source.plan}/${source.floor} read from ${source.instance}: ${house.rooms.length} rooms, ${house.walls.length} walls`,
        );
        this.keepOrigin(this.data.house, house);
        this.data.house = house;
        this.host.save(this.data);
        this.place();
        this.host.changed();
    }

    /**
     * Something was added at the left or lower side: the rest of the plan has to stay where it is.
     *
     * @param before plan used until now
     * @param after changed plan
     */
    private keepOrigin(before: House | undefined, after: House): void {
        const { placement } = this.data;
        const from = before && placement && originOf(before, placement);
        const to = placement && originOf(after, placement);
        if (from && to) {
            const round = (v: number): number => Math.round(v * 1000) / 1000;
            this.data.placement = {
                ...placement,
                x: round(placement.x + from[0] - to[0]),
                y: round(placement.y + from[1] - to[1]),
            };
        }
    }

    private report(problem: HouseProblem, text: string): void {
        if (this.problem !== problem) {
            this.problem = problem;
            this.revision++;
            this.host.log.warn(
                `The floor plan of home3d cannot be used: ${text}. ${this.data.house ? 'The last valid plan stays in use' : 'There is no plan'}`,
            );
        }
    }

    private async choices(): Promise<(HouseSelection & { name: string })[]> {
        const result: (HouseSelection & { name: string })[] = [];
        for (const { instance, project } of await this.host.projects()) {
            try {
                const text = await this.host.read(instance, project);
                const found: HouseChoice[] = text === undefined ? [] : houseChoices(JSON.parse(text));
                for (const { plan, floor, name } of found) {
                    result.push({
                        instance,
                        project,
                        plan,
                        floor,
                        name: project === 'default' ? name : `${project}: ${name}`,
                    });
                }
            } catch (e) {
                this.host.log.warn(`The floor plans of ${instance}/${project} cannot be read: ${(e as Error).message}`);
            }
        }
        return result;
    }

    /**
     * Command of the admin.
     *
     * @param command name of the command
     * @param message its data
     * @returns the current state or an error
     */
    async command(command: string, message: unknown): Promise<object> {
        const msg = isRecord(message) ? message : {};
        if (!this.ready) {
            return { error: 'learnError_notReady' };
        }
        if (command === 'houseChoices') {
            return { choices: await this.choices() };
        }
        if (command === 'houseSelect') {
            const choice = (await this.choices()).find(
                c =>
                    c.instance === msg.instance &&
                    c.project === msg.project &&
                    c.plan === msg.plan &&
                    c.floor === msg.floor,
            );
            if (!choice) {
                return { error: 'houseError_missing' };
            }
            const { instance, project, plan, floor } = choice;
            this.data = { version: 1, source: { instance, project, plan, floor } };
            this.problem = undefined;
            this.host.watch(this.data.source);
            this.host.save(this.data);
            this.place();
            await this.refresh();
            if (!this.data.house) {
                return { error: 'houseError_unreadable' };
            }
        } else if (command === 'housePlace') {
            const placement = parsePlacement(msg);
            if (!placement || !this.data.house) {
                return { error: 'learnError_invalid' };
            }
            this.data.placement = placement;
            this.host.save(this.data);
            this.place();
            this.host.changed();
        } else if (command === 'houseOptions') {
            const { version, source, placement, house } = this.data;
            this.data = { version, source, placement, house, ...parseOptions({ ...this.options, ...msg }) };
            this.host.save(this.data);
            this.revision++;
            this.host.changed();
        } else if (command === 'houseRemove') {
            this.data = { version: 1 };
            this.problem = undefined;
            this.host.watch(undefined);
            this.host.save(this.data);
            this.place();
            this.host.changed();
        }
        return this.status(msg);
    }

    private status(msg: Record<string, unknown>): object {
        return {
            rev: this.revision,
            problem: this.problem,
            placement: this.data.placement,
            ...parseOptions(this.data),
            // only if something changed
            ...(msg.rev === this.revision ? {} : { house: this.data.house }),
        };
    }
}
