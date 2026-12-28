import Quill from 'quill/core';
import { Delta, type Range } from 'quill/core';
import logger from 'quill/core/logger';
import CodeBlock from 'quill/formats/code';
import Clipboard from 'quill/modules/clipboard';
import { getQuireService } from './service/quire';
import { overload, convertHTML } from "./service/editor";
import { restoreStyles } from './table-clipboard';
import type { TableExt } from './table';

const debug = logger('quill:clipboard');


export class ClipboardExt extends Clipboard {
    private trimTrailingNewline: boolean = false;

    /** Whether the next paste replaces a table just deleted, as one undo step. */
    joinsUndo = false;

    constructor(quill: Quill, options: Record<string, any>) {
        super(quill, options);
        this.trimTrailingNewline = options['trimTrailingNewline'] ?? false;
    }

    private get table() {
        return this.quill.getModule('table') as TableExt | undefined;
    }

    onCaptureCopy(e: ClipboardEvent, isCut = false) {
        if (e.defaultPrevented || this.table?.handleCopy(e, isCut)) return;
        super.onCaptureCopy(e, isCut);
    }

    onCapturePaste(e: ClipboardEvent) {
        if (e.defaultPrevented || !this.quill.isEnabled()) return;

        this.joinsUndo = false;
        // #25653: text + pictures on the clipboard (e.g. from Word: HTML whose
        // <img> srcs point at local files, plus the pictures as file items).
        // Hand the files to the service first, so convertHTML swaps each such
        // src for an upload of the matching file, in place. Otherwise the HTML
        // pastes with a broken image and the files upload after the text.
        const html = e.clipboardData?.getData('text/html');
        const files = Array.from(e.clipboardData?.files || []);
        let singleImage = false, stashed = false;
        if (html && files.length > 0) {
            const body = new DOMParser().parseFromString(html, 'text/html').body;
            singleImage = body.childElementCount === 1
                && body.firstElementChild?.tagName === 'IMG'; // super handles it
            stashed = !singleImage && body.querySelector('img') != null
                && !!getQuireService(this.quill.root).stashPastedFiles?.(files);
        }
        if (!singleImage && this.table?.handlePaste(e)) {
            if (!stashed) // Else the host's own listener has to drop the stashed ones
                e.stopImmediatePropagation(); // Not as files or tasks either
            return;
        }

        if (stashed) {
            e.preventDefault();
            const range = this.quill.getSelection(true);
            if (range != null)
                this.onPaste(range, { html,
                    text: e.clipboardData?.getData('text/plain') });
            return;
        }
        super.onCapturePaste(e);
    }

    onCopy(range: Range, isCut: boolean);
    onCopy(range: Range) {
        ///Move implements form
        /// https://github.com/slab/quill/blob/ebe16ca24724ac4f52505628ac2c4934f0a98b85/packages/quill/src/modules/clipboard.ts#L229
        const text = this._getText(range);
        const html = this._getHTML(range);

        // console.log(html);

        return { html, text };
    }

    _getText(index: number, length: number): string {
        return this.toText(this.quill.getContents(index, length));
    }

    toText(delta: Delta): string {
        return delta
        .filter((op) => typeof op.insert === 'string')
        .map((op) => {
            const link = op.attributes?.link;
            if (typeof link === 'string' && link !== op.insert)
                return `[${op.insert}](${link})`;//#24760
            return op.insert;
        })
        .join('');
    }

    _getHTML(index: Range | number = 0, length?: number) {
        if (typeof index === 'number') {
          length = length ?? this.quill.getLength() - index;
        }
        [index, length] = overload(index, length);
        const [line, lineOffset] = this.quill.scroll.line(index);
        if (line) {
            const lineLength = line.length();
            const isWithinLine = line.length() >= lineOffset + length;
            if (isWithinLine && !(lineOffset === 0 && length === lineLength)) {
                return convertHTML(line, lineOffset, length, true);
            }
            return convertHTML(this.quill.scroll, index, length, true);
        }
        return '';
      }

