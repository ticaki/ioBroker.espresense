// @ts-nocheck
'use strict';

/**
 * Radio model of a flat for the tests: walls, places with better and worse reception, the body of the user, fading and
 * lost packets. It does not use any code or constant of the adapter, so it cannot confirm wrong assumptions there.
 */

/**
 * Seeded random numbers: the tests always see the same world.
 *
 * @param seed start value
 */
function random(seed) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    next.gauss = (sd = 1) => sd * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
    next.range = (min, max) => min + (max - min) * next();
    return next;
}

/** Flat with rooms of different sizes, some without a receiver. [x0, y0, x1, y1], receivers as position */
const FLAT = {
    rooms: {
        wohnen: [0, 8, 7, 13],
        kueche: [7, 8, 12, 13],
        ankleide: [0, 4, 4.5, 8],
        flur: [4.5, 4, 6.5, 8],
        bad: [6.5, 4, 10, 8],
        schlafen: [0, 0, 5.5, 4],
        kind: [5.5, 0, 10, 4],
    },
    receivers: { wohnen: [6.8, 9], kueche: [7.2, 9], flur: [4.6, 7.6], schlafen: [5.3, 3.7] },
    doors: [
        [5.2, 8],
        [7, 8.6],
        [4.5, 6.5],
        [6.5, 5.2],
        [5, 4],
        [6, 4],
    ],
};

/**
 * Random flat: two rows of 2 or 3 rooms with a corridor in between, receivers in some rooms.
 *
 * @param rnd random numbers
 * @param receiverCount number of receivers
 */
function randomFlat(rnd, receiverCount) {
    const rooms = {};
    let name = 0;
    const width = rnd.range(9, 14);
    const low = rnd.range(3, 4.5);
    const high = low + rnd.range(1.2, 2);
    for (const [y0, y1] of [
        [0, low],
        [high, high + rnd.range(3, 5)],
    ]) {
        const count = rnd() < 0.5 ? 3 : 2;
        const inner = Array.from({ length: count - 1 }, (_, i) => ((i + 1) / count) * width + rnd.range(-0.8, 0.8));
        const cuts = [0, ...inner, width];
        for (let i = 0; i < count; i++) {
            rooms[`r${++name}`] = [cuts[i], y0, cuts[i + 1], y1];
        }
    }
    rooms.flur = [0, low, width, high];
    const receivers = {};
    const names = Object.keys(rooms);
    while (Object.keys(receivers).length < Math.min(receiverCount, names.length)) {
        const r = names[Math.floor(rnd() * names.length)];
        const [x0, y0, x1, y1] = rooms[r];
        // at a wall, like a switch or a plug
        receivers[r] =
            rnd() < 0.5
                ? [rnd() < 0.5 ? x0 + 0.1 : x1 - 0.1, rnd.range(y0 + 0.3, y1 - 0.3)]
                : [rnd.range(x0 + 0.3, x1 - 0.3), rnd() < 0.5 ? y0 + 0.1 : y1 - 0.1];
    }
    const doors = Object.entries(rooms)
        .filter(([r]) => r !== 'flur')
        .map(([, [x0, y0, x1]]) => [rnd.range(x0 + 0.6, x1 - 0.6), y0 === 0 ? low : high]);
    return { rooms, receivers, doors };
}

/**
 * The same flat as it would be drawn in home3d: z grows downwards, walls of equal thickness, every door 0.9 m wide.
 * It knows nothing of the real loss of the walls, nor of furniture.
 *
 * @param flat the flat
 */
function asPlan(flat) {
    const rooms = Object.entries(flat.rooms).map(([id, [x0, y0, x1, y1]]) => ({
        id,
        name: id,
        points: [
            [x0, -y0],
            [x1, -y0],
            [x1, -y1],
            [x0, -y1],
        ],
    }));
    const openings = flat.doors.map(([x, y], i) => {
        for (const [room_id, [x0, y0, x1, y1]] of Object.entries(flat.rooms)) {
            const edges = [
                [Math.abs(y - y0), x - x0, x1 - x0],
                [Math.abs(x - x1), y - y0, y1 - y0],
                [Math.abs(y - y1), x1 - x, x1 - x0],
                [Math.abs(x - x0), y1 - y, y1 - y0],
            ];
            const edge = edges.findIndex(([distance, offset, length]) => distance < 0.01 && offset > 0 && offset < length);
            if (edge >= 0) {
                return { id: `d${i}`, room_id, edge, offset: edges[edge][1], width: 0.9, type: 'door' };
            }
        }
        throw new Error('door without wall');
    });
    const building = {
        version: 1,
        settings: { wall_exterior: 0.3, wall_interior: 0.1 },
        floors: [{ id: 'eg', name: 'EG', rooms, openings, furniture: flat.furniture ?? [] }],
    };
    return { version: 2, plans: { main: { id: 'main', name: null, building } } };
}

