import { MessageText } from '@this/text-syntax';

/** @typedef {import('#x/FlanRuntimeError').ErrorSpan} ErrorSpan */

/**
 * The text of where a span is, as error messages give it (see the manual's
 * errors page): with the program's source text, by lines and columns,
 * `<path>:<line>:<column>`, then `-<column>` (or `-<line>:<column>`) for the
 * span's last character if it is longer than one; and without the text, by
 * code points, `<path>@<start>+<length>`, the path as it is but for the
 * characters which are not graphic (see `MessageText.visibleOf()`). It is
 * shared by the hosts, which report errors this way, and by `core:errors`'
 * `locationOf()`.
 */
export class SpanText {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Gets the text of where a span is. With the source text, a span of
   * another source than the path given has none (`null`), as its lines are
   * not that text's; a span without a path is taken to be in it.
   *
   * @param {?string} text The source text, or `null` if it is not to hand.
   * @param {?string} path The source's path, which a span without one is
   *   taken to have, or `null` for none.
   * @param {ErrorSpan} span The span.
   * @returns {?string} The text, or `null` if the span is of another
   *   source than the text's.
   */
  static locationOf(text, path, span) {
    const startIndex = span.start ?? null;
    const length     = span.length ?? 0;
    const given      = span.path ?? path;
    const where      = (given === null) ? null : MessageText.visibleOf(given);
    const prefix     = (where === null) ? '' : where;

    if (text === null) {
      return (startIndex === null)
        ? where
        : `${prefix}@${startIndex}${(length > 0) ? `+${length}` : ''}`;
    } else if ((span.path !== undefined) && (path !== null)
        && (span.path !== path)) {
      return null;
    } else if (startIndex === null) {
      return where;
    }

    const start = SpanText.positionOf(text, startIndex);
    const at    = `${start.line}:${start.column}`;
    const head  = (where === null) ? at : `${where}:${at}`;

    if (length <= 1) {
      return head;
    }

    const end = SpanText.positionOf(text, startIndex + length - 1);

    return (end.line === start.line)
      ? `${head}-${end.column}`
      : `${head}-${end.line}:${end.column}`;
  }

  /**
   * Gets the line and column of a code-point index in a text, both
   * 1-based. A `\r\n` is one line break, as is a lone `\r` or `\n`.
   *
   * @param {string} text The text.
   * @param {number} index The index, in code points.
   * @returns {{ line: number, column: number }} The line and column.
   */
  static positionOf(text, index) {
    let line   = 1;
    let column = 1;
    let count  = 0;
    let prev   = '';

    for (const char of text) {
      if (count === index) {
        break;
      }

      if ((char === '\n') && (prev === '\r')) {
        // The second of a `\r\n`, which with the first is one line break.
      } else if ((char === '\n') || (char === '\r')) {
        line++;
        column = 1;
      } else {
        column++;
      }

      prev = char;
      count++;
    }

    return { line, column };
  }

  static {
    Object.freeze(this);
  }
}