    onPaste(range: Range, { text, html }: { text?: string; html?: string; }) {
        const index = range.index;
        const formats = this.quill.getFormat(index);
        const [line] = this.quill.getLine(index);
        const disableLinebreak = this.quill.root.dataset['disable'] == 'linebreak';
        const inQuote = formats['blockquote'] != null || formats['nested-blockquote'] != null;

        let pastedDelta: Delta;
        let replaceSelection = true, singleLine = true,
            appendToCursor = line?.length() == 1 //#21560: Paste to empty line
                || formats['code-block'] != null || formats.table || disableLinebreak;
        if (!html) {
            // https://github.com/slab/quill/issues/4421
            [pastedDelta, replaceSelection] = this.convertText(text, formats, range);
        } else {
            pastedDelta = this.convert({ text, html }, formats);
        }
        debug.log('onPaste', pastedDelta, { text, html });

        for (var op of pastedDelta.ops) {
            const insert = op.insert;
            var attrs = op.attributes;

            if (!appendToCursor) {
                if ((typeof insert === "string") 
                        && (insert.includes("\n") || insert.includes("\r\n")))
                    singleLine = false;
                else if ((typeof insert === "object") 
                        && (insert['image'] != null || insert['embed'] != null 
                            || insert['divider'] != null)) {
                    singleLine = false;
                }
            }

            if (attrs == null) {
                if (pastedDelta.ops.length === 1)
                    op.attributes = structuredClone(formats);
                
                continue;
            }
            if (attrs['align'] != null && attrs['table'] == null) {
                attrs['align'] = null;//#20930: [Quill] Only support align in table
            }

            if (attrs['header'] != null || attrs['list'] != null 
                    || attrs['table'] != null || attrs['code-block'] != null
                    || (!inQuote && (attrs['blockquote'] != null || attrs['nested-blockquote'] != null)))
                singleLine = false;
        }

        var delta = new Delta();
        if (appendToCursor || singleLine) {
            delta.retain(range.index);
            if (replaceSelection)
                delta.delete(range.length)
        } else {//#21473: Refer to notion, insert to next line when paste multiple lines
            const [line] = this.quill.getLine(range.index + range.length);
            if (line != null) {
                const parent = line.parent;
                var ofs = line.offset();
                if (parent != null && ['blockquote-container', 'list-container'].includes(parent.statics.blotName))
                    ofs += parent.offset();
                delta.retain(ofs + line.length());
                replaceSelection = false;
                pastedDelta.insert('\n');
            }
        }

        delta = delta.concat(pastedDelta);
        if (this.trimTrailingNewline)
            delta = this.removeTrailingNewline(delta);
        // #26346: own undo step, so refusing a paste over the limit (history.undo)
        // won't undo the typing before it too
        if (this.joinsUndo)
            this.quill.history.lastRecorded = Date.now(); // However long the conversion took
        else
            this.quill.history.cutoff();
        this.joinsUndo = false;
        this.quill.updateContents(delta, Quill.sources.USER);
        // range.length contributes to delta.length()
        this.quill.setSelection(
            delta.length() - (replaceSelection ? range.length : 0),
            Quill.sources.SILENT,
        );
        this.quill.scrollSelectionIntoView();
    }

    convert({ html, text }: { html?: string; text?: string; }, formats: Record<string, unknown> = {}): Delta {
        let result = this._convert({ html, text }, formats);
        if (formats.table) {
            // Remove newline in delta insert operations since table cells don't support newline
            result = result.reduce((newDelta, op) => {
                const insert = op.insert;
                if (typeof insert === 'string') {
                    if (insert === '\n') {
                        // Ignore line breaks and block formats
                    } else {
                        newDelta.insert(insert.replace(/\n/g, ' '), op.attributes);
                    }
                } else {
                    newDelta.push(op);
                }

                return newDelta;
            }, new Delta());
        }
        return result;
    }

    _convert({ html, text }: { html?: string; text?: string; }, formats: Record<string, unknown> = {}): Delta {
        if (formats[CodeBlock.blotName]) {
            return new Delta().insert(text || '', {
                [CodeBlock.blotName]: formats[CodeBlock.blotName],
            });
        }
        if (!html) {
            return new Delta().insert(text || '', formats);
        }
        const delta = this.convertHTML(html, formats);
        // Remove trailing newline
        if (this.deltaEndsWith(delta, '\n') &&
                (delta.ops[delta.ops.length - 1].attributes == null || formats.table)) {
            return delta.compose(new Delta().retain(delta.length() - 1).delete(1));
        }
        return delta;
    }

    /**
     * Convert pasted HTML into Delta.
     * @param html HTML.
     * @returns The result delta object
     */
    convertHTML(html: string, formats: Record<string, unknown> = {}): Delta {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        this.normalizeHTML(doc);
        const container = doc.body;
        const service = getQuireService(this.quill.root);
        const result = service.convertHTML(container.innerHTML, formats, html);
        if (result != null) {
            return restoreStyles(this.quill, new Delta(JSON.parse(result)), container);
        }
        return super.convertHTML(html);
    }

    /**
     * Convert pasted text into Delta.
     * @param text Text.
     * @param formats Applied formats.
     * @param range Selection.
     * @returns The result delta object 
     *          and a flag indicating whether the selection should be replaced
     */
    convertText(text?: string, formats: Record<string, unknown> = {}, range?: Range): [Delta, boolean] {
        const selLen = range?.length ?? 0;
        // Select text and paste URL to apply link
        if (selLen > 0 && text?.match(/^https?:\/\/\S+/)) {
            return [
                new Delta().retain(selLen, {link: text}),
                false,
            ];
        }

        if (formats.table) {
            // Remove newline in delta insert operations since table cells don't support newline
            text = text?.replace(/\n/g, ' ');
        }

        const service = getQuireService(this.quill.root);
        const result = service.convertText(text ?? '', formats);
        if (result != null) {
            return [new Delta(JSON.parse(result)), true];
        }

        return [
            new Delta().insert(text || '', formats),
            true,
        ];
    }

    private removeTrailingNewline(delta: Delta): Delta {
        const len = delta.ops.length;
        if (len === 0)
            return delta;

        const lastOp = delta.ops[len - 1];
        if (lastOp
                && typeof lastOp.insert === 'string'
                && lastOp.insert.endsWith('\n')
                && lastOp.attributes == null) {
            // If the last character is a newline, remove it
            const newLength = lastOp.insert.length - 1;
            if (newLength === 0) {
                delta.ops.pop();
            } else {
                lastOp.insert = lastOp.insert.slice(0, -1);
            }
        }
        return delta;
    }

    deltaEndsWith(delta: Delta, text: string) {
        let endText = '';
        for (
          let i = delta.ops.length - 1;
          i >= 0 && endText.length < text.length;
          --i // eslint-disable-line no-plusplus
        ) {
          const op = delta.ops[i];
          if (typeof op.insert !== 'string') break;
          endText = op.insert + endText;
        }
        return endText.slice(-1 * text.length) === text;
    }
}