import { type Formattable, type ScrollBlot } from 'parchment';
import { TableBody, TableCell, TableContainer, type TableRow } from 'quill/formats/table';
import ColWidth from './col-width';
import { DEFAULT_WIDTH, getColumnWidths } from '../table-widths';

const RESIZED = 'ql-table-resized';

/** Shows the widths of the columns: the first row's cells decide them in a fixed layout. */
export default class TableBlot extends TableContainer {
    declare domNode: HTMLTableElement;
    declare scroll: ScrollBlot;

    private preview: (() => number[]) | null = null;

    static register(): void {
        // Quill registers what a cell requires, whatever is registered by name
        TableBody.requiredContainer = TableBlot;
    }

    /** The width set on each column, if any. */
    get ownWidths(): (number | undefined)[] {
        return getColumnWidths(this.rows().map((row: TableRow) =>
            row.children.map((cell: TableCell) => ColWidth.value(cell.domNode))));
    }

    /** The width of each column, or null if none is set. */
    get columnWidths(): number[] | null {
        const widths = this.ownWidths;
        return widths.some((width) => width != null) ? widths.map((width) => width ?? DEFAULT_WIDTH) : null;
    }

    /** Shows other widths while dragging, null to show its own again. */
    previewWidths(getWidths: (() => number[]) | null): void {
        this.preview = getWidths;
        // Kept from Quill, which compares the whole document for every change it sees
        this.scroll.update();
        this.showWidths();
        this.scroll.observer.takeRecords();
    }

    insertRow(index: number): void {
        const widths = this.columnWidths;
        super.insertRow(index);
        if (widths != null) {
            const row: TableRow = this.rows()[index];
            row.children.map((cell: TableCell) => cell).forEach((cell, i) =>
                cell.format(ColWidth.attrName, widths[i]));
        }
    }

    insertColumn(index: number): void {
        const hasWidths = this.columnWidths != null;
        super.insertColumn(index);
        if (hasWidths)
            this.cells(index).forEach((cell: Formattable | null) => cell?.format(ColWidth.attrName, DEFAULT_WIDTH));
    }

    optimize(context: { [key: string]: any }): void {
        super.optimize(context);
        this.showWidths();
    }

    private showWidths(): void {
        let widths = this.preview?.() ?? this.columnWidths;
        if (widths?.length > this.domNode.rows[0]?.cells.length)
            widths = null; // Too short to decide them all, until Quill balances the rows
        this.domNode.classList.toggle(RESIZED, widths != null);
        const total = widths?.reduce((sum, width) => sum + width, 0) ?? null;
        setStyle(this.domNode.style, '--ql-table-width', total && `${total}px`);
        Array.from(this.domNode.rows).forEach(({ cells }, i) => Array.from(cells).forEach(({ style }, j) => {
            const width = widths != null && i === 0 ? widths[j] ?? DEFAULT_WIDTH : null;
            setStyle(style, 'width', width && `${width}px`);
            // For printing, see _quill.less of boeneo
            setStyle(style, '--ql-col-share', width && `${+(width / total * 100).toFixed(3)}%`);
        }));
    }
}

function setStyle(style: CSSStyleDeclaration, name: string, value: string | null): void {
    if (style.getPropertyValue(name) !== (value ?? ''))
        style.setProperty(name, value); // Removes it if null
}
