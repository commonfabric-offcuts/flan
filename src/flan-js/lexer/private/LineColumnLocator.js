import { FlanArgError } from '@this/error';
import { LineTally } from '@this/util';

import { IntfLocator } from '#p/IntfLocator';

/**
 * The locator for located errors (the default, `errors: 'located'`): it works
 * out a line and column only when the stream asks for one, by counting the text
 * from a point whose line and column it has recorded. To be able to, it keeps
 * the text of the current value that the stream has let go of, so memory is
 * bounded by the longest value rather than by the longest token. It counts text
 * before the current value's start once, as the stream lets it go (or as the
 * value start passes it), and then drops it. It counts nothing per character or
 * per token while reading, and for text given as one string (which the stream
 * never lets go of) nothing at all until the stream asks for a location. It
 * then notes the count at regular places on the way, so that however many
 * locations the stream asks for, it goes through the text about once.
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

  /**
   * @type {Array<LineTally>} The counts at places after {@link
   * #countedPosition}, as far as the stream has asked for a location: each is
   * {@link #MARK_SPACING} past the one before, and the first is that far past
   * the counted position.
   */
  #marks = [];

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

  //
  // Instance members
  //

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
      throw FlanArgError.positionNotRetained(position);
    }

    // We count from the last mark at or before the position, making the marks
    // which are not there yet.
    const marks   = this.#marks;
    const spacing = LineColumnLocator.#MARK_SPACING;
    const start   = this.#countedPosition;
    const count   =
      Math.min(Math.floor((position - start) / spacing), marks.length);
    const tally   = ((count === 0) ? this.#tally : marks[count - 1]).copy();
    let   at      = start + (count * spacing);
    let   next    = at + spacing;

    // The stream's pieces start where the discarded ones end.
    let pieceStart = start;

    for (const piece of [...this.#pieces, ...pieces]) {
      const end = Math.min(position, pieceStart + piece.length);

      while (at < end) {
        const to = Math.min(end, next);

        tally.add(((at === pieceStart) && ((to - at) === piece.length))
          ? piece
          : piece.slice(at - pieceStart, to - pieceStart));
        at = to;

        if (at === next) {
          marks.push(tally.copy());
          next += spacing;
        }
      }

      pieceStart += piece.length;
    }

    // Any position past the text buffered so far counts one column per code
    // unit.
    return { line: tally.line, column: tally.column + (position - at) };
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
      throw FlanArgError.positionNotRetained(position);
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

      this.#tally.add(piece);
      this.#countedPosition += piece.length;
      this.#marks            = [];
    }
  }

  //
  // Static members
  //

  /** @type {number} How far each mark is past the one before. */
  static #MARK_SPACING = 4096;

  static {
    Object.freeze(this);
  }
}
