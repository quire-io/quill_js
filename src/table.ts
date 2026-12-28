import Delta, { AttributeMap, Op, OpIterator } from 'quill-delta';
import { LeafBlot, type Blot } from 'parchment';
import { bubbleFormats } from 'quill/blots/block';
import Quill from 'quill/core/quill';
import { type Range } from 'quill/core/selection';
import { SHORTKEY } from 'quill/modules/keyboard';
import Table from 'quill/modules/table';
import { TableCell, TableContainer, TableRow, tableId } from 'quill/formats/table';
import ColWidth from './custom-blots/col-width';
import type TableBlot from './custom-blots/table';
import type { ClipboardExt } from './clipboard-matchers';
import { getDirection, isCellRanges, selectNative } from './selection';
import { snapToTables, type ShiftedAnchor, type TableSpan } from './table-snap';
import { parseLines, parseTable, toClipboard, type Grid } from './table-clipboard';
import { DEFAULT_WIDTH } from './table-widths';

/** Emitted with the cell range (null if none) after it changed. */
const CELL_RANGE_CHANGE = 'cell-range-change';

const SELECTED = 'ql-cell-selected';
const SELECTING = 'ql-cell-selecting';
const EDGES = ['ql-cell-top', 'ql-cell-right', 'ql-cell-bottom', 'ql-cell-left'];

// The host binds shortKey + alt + 0-4 to headers, on the numpad too
const HEADER_KEY_CODES = [48, 49, 50, 51, 52, 96, 97, 98, 99, 100];
/** Shift+arrow over cells: the rows and columns to move by. */
const ARROW_KEYS: Record<string, [number, number]> = {
    ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
};
const FORMAT_KEYS: Record<string, string> = { b: 'bold', i: 'italic', u: 'underline', X: 'strike' };

/** The cells from (top, left) to (bottom, right) of a table. */
export class CellRange {
    constructor(
        readonly table: TableContainer,
        readonly top: number,
        readonly left: number,
        readonly bottom: number,
        readonly right: number,
        /** Whether the table is selected as a whole, across its boundary. */
        readonly whole = false,
    ) { }

    static of(cell: TableCell): CellRange {
        const row = cell.rowOffset(), column = cell.cellOffset();
        return new CellRange(cell.table() as TableContainer, row, column, row, column);
    }

    static wholeOf(table: TableContainer): CellRange {
        return new CellRange(table, 0, 0, table.rows().length - 1, columnsOf(table) - 1, true);
    }

    get rowCount(): number {
        return this.bottom - this.top + 1;
    }

    get columnCount(): number {
        return this.right - this.left + 1;
    }

    get hasAllRows(): boolean {
        return this.rowCount === this.table.rows().length;
    }

    get hasAllColumns(): boolean {
        return this.columnCount === columnsOf(this.table);
    }

    /** The cells row by row; a row might be short. */
    get cells(): TableCell[][] {
        return this.table.rows().slice(this.top, this.bottom + 1).map((row: TableRow) =>
            row.children.map((cell) => cell).slice(this.left, this.right + 1));
    }

    get first(): TableCell | undefined {
        return this.cells[0]?.[0];
    }

    get topRightNode(): HTMLElement | undefined {
        const row = this.cells[0];
        return row?.[row.length - 1]?.domNode;
    }

    get bottomLeftNode(): HTMLElement | undefined {
        const { cells } = this;
        return cells[cells.length - 1]?.[0]?.domNode;
    }

    get hasText(): boolean {
        return this.cells.flat().some((cell) => cell.domNode.textContent.trim() !== '');
    }

    equals(other: CellRange): boolean {
        return this.table === other.table && this.top === other.top && this.left === other.left
            && this.bottom === other.bottom && this.right === other.right && this.whole === other.whole;
    }
}

export class TableExt extends Table {
    declare quill: Quill;

    private marks: CellRange[] = [];
    private lastFocus: number | null = null;
    private shifted: ShiftedAnchor | null = null;
    /** Whether the selection changed while the mouse was down. */
    private pending = false;
    private isTripleClick = false;
    /** Whether selectAll selected the document's only content, a table. */
    private isAllSelected = false;
    private isTouch = false;
    private isPressed = false;
    private pressedCell: TableCell | null = null;
    /** The ends of what the mouse is dragged over, if Firefox doesn't tell. */
    private dragged: [number, number] | null = null;
    private lastMove: MouseEvent | null = null;
    /** Whether a selection to the start of the next cell is of both cells, not of a cell with its line break. */
    private isCrossing = false;

    // Quill registered the formats of its own module already
    static register(): void { }

    constructor(quill: Quill, options: Record<string, never>) {
        super(quill, options);
        this.trackSelection();
        quill.root.addEventListener('mousedown', (e) => this.handleMouseDown(e));
        quill.root.addEventListener('mousemove', (e) => this.handleMouseMove(e));
        quill.root.addEventListener('pointerdown', ({ pointerType }) => {
            this.isTouch = pointerType === 'touch';
        });
        // No mouseup after dragging an image or text
        quill.root.addEventListener('dragend', () => {
            this.releaseMouse();
        });
    }

