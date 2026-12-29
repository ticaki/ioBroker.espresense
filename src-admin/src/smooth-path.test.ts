import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { smoothPath } from './smooth-path.ts';

void describe('curve through the outline of an area', () => {
    void it('passes every corner and is closed', () => {
        const path = smoothPath([
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
        ]);
        assert.match(path, /^M 0\.0 0\.0 C .* 10\.0 0\.0 C .* 10\.0 10\.0 C .* 0\.0 10\.0 C .* 0\.0 0\.0 Z$/);
        assert.equal(smoothPath([[0, 0]]), '');
    });
});
