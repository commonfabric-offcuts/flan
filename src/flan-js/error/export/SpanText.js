import { MessageText } from '@this/text-syntax';

/** @typedef {import('#x/FlanRuntimeError').ErrorSpan} ErrorSpan */
/** @typedef {import('#x/LineLocator').LineLocator} LineLocator */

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
   * Gets the text of where a span is. A span whose path is not that of the
   * source text is given as it is without the text, since its lines are not
   * that text's.
   *
   * @param {?LineLocator} locator The locator of places in the source text, or
   *   `null` if the text is not to hand. One locator is best used for every
   *   span in a text.
   * @param {?string} path The source text's path, or `null` to take the span
   *   to be in the text whatever its own path is.
   * @param {ErrorSpan} span The span.
   * @returns {?string} The text, or `null` if the span has neither a start nor
   *   a path.
   */
  static locationOf(locator, path, span) {
    const startIndex = span.start ?? null;
    const length     = span.length ?? 0;
    const given      = span.path ?? null;
    const where      = (given === null) ? null : MessageText.visibleOf(given);

    if (startIndex === null) {
      return where;
    } else if ((locator === null) || ((path !== null) && (given !== path))) {
      return `${where ?? ''}@${startIndex}${(length > 0) ? `+${length}` : ''}`;
    }

    const start = locator.positionOf(startIndex);
    const at    = `${start.line}:${start.column}`;
    const head  = (where === null) ? at : `${where}:${at}`;

    if (length <= 1) {
      return head;
    }

    const end = locator.positionOf(startIndex + length - 1);

    return (end.line === start.line)
      ? `${head}-${end.column}`
      : `${head}-${end.line}:${end.column}`;
  }

  static {
    Object.freeze(this);
  }
}
