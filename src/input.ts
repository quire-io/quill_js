import type Quill from 'quill/core/quill';
import { type Range } from 'quill/core/selection';
import Input from 'quill/modules/input';
import type { TableExt } from './table';

// @ts-expect-error replaceText is private in Quill
export class InputExt extends Input {
    declare quill: Quill;

    // Typing, IME and dictation over a selection all come here
    replaceText(range: Range, text = ''): boolean {
        const table = this.quill.getModule('table') as TableExt | undefined;
        // @ts-expect-error private in Quill
        return table?.replaceSelection(range, text) || super.replaceText(range, text);
    }
}