    /** The selected cells, or the table selected as a whole if only one. */
    get cellRange(): CellRange | null {
        return this.marks.length === 1 ? this.marks[0] : null;
    }

    /** Whether cells are selected, rather than text or a whole table. */
    get hasCells(): boolean {
        return this.marks.length === 1 && !this.marks[0].whole;
    }

    /** The selected cells, or all cells of a table selected alone. */
    get selectedCells(): CellRange | null {
        const range = this.cellRange;
        if (range == null || !range.whole) return range;

        const { start, end } = this.spanOf(range.table);
        const [selected] = this.quill.selection.getRange();
        const selectedEnd = selected?.index + selected?.length;
        return selected?.index === start && selectedEnd <= end && selectedEnd >= end - 1 ? range : null;
    }

    /** What the menu works on: the cell range, or the cell being edited. */
    get target(): CellRange | null {
        const cell = this.cellRange == null ? this.getSelectedCell() : null;
        return cell != null ? CellRange.of(cell) : this.cellRange;
    }

    /** Whether the selection is in or spans a table, where block formats don't apply. */
    isSelected(): boolean {
        const [range] = this.quill.selection.getRange();
        return range != null && (this.cellAt(range.index) != null
            || this.tablesIn(range).length > 0);
    }

    /** Returns the alignment of the target's first column. */
    getAlignment(): string | null {
        return this.target?.first?.formats().align as string ?? null;
    }

    /** Aligns the target's columns. */
    align(value: string): void {
        const range = this.target;
        if (range == null) return;

        for (let i = range.left; i <= range.right; i++)
            range.table.cells(i).forEach((cell) => cell?.format('align', value));
        this.quill.update(Quill.sources.USER);
        this.quill.selection.focus(); // The menu had it
    }

    /** Returns the formats all text of the selected cells has, as Quill's getFormat. */
    getFormat(): AttributeMap {
        const texts = this.selectedCells?.cells.flat().flatMap(textFormats) ?? [];
        const formats: AttributeMap = {};
        Object.keys(texts[0] ?? {}).forEach((name) => {
            const values = [...new Set(texts.map((text) => text[name]))];
            if (!values.includes(undefined))
                formats[name] = values.length > 1 ? values : values[0];
        });
        return formats;
    }

    /** Formats the text of the selected cells. */
    format(name: string, value: unknown): void {
        this.formatCells((cell) => value ? { [name]: value } : clearing(cell, (format) => format === name));
    }

    /** Clears the formats of the selected cells' text, except the links as the host does. */
    clearFormat(): void {
        this.formatCells((cell) => clearing(cell, (format) => format !== 'link'));
    }

    /** Inserts as many rows as the target has. */
    insertRows(above: boolean): void {
        const range = this.target;
        if (range == null) return;

        const { table, top, left, bottom, right, rowCount } = range;
        const index = above ? top : bottom + 1;
        this.addRows(table, index, rowCount);
        this.quill.update(Quill.sources.USER);
        this.selectInserted(range, index, left, top + (above ? rowCount : 0), left, right);
    }

    /** Inserts as many columns as the target has. */
    insertColumns(before: boolean): void {
        const range = this.target;
        if (range == null) return;

        const { table, top, left, right, columnCount } = range;
        const index = before ? left : right + 1;
        for (let i = 0; i < columnCount; i++)
            table.insertColumn(index);
        this.quill.update(Quill.sources.USER);
        const shift = before ? columnCount : 0;
        this.selectInserted(range, top, index, top, left + shift, right + shift);
    }

    /** Puts the caret in the one new row or column, or keeps the cells selected. */
    private selectInserted({ table, rowCount, columnCount }: CellRange,
            newRow: number, newColumn: number, top: number, left: number, right: number): void {
        if (rowCount === 1 && columnCount === 1)
            this.selectCells(new CellRange(table, newRow, newColumn, newRow, newColumn));
        else
            this.selectCells(new CellRange(table, top, left, top + rowCount - 1, right));
    }

    deleteRows(): void {
        const range = this.target;
        if (range == null) return;
        if (range.hasAllRows) {
            this.deleteTable();
            return;
        }

        const rows = range.table.rows();
        const { start } = this.spanOf(rows[range.top]);
        // #21132, #21011: as a text change, for deleteRow fails on the last row
        this.quill.deleteText(start, this.spanOf(rows[range.bottom]).end - start, Quill.sources.USER);
        this.select(start, start);
    }

    deleteColumns(): void {
        const range = this.target;
        if (range == null) return;
        if (range.hasAllColumns) {
            this.deleteTable();
            return;
        }

        const { table, top, left, right } = range;
        for (let i = right; i >= left; i--)
            table.deleteColumn(i);
        this.quill.update(Quill.sources.USER);
        const column = Math.min(left, table.rows()[0].children.length - 1);
        this.selectCells(new CellRange(table, top, column, top, column));
    }

