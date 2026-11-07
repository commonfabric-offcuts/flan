import { FabrivalInternalError } from '@this/error';

/**
 * The part of a `CharStream` that answers "where is this?": what turns an
 * absolute position in the text into a line and column, for a syntax error.
 * It is the one thing that differs between the two ways of reading (the
 * `errors` read option): `LineColumnLocator` for located errors and
 * `MinimalLocator` for minimal ones. The stream itself tracks nothing but
 * positions, and calls a locator only at value boundaries, when it lets text
 * go, and when an error is being constructed, never per character or per
 * token, so that well-formed text reads at the same speed either way.
 *
 * @interface
 */
export class IntfLocator {
  /**
   * Notes that a top-level value starts at a position: no location before it
   * will be asked for again.
   *
   * @param {number} position_unused The absolute position.
   */
  beginValue(position_unused) {
    throw FabrivalInternalError.abstractMethod('beginValue');
  }

  /**
   * Takes text the stream is letting go of: the next run of the text, in
   * order, starting where the previous discarded run ended (at position `0`
   * for the first).
   *
   * @param {string} text_unused The text.
   */
  discard(text_unused) {
    throw FabrivalInternalError.abstractMethod('discard');
  }

  /**
   * Gets the line and column of a position at or after the start of the
   * current value, given the text the stream still holds.
   *
   * @param {number} position_unused The absolute position.
   * @param {string} buffer_unused The stream's buffered text, which runs from
   *   just after the text discarded so far.
   * @returns {?{ line: number, column: number }} The line and column, or
   *   `null` if this locator does not locate.
   */
  lineColumnAt(position_unused, buffer_unused) {
    throw FabrivalInternalError.abstractMethod('lineColumnAt');
  }

  /**
   * Gets the text from a position at or after the start of the current value
   * through the end of the given text the stream still holds, if this
   * locator keeps the text it would need to locate positions there.
   *
   * @param {number} position_unused The absolute position.
   * @param {string} buffer_unused The stream's buffered text, up to the end
   *   wanted.
   * @returns {?string} The text, or `null` if this locator keeps none.
   */
  textFrom(position_unused, buffer_unused) {
    throw FabrivalInternalError.abstractMethod('textFrom');
  }

  static {
    Object.freeze(this);
  }
}
