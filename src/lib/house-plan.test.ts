import { expect } from 'chai';
import {
    clampIntoRoom,
    elevationOf,
    floorView,
    houseChoices,
    insidePolygon,
    nearestOnPolygon,
    placeHouse,
    pointsForArea,
    readHouse,
    roomAt,
    suggestPlaces,
    originOf,
    toHome3d,
    type House,
} from './house-plan';
import { HouseSource, parseHouseData, type HouseData } from './house-source';
import type { PlanFollow } from './plan-follow';

/** Made-up flat in the format of home3d: z grows downwards. The hallway is L-shaped, the kitchen open to the hallway. */
export function testPlan(): any {
    return {
        version: 2,
        plans: {
            main: {
                id: 'main',
                name: 'Testwohnung',
                building: {
                    version: 1,
                    settings: { wall_exterior: 0.3, wall_interior: 0.1 },
                    floors: [
                        {
                            id: 'eg',
                            name: 'Erdgeschoss',
                            rooms: [
                                {
                                    id: 'r1',
                                    name: 'Wohnzimmer',
                                    points: [
                                        [1, 1],
                                        [7, 1],
                                        [7, 5],
                                        [1, 5],
                                    ],
                                    wall_thickness: [null, 0.24, null, 0.4],
                                },
                                {
                                    id: 'r2',
                                    name: 'Küche',
                                    points: [
                                        [7, 1],
                                        [11, 1],
                                        [11, 5],
                                        [7, 5],
                                    ],
                                    wall_heights: [null, null, 0, null],
                                },
                                {
                                    id: 'r3',
                                    name: 'Flur',
                                    points: [
                                        [1, 5],
                                        [11, 5],
                                        [11, 6.5],
                                        [3, 6.5],
                                        [3, 9],
                                        [1, 9],
                                    ],
                                },
                                {
                                    id: 'r4',
                                    name: 'Bad',
                                    points: [
                                        [3, 6.5],
                                        [11, 6.5],
                                        [11, 9],
                                        [3, 9],
                                    ],
                                },
                                {
                                    id: 'r5',
                                    name: 'Schacht',
                                    points: [
                                        [11, 1],
                                        [11.5, 1],
                                        [11.5, 2],
                                        [11, 2],
                                    ],
                                },
                            ],
                            openings: [
                                { id: 'd1', room_id: 'r4', edge: 0, offset: 1, width: 0.9, type: 'door' },
                                { id: 'w1', room_id: 'r1', edge: 0, offset: 3, width: 2, type: 'window' },
                                { id: 'g1', room_id: 'r1', edge: 0, offset: 5, width: 1, type: 'garage' },
                            ],
                            furniture: [
                                { id: 'f1', type: 'wardrobe', x: 4, z: 4, rotation: 90, w: 2, d: 0.6, h: 2.1 },
                                { id: 'f2', type: 'table', x: 2, z: 2, rotation: 0, w: 2, d: 1, h: 0.75 },
                                { id: 'f3', type: 'lamp_floor', x: 2, z: 2, rotation: 0, w: 1, d: 1, h: 1.6 },
                            ],
                        },
                    ],
                },
            },
        },
    };
}

/** The same flat with a second floor, shifted to the left, with the same ids; the plan also has a garden. */
export function testPlan2(): any {
    const plan = testPlan();
    const { floors } = plan.plans.main.building;
    const og = JSON.parse(JSON.stringify(floors[0]));
    og.id = 'og';
    og.name = 'Obergeschoss';
    og.elevation = 2.8;
    og.height = 2.4;
    og.rooms[0].points[0][0] = -1;
    og.rooms[0].points[3][0] = -1;
    og.rooms[1].name = 'Büro';
    floors.unshift({ id: 'garden', name: 'Garten', rooms: [] }, og);
    return plan;
}

