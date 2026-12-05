import { TextWidth } from '@this/text-width';

/** @typedef {import('@this/output').SpanKind} SpanKind */
/** @typedef {import('#x/Style').Style} Style */

/**
 * One part of a line, for `AnsiRenderer`: a span kind, a style, the text
 * written in it, and the columns the text takes. The text's cells (its
 * grapheme clusters, each with its display width) are not kept: a part
 * costs memory in proportion to its text, not to its cells, and wrapping
 * walks the cells as it needs them (see `PartCursor`).
 */
export class LinePart {
  /** @type {SpanKind} The kind. */
  kind;

  /** @type {Style} The style, possibly empty. */
  style;

  /** @type {string} The text. */
  text;

  /** @type {number} The columns the text takes. */
  columns;

  /**
   * Constructs an instance.
   *
   * @param {SpanKind} kind The kind.
   * @param {Style} style The style.
   * @param {string} text The text.
   * @param {number} [columns] The columns the text takes, when already
   *   known.
   */
  constructor(kind, style, text, columns = TextWidth.of(text)) {
    this.kind    = kind;
    this.style   = style;
    this.text    = text;
    this.columns = columns;
    Object.freeze(this);
  }

  /**
   * Gets the part holding a stretch of this part's text, in this part's kind
   * and style: this part itself when the stretch is all of its text. The
   * stretch starts and ends at cell boundaries.
   *
   * @param {number} start The index of the stretch's first code unit.
   * @param {number} end The index just past its last code unit.
   * @param {number} columns The columns the stretch takes.
   * @returns {LinePart} The part.
   */
  slice(start, end, columns) {
    if ((start === 0) && (end === this.text.length)) {
      return this;
    }

    return new LinePart(
      this.kind, this.style, this.text.slice(start, end), columns);
  }

  static {
    Object.freeze(this);
  }
}
