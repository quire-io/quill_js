import hljs from 'highlight.js';
import Quill, { type QuillOptions } from 'quill';
import Inline from 'quill/blots/inline';
import * as c from './custom-blots';
import QuireTheme from './custom-blots/quite-theme';
import { bindings, KeyboardExt } from './keyboard-bindings';
import { ClipboardExt } from './clipboard-matchers';
import SyntaxExt from './syntax';
import { QuireQuillService}  from './service/quire';

import 'highlight.js/styles/atom-one-dark.css';
import '../quill-quire.css';
import { QuillCursorsExt } from './cursors';
import './selection';
import { ColumnResize } from './column-resize';
import { EmbedSelection } from './embed-selection';
import { InputExt } from './input';
import { TableExt } from './table';

// BlockBlot.tagName = 'div';
// Quill.register(BlockBlot);

export interface QuillWithOptions extends Quill {
  service?: QuireQuillService;
}

Inline.order = [
    'cursor',
    'inline', // Must be lower
    'underline',
    'strike',
    'italic',
    'bold',
    'script',
    'link',
    'image',
    'code', // Must be higher
];

Quill.register({
    'attributors/style/color': c.ColorClass,
    'attributors/style/size': c.SizeClass,

    'blots/text': c.TextBlot,

    'formats/autolink': c.AutolinkBlot,
    'formats/chart': c.ChartBlot,
    'formats/code': c.CodeBlot,
    'formats/embed': c.EmbedLinkBlot,
    'formats/formula': c.FormulaBlot,
    'formats/image': c.ImageBlot,
    'formats/divider': c.DividerBlot,
    'formats/email': c.EmailBlot,
    'formats/style': c.StyleBlot,
    'formats/link': c.LinkBlot,
    'formats/loading-image': c.LoadingImage,
    'formats/mention': c.MentionBlot,
    'formats/phone': c.PhoneBlot,
    'formats/refer': c.ReferBlot,
    'formats/nested-blockquote': c.NestedBlockquoteBlot,
    'formats/blockquote': c.BlockquoteBlot,
    'formats/line': c.SoftBreak,
    'formats/skill': c.SkillBlot,
    'formats/color': c.ColorClass,
    'formats/size': c.SizeClass,
    'formats/col-width': c.ColWidth,
    'formats/table-container': c.TableBlot,

    'themes/quire': QuireTheme,

    'modules/clipboard': ClipboardExt,
    'modules/keyboard': KeyboardExt,
    'modules/syntax': SyntaxExt,
    'modules/cursors': QuillCursorsExt,
    'modules/column-resize': ColumnResize,
    'modules/embed-selection': EmbedSelection,
    'modules/input': InputExt,
    'modules/table': TableExt,
}, true);

const CORE_FORMATS = ['block', 'break', 'cursor', 'inline', 'scroll', 'text'];

const QUIRE_FORMATS = [
    ...CORE_FORMATS,

    // see https://github.com/slab/quill/tree/d5efd42de7857ee25fcf16446d81a96a38ff1bca/packages/quill/src/formats
    'align',
    'blockquote',
    'bold',
    'code',
    'code-block',
    'code-token',
    'header',
    'image',
    'indent',
    'italic',
    'link',
    'list',
    'strike',
    'table',
    'underline',

    // Quire-flavor Markdown
    'color',
    'size',
    c.AutolinkBlot.blotName,
    c.ChartBlot.blotName,
    c.EmbedLinkBlot.blotName,
    c.FormulaBlot.blotName,
    c.DividerBlot.blotName,
    c.EmailBlot.blotName,
    c.StyleBlot.blotName,
    c.MentionBlot.blotName,
    c.PhoneBlot.blotName,
    c.ReferBlot.blotName,
    c.SkillBlot.blotName, // The Quire AI chat's skill picked
    c.NestedBlockquoteBlot.blotName,
    c.SoftBreak.blotName,
    c.LoadingImage.blotName, // Uploading image placeholder
    c.ColWidth.attrName,
];

export function createQuill(
    container: HTMLElement | string,
    options?: QuillOptions,
    formats?: string[]
): Quill {
    let modules = options?.modules ?? {};
    return applyQuillWorkarounds(new Quill(container, {
        ...options,
        modules: {
            ...modules,
            toolbar: 'toolbar' in modules ? modules.toolbar : false,
            uploader: 'uploader' in modules ? modules.uploader : false,
            table: 'table' in modules ? modules.table : true,
            'column-resize': true,
            'embed-selection': true,
            syntax: 'syntax' in modules ? modules.syntax : { hljs },
            keyboard: 'keyboard' in modules ? modules.keyboard : { bindings },
            clipboard: 'clipboard' in modules ? modules.clipboard : {},
        },
        formats: formats ?? QUIRE_FORMATS,
    }));
}

function applyQuillWorkarounds(quill: Quill): Quill {
    // https://github.com/slab/quill/issues/4507
    quill.on(Quill.events.COMPOSITION_START, () => {
        quill.root.dataset.placeholder = '';
    });
    quill.on(Quill.events.COMPOSITION_END, () => {
        quill.root.dataset.placeholder = quill.options.placeholder;
    });
    return quill;
}