describe('house-plan with several floors', () => {
    const house = readHouse(testPlan2(), 'main', 'eg');
    const upstairs = readHouse(testPlan2(), 'main', 'og');

    it('one choice per plan, the floor at the zero level is proposed', () => {
        expect(houseChoices(testPlan2())).to.deep.equal([
            {
                plan: 'main',
                floor: 'eg',
                name: 'Testwohnung: Erdgeschoss, Obergeschoss',
                floors: [
                    { id: 'eg', name: 'Erdgeschoss' },
                    { id: 'og', name: 'Obergeschoss' },
                ],
            },
        ]);
    });

    it('all floors lie on top of each other, the chosen one is at 0,0 and keeps its ids', () => {
        expect(house.floors).to.deep.equal([
            { id: 'eg', name: 'Erdgeschoss', elevation: 0, height: 2.5 },
            { id: 'og', name: 'Obergeschoss', elevation: 2.8, height: 2.4 },
        ]);
        expect(new Set(house.rooms.map(r => r.id)).size).to.equal(10);
        expect(house.rooms.find(r => r.id === 'r2')).to.include({ name: 'Küche', floor: 'eg' });
        expect(upstairs.rooms.find(r => r.id === 'r2')).to.include({ name: 'Büro', floor: 'og' });
        expect(house.rooms.find(r => r.id === 'og:r2')!.points).to.deep.equal(
            house.rooms.find(r => r.id === 'r2')!.points,
        );
        expect(house.rooms.find(r => r.id === 'og:r1')!.points[0]).to.deep.equal([-2, 8]);
        // seen from the upper floor everything is shifted
        expect(upstairs.rooms.find(r => r.id === 'r1')!.points[0]).to.deep.equal([0, 8]);
        expect(upstairs.rooms.find(r => r.id === 'eg:r1')!.points[0]).to.deep.equal([2, 8]);
        for (const turns of [0, 1, 2, 3]) {
            const placed = placeHouse(house, { x: 3, y: 4, turns });
            expect(placed.rooms.find(r => r.id === 'og:r2')!.points).to.deep.equal(
                placed.rooms.find(r => r.id === 'r2')!.points,
            );
        }
    });

    it('rooms, walls and heights per floor', () => {
        expect(roomAt(house, [8, 6])?.name).to.equal('Küche');
        expect(roomAt(house, [8, 6], 'og')?.name).to.equal('Büro');
        expect(roomAt(house, [-1, 6])).to.equal(undefined);
        const og = floorView(house, 'og');
        expect(og.rooms).to.have.length(5);
        expect(og.obstacles.map(o => o.id)).to.deep.equal(['og:f1']);
        // rooms above each other share no wall
        expect(og.walls).to.have.length.greaterThan(15);
        expect(og.walls.every(w => w.floor === 'og')).to.equal(true);
        expect(elevationOf(house, 'og')).to.equal(2.8);
        expect(elevationOf(undefined, 'og')).to.equal(0);
    });
});