    deleteTable(): void {
        const table = this.target?.table;
        if (table == null) return;

        const { start } = this.spanOf(table);
        table.remove();
        this.quill.update(Quill.sources.USER);
        this.quill.setSelection(start, Quill.sources.SILENT);
    }

    /**
     * Selects the table right before the caret, or right after if forward.
     * Returns false if there is none.
     */
    selectNext(index: number, forward: boolean): boolean {
        const next = index + (forward ? 1 : -1);
        if (next < 0 || this.cellAt(index) != null || this.cellAt(next) == null)
            return false;

        this.lastFocus = null;
        this.select(index, next);
        return true;
    }

    /**
     * Selects the table as a whole if the document has nothing else, since the range
     * is the same as of all its cells. Returns false otherwise.
     */
    selectAll(index: number): boolean {
        const table = this.spanOf(this.cellAt(index)?.table());
        if (table?.start !== 0 || table.end !== this.quill.getLength()) return false;

        this.isAllSelected = true;
        this.select(0, table.end - 1);
        return true;
    }

    handleKeydown(e: KeyboardEvent): void {
        if (e.isComposing || e.defaultPrevented || !this.quill.isEnabled()) return;

        if (this.isTouch) {// Not snapped while its handles were dragged
            this.isTouch = false;
            this.pending = true;
            this.quill.selection.update(Quill.sources.USER);
        }
        if (e[SHORTKEY] && e.altKey && HEADER_KEY_CODES.includes(e.keyCode)) {
            if (this.isSelected())
                e.preventDefault(); // A header would break the table
            return;
        }
        if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && ARROW_KEYS[e.key] != null) {
            if (this.extendSelection(...ARROW_KEYS[e.key]))
                e.preventDefault();
            return;
        }
        if (this.marks.length === 0) return;

