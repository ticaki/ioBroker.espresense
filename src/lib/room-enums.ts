/**
 * Rooms of ioBroker (enum.rooms.*) as identity of the rooms: which receiver hangs in which one.
 *
 * The state rooms.<receiver>.roomEnum is the only place where an assignment is stored. As long as the user did not choose
 * anything, it is filled automatically. Everything that touches ioBroker goes through RoomEnumHost.
 */

export const ENUM_ROOMS = 'enum.rooms';
const PREFIX = `${ENUM_ROOMS}.`;

export type Assignment = {
    /** full enum id, empty = none */
    value: string;
    /** the user decided, also for an empty value; false = filled automatically */
    chosen: boolean;
};

export type EnumRoom = {
    id: string;
    /** name in the language of the system */
    name: string;
    /** name with the enums above it, to tell rooms with the same name apart */
    label: string;
};

type Name = string | { [language: string]: string | undefined } | undefined;

export type RoomEnumHost = {
    log: Pick<ioBroker.Logger, 'info' | 'warn'>;
    /** all objects below enum.rooms and the language of the system */
    read(): Promise<{ enums: { id: string; name: Name; members: string[] }[]; language: string }>;
    /** create or update the state with its selection; the value is confirmed */
    write(receiver: string, assignment: Assignment, states: { [id: string]: string }): void;
    /** room of the floor plan in which the receiver hangs, as enum id */
    planEnum(receiver: string): string | undefined;
    /** objects that stand for the receiver, without what is below them */
    objectIds(receiver: string): string[];
    /** assignments, names or the list of rooms changed */
    changed(): void;
};

export class RoomEnums {
    private rooms = new Map<string, EnumRoom & { members: string[] }>();
    private readonly assignments = new Map<string, Assignment>();
    /** what was written last per receiver */
    private readonly written = new Map<string, string>();
    private readonly warned = new Set<string>();
    private ready = false;

    constructor(private readonly host: RoomEnumHost) {}

    /**
     * Read the rooms and take over the stored assignments.
     *
     * @param stored assignments of earlier runs
     */
    async load(stored: { [receiver: string]: Assignment }): Promise<void> {
        for (const [receiver, assignment] of Object.entries(stored)) {
            this.assignments.set(receiver, { ...assignment });
        }
        this.ready = true;
        await this.refresh();
    }

    /** The rooms of ioBroker changed: read them again. */
    async refresh(): Promise<void> {
        const { enums, language } = await this.host.read();
        const names = new Map(enums.map(e => [e.id, nameOf(e.name, language, e.id)]));
        this.rooms = new Map(
            enums
                .filter(e => e.id.startsWith(PREFIX))
                .map(e => {
                    const name = names.get(e.id) as string;
                    const above: string[] = [];
                    for (let id = parentOf(e.id); id.startsWith(PREFIX); id = parentOf(id)) {
                        above.unshift(names.get(id) ?? id.slice(id.lastIndexOf('.') + 1));
                    }
                    const label = above.length ? `${name} (${above.join(' › ')})` : name;
                    return [e.id, { id: e.id, name, label, members: e.members }];
                }),
        );
        this.update();
        this.host.changed();
    }

    /** Fill assignments the user did not choose, and write everything that changed. */
    update(): boolean {
        if (!this.ready) {
            return false;
        }
        let changed = false;
        const states = Object.fromEntries([['', '-'], ...this.list.map(r => [r.id, r.label])]);
        for (const [receiver, assignment] of this.assignments) {
            if (!assignment.chosen) {
                const value = this.find(receiver);
                changed ||= value !== assignment.value;
                assignment.value = value;
            }
            const { value } = assignment;
            if (value && !this.rooms.has(value)) {
                if (!this.warned.has(`${receiver} ${value}`)) {
                    this.warned.add(`${receiver} ${value}`);
                    this.host.log.warn(
                        `The room ${value} of ${receiver} no longer exists in ioBroker. Please choose another one (rooms.${receiver}.roomEnum)`,
                    );
                }
            }
            const text = JSON.stringify([assignment, states]);
            if (this.written.get(receiver) !== text) {
                this.written.set(receiver, text);
                // an id that does not exist any more stays visible
                this.host.write(
                    receiver,
                    assignment,
                    value && !this.rooms.has(value) ? { ...states, [value]: `? ${value}` } : states,
                );
            }
        }
        return changed;
    }