describe('house-plan', () => {
    const house = readHouse(testPlan(), 'main', 'eg');
    const wall = (x: number, y: number): House['walls'] =>
        house.walls.filter(w => nearestOnPolygon([x, y], [w.a, w.b]).distance < 0.01);

    it('lists the floors', () => {
        expect(houseChoices(testPlan())).to.deep.equal([
            {
                plan: 'main',
                floor: 'eg',
                name: 'Testwohnung: Erdgeschoss',
                floors: [{ id: 'eg', name: 'Erdgeschoss' }],
            },
        ]);
    });

    it('y points upwards, the lower left corner is 0,0', () => {
        expect(house.rooms.find(r => r.id === 'r1')!.points).to.deep.equal([
            [0, 8],
            [6, 8],
            [6, 4],
            [0, 4],
        ]);
        expect(roomAt(house, [1, 1])?.name).to.equal('Flur');
        expect(roomAt(house, [5, 1])?.name).to.equal('Bad');
        expect(roomAt(house, [-1, 1])).to.equal(undefined);
        expect(house.rooms.map(r => Math.round(r.area * 10) / 10)).to.deep.equal([24, 16, 20, 20, 0.5]);
    });

    it('walls: shared once with the larger thickness, outer ones, cut at the corners of neighbours, open passages', () => {
        expect(wall(6, 6)).to.have.length(1);
        expect(wall(6, 6)[0]).to.include({ thickness: 0.24, exterior: false });
        expect(wall(0, 6)[0]).to.include({ thickness: 0.4, exterior: true });
        expect(wall(3, 8)[0]).to.include({ thickness: 0.3, exterior: true });
        // living room to hallway, kitchen to hallway is open
        expect(wall(3, 4)[0]).to.include({ thickness: 0.1, exterior: false });
        expect(wall(8, 4)).to.have.length(0);
        expect(wall(5, 2.5)).to.have.length(1);
    });

    it('a building drawn as a very thick wall is left out, the plan stays readable', () => {
        const plan = testPlan();
        const { walls = [] } = plan.plans.main.building.floors[0];
        plan.plans.main.building.floors[0].walls = [
            ...walls,
            { id: 'garage', a: [19, 5], b: [19, 11], thickness: 3 },
            { id: 'neighbour', a: [26, 0], b: [26, 11], thickness: 8.367 },
        ];
        expect(readHouse(plan, 'main', 'eg').walls).to.deep.equal(house.walls);
    });

    it('doors, windows and tall furniture', () => {
        expect(house.openings).to.have.length(2);
        expect(house.openings[0]).to.deep.equal({ a: [2.55, 2.5], b: [3.45, 2.5], kind: 'door', floor: 'eg' });
        expect(house.obstacles.map(o => o.id)).to.deep.equal(['f1']);
        // turned by 90°: 0.6 m wide, 2 m deep
        const xs = house.obstacles[0].points.map(p => p[0]);
        const ys = house.obstacles[0].points.map(p => p[1]);
        expect(Math.max(...xs) - Math.min(...xs)).to.be.closeTo(0.6, 0.01);
        expect(Math.max(...ys) - Math.min(...ys)).to.be.closeTo(2, 0.01);
    });

    it('placement: rotation in quarter turns, then the lower left corner', () => {
        const placed = placeHouse(house, { x: 2, y: -3, turns: 1 });
        const points = placed.rooms.flatMap(r => r.points);
        expect(Math.min(...points.map(p => p[0]))).to.equal(2);
        expect(Math.min(...points.map(p => p[1]))).to.equal(-3);
        expect(Math.max(...points.map(p => p[0]))).to.be.closeTo(10, 1e-6);
        expect(Math.max(...points.map(p => p[1]))).to.be.closeTo(7.5, 1e-6);
        // the hallway was in the lower left corner, after a turn to the left it is in the lower right one
        expect(roomAt(placed, [9, -2])?.name).to.equal('Flur');
        const { corner: _corner, ...unplaced } = house;
        expect(placeHouse(house, { x: 0, y: 0, turns: 4 })).to.deep.equal(unplaced);
    });

    it('clamps positions into a room that is not convex', () => {
        const flur = house.rooms.find(r => r.id === 'r3')!;
        expect(clampIntoRoom([1, 1], flur)).to.deep.equal([1, 1]);
        for (const p of [
            [5, 1],
            [4, 6],
            [-3, -3],
            [20, 3],
        ] as [number, number][]) {
            const q = clampIntoRoom(p, flur);
            expect(nearestOnPolygon(q, flur.points).distance, String(p)).to.be.lessThan(0.21);
            expect(insidePolygon(q, flur.points) || nearestOnPolygon(q, flur.points).distance < 1e-6).to.equal(true);
        }
    });

    it('number and places of the points', () => {
        expect([1, 4, 8, 15, 24, 60].map(pointsForArea)).to.deep.equal([2, 2, 3, 5, 5, 8]);
        const bad = house.rooms.find(r => r.id === 'r4')!;
        const places = suggestPlaces(bad, 4);
        expect(places).to.have.length(4);
        for (const p of places) {
            expect(insidePolygon(p, bad.points)).to.equal(true);
            expect(nearestOnPolygon(p, bad.points).distance).to.be.greaterThan(0.5);
        }
        const [next] = suggestPlaces(bad, 1, [[3, 1.2]]);
        expect(next[0]).to.be.greaterThan(8);
    });

    it('refuses everything it does not understand, with the reason', () => {
        const broken = (change: (plan: any, floor: any) => void): string => {
            const plan = testPlan();
            change(plan, plan.plans.main.building.floors[0]);
            try {
                readHouse(plan, 'main', 'eg');
            } catch (e) {
                return (e as Error).message;
            }
            return '';
        };
        expect(broken(p => (p.version = 3))).to.match(/version 3/);
        expect(broken(p => delete p.plans.main)).to.match(/main no longer exists/);
        expect(broken(p => (p.plans.main.building.version = 2))).to.match(/building version/);
        expect(broken((_p, f) => (f.id = 'og'))).to.match(/floor eg/);
        expect(broken((_p, f) => (f.rooms[0].points[0] = [1, 'x']))).to.match(/corner of r1/);
        expect(
            broken(
                (_p, f) =>
                    (f.rooms[0].points = [
                        [0, 0],
                        [1, 1],
                    ]),
            ),
        ).to.match(/r1 has no area/);
        expect(broken((_p, f) => (f.rooms = []))).to.match(/no rooms/);
        expect(broken((_p, f) => (f.openings[0].width = null))).to.match(/width/);
        expect(() => readHouse(testPlan(), '__proto__', 'eg')).to.throw(/no longer exists/);
        expect(() => readHouse('text', 'main', 'eg')).to.throw();
    });
});

