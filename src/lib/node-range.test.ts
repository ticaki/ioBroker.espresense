import { expect } from 'chai';
import { nodeRangeAction } from './node-range';

describe('node-range', () => {
    it('switches off max_distance while learned rooms are used', () => {
        expect(nodeRangeAction('flur', 16, true, false, false)).to.equal('set');
        expect(nodeRangeAction('bad', 0, true, false, false)).to.equal('remember');
    });

    it('only once per node: a later limit of the user stays', () => {
        expect(nodeRangeAction('flur', 8, true, false, true)).to.equal('none');
    });

    it('does nothing while learned rooms are off', () => {
        expect(nodeRangeAction('flur', 16, false, false, false)).to.equal('none');
        expect(nodeRangeAction('flur', 0, false, false, false)).to.equal('none');
    });

    it('only real nodes', () => {
        expect(nodeRangeAction('*', 16, true, false, false)).to.equal('none');
        expect(nodeRangeAction('panel', 16, true, true, false)).to.equal('none');
        expect(nodeRangeAction('flur', NaN, true, false, false)).to.equal('none');
    });
});
