/**
 * Keeps the floor plan of home3d up to date: choice, placement, last valid version. home3d is only read.
 *
 * Everything that touches ioBroker goes through HouseHost, so the logic can be tested without it.
 */

import {
    elevationOf,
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
import { planFollow, type PlanFollow } from './plan-follow';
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
    /** last valid plan, lower left corner of the chosen floor at 0,0 */
    house?: House;
    /** floor per receiver; all others hang on the chosen floor */
    receivers?: { [receiver: string]: string };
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
    /** this receiver hangs on another floor now; called before changed() */
    moved(receiver: string): void;
    /**
     * The plan was corrected: what hangs in it follows its walls. Called before the plan is replaced, house and floorOf
     * still give the plan before.
     */
    follow(plan: PlanFollow): void;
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
    const receivers = isRecord(raw.receivers)
        ? Object.entries(raw.receivers).filter(([, f]) => typeof f === 'string' && f)
        : [];
    if (receivers.length) {
        data.receivers = Object.fromEntries(receivers) as HouseData['receivers'];
    }
    const house = raw.house as House;
    if (
        isRecord(house) &&
        [house.rooms, house.walls, house.openings, house.obstacles].every(l => Array.isArray(l)) &&
        house.rooms.every(r => isRecord(r) && Array.isArray(r.points) && r.points.every(isPoint)) &&
        [...house.walls, ...house.openings].every(w => isRecord(w) && isPoint(w.a) && isPoint(w.b)) &&
        house.obstacles.every(o => isRecord(o) && Array.isArray(o.points) && o.points.every(isPoint))
    ) {
        // only drawn: without it the plan is still usable and read again from home3d
        if (
            !Array.isArray(house.furniture) ||
            !house.furniture.every(o => isRecord(o) && Array.isArray(o.points) && o.points.every(isPoint))
        ) {
            delete house.furniture;
        }
        if (!isPoint(house.corner)) {
            delete house.corner;
        }
        const { floors } = house;
        if (
            !Array.isArray(floors) ||
            !floors.every(f => isRecord(f) && typeof f.id === 'string' && Number.isFinite(f.elevation))
        ) {
            delete house.floors;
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
     * @param floor the floor, the chosen one without
     * @returns metres, y is the height; undefined as long as no plan is fixed
     */
    toHome3d(p: Point, height = 0, floor?: string): { x: number; y: number; z: number; reference: string } | undefined {
        const { house, placement } = this.data;
        const origin = house && placement && originOf(house, placement);
        if (!origin) {
            return undefined;
        }
        const [x, z] = toHome3d(p, origin, placement.turns);
        return { x, y: Math.round((elevationOf(house, floor) + height) * 100) / 100, z, reference: this.reference };
    }

    /**
     * Floor on which a receiver hangs.
     *
     * @param receiver its id below rooms.
     * @returns id of the floor; undefined without a plan that knows its floors
     */
    floorOf(receiver: string): string | undefined {
        const house = this.placedHouse;
        const stored = this.data.receivers?.[receiver];
        return house?.floors?.some(f => f.id === stored) ? stored : house?.base;
    }

    /**
     * Floor at a height.
     *
     * @param height height in home3d (m)
     * @returns the highest floor that is not above it
     */
    floorAt(height: number): string | undefined {
        // sorted from the bottom to the top; a little tolerance for rounded values
        const floors = this.placedHouse?.floors ?? [];
        return (floors.findLast(f => f.elevation <= height + 0.02) ?? floors[0])?.id;
    }

    /**
     * The receiver has a new id.
     *
     * @param from old id
     * @param to new id
     */
    renameReceiver(from: string, to: string): void {
        const { receivers } = this.data;
        if (receivers?.[from]) {
            const { [from]: floor, ...others } = receivers;
            this.data.receivers = { ...others, [to]: floor };
            this.revision++;
            this.host.save(this.data);
        }
    }

    /**
     * The receiver was removed, its floor is forgotten.
     *
     * @param id its id below rooms.
     */
    removeReceiver(id: string): void {
        const { receivers } = this.data;
        if (receivers?.[id]) {
            const { [id]: _floor, ...others } = receivers;
            this.data.receivers = others;
            this.revision++;
            this.host.save(this.data);
        }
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
            `Floor plan ${source.plan} read from ${source.instance}: ${house.floors?.map(f => f.name).join(', ')} with ${house.rooms.length} rooms, ${house.walls.length} walls`,
        );
        const before = this.placedHouse;
        this.keepOrigin(this.data.house, house);
        const { placement } = this.data;
        const plan = before && placement ? planFollow(before, placeHouse(house, placement)) : undefined;
        if (plan?.moved) {
            this.host.follow(plan);
            const { receivers } = this.data;
            if (receivers) {
                this.data.receivers = Object.fromEntries(
                    Object.entries(receivers).map(([id, floor]) => [id, plan.follow([0, 0], floor).floor ?? floor]),
                );
            }
        }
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

    private async choices(): Promise<(HouseSelection & HouseChoice)[]> {
        const result: (HouseSelection & HouseChoice)[] = [];
        for (const { instance, project } of await this.host.projects()) {
            try {
                const text = await this.host.read(instance, project);
                const found: HouseChoice[] = text === undefined ? [] : houseChoices(JSON.parse(text));
                for (const { plan, floor, floors, name } of found) {
                    result.push({
                        instance,
                        project,
                        plan,
                        floor,
                        floors,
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
                    (msg.floor === undefined || c.floors.some(f => f.id === msg.floor)),
            );
            if (!choice) {
                return { error: 'houseError_missing' };
            }
            const { instance, project, plan } = choice;
            const { source: old, receivers } = this.data;
            const same = old?.instance === instance && old.project === project && old.plan === plan;
            // the same plan again: what hangs on its floors stays there
            const floor = same && choice.floors.some(f => f.id === old.floor) ? old.floor : (msg.floor as string);
            this.data = {
                version: 1,
                source: { instance, project, plan, floor: floor ?? choice.floor },
                ...(same && receivers ? { receivers } : {}),
            };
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
            const { version, source, placement, house, receivers } = this.data;
            this.data = {
                version,
                source,
                placement,
                house,
                ...(receivers ? { receivers } : {}),
                ...parseOptions({ ...this.options, ...msg }),
            };
            this.host.save(this.data);
            this.revision++;
            this.host.changed();
        } else if (command === 'houseReceiver') {
            const { receiver, floor } = msg;
            const { house } = this.data;
            if (typeof receiver !== 'string' || !receiver || !house?.floors?.some(f => f.id === floor)) {
                return { error: 'learnError_invalid' };
            }
            if (this.floorOf(receiver) !== floor) {
                this.data.receivers = { ...this.data.receivers, [receiver]: floor as string };
                this.host.save(this.data);
                this.revision++;
                this.host.moved(receiver);
                this.host.changed();
            }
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
            receivers: this.data.receivers,
            ...parseOptions(this.data),
            // only if something changed
            ...(msg.rev === this.revision ? {} : { house: this.data.house }),
        };
    }
}