describe('coordinates of home3d', () => {
    it('corners come back unchanged, however the plan is turned', () => {
        const raw = testPlan().plans.main.building.floors[0].rooms;
        const house = readHouse(testPlan(), 'main', 'eg');
        for (const turns of [0, 1, 2, 3]) {
            const placement = { x: 2.5, y: -3, turns };
            const origin = originOf(house, placement)!;
            placeHouse(house, placement).rooms.forEach((r, i) =>
                expect(r.points.map(p => toHome3d(p, origin, turns))).to.deep.equal(raw[i].points),
            );
        }
    });
});

describe('house-source', () => {
    const source = { instance: 'home3d.0', project: 'default', plan: 'main', floor: 'eg' };
    let files: Record<string, string>;
    let saved: HouseData | undefined;
    let log: string[];
    let changes: number;
    let moved: string[];
    let followed: PlanFollow[];
    let watched: unknown;
    const create = (): HouseSource =>
        new HouseSource({
            log: { debug: () => {}, info: () => {}, warn: t => log.push(t) },
            projects: () => Promise.resolve(Object.keys(files).map(project => ({ instance: 'home3d.0', project }))),
            read: (_instance, project) => Promise.resolve(files[project]),
            watch: w => (watched = w),
            save: data => (saved = JSON.parse(JSON.stringify(data))),
            changed: () => changes++,
            moved: receiver => moved.push(receiver),
            follow: plan => followed.push(plan),
        });

    beforeEach(() => {
        files = { default: JSON.stringify(testPlan()), other: 'broken' };
        saved = undefined;
        log = [];
        changes = 0;
        moved = [];
        followed = [];
        watched = undefined;
    });

    it('nothing chosen: no plan, nothing stored', async () => {
        const h = create();
        await h.load(parseHouseData(undefined));
        expect(h.house).to.equal(undefined);
        expect(saved).to.equal(undefined);
        expect(watched).to.equal(undefined);
    });

    it('choose, fix, restart; the plan is only used after it was fixed', async () => {
        const h = create();
        await h.load({ version: 1 });
        expect(((await h.command('houseChoices', {})) as any).choices).to.deep.equal([
            { ...source, name: 'Testwohnung: Erdgeschoss', floors: [{ id: 'eg', name: 'Erdgeschoss' }] },
        ]);
        const answer: any = await h.command('houseSelect', source);
        expect(answer.house.rooms).to.have.length(5);
        expect(h.house).to.equal(undefined);
        await h.command('housePlace', { x: 1, y: 2, turns: 0 });
        expect(roomAt(h.house!, [2, 3])?.name).to.equal('Flur');
        expect(watched).to.deep.equal(source);
        const again = create();
        await again.load(parseHouseData(saved));
        expect(again.house).to.deep.equal(h.house);
        await again.command('houseRemove', {});
        expect(again.house).to.equal(undefined);
        expect(saved).to.deep.equal({ version: 1 });
    });

    it('a room added on the left and below moves nothing else', async () => {
        for (const turns of [0, 1, 2, 3]) {
            const first = testPlan();
            first.plans.main.building.floors[0].elevation = 2.8;
            files.default = JSON.stringify(first);
            const h = create();
            await h.load({ version: 1 });
            await h.command('houseSelect', source);
            expect(h.toHome3d([0, 0])).to.equal(undefined);
            await h.command('housePlace', { x: 1, y: 2, turns });
            const before = h.house!.rooms[0].points;
            const plan = JSON.parse(files.default);
            plan.plans.main.building.floors[0].rooms.push({
                id: 'b',
                name: 'Balkon',
                points: [
                    [-1.5, 8],
                    [1, 8],
                    [1, 10.25],
                    [-1.5, 10.25],
                ],
            });
            files.default = JSON.stringify(plan);
            await h.refresh();
            h.house!.rooms[0].points.forEach((p, i) => {
                expect(p[0]).to.be.closeTo(before[i][0], 0.002);
                expect(p[1]).to.be.closeTo(before[i][1], 0.002);
            });
            expect(h.toHome3d(h.house!.rooms[0].points[0], 1.2)).to.deep.equal({
                x: 1,
                y: 4,
                z: 1,
                reference: 'home3d.0/default/main',
            });
            // stored as well
            const again = create();
            await again.load(parseHouseData(saved));
            expect(again.house).to.deep.equal(h.house);
            expect(again.toHome3d([3, 3])).to.deep.equal(h.toHome3d([3, 3]));
        }
    });

    it('a plan stored without its origin stays where it is and gets the origin', async () => {
        const h = create();
        await h.load({ version: 1 });
        await h.command('houseSelect', source);
        await h.command('housePlace', { x: 1, y: 2, turns: 1 });
        const old = JSON.parse(JSON.stringify(saved));
        delete old.house.corner;
        const again = create();
        await again.load(parseHouseData(old));
        expect(again.house).to.deep.equal(h.house);
        expect(again.toHome3d([3, 3])).to.deep.equal(h.toHome3d([3, 3]));
    });

    it('a corrected wall: what hangs at it follows, nothing follows a new room or a new place of the plan', async () => {
        const h = create();
        await h.load({ version: 1 });
        await h.command('houseSelect', source);
        await h.command('housePlace', { x: 0, y: 0, turns: 0 });
        // wall between living room and kitchen at x = 6 here
        const wall = h.house!.rooms[0].points.map(p => p[0]).reduce((a, b) => Math.max(a, b));
        const plan = JSON.parse(files.default);
        const [living, kitchen] = plan.plans.main.building.floors[0].rooms;
        living.points[1][0] = 7.4;
        living.points[2][0] = 7.4;
        kitchen.points[0][0] = 7.4;
        kitchen.points[3][0] = 7.4;
        // other ids do not matter
        living.id = 'new-living';
        files.default = JSON.stringify(plan);
        await h.refresh();
        expect(followed).to.have.length(1);
        const atWall = followed[0].follow([wall, 6], 'eg').point;
        expect(atWall[0]).to.be.closeTo(wall + 0.4, 0.01);
        expect(atWall[1]).to.be.closeTo(6, 0.01);
        const opposite = followed[0].follow([0.02, 6], 'eg').point;
        expect(opposite[0]).to.be.closeTo(0.02, 0.01);
        // a room added: nothing moves
        plan.plans.main.building.floors[0].rooms.push({
            id: 'b',
            name: 'Balkon',
            points: [
                [-1.5, 8],
                [1, 8],
                [1, 10.25],
                [-1.5, 10.25],
            ],
        });
        files.default = JSON.stringify(plan);
        await h.refresh();
        expect(followed).to.have.length(1);
        // placed elsewhere by the user: the plan is aligned, nothing follows
        await h.command('housePlace', { x: 3, y: 1, turns: 1 });
        expect(followed).to.have.length(1);
    });

    it('floors: receivers keep theirs, home3d gets the right height', async () => {
        files.default = JSON.stringify(testPlan2());
        const og = { ...source, floor: 'og' };
        const h = create();
        await h.load({ version: 1 });
        await h.command('houseSelect', og);
        await h.command('housePlace', { x: 0, y: 0, turns: 0 });
        expect(h.floorOf('flur')).to.equal('og');
        expect(((await h.command('houseReceiver', { receiver: 'flur', floor: 'keller' })) as any).error).to.equal(
            'learnError_invalid',
        );
        await h.command('houseReceiver', { receiver: 'flur', floor: 'eg' });
        await h.command('houseReceiver', { receiver: 'flur', floor: 'eg' });
        expect(moved).to.deep.equal(['flur']);
        await h.command('houseOptions', { walls: true });
        // the same plan again
        await h.command('houseSelect', source);
        await h.command('housePlace', { x: 0, y: 0, turns: 0 });
        const again = create();
        await again.load(parseHouseData(saved));
        expect(again.floorOf('flur')).to.equal('eg');
        expect(again.floorOf('bad')).to.equal('og');
        expect(again.toHome3d([2, 8], 1.1, 'eg')).to.include({ x: 1, y: 1.1, z: 1 });
        expect(again.toHome3d([2, 8], 1.1, 'og')).to.include({ x: 1, y: 3.9, z: 1 });
        expect([-1, 0, 1.1, 2.79, 3.9].map(y => again.floorAt(y))).to.deep.equal(['eg', 'eg', 'eg', 'og', 'og']);
        again.renameReceiver('flur', 'diele');
        expect(again.floorOf('diele')).to.equal('eg');
        // the floor no longer exists
        const plan = testPlan2();
        plan.plans.main.building.floors.pop();
        files.default = JSON.stringify(plan);
        await again.refresh();
        expect(again.floorOf('diele')).to.equal('og');
    });

    it('a plan stored by a version that only knew one floor goes on working without home3d', async () => {
        const h = create();
        await h.load({ version: 1 });
        await h.command('houseSelect', source);
        await h.command('housePlace', { x: 1, y: 2, turns: 0 });
        const old = JSON.parse(JSON.stringify(saved));
        delete old.house.floors;
        delete old.house.base;
        for (const list of ['rooms', 'walls', 'openings', 'obstacles']) {
            old.house[list].forEach((o: any) => delete o.floor);
        }
        files = {};
        const again = create();
        await again.load(parseHouseData(old));
        expect(roomAt(again.house!, [2, 3])?.name).to.equal('Flur');
        expect(again.floorOf('flur')).to.equal(undefined);
        expect(again.toHome3d([1, 10], 1)).to.deep.equal({ x: 1, y: 1, z: 1, reference: 'home3d.0/default/main' });
    });

    it('follows changes; an unusable or missing file keeps the last plan and warns once', async () => {
        const h = create();
        await h.load({ version: 1 });
        await h.command('houseSelect', source);
        await h.command('housePlace', { x: 0, y: 0, turns: 0 });
        log = [];
        files.default = '{"version":3}';
        await h.refresh();
        await h.refresh();
        expect(h.house?.rooms).to.have.length(5);
        expect(log).to.have.length(1);
        expect(((await h.command('houseGet', {})) as any).problem).to.equal('unreadable');
        delete files.default;
        await h.refresh();
        expect(h.house?.rooms).to.have.length(5);
        const plan = testPlan();
        plan.plans.main.building.floors[0].rooms[3].name = 'Dusche';
        files.default = JSON.stringify(plan);
        const before = changes;
        await h.refresh();
        await h.refresh();
        expect(h.house?.rooms[3].name).to.equal('Dusche');
        expect(changes - before).to.equal(1);
        expect(((await h.command('houseGet', {})) as any).problem).to.equal(undefined);
    });
});

