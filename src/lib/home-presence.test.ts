import { expect } from 'chai';
import {
    BEFORE_DOOR_MS,
    homeButton,
    insideMs,
    HomePresence,
    isOn,
    parseEntrances,
    parseHomeData,
    parseHomeStates,
    type Entrance,
    type HomeData,
    type HomeState,
    type Place,
    type Shown,
} from './home-presence';

const S = 1000;
const MIN = 60 * S;
const STALE = 30 * S;

// A flat with a clock of its own: devices are received as long as they are somewhere.
class Flat {
    now = 1_000_000_000;
    readonly log: string[] = [];
    readonly events: string[] = [];
    readonly home: { [device: string]: boolean | undefined } = {};
    readonly shown: { [device: string]: string } = {};
    saved: HomeData | undefined;
    saves = 0;
    presence: HomePresence;
    private readonly at = new Map<string, () => Place>();
    private readonly heardAt = new Map<string, number>();
    private readonly last = new Map<string, { place: Place; at: number }>();
    private timers: { at: number; run: () => void }[] = [];
    readonly values: { [id: string]: { val: unknown; lc: number } | undefined } = {};
    running = true;
    delay = 0;
    // the room is not known yet
    roomless = false;

    constructor(
        private readonly entrances: Entrance[],
        private readonly states: HomeState[] = [],
        values: { [id: string]: unknown } = {},
        private readonly inside?: number,
    ) {
        for (const id of [
            ...entrances.flatMap(e => e.sensors),
            ...states.flatMap(s => [s.state, ...(s.gps?.longitude ? [s.gps.longitude] : [])]),
        ]) {
            const val = id in values ? values[id] : false;
            this.values[id] = val === undefined ? undefined : { val, lc: this.now - 60 * MIN };
        }
        this.presence = this.create(this.now);
    }

    private create(stoppedAt: number): HomePresence {
        const presence = new HomePresence(
            {
                log: {
                    debug: t => this.log.push(`debug ${t}`),
                    info: t => this.log.push(`info ${t}`),
                    warn: t => this.log.push(`warn ${t}`),
                },
                now: () => this.now,
                later: (run, ms) => this.timers.push({ at: this.now + ms, run }),
                place: device => this.place(device),
                key: room => room.replace('enum.rooms.', ''),
                before: device => ({
                    home: this.home[device],
                    shown: this.shown[device] ? { room: this.shown[device], node: this.shown[device] } : undefined,
                }),
                changed: device => this.update(device),
                save: data => {
                    this.saved = parseHomeData(JSON.parse(JSON.stringify(data)));
                    this.saves++;
                },
                roomDelayMs: () => this.delay,
                staleMs: () => STALE,
                position: { latitude: 50, longitude: 7 },
            },
            this.entrances,
            this.states,
            this.inside,
        );
        presence.load(this.saved, this.values, stoppedAt);
        return presence;
    }

    // The last reports of a silent device still count for a moment.
    private place(device: string): Place {
        const place = this.at.get(device)?.();
        if (place) {
            this.last.set(device, { place, at: this.now });
        }
        const last = this.last.get(device);
        return last && this.now - last.at <= 10 * S ? last.place : 'unclear';
    }

    private update(device: string): void {
        const heard = this.now - (this.heardAt.get(device) ?? 0) <= STALE;
        const room = !this.roomless && (this.at.has(device) || heard);
        const last = this.shown[device] ?? 'living';
        const place = this.at.get(device)?.();
        const shown: Shown | undefined = room
            ? { room: typeof place === 'object' ? place.room : last, node: 'node' }
            : undefined;
        const res = this.presence?.update(device, shown);
        if (res) {
            this.home[device] = res.home;
            this.shown[device] = res.home ? (res.shown?.room ?? '') : '';
            if (res.event) {
                this.events.push(`${device} ${res.event}`);
                this.log.push(`info ${device} ${res.event} (${res.reason})`);
            }
        }
    }

    // the device is received in this room from now on; undefined: it is silent
    is(device: string, place: string | (() => Place) | undefined): this {
        if (place === undefined) {
            this.at.delete(device);
        } else {
            const fixed: Place = place === 'outside' || place === 'unclear' ? place : { room: String(place) };
            this.at.set(device, typeof place === 'function' ? place : () => fixed);
        }
        return this;
    }

    set(id: string, val: unknown): this {
        this.values[id] = val === undefined ? undefined : { val, lc: this.now };
        if (this.running) {
            this.presence.state(id, val);
        }
        return this;
    }

    // Time goes by: a report every 200 ms, the rooms every 5 s.
    wait(ms: number): this {
        for (const end = this.now + ms; this.now < end;) {
            this.now += 200;
            if (!this.running) {
                continue;
            }
            for (const t of this.timers.filter(t => t.at <= this.now)) {
                this.timers.splice(this.timers.indexOf(t), 1);
                t.run();
            }
            for (const device of this.at.keys()) {
                this.heardAt.set(device, this.now);
                this.presence.heard(device);
            }
            if (this.now % (5 * S) === 0) {
                for (const device of new Set([...this.at.keys(), ...Object.keys(this.home)])) {
                    this.update(device);
                }
            }
        }
        return this;
    }

    press(home: boolean, device = 'phone'): this {
        this.presence.press(device, home);
        return this;
    }

    stop(): this {
        this.presence.shutdown();
        return this.kill();
    }

    kill(): this {
        this.running = false;
        this.timers = [];
        return this;
    }

    start(stoppedAt: number): this {
        this.running = true;
        this.heardAt.clear();
        this.presence = this.create(stoppedAt);
        return this;
    }

    marker(device = 'phone'): string {
        const { devices } = this.presence.status as { devices: { device: string; marker: string }[] };
        return devices.find(d => d.device === device)?.marker ?? 'unknown';
    }
}

const FRONT: Entrance = { name: 'Front door', rooms: ['hall'], sensors: ['door'] };
const TERRACE: Entrance = { name: 'Terrace', rooms: ['living'], sensors: ['terrace'] };
const OPEN_HALL: Entrance = { name: 'Front door', rooms: ['hall'], sensors: [] };
const state = (away: HomeState['away'], present: HomeState['present']): HomeState => ({
    device: 'phone',
    state: 'own',
    away,
    present,
});

// Through the hallway in 5 s, the door is open for 4 s of it and is closed from outside.
const leave = (flat: Flat, device = 'phone'): Flat =>
    flat
        .is(device, 'hall')
        .wait(2 * S)
        .set('door', true)
        .wait(3 * S)
        .set('door', false);