class Radio {
    constructor(flat, seed) {
        this.flat = flat;
        this.rnd = random(seed);
        this.receivers = Object.keys(flat.receivers);
        this.walls = {};
        this.exponent = this.rnd.range(1.8, 2.4);
        // slowly changing with the place (about 1.5 m), different for every receiver
        this.shadow = Object.fromEntries(
            this.receivers.map(r => [
                r,
                Array.from({ length: 40 }, () => {
                    const angle = this.rnd.range(0, 2 * Math.PI);
                    const k = Math.abs(this.rnd.gauss(1 / 1.5));
                    return [k * Math.cos(angle), k * Math.sin(angle), this.rnd.range(0, 2 * Math.PI)];
                }),
            ]),
        );
        /** sensitivity of the receivers */
        this.offset = Object.fromEntries(this.receivers.map(r => [r, this.rnd.gauss(2)]));
        this.changeFurniture();
    }

    /** Days later: doors, furniture, other people */
    changeFurniture() {
        this.change = Object.fromEntries(this.receivers.map(r => [r, this.rnd.gauss(2)]));
    }

    roomAt(x, y) {
        return Object.keys(this.flat.rooms).find(r => {
            const [x0, y0, x1, y1] = this.flat.rooms[r];
            return x >= x0 && x < x1 && y >= y0 && y < y1;
        });
    }

    wallLoss(a, b) {
        let loss = 0;
        let last = this.roomAt(...a);
        for (let i = 1; i <= 100; i++) {
            const room = this.roomAt(a[0] + ((b[0] - a[0]) * i) / 100, a[1] + ((b[1] - a[1]) * i) / 100);
            if (room !== last) {
                const key = [room, last].map(String).sort().join('|');
                loss += this.walls[key] ??= this.rnd.range(3, 9);
                last = room;
            }
        }
        // very thick obstacles are bypassed
        loss = loss <= 15 ? loss : 15 + (loss - 15) * 0.5;
        for (const [x0, y0, x1, y1, through] of this.flat.cupboards ?? []) {
            for (let i = 0; i <= 100; i++) {
                const [x, y] = [a[0] + ((b[0] - a[0]) * i) / 100, a[1] + ((b[1] - a[1]) * i) / 100];
                if (x > x0 && x < x1 && y > y0 && y < y1) {
                    loss += through;
                    break;
                }
            }
        }
        return loss;
    }

    /** Power in mW that arrives on all ways: straight through the walls and bent around through every door. */
    propagation(from, to) {
        const way = (length, loss) => 10 ** ((-10 * this.exponent * Math.log10(Math.max(length, 0.3)) - loss) / 10);
        const length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], 0.35);
        let power = way(length(from, to), this.wallLoss(from, to));
        for (const door of this.flat.doors ?? []) {
            const legs = length(from, door) + length(door, to);
            if (legs < 12) {
                // bending around the frame and the door leaf cost something; the legs may cross further walls
                power += way(legs, 7 + this.wallLoss(from, door) * 0.8 + this.wallLoss(door, to) * 0.8);
            }
        }
        return power;
    }

    /** Mean signal strength at a place. gain: loudness of the device in 1 m, body: dB lost behind the user */
    mean(receiver, [x, y], { gain = -59, heading = 0, body = 8 } = {}) {
        const [rx, ry] = this.flat.receivers[receiver];
        const waves = this.shadow[receiver].reduce((s, [kx, ky, p]) => s + Math.cos(kx * x + ky * y + p), 0);
        const behind = (1 - Math.cos(Math.atan2(ry - y, rx - x) - heading)) / 2;
        return (
            gain +
            10 * Math.log10(this.propagation([x, y], [rx, ry])) +
            waves * Math.sqrt(2 / 40) * 4 +
            this.offset[receiver] +
            this.change[receiver] -
            body * behind
        );
    }

    /** Packets of one second: received values per receiver */
    second(place, options = {}, rate = 2) {
        const result = {};
        for (const r of this.receivers) {
            const mean = this.mean(r, place, options);
            result[r] = [];
            for (let i = 0; i < rate; i++) {
                const rssi = mean + this.rnd.gauss(4);
                if (this.rnd() < 1 / (1 + Math.exp((-93 - rssi) / 1.5))) {
                    result[r].push(Math.round(rssi));
                }
            }
        }
        return result;
    }

    /** Random place in a room, at least 30 cm away from the walls */
    placeIn(room) {
        const [x0, y0, x1, y1] = this.flat.rooms[room];
        return [this.rnd.range(x0 + 0.3, x1 - 0.3), this.rnd.range(y0 + 0.3, y1 - 0.3)];
    }

    /** Places a user would choose: the middle first, then in front of the corners */
    learnPlaces(room, count) {
        const [x0, y0, x1, y1] = this.flat.rooms[room];
        const places =
            count === 2
                ? [
                      [0.3, 0.3],
                      [0.7, 0.7],
                  ]
                : [
                      [0.5, 0.5],
                      [0.2, 0.2],
                      [0.8, 0.8],
                      [0.2, 0.8],
                      [0.8, 0.2],
                      [0.5, 0.15],
                      [0.5, 0.85],
                  ].slice(0, count);
        return places.map(([u, v]) => [
            x0 + (x1 - x0) * u + this.rnd.gauss(0.2),
            y0 + (y1 - y0) * v + this.rnd.gauss(0.2),
        ]);
    }
}

module.exports = { random, randomFlat, asPlan, Radio, FLAT };
