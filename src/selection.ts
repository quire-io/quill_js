import Emitter, { type EmitterSource } from 'quill/core/emitter';
import Selection, { Range } from 'quill/core/selection';

type Direction = 'forward' | 'backward';

function clampOffset(node: Node | null, offset: number): number {
  if (node == null)
    return offset;

  const max = node.nodeType === Node.TEXT_NODE ?
    (node as Text).length : node.childNodes.length;
  return Math.max(0, Math.min(offset, max));
}

// Quill's constructor hard-wires `new Selection`, so patch the class.
// The DOM may change between rangeToNative and setStart (e.g. root.focus()
// handlers), which throws IndexSizeError: retry on the live DOM, clamped.
// setRange only: Quill's own restore (setNativeRange) relies on failing after an embed.
function applyRange(selection: Selection, range: Range, force = false): void {
  const [startNode, startOffset, endNode, endOffset] = selection.rangeToNative(range);
  try {
    selection.setNativeRange(startNode, startOffset, endNode, endOffset, force);
  } catch (e) {
    if (!(e instanceof DOMException) || e.name !== 'IndexSizeError')
      throw e;

    const [sn, so, en, eo] = selection.rangeToNative(range);
    selection.setNativeRange(sn, clampOffset(sn, so), en, clampOffset(en, eo), force);
  }
}

Selection.prototype.setRange = function (this: Selection, range: Range | null,
    force: boolean | EmitterSource = false, source: EmitterSource = Emitter.sources.API): void {
  if (typeof force === 'string') {
    source = force;
    force = false;
  }

  if (range == null) {
    this.setNativeRange(null);
  } else {
    // Silent: Quill puts the selection back after a change, e.g. a remote edit
    const backward = source === Emitter.sources.SILENT && getDirection(this) === 'backward';
    applyRange(this, range, force);
    if (backward)
      setDirection('backward');
  }
  this.update(source);
} as typeof Selection.prototype.setRange;

/**
 * Firefox selects table cells with a range for each, and texts elsewhere with Ctrl too.
 * It's the pressed cell only if the table isn't displayed as one, as in the app.
 */
export function isCellRanges(native: globalThis.Selection | null): boolean {
  return native != null && native.rangeCount > 0 && Array.from({ length: native.rangeCount },
    (_, i) => native.getRangeAt(i)).every(({ startContainer, startOffset, endContainer, endOffset }) =>
    startContainer.nodeName === 'TR' && startContainer === endContainer && endOffset === startOffset + 1);
}

const { getNativeRange } = Selection.prototype;
Selection.prototype.getNativeRange = function (this: Selection) {
  const native = document.getSelection();
  if (!isCellRanges(native))
    return getNativeRange.call(this);

  const { startContainer, startOffset } = native.getRangeAt(0);
  const last = native.getRangeAt(native.rangeCount - 1);
  const cell = last.startContainer.childNodes[last.startOffset] ?? last.endContainer;
  const range = document.createRange();
  range.setStart(startContainer, startOffset);
  // Its end is the start of the next cell
  range.setEnd(cell, cell.lastChild?.nodeName === 'BR' ? 0 : cell.childNodes.length);
  return this.normalizeNative(range);
};

// Quill re-adds the selection after DOM changes with addRange, which has no
// direction: shift+arrows would then move the wrong end.
const { setNativeRange } = Selection.prototype;
Selection.prototype.setNativeRange = function (this: Selection, startNode: Node | null,
    startOffset?: number, endNode = startNode, endOffset = startOffset, force = false): void {
  const current = startNode == null ? null : this.getNativeRange();
  const isSame = current != null
    && current.start.node === startNode && current.start.offset === startOffset
    && current.end.node === endNode && current.end.offset === endOffset;
  // Firefox: re-adding it would turn the cells into text, and end the drag
  if (isSame && !force && isCellRanges(document.getSelection())) return;

  const direction = isSame ? getDirection(this) : null;
  setNativeRange.call(this, startNode, startOffset, endNode, endOffset, force);
  if (direction != null)
    setDirection(direction);
};

/** Returns null if the selection is collapsed, elsewhere, or has no direction. */
export function getDirection(selection: Selection): Direction | null {
  const native = document.getSelection();
  if (native == null || native.isCollapsed || native.direction === 'none'
      || !selection.root.contains(native.anchorNode))
    return null;

  const { startContainer, startOffset } = native.getRangeAt(0);
  return native.anchorNode === startContainer && native.anchorOffset === startOffset ?
    'forward' : 'backward';
}

function setDirection(direction: Direction): void {
  const native = document.getSelection();
  if (native == null || native.rangeCount === 0 || native.isCollapsed || native.direction === direction)
    return;

  const { startContainer, startOffset, endContainer, endOffset } = native.getRangeAt(0);
  if (direction === 'backward')
    native.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
  else
    native.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
}

/** Selects from anchor to focus natively, without updating Quill's selection. */
export function selectNative(selection: Selection, anchor: number, focus: number): void {
  const isSplit = isCellRanges(document.getSelection());
  applyRange(selection, new Range(Math.min(anchor, focus), Math.abs(focus - anchor)), isSplit);
  setDirection(focus < anchor ? 'backward' : 'forward');
}
