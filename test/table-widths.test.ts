import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findEdge, getColumnWidths, isWidth, resizeWidth } from '../src/table-widths.ts';

describe('getColumnWidths', () => {
    it('has none without any', () => {
        assert.deepEqual(getColumnWidths([[undefined, undefined], [undefined, undefined]]), [undefined, undefined]);
        assert.deepEqual(getColumnWidths([]), []);
    });

    it('takes the first width going down each column', () => {
        assert.deepEqual(getColumnWidths([[undefined, 50], [80, 60], [90, 70]]), [80, 50]);
    });

    it('takes short rows', () => {
        assert.deepEqual(getColumnWidths([[80], [80, 60]]), [80, 60]);
    });
});

describe('isWidth', () => {
    it('is an integer from the minimum on', () => {
        assert.deepEqual([32, 5000, 31, 0, -40, 40.5, '40', null, undefined, NaN].map(isWidth),
            [true, true, false, false, false, false, false, false, false, false]);
    });
});

describe('findEdge', () => {
    it('finds the edge on either side', () => {
        assert.deepEqual([96, 100, 104].map((x) => findEdge([100, 200], x, 4)), [0, 0, 0]);
        assert.equal(findEdge([100, 200], 203, 4), 1);
    });

    it('is -1 out of reach', () => {
        assert.deepEqual([0, 95, 105].map((x) => findEdge([100, 200], x, 4)), [-1, -1, -1]);
        assert.equal(findEdge([], 100, 4), -1);
    });

    it('takes the nearest one', () => {
        assert.equal(findEdge([100, 106], 104, 4), 1);
    });
});

describe('resizeWidth', () => {
    it('has a minimum, no maximum, and no fraction', () => {
        assert.deepEqual([resizeWidth(100, -90), resizeWidth(100, 4000), resizeWidth(100.4, 10)], [32, 4100, 110]);
    });
});
