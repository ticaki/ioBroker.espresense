import { expect } from 'chai';
import { placeHouse, readHouse } from './house-plan';
import { testPlan, testPlan2 } from './house-plan.test';
import { parseSketch, WidgetMap, widgetPlan } from './widget-map';

const sketch = { file: 'floorplan/sketch-1.png', x: 1, y: 2, width: 10, rotation: 0, opacity: 0.5, aspect: 0.7 };

describe('widget-map', () => {
    it('shows a plan with one floor as a whole, without floors to choose', () => {
        const house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        const plan = widgetPlan(house);
        expect(plan.floors).to.deep.equal([]);
        expect(plan.rooms.map(r => r.name)).to.include('Wohnzimmer');
        expect(plan.rooms.every(r => r.floor === undefined)).to.equal(true);
        expect(plan.walls.length).to.equal(house.walls.length);
        expect(plan.openings.length).to.equal(house.openings.length);
    });

    it('tells the floor of everything in a plan with several floors', () => {
        const house = placeHouse(readHouse(testPlan2(), 'main', 'og'), { x: 2, y: 3, turns: 1 });
        const plan = widgetPlan(house);
        expect(plan.floors.map(f => f.id)).to.deep.equal(house.floors!.map(f => f.id));
        expect(plan.base).to.equal(house.base);
        const ids = new Set(plan.floors.map(f => f.id));
        for (const part of [...plan.rooms, ...plan.walls, ...plan.openings]) {
            expect(ids.has(part.floor!)).to.equal(true);
        }
        // the name of a room lies in it
        for (const [i, room] of plan.rooms.entries()) {
            const xs = house.rooms[i].points.map(p => p[0]);
            expect(room.label[0]).to.be.within(Math.min(...xs), Math.max(...xs));
        }
    });

    it('without a plan only the picture is left', () => {
        expect(widgetPlan(undefined, sketch)).to.deep.equal({
            floors: [],
            rooms: [],
            walls: [],
            openings: [],
            furniture: [],
            sketch,
        });
    });

    it('takes only a usable picture, and only a file of the floor plan', () => {
        expect(parseSketch(sketch)).to.deep.equal(sketch);
        expect(parseSketch({ ...sketch, extra: 1 })).to.deep.equal(sketch);
        expect(parseSketch({ ...sketch, file: '../admin/x.png' })).to.equal(undefined);
        expect(parseSketch({ ...sketch, width: 0 })).to.equal(undefined);
        expect(parseSketch({ ...sketch, aspect: 'a' })).to.equal(undefined);
        expect(parseSketch(null)).to.equal(undefined);
    });

    it('sends plan and looks only if the widget does not have them', () => {
        const map = new WidgetMap('run');
        const house = placeHouse(readHouse(testPlan(), 'main', 'eg'), { x: 0, y: 0, turns: 0 });
        const looks = [{ device: 'phone_tim', icon: 'phone' as const, color: '#1e88e5' }];
        const names = (id: string): string => (id === 'phone_tim' ? 'Tim' : id);
        const devices = [{ id: 'phone_tim', x: 1, y: 2 }];
        const first = map.answer(undefined, house, undefined, looks, names, devices);
        expect(first.plan?.rooms.length).to.equal(house.rooms.length);
        expect(first.looks).to.have.length(1);
        expect(first.looks![0]).to.include({ id: 'phone_tim', name: 'Tim', color: '#1e88e5' });
        expect(first.looks![0].icon).to.match(/^<svg /);
        expect(first.devices).to.deep.equal(devices);

        const again = map.answer(first.rev, house, undefined, looks, names, devices);
        expect(again.rev).to.equal(first.rev);
        expect(again.plan).to.equal(undefined);
        expect(again.looks).to.equal(undefined);
        expect(again.devices).to.deep.equal(devices);

        // another colour, another name, another plan, another picture: each one is a new revision
        const colour = map.answer(first.rev, house, undefined, [{ ...looks[0], color: '#43a047' }], names, devices);
        expect(colour.rev).to.not.equal(first.rev);
        expect(colour.looks![0].color).to.equal('#43a047');
        const named = map.answer(colour.rev, house, undefined, [{ ...looks[0], color: '#43a047' }], id => id, devices);
        expect(named.looks![0].name).to.equal('phone_tim');
        const moved = map.answer(named.rev, placeHouse(house, { x: 1, y: 0, turns: 0 }), undefined, [], names, []);
        expect(moved.plan).to.not.equal(undefined);
        const picture = map.answer(moved.rev, undefined, sketch, [], names, []);
        expect(picture.plan?.sketch).to.deep.equal(sketch);
        expect(new Set([first.rev, colour.rev, named.rev, moved.rev, picture.rev]).size).to.equal(5);
    });

    it('a widget never keeps the plan of the last run of the adapter', () => {
        const before = new WidgetMap('a').answer(undefined, undefined, undefined, [], id => id, []);
        const after = new WidgetMap('b').answer(before.rev, undefined, undefined, [], id => id, []);
        expect(after.plan).to.not.equal(undefined);
    });
});
