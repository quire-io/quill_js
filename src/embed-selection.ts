import { EmbedBlot } from 'parchment';
import Quill from 'quill/core/quill';
import Module from 'quill/core/module';
import { type Range } from 'quill/core/selection';
import { TableCell } from 'quill/formats/table';
import * as c from './custom-blots';

const SELECTED = 'ql-embed-selected';
const BLOTS = [c.ImageBlot.blotName, c.EmbedLinkBlot.blotName, c.ChartBlot.blotName];

/** zkoss/boeneo#20801: selects an image, file or chart alone in its line, to delete it with the line. */
export class EmbedSelection extends Module {
    declare quill: Quill;

    private marked: Element | null = null;

    constructor(quill: Quill, options: Record<string, never>) {
        super(quill, options);
        quill.on(Quill.events.EDITOR_CHANGE, () => this.syncMark());
    }

    /**
     * Selects the element in the line above the caret, or below if forward.
     * Returns false if there is none.
     */
    selectNext(index: number, forward: boolean): boolean {
        const start = index + (forward ? 1 : -2);
        if (start < 0 || this.elementAt(start) == null) return false;

        this.quill.setSelection(start, 1, Quill.sources.USER);
        return true;
    }

    isSelected({ index, length }: Range): boolean {
        return length === 1 && this.elementAt(index) != null;
    }

    /** Returns false if the range isn't an element. */
    deleteSelected(range: Range): boolean {
        if (!this.isSelected(range)) return false;

        const { index } = range;
        const isLastLine = index + 2 >= this.quill.getLength();
        this.quill.deleteText(index, isLastLine ? 1 : 2, Quill.sources.USER);
        this.quill.setSelection(index, Quill.sources.SILENT);
        return true;
    }

    private elementAt(index: number): Element | null {
        const [line, offset] = this.quill.getLine(index);
        if (line == null || line instanceof TableCell || offset !== 0 || line.length() !== 2) return null;

        const [leaf] = this.quill.getLeaf(index + 1);
        return leaf instanceof EmbedBlot && BLOTS.includes(leaf.statics.blotName) ? leaf.domNode as Element : null;
    }

    private syncMark(): void {
        const [range] = this.quill.selection.getRange();
        const element = range?.length === 1 ? this.elementAt(range.index) : null;
        if (element === this.marked) return;

        this.marked?.classList.remove(SELECTED);
        element?.classList.add(SELECTED);
        this.marked = element;
    }
}
