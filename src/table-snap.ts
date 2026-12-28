/** The range of a table or a cell in the document: from start to end, exclusive. */
export interface TableSpan {
    start: number;
    end: number;
}

/**
 * The anchor moved to the start of a table selected from right before it,
 * so the line break before the table isn't selected.
 */
export interface ShiftedAnchor {
    shown: number;
    real: number;
}

export interface SnapOptions {
    anchor: number;
    focus: number;
    /** Returns the table containing the given index, if any. */
    tableAt: (index: number) => TableSpan | null;
    /**
     * The focus seen last, to tell entering a table from leaving it;
     * null if unknown (e.g., after the mouse was pressed).
     */
    lastFocus: number | null;
    /** The last index a selection can end at. */
    maxIndex: number;
    /** The anchor moved the last time, if any. */
    shifted?: ShiftedAnchor | null;
}

/**
 * Returns where a selection from anchor to focus snaps to,
 * so a selection crossing a table boundary covers the whole table:
 * the focus skips the table in one step, the anchor moves to its far edge.
 */
export function snapToTables({ anchor, focus, tableAt, lastFocus, maxIndex, shifted }: SnapOptions): {
    anchor: number, focus: number, shifted: ShiftedAnchor | null } {
    if (shifted != null && anchor === shifted.shown)
        anchor = shifted.real;

    const anchorTable = tableAt(anchor);
    const focusTable = tableAt(focus);
    if (focusTable != null && !isSame(focusTable, anchorTable)) {
        if (anchor < focusTable.start) {
            focus = lastFocus == null || lastFocus < focusTable.start
                ? Math.min(focusTable.end, maxIndex) : Math.max(anchor, focusTable.start - 1);
        } else {
            focus = lastFocus == null || lastFocus >= focusTable.end
                ? focusTable.start : focusTable.end;
        }
    }

    if (anchorTable != null && !isSame(anchorTable, tableAt(focus))) {
        anchor = focus < anchorTable.start
            ? Math.min(anchorTable.end, maxIndex) : anchorTable.start;
    }

    const next = tableAt(anchor + 1);
    if (next != null && anchor === next.start - 1 && focus >= Math.min(next.end, maxIndex))
        return { anchor: next.start, focus, shifted: { shown: next.start, real: anchor } };
    return { anchor, focus, shifted: null };
}

function isSame(a: TableSpan | null, b: TableSpan | null): boolean {
    return a?.start === b?.start && a?.end === b?.end;
}