describe('home presence', () => {
    describe('the 16 cases', () => {
        it('1 leaving through the hallway: door open and closed, signal gone', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').wait(5 * MIN);
            expect(flat.home.phone).to.equal(true);
            expect(flat.events).to.deep.equal([]);
            leave(flat)
                .is('phone', undefined)
                .wait(25 * S);
            expect(flat.home.phone).to.equal(true);
            flat.wait(15 * S);
            expect(flat.events).to.deep.equal(['phone left']);
            expect(flat.shown.phone).to.equal('');
            expect(
                flat.log.some(l => /^info phone left \(.*hall\)$/.test(l)),
                flat.log.join('\n'),
            ).to.equal(true);
        });

        it('1b one second in the hallway is enough, also if the door is opened only then', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').wait(5 * MIN);
            flat.is('phone', 'hall')
                .wait(1 * S)
                .set('door', true)
                .is('phone', undefined)
                .wait(40 * S);
            expect(flat.home.phone).to.equal(false);
        });

        it('2 five minutes in the driveway, heard as the living room: away with a recording from outside', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(5 * MIN));
            flat.is('phone', 'outside').wait(5 * MIN);
            expect(flat.home.phone).to.equal(true);
            expect(flat.marker()).to.equal('running');
            flat.is('phone', undefined).wait(40 * S);
            expect(flat.home.phone).to.equal(false);
        });

        it('2 without a recording from outside: stays at home, wrongly, until the state of the user says away', () => {
            const flat = leave(
                new Flat([FRONT], [state('take', 'off')], { own: true }).is('phone', 'living').wait(MIN),
            );
            flat.is('phone', 'living').wait(5 * MIN);
            expect(flat.marker()).to.equal('none');
            flat.is('phone', undefined).wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            flat.set('own', false);
            expect(flat.home.phone).to.equal(false);
        });

        it('3 a phone sleeps next to the bed, somebody comes home', () => {
            const flat = new Flat([FRONT])
                .is('phone', 'bedroom')
                .wait(5 * MIN)
                .is('phone', undefined)
                .wait(30 * MIN);
            flat.set('door', true)
                .wait(5 * S)
                .set('door', false)
                .wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            expect(flat.shown.phone).to.equal('bedroom');
            expect(flat.events).to.deep.equal([]);
        });

        it('4 living room with a terrace door: a phone falls silent on the sofa, the door is closed', () => {
            const flat = new Flat([FRONT, TERRACE]).is('phone', 'living').wait(5 * MIN);
            expect(flat.marker()).to.equal('none');
            flat.is('phone', undefined).wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            expect(flat.shown.phone).to.equal('living');
        });

        it('4 the same after coming home through the front door', () => {
            const flat = new Flat([FRONT, TERRACE], [], { door: true }).is('phone', 'living').wait(MIN);
            leave(flat)
                .is('phone', undefined)
                .wait(10 * MIN);
            expect(flat.home.phone).to.equal(false);
            flat.set('door', true)
                .is('phone', 'hall')
                .wait(5 * S)
                .set('door', false);
            flat.is('phone', 'living')
                .wait(2 * MIN)
                .is('phone', undefined)
                .wait(60 * MIN);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived']);
        });

        it('5 the terrace door is open, somebody leaves through the front door', () => {
            const flat = new Flat([FRONT, TERRACE]).is('phone', 'kitchen').is('other', 'bedroom').wait(MIN);
            flat.set('terrace', true).wait(10 * MIN);
            leave(flat).is('phone', undefined).wait(MIN);
            expect(flat.home).to.deep.equal({ phone: false, other: true });
        });

        it('6 bathroom next to the hallway, 20 % of the measurements say hallway, no sensor', () => {
            let away = 0;
            let seed = 1;
            const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
            const runs = 400;
            for (let i = 0; i < runs; i++) {
                const flat = new Flat([OPEN_HALL]).is('phone', () => ({ room: random() < 0.2 ? 'hall' : 'bath' }));
                flat.wait(2 * MIN + Math.round(random() * 60) * S)
                    .is('phone', undefined)
                    .wait(40 * S);
                away += flat.home.phone ? 0 : 1;
            }
            // without a sensor nobody can tell this from leaving: a small rest remains
            expect(away / runs).to.be.within(0.02, 0.2);
            // with a sensor the closed door says that nobody left
            const flat = new Flat([FRONT]).is('phone', () => ({ room: random() < 0.2 ? 'hall' : 'bath' }));
            flat.wait(5 * MIN)
                .is('phone', undefined)
                .wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
        });

        it('7 taking the rubbish out: inside again for 30 s, silent later', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', 'outside')
                .wait(20 * S);
            flat.set('door', true)
                .is('phone', 'hall')
                .wait(4 * S)
                .set('door', false);
            expect(flat.marker()).to.equal('running');
            flat.is('phone', 'living').wait(10 * S);
            expect(flat.marker()).to.equal('paused');
            flat.wait(25 * S);
            expect(flat.marker()).to.equal('none');
            // silent within a minute after the door was closed would be leaving, see 31
            flat.wait(30 * S)
                .is('phone', undefined)
                .wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
        });

        it('8 coming home: Apple Home is true 300 m away, the door is opened later', () => {
            const flat = leave(
                new Flat([FRONT], [state('take', 'off')], { own: true }).is('phone', 'living').wait(MIN),
            );
            flat.is('phone', undefined)
                .wait(10 * MIN)
                .set('own', false)
                .wait(60 * MIN);
            flat.set('own', true).wait(3 * MIN);
            expect(flat.home.phone).to.equal(false);
            // in the driveway
            flat.is('phone', 'living').wait(MIN);
            expect(flat.home.phone).to.equal(false);
            flat.set('door', true).wait(2 * S);
            expect(flat.home.phone).to.equal(true);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived']);
        });

        it('9 passing the house while the door is closed', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', undefined)
                .wait(60 * MIN);
            flat.is('phone', 'hall')
                .wait(2 * MIN)
                .is('phone', undefined)
                .wait(5 * MIN);
            expect(flat.events).to.deep.equal(['phone left']);
        });

        it('9 received only at the door that somebody else opened: away again as soon as it is silent', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', undefined)
                .wait(60 * MIN);
            flat.set('door', true)
                .is('phone', 'hall')
                .wait(5 * S)
                .set('door', false)
                .is('phone', undefined)
                .wait(MIN);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived', 'phone left']);
        });

        it('10 leaving was missed, Apple Home says away', () => {
            const flat = new Flat([FRONT], [state('take', 'off')], { own: true }).is('phone', 'living').wait(MIN);
            flat.is('phone', undefined).wait(30 * MIN);
            expect(flat.home.phone).to.equal(true);
            flat.set('own', false);
            expect(flat.home.phone).to.equal(false);
            // back within 300 m: nothing changes before a door was opened
            flat.set('own', true).is('phone', 'hall').wait(MIN);
            expect(flat.home.phone).to.equal(false);
            flat.set('door', true).wait(S);
            expect(flat.home.phone).to.equal(true);
        });

        it('10 the state says away for a moment only: away, wrongly, until a door is opened', () => {
            const flat = new Flat([FRONT], [state('take', 'off')], { own: true }).is('phone', 'living').wait(MIN);
            flat.set('own', false)
                .wait(5 * S)
                .set('own', true)
                .wait(60 * MIN);
            expect(flat.home.phone).to.equal(false);
        });

        it('11 Wi-Fi state that is required for leaving', () => {
            const wifi = [state('require', 'off')];
            const flat = leave(new Flat([FRONT], wifi, { own: true }).is('phone', 'living').wait(MIN));
            flat.is('phone', undefined).wait(5 * MIN);
            expect(flat.home.phone).to.equal(true);
            flat.set('own', false);
            expect(flat.home.phone).to.equal(false);
            // asleep inside: the state alone is not enough
            const asleep = new Flat([FRONT], wifi, { own: true }).is('phone', 'living').wait(MIN);
            asleep
                .is('phone', undefined)
                .wait(5 * MIN)
                .set('own', false)
                .wait(5 * MIN);
            expect(asleep.home.phone).to.equal(true);
        });

        it('11 a state that is required for coming home, the change waits for it', () => {
            const flat = leave(
                new Flat([FRONT], [state('take', 'require')], { own: true }).is('phone', 'living').wait(MIN),
            );
            flat.is('phone', undefined)
                .wait(5 * MIN)
                .set('own', false)
                .wait(5 * MIN);
            flat.set('door', true)
                .is('phone', 'hall')
                .wait(5 * S)
                .set('door', false)
                .is('phone', 'living')
                .wait(20 * S);
            expect(flat.home.phone).to.equal(false);
            flat.set('own', true);
            expect(flat.home.phone).to.equal(true);
            // it is gone when the state says so: nobody came
            const passed = new Flat([FRONT], [state('off', 'require')]).is('phone', 'living').wait(MIN);
            leave(passed)
                .is('phone', undefined)
                .wait(5 * MIN);
            passed
                .set('door', true)
                .is('phone', 'hall')
                .wait(5 * S)
                .is('phone', undefined)
                .wait(MIN)
                .set('own', true);
            expect(passed.home.phone).to.equal(false);
        });

        describe('a position', () => {
            const GPS: HomeState = { ...state('take', 'take'), state: 'lat', gps: { longitude: 'lon', radius: 150 } };
            const HERE = { lat: 50.0001, lon: 7 };
            const flatWith = (gps = GPS, at: { [id: string]: unknown } = HERE): Flat =>
                new Flat([FRONT], [gps], at).is('phone', 'living').wait(MIN);
            const go = (flat: Flat, lat: number, lon: number): Flat =>
                flat
                    .set('lat', lat)
                    .set('lon', lon)
                    .wait(5 * S);

            it('far away = away, near = at home', () => {
                const flat = flatWith();
                expect(flat.home.phone).to.equal(true);
                go(flat, 50.1, 7.1);
                expect(flat.home.phone).to.equal(false);
                go(flat, 50.0005, 7.0005);
                expect(flat.events).to.deep.equal(['phone left', 'phone arrived']);
            });

            it('just outside of the radius nothing changes', () => {
                // 222 m
                expect(go(flatWith(), 50.002, 7).home.phone).to.equal(true);
                const away = go(go(flatWith(), 50.1, 7), 50.002, 7);
                expect(away.home.phone).to.equal(false);
            });

            it('a larger radius', () => {
                const flat = flatWith({ ...GPS, gps: { longitude: 'lon', radius: 5000 } });
                expect(go(flat, 50.04, 7).home.phone).to.equal(true);
                expect(go(flat, 50.06, 7).home.phone).to.equal(false);
            });

            it('both coordinates are needed: one alone is not a place', () => {
                const flat = go(flatWith(), 50.1, 7.1);
                // from there to a place on the same latitude as home, its longitude comes a moment later
                flat.set('lon', 7)
                    .wait(S)
                    .set('lat', 50.2)
                    .wait(5 * S);
                expect(flat.events).to.deep.equal(['phone left']);
            });

            it('both coordinates in one state; a latitude alone is ignored', () => {
                const flat = flatWith({ ...GPS, gps: { radius: 150 } }, { lat: '50.0001;7' });
                flat.set('lat', '50.1;7.1').wait(5 * S);
                expect(flat.home.phone).to.equal(false);
                flat.set('lat', '50;7').wait(5 * S);
                expect(flat.events).to.deep.equal(['phone left', 'phone arrived']);
                flat.set('lat', 80).wait(5 * S);
                expect(flat.home.phone).to.equal(true);
            });

            it('a button counts until the position changes sides, also after a restart', () => {
                const flat = go(flatWith(), 50.1, 7.1).press(true);
                expect(flat.home.phone).to.equal(true);
                // still away, a few metres further
                go(flat, 50.1001, 7.1001);
                flat.stop().start(flat.now);
                flat.wait(MIN);
                expect(flat.home.phone).to.equal(true);
                go(flat, 50, 7);
                go(flat, 50.1, 7.1);
                expect(flat.home.phone).to.equal(false);
            });

            it('without a value it is ignored with one warning', () => {
                const flat = flatWith(GPS, { lat: 0, lon: 0 });
                go(flat, 0, 0);
                expect(flat.home.phone).to.equal(true);
                expect(flat.log.filter(l => l.startsWith('warn'))).to.have.length(1);
                expect(go(flat, 50.1, 7.1).home.phone).to.equal(false);
            });
        });

        it('12 a switch that decides alone', () => {
            const flat = new Flat([FRONT], [state('take', 'take')], { own: true }).is('phone', 'living').wait(MIN);
            flat.set('own', false).wait(5 * MIN);
            expect(flat.home.phone).to.equal(false);
            flat.set('own', true);
            expect(flat.home.phone).to.equal(true);
            leave(flat)
                .is('phone', undefined)
                .wait(5 * MIN);
            expect(flat.home.phone).to.equal(true);
            flat.set('own', false);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived', 'phone left']);
        });

        it('13 the adapter is restarted while somebody leaves', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', undefined)
                .wait(5 * S);
            const stopped = flat.stop().now;
            flat.wait(20 * S)
                .start(stopped)
                .wait(25 * S);
            expect(flat.home.phone).to.equal(true);
            flat.wait(15 * S);
            expect(flat.events).to.deep.equal(['phone left']);
        });

        it('13 somebody leaves while the adapter is off', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').is('other', 'bedroom').wait(MIN);
            const stopped = flat.stop().now;
            flat.wait(MIN)
                .set('door', true)
                .wait(5 * S)
                .set('door', false)
                .is('phone', undefined)
                .wait(MIN);
            flat.start(stopped).wait(4 * MIN);
            expect(flat.home.phone).to.equal(true);
            flat.wait(70 * S);
            expect(flat.home).to.deep.equal({ phone: false, other: true });
        });

        it('13 the door did not move while the adapter was off: a sleeping phone stays in its room', () => {
            const flat = new Flat([FRONT])
                .is('phone', 'bedroom')
                .wait(MIN)
                .is('phone', undefined)
                .wait(10 * MIN);
            const stopped = flat.stop().now;
            flat.wait(MIN)
                .start(stopped)
                .wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            expect(flat.shown.phone).to.equal('bedroom');
        });

        it('13 somebody comes home while the adapter is off', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', undefined)
                .wait(10 * MIN);
            const stopped = flat.stop().now;
            flat.wait(MIN)
                .set('door', true)
                .wait(5 * S)
                .set('door', false)
                .is('phone', 'living')
                .wait(MIN);
            flat.start(stopped).wait(5 * S);
            expect(flat.home.phone).to.equal(true);
        });

        it('14 the sensor was deleted: like an entrance without sensor, one warning', () => {
            const flat = new Flat([FRONT])
                .is('phone', 'living')
                .wait(MIN)
                .set('door', undefined)
                .set('door', undefined);
            expect(flat.log.filter(l => l.startsWith('warn'))).to.have.length(1);
            flat.is('phone', 'hall')
                .wait(2 * S)
                .is('phone', undefined)
                .wait(MIN);
            expect(flat.home.phone).to.equal(false);
            flat.is('phone', 'living').wait(MIN);
            expect(flat.home.phone).to.equal(false);
            flat.is('phone', 'hall').wait(2 * S);
            expect(flat.home.phone).to.equal(true);
            // one of two sensors is still there
            const two = new Flat([{ ...FRONT, sensors: ['door', 'lock'] }], [], { lock: undefined });
            two.is('phone', 'hall').wait(MIN);
            expect(two.marker()).to.equal('none');
            expect(two.log.filter(l => l.startsWith('warn'))).to.have.length(1);
        });

        it('15 two devices, one leaves', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').is('other', 'living').wait(MIN);
            leave(flat)
                .is('phone', undefined)
                .wait(61 * S)
                .is('other', undefined)
                .wait(60 * MIN);
            expect(flat.home).to.deep.equal({ phone: false, other: true });
        });

        it('16 an old configuration has no entrances, this module is not used', () => {
            for (const old of [undefined, null, '', {}, [], [null], [{ name: 'x' }], [{ rooms: [' ', 3] }]]) {
                expect(parseEntrances(old)).to.deep.equal([]);
            }
        });
    });

    describe('buttons', () => {
        const APPLE = [state('take', 'off')];

        it('17 "away", then through the door and back: left once, arrived once', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').wait(MIN).press(false);
            expect(flat.home.phone).to.equal(false);
            expect(flat.shown.phone).to.equal('');
            expect(flat.log.at(-1)).to.equal('info phone left (button setAway)');
            leave(flat.wait(10 * S))
                .is('phone', undefined)
                .wait(5 * MIN);
            expect(flat.events).to.deep.equal(['phone left']);
            flat.set('door', true)
                .is('phone', 'hall')
                .wait(5 * S)
                .set('door', false)
                .is('phone', 'living')
                .wait(MIN);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived']);
            expect(flat.marker()).to.equal('none');
        });

        it('17 heard again in the driveway: the door through which one left does not count', () => {
            const flat = leave(
                new Flat([FRONT])
                    .is('phone', 'living')
                    .wait(MIN)
                    .press(false)
                    .wait(5 * S),
            );
            flat.is('phone', undefined)
                .wait(40 * S)
                .is('phone', 'living')
                .wait(2 * MIN);
            expect(flat.home.phone).to.equal(false);
            flat.set('door', true).wait(S);
            expect(flat.home.phone).to.equal(true);
        });

        it('17 without a sensor', () => {
            const flat = new Flat([OPEN_HALL])
                .is('phone', 'living')
                .wait(MIN)
                .press(false)
                .is('phone', 'hall')
                .wait(MIN);
            expect(flat.home.phone).to.equal(false);
            flat.is('phone', undefined)
                .wait(MIN)
                .is('phone', 'hall')
                .wait(2 * S);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived']);
        });

        it('18 a forgotten phone stays away while others open the door', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').wait(MIN).press(false);
            for (let i = 0; i < 5; i++) {
                flat.wait(10 * MIN)
                    .set('door', true)
                    .wait(5 * S)
                    .set('door', false);
            }
            expect(flat.events).to.deep.equal(['phone left']);
            const [device] = (flat.presence.status as { devices: object[] }).devices;
            expect(device).to.include({ home: false, untilGone: true });
            // silent for a moment meanwhile: from then on nobody can tell it from coming home
            flat.is('phone', undefined).wait(MIN).is('phone', 'living').wait(MIN);
            expect(flat.home.phone).to.equal(false);
            flat.set('door', true).wait(2 * S);
            expect(flat.home.phone).to.equal(true);
        });

        it('19 "at home" while a state that decides alone says away: until its next change', () => {
            const flat = new Flat([FRONT], APPLE, { own: false }).is('phone', 'living').wait(MIN);
            expect(flat.home.phone).to.equal(false);
            flat.press(true);
            expect(flat.home.phone).to.equal(true);
            // the same value again, also after it had none for a moment
            flat.wait(MIN)
                .set('own', false)
                .set('own', undefined)
                .set('own', false)
                .wait(10 * MIN);
            expect(flat.home.phone).to.equal(true);
            flat.set('own', true).wait(MIN);
            expect(flat.home.phone).to.equal(true);
            flat.set('own', false);
            expect(flat.home.phone).to.equal(false);
            expect(flat.events).to.deep.equal(['phone arrived', 'phone left']);
        });

        it('19 "away" while a state that decides alone says at home', () => {
            const flat = new Flat([FRONT], [state('take', 'take')], { own: true }).is('phone', 'living').wait(MIN);
            flat.press(false).wait(10 * MIN);
            expect(flat.home.phone).to.equal(false);
            flat.set('own', false).wait(MIN).set('own', true);
            expect(flat.home.phone).to.equal(true);
        });

        it('19 a required state does not hold a button back, a waiting change is forgotten', () => {
            const flat = leave(
                new Flat([FRONT], [state('require', 'require')], { own: true }).is('phone', 'living').wait(MIN),
            );
            flat.is('phone', undefined).wait(MIN);
            const waiting = (): unknown =>
                (flat.presence.status as { devices: { waiting?: string }[] }).devices[0].waiting;
            expect(waiting()).to.equal('left');
            flat.press(true)
                .set('own', false)
                .wait(5 * MIN);
            expect(waiting()).to.equal(undefined);
            expect(flat.home.phone).to.equal(true);
            flat.press(false);
            expect(flat.home.phone).to.equal(false);
            flat.press(true);
            expect(flat.home.phone).to.equal(true);
        });

        it('20 "at home" without being received: no room until the first report, no way back by itself', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', undefined)
                .wait(10 * MIN);
            flat.delay = 3 * S;
            flat.press(true);
            expect(flat.home.phone).to.equal(true);
            expect(flat.shown.phone).to.equal('');
            flat.wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            flat.is('phone', 'bedroom').wait(5 * S);
            expect(flat.shown.phone).to.equal('bedroom');
            leave(flat).is('phone', undefined).wait(MIN);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived', 'phone left']);
        });

        it('20 a device that was never received', () => {
            const flat = new Flat([FRONT]).press(true).wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            expect(flat.press(false).home.phone).to.equal(false);
        });

        it('21 the same button twice: one event, but the time starts again', () => {
            const flat = new Flat([FRONT])
                .is('phone', 'living')
                .wait(MIN)
                .press(false)
                .is('phone', undefined)
                .wait(5 * MIN);
            flat.set('door', true)
                .wait(5 * S)
                .set('door', false)
                .press(false);
            flat.wait(20 * S)
                .is('phone', 'living')
                .wait(MIN);
            expect(flat.events).to.deep.equal(['phone left']);
            const home = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN)).press(true);
            expect(home.marker()).to.equal('none');
            home.press(true)
                .is('phone', undefined)
                .wait(60 * MIN);
            expect(home.home.phone).to.equal(true);
            expect(home.shown.phone).to.equal('hall');
            expect(home.events).to.deep.equal([]);
        });

        it('22 restart after "away", still received or silent meanwhile', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').wait(MIN).press(false).wait(MIN);
            flat.start(flat.stop().now)
                .wait(MIN)
                .set('door', true)
                .wait(5 * S);
            expect(flat.home.phone).to.equal(false);
            // gone before the restart: the next door counts
            const gone = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN).press(false)).is('phone', undefined);
            gone.wait(MIN);
            const stopped = gone.stop().now;
            gone.wait(MIN)
                .start(stopped)
                .wait(5 * S)
                .set('door', true)
                .is('phone', 'hall')
                .wait(2 * S);
            expect(gone.home.phone).to.equal(true);
            // gone since the restart, nobody asked for it meanwhile
            const later = new Flat([FRONT]).is('phone', 'living').wait(MIN).press(false).is('phone', undefined);
            later
                .start(later.stop().now)
                .wait(10 * MIN)
                .set('door', true)
                .is('phone', 'hall')
                .wait(2 * S);
            expect(later.events).to.deep.equal(['phone left', 'phone arrived']);
        });

        it('22 restart after "at home": it holds, unless the state changed meanwhile', () => {
            for (const changed of [false, true]) {
                const flat = new Flat([FRONT], APPLE, { own: false })
                    .is('phone', 'living')
                    .wait(MIN)
                    .press(true)
                    .wait(MIN);
                const stopped = flat.stop().now;
                flat.wait(MIN);
                if (changed) {
                    flat.set('own', true).wait(MIN).set('own', false);
                }
                flat.wait(MIN)
                    .start(stopped)
                    .wait(10 * S);
                expect(flat.home.phone).to.equal(!changed);
            }
        });

        it('22 a door that moved before "at home" was pressed says nothing about it', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').wait(MIN);
            const stopped = flat.stop().now;
            flat.wait(MIN).set('door', true).set('door', false).is('phone', undefined).start(stopped).wait(MIN);
            flat.press(true).wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
        });

        it('23 only true without confirmation presses a button', () => {
            const id = 'devices.phone_tim.setHome';
            expect(homeButton(id, { val: true, ack: false })).to.deep.equal({ device: 'phone_tim', home: true });
            expect(homeButton('devices.a.setAway', { val: true, ack: false })).to.deep.equal({
                device: 'a',
                home: false,
            });
            for (const [val, ack] of [
                [true, true],
                [false, false],
                [false, true],
                [null, false],
                [1, false],
                ['true', false],
            ]) {
                expect(homeButton(id, { val, ack: !!ack })).to.deep.equal({ device: 'phone_tim' });
            }
            for (const other of ['devices.a.home', 'devices.a.b.setHome', 'rooms.a.setHome', 'devices.a.setHomes']) {
                expect(homeButton(other, { val: true, ack: false })).to.equal(undefined);
            }
        });
    });

    describe('staying in the room of the entrance', () => {
        const arrived = (flat = new Flat([FRONT])): Flat => {
            leave(flat.is('phone', 'living').wait(MIN))
                .is('phone', undefined)
                .wait(10 * MIN);
            return flat
                .set('door', true)
                .is('phone', 'hall')
                .wait(5 * S)
                .set('door', false);
        };

        it('24 the phone stays in the hallway after coming home and falls silent 5 h later', () => {
            const flat = arrived().wait(58 * S);
            expect(flat.marker()).to.equal('running');
            flat.wait(4 * S);
            expect(flat.marker()).to.equal('none');
            flat.wait(5 * 60 * MIN)
                .is('phone', undefined)
                .wait(60 * MIN);
            expect(flat.events).to.deep.equal(['phone left', 'phone arrived']);
            expect(flat.shown.phone).to.equal('hall');
        });

        it('25 the phone lies in the hallway, somebody else leaves', () => {
            const flat = new Flat([FRONT]).is('phone', 'hall').wait(5 * MIN);
            flat.set('door', true)
                .wait(5 * S)
                .set('door', false)
                .wait(2 * MIN)
                .is('phone', undefined)
                .wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            // silent within the time: like somebody who leaves, wrongly
            flat.is('phone', 'hall')
                .wait(MIN)
                .set('door', true)
                .wait(5 * S)
                .set('door', false)
                .wait(20 * S);
            flat.is('phone', undefined).wait(MIN);
            expect(flat.home.phone).to.equal(false);
        });

        it('26 leaving, heard as the hallway for 20 s after the door was closed', () => {
            for (const seconds of [5, 20, 50]) {
                const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(5 * MIN)).wait(seconds * S);
                expect(flat.marker()).to.equal('running');
                flat.is('phone', undefined).wait(40 * S);
                expect(flat.home.phone).to.equal(false);
            }
        });

        it('27 leaving, 90 s in front of the door: away with a recording from outside, without one at home', () => {
            for (const [place, home] of [
                ['outside', false],
                ['hall', true],
            ] as const) {
                const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(5 * MIN)).is('phone', place);
                flat.wait(90 * S)
                    .is('phone', undefined)
                    .wait(60 * MIN);
                expect(flat.home.phone, place).to.equal(home);
            }
        });

        it('28 only a door that is opened later sets the marker again', () => {
            const flat = arrived(new Flat([FRONT], [], {}, 10 * S)).wait(18 * S);
            expect(flat.marker()).to.equal('running');
            flat.wait(4 * S);
            // the door was closed less than 60 s ago
            for (let i = 0; i < 40; i++) {
                expect(flat.wait(S).marker()).to.equal('none');
            }
            flat.set('door', true)
                .wait(3 * S)
                .set('door', false)
                .is('phone', undefined)
                .wait(MIN);
            expect(flat.home.phone).to.equal(false);
        });

        it('29 room with a terrace door after airing: the phone falls silent there', () => {
            const flat = new Flat([FRONT, TERRACE]).is('phone', 'living').wait(5 * MIN);
            flat.set('terrace', true).wait(5 * MIN);
            expect(flat.marker()).to.equal('running');
            flat.set('terrace', false).wait(62 * S);
            expect(flat.marker()).to.equal('none');
            flat.is('phone', undefined).wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
        });

        it('30 the door is open all the time: a phone that falls silent in the room of the entrance is away, wrongly', () => {
            const flat = new Flat([FRONT, TERRACE])
                .is('phone', 'living')
                .set('terrace', true)
                .wait(5 * 60 * MIN);
            expect(flat.marker()).to.equal('running');
            flat.is('phone', undefined).wait(MIN);
            expect(flat.home.phone).to.equal(false);
            // in any other room it stays at home
            const other = new Flat([FRONT, TERRACE]).is('phone', 'living').set('terrace', true).wait(MIN);
            other
                .is('phone', 'kitchen')
                .wait(MIN)
                .is('phone', undefined)
                .wait(60 * MIN);
            expect(other.home.phone).to.equal(true);
        });

        it('the time starts again: door opened again, clearly outside, restart; not if it is unclear', () => {
            expect(
                arrived()
                    .wait(40 * S)
                    .set('door', true)
                    .wait(3 * S)
                    .set('door', false)
                    .wait(40 * S)
                    .marker(),
            ).to.equal('running');
            const outside = arrived()
                .wait(30 * S)
                .is('phone', 'outside')
                .wait(10 * S)
                .is('phone', 'hall')
                .wait(40 * S);
            expect(outside.marker()).to.equal('running');
            expect(outside.wait(25 * S).marker()).to.equal('none');
            const flat = arrived().wait(40 * S);
            expect(
                flat
                    .start(flat.stop().now)
                    .wait(40 * S)
                    .marker(),
            ).to.equal('running');
            expect(flat.wait(25 * S).marker()).to.equal('none');
            // single measurements outside are not clear
            let n = 0;
            const some = arrived().is('phone', () =>
                ++n % 5 < 1 ? 'outside' : n % 5 < 3 ? 'unclear' : { room: 'hall' },
            );
            expect(some.wait(62 * S).marker()).to.equal('none');
        });

        it('goes on counting if the device changes between the hallway and other rooms', () => {
            const flat = arrived()
                .wait(25 * S)
                .is('phone', 'living')
                .wait(10 * S);
            expect(flat.marker()).to.equal('paused');
            flat.is('phone', 'hall').wait(10 * S);
            expect(flat.marker()).to.equal('running');
            flat.wait(17 * S);
            expect(flat.marker()).to.equal('none');
        });

        it('without a sensor nothing ends it there', () => {
            const flat = new Flat([OPEN_HALL]).is('phone', 'hall').wait(10 * MIN);
            expect(flat.marker()).to.equal('running');
            // the hallway has another way out without sensor
            const two = new Flat([FRONT, { ...OPEN_HALL, name: 'Cellar' }]).is('phone', 'hall').wait(10 * MIN);
            expect(two.marker()).to.equal('running');
        });

        it('time left for the admin', () => {
            const left = (flat: Flat): number | undefined =>
                (flat.presence.status as { devices: { markerLeft?: number }[] }).devices[0].markerLeft;
            const flat = arrived();
            expect(left(flat)).to.equal(60);
            expect(left(flat.wait(20 * S))).to.equal(40);
            flat.is('phone', 'living').wait(5 * S);
            expect(left(flat)).to.be.within(27, 29);
            expect(left(flat.wait(MIN))).to.equal(undefined);
            expect(left(flat.is('phone', 'hall').set('door', true).wait(S))).to.equal(undefined);
        });

        it('the setting', () => {
            expect([30, 5, 0, 1000, '45', undefined, null, '', 'x'].map(insideMs)).to.deep.equal(
                [30, 10, 10, 600, 45, 30, 30, 30, 30].map(v => v * S),
            );
            // twice the time in the hallway, once in other rooms
            const flat = arrived(new Flat([FRONT], [], {}, 100 * S)).wait(195 * S);
            expect(flat.marker()).to.equal('running');
            expect(flat.wait(7 * S).marker()).to.equal('none');
            const inside = arrived(new Flat([FRONT], [], {}, 100 * S))
                .is('phone', 'living')
                .wait(98 * S);
            expect(inside.marker()).to.equal('paused');
            expect(inside.wait(8 * S).marker()).to.equal('none');
        });
    });

    describe('silent at the door', () => {
        // Through the hallway within a second: it is never recognised there.
        const hurry = (flat: Flat, open = S): Flat => flat.set('door', true).wait(open).set('door', false);
        const inBath = (flat = new Flat([FRONT])): Flat => flat.is('phone', 'bath').wait(5 * MIN);
        const gone = (flat: Flat, device = 'phone'): Flat => flat.is(device, undefined).wait(60 * MIN);
        const atDoor = (flat: Flat, device = 'phone'): boolean | undefined =>
            flat.presence.status.devices.find(d => d.device === device)?.atDoor;

        it('31 from the bath through the hallway in a second, silent as soon as the door is closed', () => {
            const flat = hurry(inBath());
            expect(flat.marker()).to.equal('none');
            flat.is('phone', undefined).wait(25 * S);
            expect(flat.home.phone).to.equal(true);
            flat.wait(15 * S);
            expect(flat.home.phone).to.equal(false);
            expect(flat.events).to.deep.equal(['phone left']);
            expect(flat.saved?.devices.phone.home).to.equal(false);
            expect(
                flat.log.some(l =>
                    /^info phone left \(not received for 3\d s, the door Front door was closed 3\d s ago\)$/.test(l),
                ),
                flat.log.join('\n'),
            ).to.equal(true);
        });

        it('32 heard as the bath for 40 s outside, then silent: away, also if the marker was paused or deleted', () => {
            expect(gone(hurry(inBath()).wait(40 * S)).home.phone).to.equal(false);
            for (const [seconds, marker] of [
                [15, 'paused'],
                [40, 'none'],
            ] as const) {
                const flat = leave(inBath())
                    .is('phone', 'bath')
                    .wait(seconds * S);
                expect(flat.marker()).to.equal(marker);
                expect(gone(flat).home.phone).to.equal(false);
            }
        });

        it('33 the same for 90 s without a recording from outside: stays at home, wrongly', () => {
            expect(gone(hurry(inBath()).wait(90 * S)).home.phone).to.equal(true);
        });

        it('34 somebody else leaves, the phone in the bath falls silent 10 min later', () => {
            const flat = hurry(inBath(), 5 * S).wait(10 * MIN);
            expect(gone(flat).home.phone).to.equal(true);
            expect(flat.events).to.deep.equal([]);
        });

        it('35 somebody else leaves, the phone in the bath is received every 20 s only and falls silent', () => {
            for (const seconds of [0, 20, 40, 60]) {
                const flat = new Flat([FRONT]);
                const thin = (ms: number): void => {
                    for (const end = flat.now + ms; flat.now < end;) {
                        flat.is('phone', 'bath')
                            .wait(200)
                            .is('phone', undefined)
                            .wait(20 * S - 200);
                    }
                };
                thin(5 * MIN);
                hurry(flat, 5 * S);
                thin(seconds * S);
                expect(gone(flat).home.phone, `${seconds} s`).to.equal(true);
            }
        });

        it('36 the terrace door is open for 2 h: silent after 1 h, or just before it is closed', () => {
            for (const [before, home] of [
                [60 * MIN, true],
                [75 * S, true],
                [45 * S, false],
                [20 * S, false],
            ] as const) {
                const flat = inBath(new Flat([FRONT, TERRACE])).set('terrace', true);
                flat.wait(2 * 60 * MIN - before)
                    .is('phone', undefined)
                    .wait(before);
                // nothing is decided as long as it is open
                expect(flat.home.phone).to.equal(true);
                expect(atDoor(flat)).to.equal(undefined);
                flat.set('terrace', false).wait(60 * MIN);
                expect(flat.home.phone, `${before / S} s`).to.equal(home);
            }
        });

        it('37 one leaves, another one 15 s later', () => {
            const flat = inBath().is('other', 'bath').is('third', 'bath').wait(MIN);
            hurry(flat, 3 * S)
                .is('phone', undefined)
                .wait(15 * S);
            hurry(flat, 3 * S)
                .is('other', undefined)
                .wait(5 * MIN);
            expect(flat.home).to.deep.equal({ phone: false, other: false, third: true });
        });

        it('38 coming home and falling silent within a minute: only the marker counts', () => {
            for (const [room, home] of [
                ['living', true],
                ['hall', false],
            ] as const) {
                const flat = gone(leave(inBath()));
                // received in front of the door for a while
                flat.is('phone', 'outside').wait(2 * MIN);
                flat.is('phone', 'hall')
                    .set('door', true)
                    .wait(5 * S)
                    .set('door', false);
                expect(flat.home.phone).to.equal(true);
                flat.is('phone', room).wait(15 * S);
                expect(atDoor(flat)).to.equal(undefined);
                expect(gone(flat).home.phone, room).to.equal(home);
            }
        });

        it('39 "at home" is pressed just after the door was closed, then silent', () => {
            expect(gone(hurry(inBath()).press(true)).home.phone).to.equal(true);
            // the next door counts again
            const flat = hurry(inBath()).press(true).wait(MIN);
            expect(gone(hurry(flat)).home.phone).to.equal(false);
        });

        it('40 a required state holds it back until it says away, also much later', () => {
            const flat = gone(hurry(inBath(new Flat([FRONT], [state('require', 'off')], { own: true }))));
            expect(flat.home.phone).to.equal(true);
            expect(flat.presence.status.devices[0]).to.include({ waiting: 'left', atDoor: true });
            flat.set('own', false).wait(5 * S);
            expect(flat.events).to.deep.equal(['phone left']);
        });

        it('41 two sensors at an entrance, one is missing', () => {
            const two = { ...FRONT, sensors: ['door', 'lock'] };
            expect(gone(hurry(inBath(new Flat([two], [], { lock: undefined })))).home.phone).to.equal(false);
            // with both of them it is closed as soon as none is open any more
            const flat = inBath(new Flat([two])).set('lock', true);
            hurry(flat)
                .is('phone', undefined)
                .wait(40 * S);
            expect(flat.home.phone).to.equal(true);
            expect(flat.set('lock', false).wait(5 * S).home.phone).to.equal(false);
        });

        it('42 an entrance without a sensor: only the marker counts', () => {
            for (const flat of [new Flat([OPEN_HALL]), new Flat([FRONT], [], { door: undefined })]) {
                expect(atDoor(inBath(flat))).to.equal(undefined);
                expect(gone(flat).home.phone).to.equal(true);
            }
        });

        it('for the admin: as long as silence means that it went out', () => {
            const flat = inBath();
            expect(atDoor(flat)).to.equal(undefined);
            expect(atDoor(flat.set('door', true).wait(3 * S))).to.equal(undefined);
            expect(atDoor(flat.set('door', false))).to.equal(true);
            expect(atDoor(flat.wait(60 * S))).to.equal(true);
            expect(atDoor(flat.wait(S))).to.equal(undefined);
            hurry(flat)
                .is('phone', undefined)
                .wait(25 * S);
            expect(atDoor(flat)).to.equal(true);
            flat.wait(10 * S);
            expect(flat.home.phone).to.equal(false);
            expect(atDoor(flat)).to.equal(undefined);
        });

        it('a door that is opened again does not hold it back', () => {
            const flat = hurry(inBath())
                .is('phone', undefined)
                .wait(10 * S)
                .set('door', true)
                .wait(MIN);
            expect(flat.home.phone).to.equal(false);
        });

        it('received again after a break: regularly only with a report in each of the 10 s before', () => {
            for (const [seconds, home] of [
                [15, true],
                [25, false],
            ] as const) {
                const flat = inBath()
                    .is('phone', undefined)
                    .wait(MIN)
                    .is('phone', 'bath')
                    .wait(seconds * S);
                expect(gone(hurry(flat)).home.phone, `${seconds} s`).to.equal(home);
            }
        });

        it('nothing is stored for it: after a restart within the minute it stays at home', () => {
            const flat = inBath();
            const { saves } = flat;
            hurry(flat).wait(30 * S);
            expect(flat.saves).to.equal(saves);
            flat.start(flat.stop().now);
            expect(gone(flat.wait(5 * S)).home.phone).to.equal(true);
        });
    });

    describe('marker', () => {
        it('needs a door that is open or was a moment ago', () => {
            const flat = new Flat([FRONT]).is('phone', 'hall').wait(5 * MIN);
            expect(flat.marker()).to.equal('none');
            flat.is('phone', 'living')
                .wait(MIN)
                .set('door', true)
                .wait(5 * S)
                .set('door', false)
                .wait(50 * S);
            flat.is('phone', 'hall').wait(2 * S);
            expect(flat.marker()).to.equal('running');
            const late = new Flat([FRONT])
                .is('phone', 'living')
                .wait(MIN)
                .set('door', true)
                .wait(5 * S);
            late.set('door', false)
                .wait(65 * S)
                .is('phone', 'hall')
                .wait(5 * S);
            expect(late.marker()).to.equal('none');
        });

        it('counts the last measurement before the door was opened', () => {
            const at = (ms: number): string => {
                const flat = new Flat([FRONT]).is('phone', 'hall').wait(MIN).is('phone', undefined).wait(ms);
                return flat.set('door', true).marker();
            };
            expect(at(BEFORE_DOOR_MS - 6 * S)).to.equal('running');
            expect(at(BEFORE_DOOR_MS + S)).to.equal('none');
        });

        it('single outliers do not end the 30 s inside', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN));
            let n = 0;
            flat.is('phone', () => (++n % 4 ? { room: 'living' } : 'outside')).wait(40 * S);
            expect(flat.marker()).to.equal('none');
        });

        it('goes on if the device is outside again before the 30 s are over', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', 'living')
                .wait(15 * S);
            expect(flat.marker()).to.equal('paused');
            flat.is('phone', 'outside').wait(5 * S);
            expect(flat.marker()).to.equal('running');
            flat.is('phone', undefined).wait(MIN);
            expect(flat.home.phone).to.equal(false);
        });

        it('silent during the pause: stays at home', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', 'outside')
                .wait(50 * S)
                .is('phone', 'living')
                .wait(15 * S);
            expect(flat.marker()).to.equal('paused');
            flat.is('phone', undefined).wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
            // also after a restart
            flat.start(flat.stop().now).wait(60 * MIN);
            expect(flat.home.phone).to.equal(true);
        });

        it('inverted sensors and rooms given as ioBroker room', () => {
            const entrance = { name: 'x', rooms: ['enum.rooms.hall'], sensors: ['door'], invert: true };
            const flat = new Flat([entrance], [], { door: true }).is('phone', 'hall').wait(MIN);
            expect(flat.marker()).to.equal('none');
            flat.set('door', false).wait(S);
            expect(flat.marker()).to.equal('running');
        });
    });

    describe('output', () => {
        it('a device without history is at home, without an event if ioBroker did not know it', () => {
            const flat = new Flat([FRONT]).is('phone', 'outside').wait(5 * S);
            expect(flat.home.phone).to.equal(true);
            expect(flat.events).to.deep.equal([]);
        });

        it('arrives together with its room', () => {
            const flat = leave(new Flat([FRONT]).is('phone', 'living').wait(MIN))
                .is('phone', undefined)
                .wait(MIN);
            flat.delay = 3 * S;
            flat.roomless = true;
            flat.set('door', true).is('phone', 'hall').wait(400);
            const room = { room: 'hall', node: 'hall' };
            // measured, but its room is not known yet
            expect(flat.presence.update('phone', undefined)).to.deep.equal({ home: false });
            const res = flat.presence.update('phone', room);
            expect(res).to.include({ home: true, event: 'arrived' });
            expect(res?.shown).to.deep.equal(room);
        });

        it('is stored on a change only, markers at most once a minute', () => {
            const flat = new Flat([OPEN_HALL]).is('phone', 'living').wait(10 * MIN);
            expect(flat.saves).to.equal(1);
            let n = 0;
            flat.is('phone', () => ({ room: ++n % 60 < 3 ? 'hall' : 'living' })).wait(10 * MIN);
            expect(flat.saves).to.be.within(5, 12);
        });

        it('a removed receiver is no room any more', () => {
            const flat = new Flat([FRONT]).is('phone', 'living').wait(MIN).is('phone', undefined).wait(MIN);
            flat.presence.forgetRoom('living');
            flat.wait(5 * S);
            expect(flat.home.phone).to.equal(true);
            expect(flat.shown.phone).to.equal('');
        });

        it('status for the admin', () => {
            const flat = leave(
                new Flat([FRONT], [state('require', 'off')], { own: true }).is('phone', 'living').wait(MIN),
            );
            flat.is('phone', undefined).wait(MIN);
            const { entrances, devices } = flat.presence.status as { entrances: object[]; devices: any[] };
            expect(entrances).to.deep.equal([{ name: 'Front door', sensor: true, open: false, missing: [] }]);
            expect(devices[0]).to.include({
                device: 'phone',
                home: true,
                own: true,
                marker: 'running',
                waiting: 'left',
            });
            expect(devices[0]).to.include({ place: 'room', room: 'hall' });
            expect(devices[0].heard).to.be.within(59, 61);
            expect(devices[0].state).to.deep.equal({ id: 'own', value: true });
        });
    });

    describe('configuration', () => {
        it('entrances', () => {
            expect(
                parseEntrances([
                    { name: ' Door ', rooms: ['hall', 'hall', ''], sensors: ['a', null], invert: true },
                    { rooms: ['x'] },
                ]),
            ).to.deep.equal([
                { name: 'Door', rooms: ['hall'], sensors: ['a'], invert: true },
                { name: 'x', rooms: ['x'], sensors: [] },
            ]);
        });

        it('states of the user: away decides, present is ignored unless chosen otherwise', () => {
            const clean = (id: string): string => id.replace(':', '_');
            expect(
                parseHomeStates(
                    [{ device: 'phone:a', state: 'x' }, { device: 'b' }, { device: 'phone:a', state: 'y' }],
                    clean,
                ),
            ).to.deep.equal([{ device: 'phone_a', state: 'x', away: 'take', present: 'off' }]);
            expect(parseHomeStates([{ device: 'a', state: 'x', away: 'require', present: 'take' }])[0]).to.include({
                away: 'require',
                present: 'take',
            });
        });

        it('a position, its radius has limits', () => {
            const parse = (gps: unknown): HomeState[] => parseHomeStates([{ device: 'a', state: 'lat', gps }]);
            expect(parse({})[0].gps).to.deep.equal({ radius: 150 });
            expect(parse({ longitude: 'lon', accuracy: 'acc', radius: '300' })[0].gps).to.deep.equal({
                longitude: 'lon',
                accuracy: 'acc',
                radius: 300,
            });
            expect(parse({ longitude: 'lon' })[0].gps?.radius).to.equal(150);
            expect(parse({ longitude: 'lon', radius: 1 })[0].gps?.radius).to.equal(50);
        });

        it('stored data', () => {
            expect(parseHomeData({ version: 2, devices: {} })).to.equal(undefined);
            expect(
                parseHomeData({ version: 1, devices: { a: null, b: { home: true, at: 5, marker: {} } } }),
            ).to.deep.equal({ version: 1, devices: { b: { home: true, at: 5 } } });
        });

        it('values', () => {
            expect([true, 1, 'open', 'TRUE', '1', 2.5, 'on'].map(isOn)).to.not.include(false);
            expect([false, 0, 'closed', '', null, '0', -1].map(isOn)).to.not.include(true);
        });

        it('a missing state of the user is ignored with one warning', () => {
            const flat = new Flat([FRONT], [state('take', 'take')], { own: undefined }).is('phone', 'living').wait(MIN);
            expect(flat.home.phone).to.equal(true);
            expect(flat.log.filter(l => l.startsWith('warn'))).to.have.length(1);
        });
    });
});
