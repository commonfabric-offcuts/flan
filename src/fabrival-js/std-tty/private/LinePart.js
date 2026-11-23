import { TextWidth } from '@this/text-width';

/** @typedef {import('@this/output').SpanKind} SpanKind */
/** @typedef {import('#x/Style').Style} Style */

/**
 * One part of a line, for `AnsiRenderer`: a span kind, a style, and the text
 * written in it, as the cells the text takes, each a grapheme cluster with its
 * display width.
 */
export class LinePart {
  /** @type {SpanKind} The kind. */
  kind;

  /** @type {Style} The style, possibly empty. */
  style;

  /** @type {string} The text. */
  text;

  /** @type {Array<import('@this/text-width').TextCell>} The text's cells. */
  cells;

  /** @type {number} The columns the text takes. */
  columns;

  /**
   * Constructs an instance.
   *
   * @param {SpanKind} kind The kind.
   * @param {Style} style The style.
   * @param {string} text The text.
   * @param {Array<import('@this/text-width').TextCell>} [cells] The text's
   *   cells, when already known.
   */
  constructor(kind, style, text, cells = TextWidth.cells(text)) {
    this.kind    = kind;
    this.style   = style;
    this.text    = text;
    this.cells   = cells;
    this.columns = cells.reduce((sum, cell) => sum + cell.width, 0);
    Object.freeze(this);
  }

  /**
   * Gets the part holding a run of this part's cells, in this part's kind
   * and style: this part itself when the run is all of its cells.
   *
   * @param {number} start The index of the run's first cell.
   * @param {number} end The index just past the run's last cell.
   * @returns {LinePart} The part.
   */
  slice(start, end) {
    if ((start === 0) && (end === this.cells.length)) {
      return this;
    }

    const cells = this.cells.slice(start, end);
    const text  = cells.map((cell) => cell.text).join('');

    return new LinePart(this.kind, this.style, text, cells);
  }

  static {
    Object.freeze(this);
  }
}