describe('house-plan: furniture', () => {
    const plan = testPlan();
    const { furniture } = plan.plans.main.building.floors[0];
    const bed = { id: 'bed', type: 'bed', name: 'Bett', x: 2, z: 2, rotation: 0, w: 2, d: 2.2, h: 0.84 };
    furniture.push(
        bed,
        { ...bed, id: 'night', type: 'nightstand', w: 0.61, d: 0.4, h: 0.5 },
        { ...bed, id: 'stairs', type: 'stairwell' },
        { ...bed, id: 'small', w: 0.3, d: 0.3 },
        ...['led_strip', 'wall_panel', 'lamp_floor', 'ac_unit', 'rug'].map(type => ({ ...bed, id: type, type })),
        // cannot be read: left out, the plan stays usable
        { ...bed, id: 'broken', x: 'left' },
    );
    const house = readHouse(plan, 'main', 'eg');

    it('low furniture is drawn, but no obstacle', () => {
        expect(house.furniture?.map(f => f.id)).to.deep.equal(['f1', 'f2', 'bed', 'night', 'stairs']);
        expect(house.obstacles.map(f => f.id)).to.deep.equal(['f1']);
        expect(house.furniture?.find(f => f.id === 'bed')).to.include({ name: 'Bett', height: 0.84, floor: 'eg' });
    });

    it('furniture is placed and turned with the plan and belongs to its floor', () => {
        const placed = placeHouse(house, { x: 2, y: -3, turns: 1 });
        const bedIn = (h: typeof house): number[] => {
            const { points } = h.furniture!.find(f => f.id === 'bed')!;
            return [0, 1].map(k => Math.max(...points.map(p => p[k])) - Math.min(...points.map(p => p[k])));
        };
        expect(bedIn(house)[0]).to.be.closeTo(2, 0.01);
        expect(bedIn(placed)[0]).to.be.closeTo(2.2, 0.01);
        const two = readHouse(testPlan2(), 'main', 'eg');
        expect(floorView(two, 'og').furniture?.every(f => f.floor === 'og')).to.equal(true);
        expect(floorView(two, 'og').furniture).to.not.have.length(0);
    });

    it('a stored plan without furniture stays usable', () => {
        const old = JSON.parse(JSON.stringify(house)) as typeof house;
        delete old.furniture;
        const data = parseHouseData({
            version: 1,
            source: { instance: 'home3d.0', project: 'default', plan: 'main', floor: 'eg' },
            house: old,
        });
        expect(data.house?.rooms).to.have.length(house.rooms.length);
        expect(placeHouse(data.house!, { x: 0, y: 0, turns: 0 })).to.not.have.property('furniture');
    });
});
