import { SpanKind } from '@this/output';

import { LinePart } from '#p/LinePart';
import { PartCursor } from '#p/PartCursor';

/** @typedef {import('#x/Style').Style} Style */

/**
 * One line of a rendering in progress, for `AnsiRenderer`: its parts and its
 * column count.
 */
export class RenderedLine {
  /** @type {Array<LinePart>} The parts, in order. */
  parts = [];

  /** @type {number} The columns of text so far. */
  columns = 0;

  /**
   * Adds a part.
   *
   * @param {SpanKind} kind The kind.
   * @param {Style} style The style.
   * @param {string} text The text.
   */
  add(kind, style, text) {
    this.#addPart(new LinePart(kind, style, text));
  }

  /**
   * Wraps this line at a width: cuts it into lines of at most that many
   * columns, at cell boundaries, a part which straddles a cut becoming a
   * part of each line. Each line but the last ends with the continuation
   * marker, which takes one column of it; each line but the first begins
   * with the hanging indent, a run of spaces as wide as this line's own
   * leading indentation, unless fewer than `wrap.minRoom` columns would then
   * remain, in which case there is none. A cell is never split: a two-column
   * cell which would straddle a cut moves whole to the next line, leaving the
   * line before it a column short. Gives a line within the width as is. The
   * lines are made as they are asked for, so that a caller which passes each
   * on before asking for the next holds one at a time, however many there
   * are.
   *
   * @param {number} width The width: an integer of at least 3, or
   *   `Infinity`.
   * @param {{ continuation: Style, indent: Style, marker: string,
   *   minRoom: number }} wrap How to wrap: the styles for the marker and the
   *   hanging indent, the marker's text (one column wide), and the fewest
   *   columns a line may be left with after a hanging indent, at least 3.
   *   With the width and `minRoom` each at least 3, every continued piece
   *   has room for the marker and two more columns, and no cell is wider
   *   than two, so each piece takes some text and the wrapping ends.
   * @yields {RenderedLine} Each line, in order.
   */
  *wrapped(width, wrap) {
    if (this.columns <= width) {
      yield this;
      return;
    }

    const first   = this.parts[0];
    const hangFor = (first.kind === SpanKind.INDENT) ? first.columns : 0;
    const hang    = ((width - hangFor) < wrap.minRoom) ? 0 : hangFor;
    const rest    = new PartCursor(this.parts, this.columns);
    let   leading = true;

    for (;;) {
      const line = new RenderedLine();

      if (!leading && (hang > 0)) {
        line.#addPart(
          new LinePart(SpanKind.INDENT, wrap.indent, ' '.repeat(hang)));
      }

      const room = width - line.columns;

      if (rest.columns <= room) {
        // Everything left fits: this is the last line, with no marker.
        line.#addParts(rest.takeAll());
        yield line;
        return;
      }

      // More follows, so the line ends with the marker, which takes a
      // column of the room.
      line.#addParts(rest.take(room - 1));
      line.#addPart(
        new LinePart(SpanKind.CONTINUATION, wrap.continuation, wrap.marker));
      yield line;
      leading = false;
    }
  }

  /**
   * Adds parts.
   *
   * @param {Array<LinePart>} parts The parts.
   */
  #addParts(parts) {
    for (const part of parts) {
      this.#addPart(part);
    }
  }

  /**
   * Adds a part, skipping one with no text. (A part of zero columns but
   * some text, such as a zero-width joiner on its own, is kept: it takes no
   * room but is still written.)
   *
   * @param {LinePart} part The part.
   */
  #addPart(part) {
    if (part.text !== '') {
      this.parts.push(part);
      this.columns += part.columns;
    }
  }

  static {
    Object.freeze(this);
  }
}
