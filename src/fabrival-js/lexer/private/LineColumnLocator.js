import { FabrivalArgumentError } from '@this/error';

import { IntfLocator } from '#p/IntfLocator';
import { LineTally } from '#p/LineTally';

/**
 * The locator for located errors (the default, `errors: 'located'`): it
 * works out a line and column only when one is asked for, by counting the
 * text from a point whose line and column it knows. To be able to, it keeps
 * the text of the current value that the stream has let go of, so memory is
 * bounded by the longest value rather than by the longest token. Text before
 * the current value's start is counted once, as the stream lets it go (or as
 * the value start passes it), and then dropped. Nothing is counted per
 * character or per token while reading, and for text given as one string
 * (which the stream never lets go of) nothing is counted at all until a
 * location is asked for.
 *
 * @implements {IntfLocator}
 */
export class LineColumnLocator {
  /** @type {LineTally} The count through {@link #countedPosition}. */
  #tally = new LineTally();

  /** @type {number} The position up to which {@link #tally} has counted. */
  #countedPosition = 0;

  /**
   * @type {Array<string>} The discarded text from {@link #countedPosition}
   * on, in order, not yet counted.
   */
  #pieces = [];

  /** @type {number} The position at which the current value starts. */
  #valueStart = 0;

  // @defaultConstructor

  /**
   * Notes that a top-level value starts at a position: no location before it
   * will be asked for again.
   *
   * @param {number} position The absolute position.
   */
  beginValue(position) {
    this.#valueStart = position;
    this.#settle();
  }

  /**
   * Takes text the stream is letting go of: the next run of the text, in
   * order.
   *
   * @param {string} text The text.
   */
  discard(text) {
    this.#pieces.push(text);
    this.#settle();
  }

  /**
   * Gets the line and column of a position at or after the start of the
   * current value.
   *
   * @param {number} position The absolute position.
   * @param {string} buffer The stream's buffered text, which runs from just
   *   after the text discarded so far.
   * @returns {{ line: number, column: number }} The line and column.
   */
  lineColumnAt(position, buffer) {
    if (position < this.#countedPosition) {
      throw FabrivalArgumentError.positionNotRetained(position);
    }

    const tally = this.#tally.copy();
    let   at    = this.#countedPosition;

    for (const piece of this.#pieces) {
      const end = Math.min(piece.length, position - at);

      tally.add(piece, 0, end);
      at += end;

      if (at === position) {
        break;
      }
    }

    // The buffer starts where the pieces end.
    tally.add(buffer, 0, position - at);

    return { line: tally.line, column: tally.column };
  }

  /**
   * Gets the text from a position at or after the start of the current value
   * through the end of the given buffered text.
   *
   * @param {number} position The absolute position.
   * @param {string} buffer The stream's buffered text, which runs from just
   *   after the text discarded so far, up to the end wanted.
   * @returns {string} The text.
   */
  textFrom(position, buffer) {
    if (position < this.#countedPosition) {
      throw FabrivalArgumentError.positionNotRetained(position);
    }

    // The pieces run from the counted position; the buffer follows them.
    const text = this.#pieces.join('') + buffer;

    return text.slice(position - this.#countedPosition);
  }

  /**
   * Counts and drops every discarded piece which ends at or before the start
   * of the current value.
   */
  #settle() {
    const pieces = this.#pieces;

    while ((pieces.length !== 0)
        && ((this.#countedPosition + pieces[0].length) <= this.#valueStart)) {
      const piece = /** @type {string} */ (pieces.shift());

      this.#tally.add(piece, 0, piece.length);
      this.#countedPosition += piece.length;
    }
  }

  static {
    Object.freeze(this);
  }
}
