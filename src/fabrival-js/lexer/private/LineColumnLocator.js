import { FabrivalArgumentError } from '@this/error';

import { IntfLocator } from '#p/IntfLocator';
import { LineTally } from '#p/LineTally';

/**
 * The locator for located errors (the default, `errors: 'located'`): it works
 * out a line and column only when the stream asks for one, by counting the text
 * from a point whose line and column it has recorded. To be able to, it keeps
 * the text of the current value that the stream has let go of, so memory is
 * bounded by the longest value rather than by the longest token. It counts text
 * before the current value's start once, as the stream lets it go (or as the
 * value start passes it), and then drops it. It counts nothing per character or
 * per token while reading, and for text given as one string (which the stream
 * never lets go of) nothing at all until the stream asks for a location.
 *
 * @implements {IntfLocator}
 */
export class LineColumnLocator {
  /** @type {LineTally} The count through {@link #countedPosition}. */
  #tally;

  /** @type {number} The position up to which {@link #tally} has counted. */
  #countedPosition = 0;

  /**
   * @type {Array<string>} The discarded text from {@link #countedPosition}
   * on, in order, not yet counted.
   */
  #pieces = [];

  /** @type {number} The position at which the current value starts. */
  #valueStart = 0;

  /**
   * Constructs an instance.
   *
   * @param {?{ line: number, column: number, afterCR: boolean }} [origin]
   *   Where the text starts, for a text which continues a longer one (see
   *   `CharStream.optionsFrom()`'s `origin`), or `null` for line 1, column 1.
   */
  constructor(origin = null) {
    this.#tally = (origin === null)
      ? new LineTally()
      : LineTally.startingAt(origin);
  }

  /**
   * Notes that a top-level value starts at a position: from then on, the stream
   * asks for no location before it.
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
   * @param {ReadonlyArray<string>} pieces The text the stream still holds,
   *   which runs from just after the text discarded so far, in pieces, in
   *   order.
   * @returns {{ line: number, column: number }} The line and column.
   */
  lineColumnAt(position, pieces) {
    if (position < this.#countedPosition) {
      throw FabrivalArgumentError.positionNotRetained(position);
    }

    const tally = this.#tally.copy();
    let   at    = this.#countedPosition;

    // The stream's pieces start where the discarded ones end; the last of
    // them is counted up to the position whatever its length.
    const all  = [...this.#pieces, ...pieces];
    const last = all.length - 1;

    for (let i = 0; (i <= last) && (at < position); i++) {
      const piece = all[i];
      const end   =
        (i === last) ? (position - at) : Math.min(piece.length, position - at);

      tally.add(piece, 0, end);
      at += end;
    }

    return { line: tally.line, column: tally.column };
  }

  /**
   * Gets the text from a position at or after the start of the current value
   * through the end of the given text the stream holds.
   *
   * @param {number} position The absolute position.
   * @param {ReadonlyArray<string>} pieces The text the stream still holds,
   *   which runs from just after the text discarded so far up to the end
   *   wanted, in pieces, in order.
   * @returns {string} The text.
   */
  textFrom(position, pieces) {
    if (position < this.#countedPosition) {
      throw FabrivalArgumentError.positionNotRetained(position);
    }

    // The stream's pieces start where the discarded ones end. Only the text
    // from the position on is joined.
    const parts = [];
    let   at    = this.#countedPosition;

    for (const piece of [...this.#pieces, ...pieces]) {
      const end = at + piece.length;

      if (end > position) {
        parts.push((at >= position) ? piece : piece.slice(position - at));
      }

      at = end;
    }

    return parts.join('');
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