    /**
     * Room the receiver belongs to without a choice of the user.
     *
     * @param receiver receiver
     * @returns enum id or ''
     */
    private find(receiver: string): string {
        const ids = this.host.objectIds(receiver);
        const member = [...this.rooms.values()]
            .filter(r => r.members.some(m => ids.some(id => m === id || m.startsWith(`${id}.`))))
            // the innermost one, e.g. the room and not the floor
            .sort((a, b) => b.id.split('.').length - a.id.split('.').length || a.id.localeCompare(b.id))[0];
        const plan = member ? undefined : this.host.planEnum(receiver);
        return member?.id ?? (plan !== undefined && this.rooms.has(plan) ? plan : '');
    }

    /**
     * A receiver or a learned room exists.
     *
     * @param receiver its id below rooms.
     */
    register(receiver: string): void {
        if (this.ready && !this.assignments.has(receiver)) {
            this.assignments.set(receiver, { value: '', chosen: false });
            if (this.update()) {
                this.host.changed();
            }
        }
    }

    /**
     * The receiver hangs somewhere else: the choice of the user is no longer valid, fill it automatically again.
     *
     * @param receiver its id below rooms.
     */
    release(receiver: string): void {
        if (this.assignments.has(receiver)) {
            this.assignments.set(receiver, { value: '', chosen: false });
            this.update();
            this.host.changed();
        }
    }

    forget(receiver: string): void {
        this.assignments.delete(receiver);
        this.written.delete(receiver);
    }

    /**
     * The receiver has a new id.
     *
     * @param from old id
     * @param to new id
     */
    rename(from: string, to: string): void {
        const assignment = this.assignments.get(from);
        this.forget(from);
        if (assignment?.chosen && !this.assignments.get(to)?.chosen) {
            this.assignments.set(to, assignment);
        }
        this.update();
    }

    /**
     * Choice of the user.
     *
     * @param receiver receiver
     * @param value enum id, empty = no room
     * @returns false if there is no such room; the old value is written back
     */
    choose(receiver: string, value: unknown): boolean {
        const id = typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : '?';
        const valid = id === '' || this.rooms.has(id);
        if (valid) {
            this.assignments.set(receiver, { value: id, chosen: true });
        } else {
            this.host.log.warn(`rooms.${receiver}.roomEnum: "${id.slice(0, 100)}" is no room of ioBroker, ignored`);
        }
        this.written.delete(receiver);
        this.update();
        if (valid) {
            this.host.changed();
        }
        return valid;
    }

    /** Rooms that can be chosen, sorted by name. */
    get list(): EnumRoom[] {
        return [...this.rooms.values()]
            .map(({ id, name, label }) => ({ id, name, label }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }

    get all(): { [receiver: string]: Assignment & { valid: boolean } } {
        return Object.fromEntries(
            [...this.assignments].map(([r, a]) => [r, { ...a, valid: !a.value || this.rooms.has(a.value) }]),
        );
    }

    has(id: string): boolean {
        return this.rooms.has(id);
    }

    /**
     * Name of a room in the language of the system.
     *
     * @param id enum id
     * @returns the name
     */
    nameOf(id: string): string {
        return this.rooms.get(id)?.name ?? id;
    }

    /**
     * ioBroker room of a receiver or learned room.
     *
     * @param receiver its id below rooms.
     * @returns enum id, undefined without a valid assignment
     */
    enumOf(receiver: string): string | undefined {
        const value = this.assignments.get(receiver)?.value;
        return value && this.rooms.has(value) ? value : undefined;
    }

    /**
     * What identifies the room: receivers with the same key hang in the same room.
     *
     * @param receiver its id below rooms.
     * @returns enum id, without assignment the id itself
     */
    key(receiver: string): string {
        return this.enumOf(receiver) ?? receiver;
    }

    /** ioBroker rooms in use. */
    get used(): string[] {
        return [...new Set([...this.assignments.keys()].map(r => this.enumOf(r)).filter(e => e !== undefined))];
    }
}

function parentOf(id: string): string {
    return id.slice(0, Math.max(id.lastIndexOf('.'), 0));
}

/**
 * Name in a language.
 *
 * @param name plain text or one text per language
 * @param language wanted language
 * @param id id, its last part is used without any name
 * @returns the name
 */
function nameOf(name: Name, language: string, id: string): string {
    const text = typeof name === 'object' && name ? (name[language] ?? name.en) : name;
    return (typeof text === 'string' && text.trim()) || id.slice(id.lastIndexOf('.') + 1);
}