        const cells = this.selectedCells;
        if (e.key === 'Backspace' || e.key === 'Delete') {
            // The key held selects the table, but only a new press deletes it
            if (!e.repeat) {
                if (this.hasCells)
                    this.clearCells(this.marks[0], true);
                else if (!this.deleteSelection())
                    return;
            }
            e.preventDefault();
        } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !this.hasCells) {
            this.deleteSelection(); // Then Quill inserts the line
        } else if (cells != null && e[SHORTKEY] && !e.altKey) {
            const format = FORMAT_KEYS[e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase()];
            if (format != null) {
                e.preventDefault();
                this.format(format, !this.getFormat()[format]);
            } else if (!e.shiftKey && ['k', 'e'].includes(e.key.toLowerCase())) {
                e.preventDefault(); // Link and code apply to text only
            }
        } else if (e.keyCode === 229 && /Android/i.test(navigator.userAgent)) {
            this.replaceMarked(''); // Quill ignores compositionstart there
        }
    }

    /**
     * Moves the end of the selection to the next cell that way: the browsers follow the order of the document.
     * Returns false to leave it to them, i.e. within the text of a cell or out of the tables.
     */
    private extendSelection(rows: number, columns: number): boolean {
        const { selection } = this.quill;
        const [range] = selection.getRange();
        if (range == null) return false;

        const end = range.index + range.length;
        const [anchor, focus] = getDirection(selection) === 'backward' ? [end, range.index] : [range.index, end];
        const from = this.cellAt(anchor), cell = this.cellAt(focus);
        const table = cell?.table() as TableContainer | undefined;
        if (table == null || from?.table() !== table
                || cell === from && !this.isAtEdge(cell, focus, rows, columns))
            return false;

        const tableRows: TableRow[] = table.rows();
        const row = cell.rowOffset();
        const targetRow = tableRows[row + rows];
        const column = cell.cellOffset() + columns;
        const target = targetRow && getCells(targetRow)[
            rows !== 0 ? Math.min(column, targetRow.children.length - 1) : column]; // It might be short
        if (target != null) {
            const to = this.spanOf(target);
            this.isCrossing = target !== from;
            this.select(anchor, (target === from ? focus : to.start) > anchor ? to.end - 1 : to.start);
        } else if (targetRow == null || cell === from && tableRows[row + columns] == null) {
            // Out of the table: selects it as a whole
            const { start, end } = this.spanOf(table);
            const last = Math.min(end, this.quill.getLength() - 1);
            this.lastFocus = null;
            if (rows + columns < 0)
                this.select(last, start);
            else
                this.select(start, last);
        }
        return true;
    }

    /** Whether the index is on the cell's first or last line, or at its start or end, that way. */
    private isAtEdge(cell: TableCell, index: number, rows: number, columns: number): boolean {
        const { start, end } = this.spanOf(cell);
        const edge = rows + columns > 0 ? end - 1 : start;
        if (columns !== 0) return index === edge;

        const { selection } = this.quill;
        const [bounds, edgeBounds] = [selection.getBounds(index), selection.getBounds(edge)];
        return bounds == null || edgeBounds == null
            || Math.abs(bounds.top - edgeBounds.top) < edgeBounds.height / 2;
    }

    /** Returns whether it's handled, i.e. the range is of cells or tables. */
    replaceSelection({ index, length }: Range, text: string): boolean {
        const [range] = this.quill.selection.getRange();
        // Firefox gives the first cell's part of it only
        return this.marks.length > 0 && range?.index === index && range.length >= length
            && this.replaceMarked(text);
    }

    private replaceMarked(text: string): boolean {
        if (this.hasCells)
            this.clearCells(this.marks[0], false);
        else if (!this.deleteSelection(true))
            return false;

        const [{ index }] = this.quill.selection.getRange();
        if (text) {
            this.quill.insertText(index, text, Quill.sources.USER);
            this.moveCaret(index + text.length);
        }
        return true;
    }

    /** Silent, as Quill's replaceText: the host takes a user's move as leaving the text typed. */
    private moveCaret(index: number): void {
        this.quill.setSelection(index, Quill.sources.SILENT);
        this.scrollIntoView(index);
    }

    handleCopy(e: ClipboardEvent, isCut: boolean): boolean {
        const cut = isCut && this.quill.isEnabled();
        const cells = this.selectedCells;
        if (cells == null && !(cut && this.getEdges() != null))
            return false;

        e.preventDefault();
        const { html, text } = cells != null ? toClipboard(this.quill, cells.cells)
            : this.quill.clipboard.onCopy(this.quill.selection.getRange()[0], isCut);
        e.clipboardData?.setData('text/html', html);
        e.clipboardData?.setData('text/plain', text);
        if (cut) {
            if (this.hasCells)
                this.clearCells(cells, true);
            else
                this.deleteSelection();
        }
        return true;
    }

    handlePaste(e: ClipboardEvent): boolean {
        if (!this.quill.isEnabled()) return false;

        const cells = this.selectedCells;
        const target = cells?.first ?? this.getSelectedCell();
        if (target == null) {
            if (this.getEdges()?.startsWithTable)
                (this.quill.clipboard as ClipboardExt).joinsUndo = this.deleteSelection(); // Then Quill pastes in place of it
            return false;
        }

        const html = e.clipboardData?.getData('text/html') ?? '';
        const grid = (html ? parseTable(this.quill, html) : null)
            ?? (cells != null ? parseLines(this.quill, html, e.clipboardData?.getData('text/plain') ?? '') : null);
        // Nothing to paste would still delete the cells
        if (!grid?.length && (cells == null || e.clipboardData?.files.length)) return false;

        e.preventDefault();
        if (!grid?.length) return true;

        // One cell, as copied from a spreadsheet, goes in at the caret like text
        if (cells == null && grid.length === 1 && grid[0].length === 1)
            this.pasteText(grid[0][0]);
        else
            this.pasteCells(target, grid);
        return true;
    }

    private handleMouseDown(e: MouseEvent): void {
        if (e.defaultPrevented) return; // On a column's border

        this.lastFocus = null;
        this.shifted = null;
        this.isAllSelected = false;
        this.isTripleClick = e.detail >= 3;
        this.isCrossing = false;
        this.isPressed = true;
        this.dragged = null;
        this.lastMove = null;
        this.pressedCell = e.shiftKey ? this.getAnchorCell() : this.cellOf(e.target);
        window.addEventListener('mouseup', this.handleMouseUp, { capture: true, once: true }); // Before Quill's
        // Pressing inside the native selection would drag the text between the cells
        if (e.button === 0 && !e.ctrlKey && !e.shiftKey
                && this.selectedCells?.table.domNode.contains(e.target as Node))
            document.getSelection()?.collapseToStart();
    }

    /** Shift+click selects from here. */
    private getAnchorCell(): TableCell | null {
        const { selection } = this.quill;
        const [range] = selection.getRange();
        return range == null ? null
            : this.cellAt(getDirection(selection) === 'backward' ? range.index + range.length : range.index);
    }

    private handleMouseMove(e: MouseEvent): void {
        if (!this.isPressed) return;
        if (e.buttons === 0) {// Released outside the window
            this.releaseMouse();
            return;
        }
        if (e.buttons !== 1) return;

        const { isCrossing } = this;
        this.lastMove = e;
        this.trackDrag(e);
        if ((this.dragged != null || this.isCrossing !== isCrossing) && this.syncMarks())
            this.emitChange();
    }

    private handleMouseUp = (e: MouseEvent): void => {
        if (!this.isPressed) return;

        if (!document.body.contains(e.target as Node)) {// Out of the window, where Quill doesn't listen
            this.releaseMouse();
            return;
        }
        this.trackDrag(e);
        this.endDrag();
    };

    /** Without a mouseup, which Quill waits for. */
    private releaseMouse(): void {
        const { selection } = this.quill;
        this.endDrag();
        selection.mouseDown = false;
        selection.update(Quill.sources.USER);
    }

    /** Firefox's own ranges don't tell what was dragged over: makes them one. */
    private endDrag(): void {
        window.removeEventListener('mouseup', this.handleMouseUp, true);
        if (this.dragged != null && this.hasCellRanges())
            selectNative(this.quill.selection, ...this.dragged);
        this.isPressed = false;
        this.dragged = null;
        this.lastMove = null;
    }

    private trackDrag(e: MouseEvent): void {
        if (!this.quill.root.contains(this.pressedCell?.domNode))
            this.pressedCell = null; // Deleted by someone else

        const cell = this.cellOf(e.target);
        if (cell != null)
            this.isCrossing = this.pressedCell != null && cell !== this.pressedCell;
        this.dragged = this.pressedCell != null && this.hasCellRanges() ? this.findDragged(e, cell) : null;
    }

    private hasCellRanges(): boolean {
        const native = document.getSelection();
        return isCellRanges(native) && this.quill.root.contains(native.anchorNode);
    }

    /** Returns the ends of a drag, from the cell pressed to where the mouse is. */
    private findDragged({ clientX, clientY }: MouseEvent, cell: TableCell | null): [number, number] {
        const pressed = this.spanOf(this.pressedCell);
        const span = this.spanOf(cell);
        let focus: number;
        if (span != null) {
            focus = span.start < pressed.start ? span.start : span.end - 1;
        } else {
            const { selection } = this.quill;
            const position = document.caretPositionFromPoint(clientX, clientY);
            const range = document.createRange();
            if (position != null)
                range.setStart(position.offsetNode, position.offset);
            const normalized = selection.normalizeNative(range);
            if (normalized == null) // Out of the editor
                return this.dragged ?? [pressed.start, pressed.end - 1];

            focus = selection.normalizedToRange(normalized).index;
        }
        return [focus < pressed.start ? pressed.end - 1 : pressed.start, focus];
    }

    private cellOf(target: EventTarget | null): TableCell | null {
        const node = (target as Element | null)?.closest?.('td');
        const blot = node != null ? this.quill.scroll.find(node) : null;
        return blot instanceof TableCell ? blot : null;
    }

    private trackSelection(): void {
        const { selection, emitter } = this.quill;
        const update = selection.update;
        // Before Quill emits, so its listeners get the snapped selection only
        selection.update = (source = Quill.sources.USER) => {
            const isSnapped = source === Quill.sources.USER && this.snap();
            const isChanged = this.syncMarks();
            // Marking the cells comes here too, though Quill waits until the mouse is released
            if (source !== Quill.sources.USER || !this.isPressed || !selection.getRange()[0]?.length)
                update.call(selection, source);
            if (source === Quill.sources.SILENT && selection.lastRange?.length === 0)
                this.trackCaret();
            if (isSnapped)
                this.scrollIntoView(this.lastFocus);
            if (isChanged)
                this.emitChange();
        };
        // Quill doesn't update its selection until the mouse is released
        emitter.listenDOM('selectionchange', document, () => {
            if (this.lastMove != null)
                this.trackDrag(this.lastMove); // Firefox selects after it
            if (selection.mouseDown && this.syncMarks())
                this.emitChange();
        });
        this.quill.on(Quill.events.EDITOR_CHANGE, (type: string) => {
            if (type !== Quill.events.TEXT_CHANGE) return;

            this.trackCaret(); // The indexes moved
            this.shifted = null;
            if (this.syncMarks())
                this.emitChange();
        });
    }

    /** Where the next shift+arrow starts from, after an edit. */
    private trackCaret(): void {
        const { mouseDown, lastRange } = this.quill.selection;
        this.lastFocus = !mouseDown && lastRange?.length === 0 ? lastRange.index : null;
    }

    private emitChange(): void {
        this.quill.emitter.emit(CELL_RANGE_CHANGE, this.cellRange);
    }

    /** Lets a selection crossing a table boundary cover the whole table. */
    private snap(): boolean {
        const { selection } = this.quill;
        const [range] = selection.getRange();
        const isChanged = this.pending || range?.index !== selection.lastRange?.index
            || range?.length !== selection.lastRange?.length;
        if (!isChanged || selection.composing) return false;

        this.pending = selection.mouseDown;
        if (this.pending) return false;

        const { isTripleClick } = this;
        this.isTripleClick = false;
        if (range == null || range.length === 0 || this.isTouch) {
            this.lastFocus = range?.length === 0 ? range.index : null;
            this.shifted = null;
            return false;
        }

        const end = range.index + range.length;
        // It selects the line to the start of the next one, i.e. a table's first cell
        if (isTripleClick && this.spanOf(this.cellAt(end)?.table())?.start === end) {
            selectNative(selection, range.index, end - 1);
            this.lastFocus = end - 1;
            return true;
        }

        const [anchor, focus] = getDirection(selection) === 'backward' ? [end, range.index] : [range.index, end];
        if (anchor < focus && this.isWholeCell(this.cellAt(anchor), range)) {
            this.isCrossing ||= this.lastFocus === anchor || this.lastFocus === end - 1;
            if (!this.isCrossing) {// Deleting its line break would shift the row
                selectNative(selection, anchor, end - 1);
                this.lastFocus = end - 1;
                this.shifted = null;
                return true;
            }
        } else {
            this.isCrossing = false;
        }

        const result = snapToTables({
            anchor, focus,
            tableAt: (index) => this.spanOf(this.cellAt(index)?.table()),
            lastFocus: this.lastFocus,
            maxIndex: this.quill.getLength() - 1,
            shifted: this.shifted,
        });
        this.lastFocus = result.focus;
        this.shifted = result.shifted;
        if (result.anchor === anchor && result.focus === focus) return false;

        selectNative(selection, result.anchor, result.focus);
        return true;
    }

    /** Selects from anchor to focus, keeping the direction. */
    private select(anchor: number, focus: number, scrolls = true): void {
        selectNative(this.quill.selection, anchor, focus);
        this.quill.selection.update(Quill.sources.USER);
        if (scrolls)
            this.scrollIntoView(focus);
    }

    /** Not the whole selection, or the view jumps to the start of a tall one. */
    private scrollIntoView(focus: number): void {
        const bounds = this.quill.selection.getBounds(focus);
        if (bounds != null)
            this.quill.scrollRectIntoView(bounds);
    }

    private selectCells({ cells }: CellRange, scrolls = true): void {
        const first = cells[0]?.[0];
        const lastRow = cells[cells.length - 1];
        const last = lastRow?.[lastRow.length - 1];
        if (first == null || last == null) return;

        const { start } = this.spanOf(first);
        this.isCrossing = first !== last;
        this.select(start, first === last ? start : this.spanOf(last).end - 1, scrolls);
    }

    private cellAt(index: number): TableCell | null {
        const [line] = this.quill.scroll.line(index);
        return line instanceof TableCell ? line : null;
    }

    private tablesIn({ index, length }: { index: number, length: number }): TableContainer[] {
        const tables: TableContainer[] = [];
        this.quill.scroll.children.forEachAt(index, length, (child) => {
            if (child instanceof TableContainer)
                tables.push(child);
        });
        return tables;
    }

    private spanOf(blot: Blot | null | undefined): TableSpan | null {
        if (blot == null) return null;

        const start = blot.offset(this.quill.scroll);
        return { start, end: start + blot.length() };
    }

    /** Returns the cell holding the whole selection. */
    private getSelectedCell(): TableCell | null {
        const [range] = this.quill.selection.getRange();
        const cell = range != null ? this.cellAt(range.index) : null;
        return cell != null && (range.length === 0 || this.cellAt(range.index + range.length) === cell
            || this.isWholeCell(cell, range)) ? cell : null;
    }

    /** Whether it's a cell with its line break, e.g. of a triple click. */
    private isWholeCell(cell: TableCell | null, { index, length }: Pick<Range, 'index' | 'length'>): boolean {
        return cell?.length() === length && this.spanOf(cell).start === index;
    }

    private getRange(): Pick<Range, 'index' | 'length'> | null {
        if (this.dragged == null || !this.hasCellRanges()) return this.quill.selection.getRange()[0];

        const [anchor, focus] = this.dragged;
        return { index: Math.min(anchor, focus), length: Math.abs(focus - anchor) };
    }

    /** Returns the cells between the selection's ends, or the tables it crosses. */
    private findMarks(): CellRange[] {
        const { selection } = this.quill;
        const range = this.getRange();
        this.isAllSelected &&= range?.length === this.quill.getLength() - 1;
        if (range == null || range.length === 0) return [];

        const first = this.cellAt(range.index);
        if (this.isAllSelected && first != null)
            return [CellRange.wholeOf(first.table() as TableContainer)];

        const last = this.cellAt(range.index + range.length);
        if (first != null && (first === last
                || !this.isCrossing && this.isWholeCell(first, range) && getDirection(selection) !== 'backward'))
            return [];

        const table = first?.table() as TableContainer;
        if (table != null && table === last?.table()) {
            // Snapped to the end of the document, there is no line after the table
            if (this.shifted?.shown === range.index)
                return [CellRange.wholeOf(table)];

            const rows = [first.rowOffset(), last.rowOffset()];
            const columns = [first.cellOffset(), last.cellOffset()];
            return [new CellRange(table, Math.min(...rows), Math.min(...columns),
                Math.max(...rows), Math.max(...columns))];
        }

        const tables = this.tablesIn(range);
        const lastTable = last?.table() as TableContainer;
        if (lastTable != null && selection.mouseDown && !this.isTripleClick && !tables.includes(lastTable))
            tables.push(lastTable);
        return tables.map(CellRange.wholeOf);
    }

    /** Marks the selected cells, returns whether they changed. */
    private syncMarks(): boolean {
        const marks = this.findMarks();
        const isSame = marks.length === this.marks.length
            && marks.every((range, i) => range.equals(this.marks[i]));
        // Only when needed: Quill diffs the document for class changes
        if (isSame && marks.every(isMarked)) return false;

        this.marks.forEach(unmark);
        marks.forEach(mark);
        this.marks = marks;
        return !isSame;
    }

    /**
     * Returns the selection if it starts with a table or ends with one:
     * Quill's own deletion would leave an empty cell, or join the lines around.
     */
    private getEdges(): TableSpan & { startsWithTable: boolean, endsWithTable: boolean } | null {
        const [range] = this.quill.selection.getRange();
        if (range == null || this.hasCells || this.marks.length === 0) return null;

        const start = range.index;
        const first = this.spanOf(this.marks[0].table);
        const last = this.spanOf(this.marks[this.marks.length - 1].table);
        const isLastLine = last.end === this.quill.getLength() && start + range.length === last.end - 1;
        const end = isLastLine ? last.end : start + range.length;
        const startsWithTable = first.start === start && end >= first.end;
        const endsWithTable = last.end === end;
        return startsWithTable || endsWithTable ? { start, end, startsWithTable, endsWithTable } : null;
    }

    /** Deletes the tables selected and the text with them, if any table is at an end. */
    private deleteSelection(isReplacing = false): boolean {
        const edges = this.getEdges();
        if (edges == null) return false;

        const { start, end, endsWithTable } = edges;
        const [line, offset] = this.quill.getLine(start);
        const isAll = start === 0 && end === this.quill.getLength();
        const delta = new Delta().retain(start);
        if (isAll || isReplacing && endsWithTable && offset === 0) {
            delta.insert('\n').delete(end - start);
        } else if (offset > 0) {
            // Keep the first line apart from the one after the table
            const length = line.length() - 1 - offset;
            delta.delete(length).retain(1).delete(end - start - length - 1);
        } else {
            delta.delete(end - start);
        }
        this.quill.history.cutoff();
        this.quill.updateContents(delta, Quill.sources.USER);
        if (isReplacing)
            this.moveCaret(start);
        else
            this.select(start, start);
        return true;
    }

    /** Empties the cells, then selects them again or puts the caret in the first one. */
    private clearCells(range: CellRange, reselects: boolean): void {
        this.quill.history.cutoff();
        this.updateCells(range, (cell, delta, length) => {
            cell.deleteAt(0, length);
            delta.delete(length);
        });
        if (reselects)
            this.selectCells(range, false);
        else
            this.moveCaret(this.spanOf(range.first).start);
    }

    private formatCells(getFormats: (cell: TableCell) => AttributeMap): void {
        const range = this.selectedCells;
        if (range == null) return;

        this.quill.history.cutoff();
        this.updateCells(range, (cell, delta, length) => {
            const formats = getFormats(cell);
            Object.keys(formats).forEach((name) => cell.formatAt(0, length, name, formats[name]));
            delta.retain(length, formats);
        });
        this.quill.selection.focus(); // The toolbar had it
    }

    /** Updates the content of the cells, and the delta with it, as one change. */
    private updateCells({ table, top, left, bottom, right }: CellRange,
            update: (cell: TableCell, delta: Delta, length: number) => void): void {
        this.change(() => {
            const rows: TableRow[] = table.rows().slice(top, bottom + 1);
            const delta = new Delta().retain(this.spanOf(rows[0]).start);
            rows.forEach((row) => getCells(row).forEach((cell, i) => {
                const length = cell.length() - 1;
                if (i >= left && i <= right)
                    update(cell, delta, length);
                else
                    delta.retain(length);
                delta.retain(1);
            }));
            return delta;
        });
    }

    /**
     * Makes a user's change on the blots, and returns it as a delta.
     * updateContents looks every op up from the start of the document: seconds for a few hundred rows.
     */
    change(edit: () => Delta): void {
        const { editor, scroll } = this.quill;
        editor.applyDelta = () => {
            scroll.update();
            scroll.batchStart();
            let delta: Delta;
            try {
                delta = edit();
            } finally {
                scroll.batchEnd();
            }
            scroll.optimize();
            delta.chop().invert = (base) => invert(delta, base); // For the undo
            return editor.update(delta);
        };
        try {
            this.quill.updateContents(new Delta(), Quill.sources.USER);
        } finally {
            delete editor.applyDelta; // Back to the prototype's
        }
    }

    private pasteText(ops: Grid[0][0]): void {
        const { index, length } = this.quill.selection.getRange()[0];
        const content = new Delta(ops);
        this.quill.history.cutoff();
        this.quill.updateContents(new Delta().retain(index).delete(length).concat(content), Quill.sources.USER);
        this.select(index + content.length(), index + content.length());
    }

    /** Pastes the cells from target on, adding rows and columns as needed. */
    private pasteCells(target: TableCell, grid: Grid): void {
        const table = target.table() as TableContainer;
        const { top, left } = CellRange.of(target);
        const bottom = top + grid.length - 1;
        const right = left + Math.max(...grid.map((row) => row.length)) - 1;
        this.quill.history.cutoff();
        this.change(() => {
            const { scroll } = this.quill;
            const rows: TableRow[] = table.rows();
            const alignments = getCells(rows[0]).map((cell) => cell.formats().align);
            const widths = (table as TableBlot).columnWidths;
            const columnCount = Math.max(alignments.length, right + 1);
            const delta = new Delta().retain(this.spanOf(table).start);
            for (let i = 0; i < Math.max(rows.length, bottom + 1); i++) {
                const row = rows[i] ?? scroll.create(TableRow.blotName) as TableRow;
                const cells = getCells(row);
                const id = cells.length > 0 ? TableCell.formats(cells[0].domNode) : tableId();
                if (rows[i] == null)
                    table.children.head.appendChild(row);

                for (let j = 0; j < columnCount; j++) {
                    const content = grid[i - top]?.[j - left];
                    const cell = cells[j] ?? scroll.create(TableCell.blotName, id) as TableCell;
                    const length = cells[j] != null ? cell.length() - 1 : 0;
                    if (content != null) {
                        cell.deleteAt(0, length);
                        insertOps(cell, content);
                        content.forEach(({ insert, attributes }) => delta.insert(insert, attributes));
                        delta.delete(length);
                    } else {
                        delta.retain(length);
                    }

                    if (cells[j] != null) {
                        delta.retain(1);
                    } else {
                        const align = rows[i] == null ? alignments[j] : null;
                        const formats = {
                            ...(align && { align }),
                            ...(widths && { [ColWidth.attrName]: widths[j] ?? DEFAULT_WIDTH }),
                        };
                        row.appendChild(cell);
                        Object.keys(formats).forEach((name) => cell.format(name, formats[name]));
                        delta.insert('\n', { table: id, ...formats });
                    }
                }
            }
            return delta;
        });
        this.selectCells(new CellRange(table, top, left, bottom, right));
    }

    /** Adds rows aligned as the others. */
    private addRows(table: TableContainer, index: number, count: number): void {
        const alignments = table.rows()[0].children.map((cell: TableCell) => cell.formats().align ?? '');
        for (let i = 0; i < count; i++)
            table.insertRow(index);
        table.rows().slice(index, index + count).forEach((row: TableRow) => {
            row.children.map((cell) => cell).forEach((cell, i) => cell.format('align', alignments[i]));
        });
    }
}

