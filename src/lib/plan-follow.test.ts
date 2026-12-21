import { expect } from 'chai';
import type { House, HouseRoom, Point } from './house-plan';
import { planFollow } from './plan-follow';

const room = (id: string, points: Point[], floor?: string): HouseRoom => ({ id, name: id, points, area: 0, floor });
const rect = (id: string, x0: number, y0: number, x1: number, y1: number, floor?: string): HouseRoom =>
    room(
        id,
        [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
        ],
        floor,
    );
const house = (rooms: HouseRoom[], floors?: House['floors']): House => ({
    rooms,
    walls: [],
    openings: [],
    obstacles: [],
    floors,
    base: floors?.[0].id,
});

const close = (p: Point, q: Point): void => {
    expect(p[0]).to.be.closeTo(q[0], 0.01);
    expect(p[1]).to.be.closeTo(q[1], 0.01);
};

/** living room 0..5 x 0..4, kitchen beside it behind a wall of 0.12 m */
const before = house([rect('living', 0, 0, 5, 4), rect('kitchen', 5.12, 0, 9, 4)]);

describe('plan-follow', () => {
    it('nothing changed: nothing moves', () => {
        const plan = planFollow(before, house([rect('living', 0, 0, 5, 4), rect('kitchen', 5.12, 0, 9, 4)]));
        expect(plan.moved).to.equal(false);
        close(plan.follow([5.06, 2], undefined).point, [5.06, 2]);
    });

    it('a moved wall takes along what hangs at it, the opposite wall keeps its own', () => {
        const plan = planFollow(before, house([rect('living', 0, 0, 5.5, 4), rect('kitchen', 5.62, 0, 9, 4)]));
        expect(plan.moved).to.equal(true);
        // in the wall, on the side of the living room and on the side of the kitchen
        close(plan.follow([5.06, 2], undefined).point, [5.56, 2]);
        close(plan.follow([4.98, 2], undefined).point, [5.48, 2]);
        close(plan.follow([5.15, 1], undefined).point, [5.65, 1]);
        // at the opposite walls
        close(plan.follow([0.02, 2], undefined).point, [0.02, 2]);
        close(plan.follow([8.98, 2], undefined).point, [8.98, 2]);
        // in the corner of the moved wall and an unchanged one: along the moved one only
        close(plan.follow([4.95, 3.95], undefined).point, [5.45, 3.95]);
    });

    it('other ids, more corners, a split wall and a new wall do not matter', () => {
        const after = house([
            // living room with a niche: more corners, other id
            room('wz', [
                [0, 0],
                [5.5, 0],
                [5.5, 4],
                [2, 4],
                [2, 4.5],
                [0, 4.5],
            ]),
            // kitchen split into two rooms by a new wall at y = 2
            rect('k1', 5.62, 0, 9, 1.94),
            rect('k2', 5.62, 2.06, 9, 4),
        ]);
        const plan = planFollow(before, after);
        close(plan.follow([5.06, 1], undefined).point, [5.56, 1]);
        close(plan.follow([5.06, 3], undefined).point, [5.56, 3]);
        close(plan.follow([8.98, 3], undefined).point, [8.98, 3]);
        // the wall at the top of the living room moved in part only, at x = 1 it moved by 0.5 m; along it a little
        // because the room got longer
        const top = plan.follow([1, 3.98], undefined).point;
        expect(top[0]).to.be.closeTo(1, 0.06);
        expect(top[1]).to.be.closeTo(4.48, 0.01);
    });

    it('a removed wall leaves alone what hung at it; the whole plan moved takes everything along', () => {
        const without = planFollow(before, house([rect('living', 0, 0, 9, 4)]));
        close(without.follow([5.06, 2], undefined).point, [5.06, 2]);
        const shifted = planFollow(
            before,
            house([rect('living', 0.3, -0.2, 5.3, 3.8), rect('kitchen', 5.42, -0.2, 9.3, 3.8)]),
        );
        close(shifted.follow([5.06, 2], undefined).point, [5.36, 1.8]);
        close(shifted.follow([2.5, 2], undefined).point, [2.8, 1.8]);
    });

    it('floors: only the walls of its floor count, a renamed floor is found again', () => {
        const floors = [
            { id: 'eg', name: 'Erdgeschoss', elevation: 0, height: 2.4 },
            { id: 'og', name: 'Obergeschoss', elevation: 2.8, height: 2.4 },
        ];
        const two = house([rect('a', 0, 0, 5, 4, 'eg'), rect('b', 0, 0, 5, 4, 'og')], floors);
        const renamed = [floors[0], { ...floors[1], id: 'level-1' }];
        const after = house([rect('a', 0, 0, 5, 4, 'eg'), rect('b', 0, 0, 5.5, 4, 'level-1')], renamed);
        const plan = planFollow(two, after);
        expect(plan.moved).to.equal(true);
        close(plan.follow([4.98, 2], 'eg').point, [4.98, 2]);
        expect(plan.follow([4.98, 2], 'og')).to.deep.include({ floor: 'level-1' });
        close(plan.follow([4.98, 2], 'og').point, [5.48, 2]);
    });
});
