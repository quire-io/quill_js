import { Attributor, Scope } from 'parchment';
import { isWidth } from '../table-widths';

/** zkoss/boeneo#20597: the width in px of the cell's column, on every cell of it. */
class ColWidthAttributor extends Attributor {
    canAdd(node: HTMLElement, value: unknown): boolean {
        return super.canAdd(node, value) && isWidth(value);
    }

    // As an integer, or the content never equals the one saved
    value(node: HTMLElement): number | undefined {
        const width = Number(node.getAttribute(this.keyName));
        return isWidth(width) ? width : undefined;
    }
}

const ColWidth = new ColWidthAttributor('col-width', 'data-col-width', {
    scope: Scope.BLOCK,
});

export default ColWidth;