/** As Delta.invert, which looks the base of every op up from the start. */
function invert(delta: Delta, base: Delta): Delta {
    const inverted = new Delta();
    const baseOps = new OpIterator(base.ops);
    delta.ops.forEach((op) => {
        let length = Op.length(op);
        if (op.insert) {
            inverted.delete(length);
            return;
        }

        while (length > 0) {
            const baseOp = baseOps.next(length);
            const baseLength = Op.length(baseOp);
            if (op.delete)
                inverted.push(baseOp);
            else
                inverted.retain(baseLength, op.attributes && AttributeMap.invert(op.attributes, baseOp.attributes));
            length -= baseLength;
        }
    });
    return inverted.chop();
}

/** Returns the number of columns; a row might be short. */
function columnsOf(table: TableContainer): number {
    return Math.max(0, ...table.rows().map((row: TableRow) => row.children.length));
}

function getCells(row: TableRow): TableCell[] {
    return row.children.map((cell: TableCell) => cell);
}

/** Returns the formats of each piece of the cell's text. */
function textFormats(cell: TableCell): AttributeMap[] {
    return cell.length() === 1 ? [] : cell.descendants(LeafBlot).map((leaf) => bubbleFormats(leaf));
}

/** Returns the attributes clearing the cell's formats that match. */
function clearing(cell: TableCell, matches: (format: string) => boolean): AttributeMap {
    return Object.fromEntries(textFormats(cell).flatMap(Object.keys).filter(matches).map((name) => [name, null]));
}

