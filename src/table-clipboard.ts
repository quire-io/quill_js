import Delta, { type Op } from 'quill-delta';
import { Scope } from 'parchment';
import type Quill from 'quill/core/quill';
import type { TableCell } from 'quill/formats/table';
import type { ClipboardExt } from './clipboard-matchers';
import { convertHTML, toTable } from './service/editor';

/** The content of each cell, row by row. */
export type Grid = Op[][][];

/** Returns the cells as an HTML table and as tab-separated text. */
export function toClipboard(quill: Quill, cells: TableCell[][]): { html: string, text: string } {
    const clipboard = quill.clipboard as ClipboardExt;
    const contents = cells.map((row) => row.map((cell) => {
        const length = cell.length() - 1;
        const { align } = cell.formats();
        const attribute = align ? ` align="${align}"` : '';
        return length === 0 ? { attribute, html: '', text: '' }
            : { attribute, html: convertHTML(cell, 0, length, true), text: clipboard.toText(cell.delta().slice(0, length)) };
    }));
    const rows = contents.map((row) =>
        `<tr>${row.map(({ attribute, html }) => `<td${attribute}>${html}</td>`).join('')}</tr>`);
    return {
        html: toTable(`<tbody>${rows.join('')}</tbody>`),
        text: contents.map((row) => row.map(({ text }) => text).join('\t')).join('\n'),
    };
}

/** Returns the cells of the HTML, or null if it has anything but a table. */
export function parseTable(quill: Quill, html: string): Grid | null {
    const { body } = new DOMParser().parseFromString(html, 'text/html');
    body.querySelectorAll('style, script, meta, title').forEach((node) => node.remove());
    const tables = body.querySelectorAll('table');
    if (tables.length !== 1 || collapseSpaces(body) !== collapseSpaces(tables[0]))
        return null;

    return Array.from(tables[0].rows, (row) => Array.from(row.cells).flatMap((cell) => [
        toLine(quill, quill.clipboard.convert({ html: cell.innerHTML })),
        ...Array.from({ length: cell.colSpan - 1 }, () => []),
    ]));
}

/** Returns each line as a row of one cell, or of a cell per tab if text only. */
export function parseLines(quill: Quill, html: string, text: string): Grid {
    if (!html && text.includes('\t')) {
        return text.replace(/[\r\n]+$/, '').split(/\r?\n/).map((line) => line.split('\t')
            .map((value) => value ? [{ insert: value }] : []));
    }

    const clipboard = quill.clipboard as ClipboardExt;
    const delta = html ? clipboard.convert({ html, text }) : clipboard.convertText(text)[0];
    const lines: Op[][] = [];
    delta.eachLine((line, { list }) => {
        if (list === 'blank' && line.length() === 0) return; // Between items, from the host's converter
        lines.push(line.ops.filter(({ insert }) => typeof insert === 'string' || isInline(quill, insert)));
    });
    while (lines.length > 0 && lines[lines.length - 1].length === 0)
        lines.pop();
    return lines.map((line) => [line]);
}

/**
 * Puts back the text styles in cells, which the host's converter loses:
 * in its `{cr:02| text}` the `|` is escaped, as it would end the cell.
 */
export function restoreStyles(quill: Quill, delta: Delta, root: Element): Delta {
    const cells = Array.from(root.querySelectorAll('td, th'));
    if (!cells.some(isStyled)) return delta;

    let count = 0;
    delta.eachLine((_, { table }) => {
        if (table) count++;
    });
    if (count !== cells.length) return delta;

    const clipboard = quill.clipboard as ClipboardExt;
    let result = new Delta();
    let i = 0;
    delta.eachLine((line, attributes) => {
        const cell = attributes.table ? cells[i++] : null;
        const content = cell != null && isStyled(cell)
            ? new Delta(toLine(quill, clipboard.convertHTML(cell.innerHTML))) : line;
        result = result.concat(content).insert('\n', attributes);
    });
    return clipboard.deltaEndsWith(delta, '\n') ? result : result.slice(0, result.length() - 1);
}

function isStyled(cell: Element): boolean {
    return cell.querySelector('[class*="textcr-"], [class*="textsz-"], .ql-style') != null;
}

/** Returns what fits in a cell: one line of inline formats. */
function toLine(quill: Quill, delta: Delta): Op[] {
    const ops: Op[] = [];
    delta.ops.forEach(({ insert, attributes }) => {
        if (typeof insert === 'string') {
            const inline = Object.entries(attributes ?? {})
                .filter(([name]) => quill.scroll.query(name, Scope.INLINE) != null);
            ops.push({ insert: insert.replace(/\n/g, ' '), attributes: Object.fromEntries(inline) });
        } else if (isInline(quill, insert)) {
            ops.push({ insert, attributes });
        }
    });

    const last = ops[ops.length - 1];
    if (typeof last?.insert === 'string') {
        last.insert = last.insert.trimEnd();
        if (!last.insert)
            ops.pop();
    }
    return ops;
}

function isInline(quill: Quill, insert: Op['insert']): boolean {
    return typeof insert === 'object'
        && Object.keys(insert).every((name) => quill.scroll.query(name, Scope.INLINE_BLOT) != null);
}

function collapseSpaces({ textContent }: Node): string {
    return (textContent ?? '').replace(/\s+/g, ' ').trim();
}
