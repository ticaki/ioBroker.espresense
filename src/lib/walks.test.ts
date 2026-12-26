import { expect } from 'chai';
import { walkHead } from './walk-places';
import {
    parseWalk,
    renameWalkReceiver,
    walkInfo,
    WALK_MAX_DECISIONS,
    WALK_MAX_MARKS,
    WALK_MAX_MS,
    WALK_MAX_SAMPLES,
    WALK_MAX_STEPS,
    type Walk,
} from './walks';

const walk = (): Walk => ({
    version: 1,
    id: 'wabc',
    room: 'kueche',
    device: 'phone',
    start: 1000,
    end: 61_000,
    note: 'on the table',
    working: ['kueche', 'flur'],
    smoothed: ['flur'],
    samples: {
        kueche: [
            [100, -55.5, 1],
            [900, -57, 3],
        ],
        flur: [[500, -70, 1]],
    },
    decisions: [
        [0, 'flur', 0],
        [700, 'kueche', 1],
    ],
    marks: [[800, 1.5, -2]],
    anchor: {
        point: 'p1',
        x: 1,
        y: 2,
        floor: 'og',
        route: [
            [1, 3],
            [2, 3],
        ],
        height: 1.1,
    },
    steps: [
        [500, 'round'],
        [600, 'lying'],
    ],
});

describe('walks', () => {
    it('a stored walk is read as it is, the summary has no raw values', () => {
        expect(parseWalk(JSON.parse(JSON.stringify(walk())))).to.deep.equal(walk());
        expect(walkInfo(walkHead(walk()))).to.deep.equal({
            id: 'wabc',
            room: 'kueche',
            device: 'phone',
            start: 1000,
            seconds: 60,
            note: 'on the table',
            reports: { kueche: 2, flur: 1 },
            marks: 1,
            anchored: true,
            height: 1.1,
            rounds: 0,
        });
        expect(walkInfo({ ...walkHead(walk()), places: { rounds: [1, 2] } }).rounds).to.equal(2);
        const without = walk();
        delete without.decisions;
        delete without.marks;
        delete without.anchor;
        delete without.steps;
        expect(parseWalk(without)).to.deep.equal(without);
    });

    it('broken files are refused', () => {
        const broken: unknown[] = [
            undefined,
            [],
            'walk',
            { ...walk(), version: 2 },
            { ...walk(), id: '../points' },
            { ...walk(), id: undefined },
            { ...walk(), room: '' },
            { ...walk(), device: 5 },
            { ...walk(), start: '1000' },
            { ...walk(), end: 0 },
            { ...walk(), end: 1001 + WALK_MAX_MS },
            { ...walk(), samples: [] },
        ];
        for (const raw of broken) {
            expect(parseWalk(raw), JSON.stringify(raw)).to.equal(undefined);
        }
    });

    it('unusable reports and decisions are dropped, the reports are put in order', () => {
        const parsed = parseWalk({
            ...walk(),
            note: 'x'.repeat(200),
            working: ['kueche', 5, 'kueche'],
            smoothed: 'flur',
            samples: {
                kueche: [
                    [900, -57, 3],
                    [1, -50],
                    [2, null, 1],
                    [-1, -50, 1],
                    [WALK_MAX_MS + 1, -50, 1],
                    [100, -55, 1],
                ],
                flur: 'nothing',
                bad: [[1, -50, 0]],
            },
            decisions: [[1, 'flur', 2], [2, '', 0], [-1, 'flur', 0], 'x', [3, 'flur', 1]],
        });
        expect(parsed?.note).to.have.length(100);
        expect(parsed?.working).to.deep.equal(['kueche']);
        expect(parsed?.smoothed).to.deep.equal([]);
        expect(parsed?.samples).to.deep.equal({
            kueche: [
                [100, -55, 1],
                [900, -57, 3],
            ],
        });
        expect(parsed?.decisions).to.deep.equal([[3, 'flur', 1]]);
    });

    it('limits: number of reports and decisions', () => {
        const list = Array.from({ length: WALK_MAX_SAMPLES - 1 }, () => [1, -60, 1]);
        const parsed = parseWalk({
            ...walk(),
            samples: { a: list, b: list, c: list },
            decisions: Array.from({ length: WALK_MAX_DECISIONS + 5 }, () => [1, 'flur', 0]),
        });
        expect(walkInfo(walkHead(parsed!)).reports).to.deep.equal({ a: WALK_MAX_SAMPLES - 1, b: 1 });
        expect(parsed?.decisions).to.have.length(WALK_MAX_DECISIONS);
    });

    it('marks: within the walk, on the plan, in order, at most 500', () => {
        const parsed = parseWalk({
            ...walk(),
            marks: [
                [900, 1.005, 2],
                [5, 1001, 0],
                [6, 'a', 0],
                [70_000, 1, 1],
                [-1, 1, 1],
                [7, 1],
                [100, 3, 4],
            ],
        });
        expect(parsed?.marks).to.deep.equal([
            [100, 3, 4],
            [900, 1, 2],
        ]);
        const many = parseWalk({ ...walk(), marks: Array.from({ length: WALK_MAX_MARKS + 5 }, () => [1, 1, 1]) });
        expect(many?.marks).to.have.length(WALK_MAX_MARKS);
    });

    it('anchor and steps: unusable ones are dropped, at most 50 steps', () => {
        for (const anchor of ['p1', { point: '', x: 1, y: 2 }, { point: 'p1', x: 1001, y: 2 }, { point: 'p1' }]) {
            expect(parseWalk({ ...walk(), anchor })).to.not.have.property('anchor');
        }
        const base = { point: 'p1', x: 1, y: 2 };
        for (const route of [
            [[1, 1]],
            [[1, 1], [2]],
            [
                [1, 1],
                [1001, 0],
            ],
            Array(61).fill([1, 1]),
        ]) {
            expect(parseWalk({ ...walk(), anchor: { ...base, route, height: 3 } })?.anchor).to.deep.equal(base);
        }
        const steps = [[900, 'free'], [1, 'dance'], [70_000, 'round'], [1], [100, 'round']];
        expect(parseWalk({ ...walk(), steps })?.steps).to.deep.equal([
            [100, 'round'],
            [900, 'free'],
        ]);
        const many = parseWalk({ ...walk(), steps: Array.from({ length: WALK_MAX_STEPS + 5 }, () => [1, 'free']) });
        expect(many?.steps).to.have.length(WALK_MAX_STEPS);
    });

    it('a renamed receiver, also into one that is known already', () => {
        const renamed = walk();
        expect(renameWalkReceiver(renamed, 'bad', 'wc')).to.equal(false);
        expect(renameWalkReceiver(renamed, 'flur', 'kueche')).to.equal(true);
        expect(renamed.working).to.deep.equal(['kueche']);
        expect(renamed.smoothed).to.deep.equal(['kueche']);
        expect(renamed.samples).to.deep.equal({
            kueche: [
                [100, -55.5, 1],
                [500, -70, 1],
                [900, -57, 3],
            ],
        });
        expect(renamed.decisions?.map(d => d[1])).to.deep.equal(['kueche', 'kueche']);
    });
});
