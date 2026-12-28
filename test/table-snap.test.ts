// Run: node --test
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { snapToTables, type ShiftedAnchor, type TableSpan } from '../src/table-snap.ts';

// A document of 60 indexes: a paragraph [0, 10), a table [10, 30),
// a paragraph [30, 40), a table [40, 55), and the last paragraph [55, 60).
const TABLES: TableSpan[] = [{ start: 10, end: 30 }, { start: 40, end: 55 }];
const MAX_INDEX = 59;

const tableAt = (index: number) =>
    TABLES.find(({ start, end }) => index >= start && index < end) ?? null;

function snap(anchor: number, focus: number, lastFocus: number | null,
        shifted: ShiftedAnchor | null = null) {
    const result = snapToTables({ anchor, focus, tableAt, lastFocus, maxIndex: MAX_INDEX, shifted });
    return [result.anchor, result.focus, result.shifted];
}

describe('focus entering a table', () => {
    test('from above selects it whole, to the next line', () =>
        assert.deepEqual(snap(3, 15, 5), [3, 30, null]));

    test('from below selects it whole, from its first cell', () =>
        assert.deepEqual(snap(35, 25, 33), [35, 10, null]));

    test('after the mouse was pressed counts as entering', () => {
        assert.deepEqual(snap(3, 15, null), [3, 30, null]);
        assert.deepEqual(snap(35, 25, null), [35, 10, null]);
    });

    test('at the end of the document stops at the last index', () => {
        const table = { start: 10, end: 60 };
        const result = snapToTables({ anchor: 3, focus: 20, lastFocus: 5, maxIndex: MAX_INDEX,
            tableAt: (i) => i >= 10 && i < 60 ? table : null });
        assert.equal(result.focus, MAX_INDEX);
    });
});

describe('focus leaving a table it had selected', () => {
    test('upward deselects it', () =>
        assert.deepEqual(snap(3, 28, 30), [3, 9, null]));

    test('downward deselects it', () =>
        assert.deepEqual(snap(35, 12, 10), [35, 30, null]));

    test('back to the anchor collapses', () =>
        assert.deepEqual(snap(9, 28, 30), [9, 9, null]));
});

describe('anchor in a table', () => {
    test('moves to its start when the focus leaves downward', () =>
        assert.deepEqual(snap(15, 35, 34), [10, 35, null]));

    test('moves to its end when the focus leaves upward', () =>
        assert.deepEqual(snap(15, 5, 6), [30, 5, null]));

    test('stays when the focus is in the same table', () =>
        assert.deepEqual(snap(15, 25, 20), [15, 25, null]));

    test('and focus in another table: both whole', () =>
        assert.deepEqual(snap(15, 45, 35), [10, 55, null]));
});

describe('the last cell with its line break', () => {
    test('crosses the end of the table', () =>
        assert.deepEqual(snap(25, 30, 29), [10, 30, null]));

    test('so does it backward, from below', () =>
        assert.deepEqual(snap(30, 25, 30), [30, 10, null]));
});

describe('selection not crossing a table', () => {
    test('is unchanged', () =>
        assert.deepEqual(snap(2, 8, 7), [2, 8, null]));

    test('spanning a table whole is unchanged', () =>
        assert.deepEqual(snap(5, 35, 34), [5, 35, null]));
});

describe('table selected from right before it', () => {
    const shifted = { shown: 10, real: 9 };

    test('leaves out the line break before the table', () =>
        assert.deepEqual(snap(9, 15, 9), [10, 30, shifted]));

    test('keeps it left out while extending further', () =>
        assert.deepEqual(snap(10, 35, 30, shifted), [10, 35, shifted]));

    test('shrinking back over the table returns to the real anchor', () =>
        assert.deepEqual(snap(10, 28, 30, shifted), [9, 9, null]));

    test('a stale shift is ignored', () =>
        assert.deepEqual(snap(3, 8, 7, shifted), [3, 8, null]));

    test('from below, the selection is the table alone', () =>
        assert.deepEqual(snap(30, 25, 30), [30, 10, null]));
});
