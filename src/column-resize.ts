import Delta from 'quill-delta';
import { type Formattable } from 'parchment';
import Quill from 'quill/core/quill';
import Module from 'quill/core/module';
import { TableCell, type TableRow } from 'quill/formats/table';
import ColWidth from './custom-blots/col-width';
import TableBlot from './custom-blots/table';
import type { TableExt } from './table';
import { DEFAULT_WIDTH, findEdge, resizeWidth } from './table-widths';

/** How far from a border it can be grabbed, in px. */
const REACH = 4;
const ON_BORDER = 'ql-col-border';
const RESIZING = 'ql-col-resizing';

interface Border {
    table: TableBlot;
    column: number;
}

interface Drag {
    /** Of the column, to find it again after a remote edit. */
    cell: TableCell;
    startX: number;
    startWidth: number;
    width: number;
    /** The width of each column as shown, if the table had none: the first drag sets them all. */
    shown: Map<TableCell, number> | null;
}

/** zkoss/boeneo#20597: resizes a table's column by dragging its right border. */
export class ColumnResize extends Module {
    declare quill: Quill;

    private readonly line: HTMLElement;
    private drag: Drag | null = null;

    constructor(quill: Quill, options: Record<string, never>) {
        super(quill, options);
        this.line = quill.addContainer('ql-col-resizer');
        this.line.classList.add('ql-hidden');
        quill.root.addEventListener('mousemove', (e) => {
            if (this.drag == null)
                this.showBorder(e.buttons === 0 ? this.findBorder(e) : null);
        });
        quill.root.addEventListener('mouseleave', () => {
            if (this.drag == null)
                this.showBorder(null);
        });
        // Before the others, so they can tell it from selecting cells by defaultPrevented
        quill.root.addEventListener('mousedown', (e) => this.handleMouseDown(e), true);
    }

    private handleMouseDown(e: MouseEvent): void {
        const border = e.button === 0 && !e.ctrlKey ? this.findBorder(e) : null;
        if (border == null) return;

        e.preventDefault();
        const { table, column } = border;
        const cells = getCells(table);
        const widths = table.columnWidths;
        const shown = widths == null ? new Map(cells.map((cell) =>
            [cell, Math.round(cell.domNode.getBoundingClientRect().width)])) : null;
        const cell = cells[column];
        const startWidth = shown?.get(cell) ?? widths[column];
        this.drag = { cell, startX: e.clientX, startWidth, width: startWidth, shown };
        this.showBorder(border);
        this.quill.container.classList.add(RESIZING);
        document.addEventListener('mousemove', this.handleDrag);
        document.addEventListener('mouseup', this.handleDragEnd);
        window.addEventListener('keydown', this.handleKeydown, true);
    }

    private handleDrag = (e: MouseEvent): void => {
        if (e.buttons === 0) {// Released outside the window
            this.handleDragEnd();
            return;
        }

        const { drag } = this;
        const table = drag != null ? getTable(drag.cell) : null;
        if (table == null) return;

        drag.width = resizeWidth(drag.startWidth, e.clientX - drag.startX);
        // Someone else might change the others meanwhile
        table.previewWidths(() => {
            const own = table.ownWidths;
            return getWidths(table, drag).map((width, i) => width ?? own[i] ?? DEFAULT_WIDTH);
        });
        this.showBorder({ table, column: drag.cell.cellOffset() });
    };

    /** Escape cancels the drag, until the mouse is released, and isn't for the host. */
    private handleKeydown = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape') return;

        e.preventDefault();
        e.stopImmediatePropagation();
        if (this.drag != null)
            this.stopDrag();
    };

    private handleDragEnd = (): void => {
        document.removeEventListener('mousemove', this.handleDrag);
        document.removeEventListener('mouseup', this.handleDragEnd);
        window.removeEventListener('keydown', this.handleKeydown, true);
        const { drag } = this;
        if (drag == null) return; // Canceled

        const table = this.stopDrag();
        if (table != null && drag.width !== drag.startWidth)
            this.saveWidths(table, getWidths(table, drag));
    };

    /** Shows the saved widths again. Returns null if the table was deleted by someone else. */
    private stopDrag(): TableBlot | null {
        const table = getTable(this.drag.cell);
        this.drag = null;
        this.showBorder(null);
        this.quill.container.classList.remove(RESIZING);
        table?.previewWidths(null);
        return table;
    }

    /** Writes the widths, if any, on every cell without them, as one undo step. */
    private saveWidths(table: TableBlot, widths: (number | undefined)[]): void {
        this.quill.history.cutoff();
        (this.quill.getModule('table') as TableExt).change(() => {
            const delta = new Delta().retain(table.offset(this.quill.scroll));
            table.rows().forEach((row: TableRow) => row.children.map((cell: Formattable) => cell).forEach((cell, i) => {
                delta.retain(cell.length() - 1);
                if (widths[i] == null || ColWidth.value(cell.domNode as HTMLElement) === widths[i]) {
                    delta.retain(1);
                } else {
                    cell.format(ColWidth.attrName, widths[i]);
                    delta.retain(1, { [ColWidth.attrName]: widths[i] });
                }
            }));
            return delta;
        });
        this.quill.history.cutoff();
    }

    private findBorder({ target, clientX, clientY }: MouseEvent): Border | null {
        if (!this.quill.isEnabled()) return null;

        // The right half of the last border is outside the table
        const node = (target as Element).closest('td')
            ?? document.elementFromPoint(clientX - REACH, clientY)?.closest('td');
        const cell = node != null ? this.quill.scroll.find(node) : null;
        const table = cell instanceof TableCell ? getTable(cell) : null;
        if (table == null) return null;

        const edges = getCells(table).map(({ domNode }) => domNode.getBoundingClientRect().right);
        const column = findEdge(edges, clientX, REACH);
        return column >= 0 ? { table, column } : null;
    }

    private showBorder(border: Border | null): void {
        this.line.classList.toggle('ql-hidden', border == null);
        this.quill.container.classList.toggle(ON_BORDER, border != null);
        const cell = border != null ? getCells(border.table)[border.column] : null;
        if (cell == null) return;

        const { domNode } = border.table;
        const { top, height } = domNode.tBodies[0].getBoundingClientRect(); // Without the scrollbar
        const right = Math.min(cell.domNode.getBoundingClientRect().right, domNode.getBoundingClientRect().right);
        const container = this.quill.container.getBoundingClientRect();
        this.line.style.top = `${top - container.top}px`;
        this.line.style.left = `${right - container.left}px`;
        this.line.style.height = `${height}px`;
    }
}

/** Returns the width a drag sets on each column, if any. */
function getWidths(table: TableBlot, { cell, width, shown }: Drag): (number | undefined)[] {
    const own = table.ownWidths;
    return getCells(table).map((other, i) => other === cell ? width : own[i] == null ? shown?.get(other) : undefined);
}

/** Returns null if the cell or its table was deleted. */
function getTable(cell: TableCell): TableBlot | null {
    const table = cell.table();
    return table instanceof TableBlot && table.domNode.isConnected ? table : null;
}

function getCells(table: TableBlot): TableCell[] {
    return table.rows()[0]?.children.map((cell: TableCell) => cell) ?? [];
}
