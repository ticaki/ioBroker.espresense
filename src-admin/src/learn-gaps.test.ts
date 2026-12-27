import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learnGaps } from './learn-gaps.ts';

const rooms = ['living', 'kitchen', 'bath', 'storage'].map(id => ({ id }));
const points = ['living', 'kitchen', 'kitchen', 'bath'].map(room => ({ room }));

void describe('rooms where recordings are missing', () => {
    void it('a few points without a walk are not the same as a learned room', () => {
        const few = { kitchen: { few: true }, bath: { few: true }, living: {} } as Record<string, { few?: boolean }>;
        assert.deepEqual(
            learnGaps({ rooms, points, walks: [{ room: 'bath' }] }, id => few[id]),
            { none: ['storage'], thin: ['kitchen'] },
        );
    });

    void it('many points are enough also without a walk, points that were not checked yet are not', () => {
        assert.deepEqual(
            learnGaps({ rooms, points, walks: [] }, id => (id === 'kitchen' || id === 'living' ? {} : undefined)),
            { none: ['storage'], thin: ['bath'] },
        );
    });

    void it('just after the start, before anything was checked', () => {
        const many = Array.from({ length: 10 }, () => ({ room: 'living' }));
        assert.deepEqual(
            learnGaps({ rooms, points: [...many, { room: 'kitchen' }], walks: [] }, () => undefined),
            { none: ['bath', 'storage'], thin: ['kitchen'] },
        );
    });

    void it('without any point nothing is said', () => {
        assert.deepEqual(
            learnGaps({ rooms, points: [], walks: [{ room: 'bath' }] }, () => undefined),
            { none: [], thin: [] },
        );
    });
});