/** Inserts to an empty cell, as Quill does for a new line. */
function insertOps(cell: TableCell, ops: Grid[0][0]): void {
    let index = 0;
    ops.forEach(({ insert, attributes }) => {
        const length = typeof insert === 'string' ? insert.length : 1;
        if (typeof insert === 'string') {
            cell.insertAt(index, insert);
        } else {
            const [name] = Object.keys(insert);
            cell.insertAt(index, name, insert[name]);
        }

        // It took the formats of the text before
        const [leaf] = cell.descendant(LeafBlot, index);
        const formats = AttributeMap.diff(bubbleFormats(leaf), attributes ?? {}) ?? {}; // The host's might be null
        Object.keys(formats).forEach((name) => cell.formatAt(index, length, name, formats[name]));
        index += length;
    });
}

function mark({ table, cells }: CellRange): void {
    table.domNode.classList.add(SELECTING);
    cells.forEach((row, i) => row.forEach(({ domNode: { classList } }, j) => {
        const edges = [i === 0, j === row.length - 1, i === cells.length - 1, j === 0];
        classList.add(SELECTED, ...EDGES.filter((_, k) => edges[k]));
    }));
}

function unmark({ table }: CellRange): void {
    [table.domNode, ...table.domNode.querySelectorAll(`.${SELECTED}`)].forEach((element) => {
        element.classList.remove(SELECTING, SELECTED, ...EDGES);
        if (!element.className)
            element.removeAttribute('class');
    });
}

function isMarked({ cells }: CellRange): boolean {
    return cells.every((row) => row.every(({ domNode }) => domNode.classList.contains(SELECTED)));
}
