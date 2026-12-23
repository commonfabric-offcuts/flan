import { FlanRuntimeError } from '@this/error';
import { FlanText } from '@this/text-syntax';
import { StringUtil } from '@this/util';

/**
 * @typedef {{ start: number, length: number }} TextSpan The position part of
 * a node's span, as `@this/flan-ast` defines it: the start and length in code
 * points.
 */

/**
 * The text of a Flan source as it is parsed, kept for the parse alone, so
 * that the parser can give each node its span (see the manual's page on Flan
 * AST types): the node's start and length in code points. (The source's
 * path goes in the root's span alone, from which the other nodes inherit
 * it.) The stream the parser reads positions text in UTF-16 code units;
 * this turns a range of those into a span. A source given as chunks is
 * passed through {@link #chunksOf}, which keeps each chunk as the stream
 * takes it. Nothing here outlives the parse: the AST keeps only the spans.
 */
export class SourceText {
  /** @type {string} The text taken so far. */
  #text = '';

  /**
   * @type {Array<number>} The index of every unit in {@link #text} up to
   * {@link #scanned} which is not a code point more, in order: a surrogate
   * pair's second unit, or a mark (see `FlanText`).
   */
  #extraUnits = [];

  /** @type {number} How much of {@link #text} has been scanned for pairs. */
  #scanned = 0;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Takes the source, and gives what the parser's stream is to read: the
   * same text, which this instance keeps as the stream reads it.
   *
   * @param {string|Iterator<string>} source The source: the text, or its
   *   chunks.
   * @returns {string|Iterator<string>} What the stream is to read.
   */
  chunksOf(source) {
    if (typeof source === 'string') {
      this.#text = source;
      return source;
    } else if ((typeof source?.next) !== 'function') {
      // Not a source; the stream reports it as such.
      return source;
    }

    return this.#teeOf(source);
  }

  /**
   * Gets the span of the text from one position to another, less any
   * whitespace (of Flan's, which is ASCII) at its start and end.
   *
   * @param {number} start The start, in UTF-16 code units.
   * @param {number} end The end (exclusive), likewise.
   * @returns {TextSpan} The span.
   */
  spanOf(start, end) {
    const text = this.#text;
    let   from = start;
    let   to   = Math.max(from, Math.min(end, text.length));

    while ((from < to) && SourceText.#isWhitespace(text.charCodeAt(from))) {
      from++;
    }

    while ((from < to) && SourceText.#isWhitespace(text.charCodeAt(to - 1))) {
      to--;
    }

    const cpFrom = this.#codePointsBefore(from);

    return Object.freeze({
      start:  cpFrom,
      length: this.#codePointsBefore(to) - cpFrom
    });
  }

  /**
   * Gets the position of a code point, the inverse of a span's counting:
   * the position, in UTF-16 code units, at which the text's code point of a
   * given index starts.
   *
   * @param {number} index The code point's index.
   * @returns {number} The position.
   */
  positionOf(index) {
    this.#scanTo(this.#text.length);

    // Each extra unit before the position is one beyond the count.
    const ends = this.#extraUnits;
    let   k    = 0;

    while ((k < ends.length) && (ends[k] <= index + k)) {
      k++;
    }

    return index + k;
  }

  /**
   * Gets the text from a position on.
   *
   * @param {number} position The position, in UTF-16 code units.
   * @returns {string} The text.
   */
  textFrom(position) {
    return this.#text.slice(position);
  }

  /**
   * Counts the code points before a position.
   *
   * @param {number} position The position, in UTF-16 code units.
   * @returns {number} The count.
   */
  #codePointsBefore(position) {
    this.#scanTo(position);

    // The number of extra units below `position`, by binary search.
    const ends = this.#extraUnits;
    let   lo   = 0;
    let   hi   = ends.length;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;

      if (ends[mid] < position) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    return position - lo;
  }

  /**
   * Scans the text for surrogate pairs and marks, through a position.
   *
   * @param {number} position The position, in UTF-16 code units.
   */
  #scanTo(position) {
    const text = this.#text;
    const end  = Math.min(position + 1, text.length);

    for (let i = Math.max(this.#scanned, 1); i < end; i++) {
      const code = text.charCodeAt(i);

      if (((code >= 0xdc00) && (code <= 0xdfff)) || (code === 0xffff)) {
        const prev = text.charCodeAt(i - 1);

        if ((prev >= 0xd800) && (prev <= 0xdbff)
            && FlanText.startsClosing(text.slice(i))) {
          this.#extraUnits.push(i);
        }
      }
    }

    this.#scanned = Math.max(this.#scanned, end);
  }

  /**
   * Passes chunks through, keeping each. The text kept is one string, so it
   * is held to the bound on strings: a source longer than that is the error
   * any text read as one string is (see `limits.md`), raised before the chunk
   * that would pass the bound is kept or read.
   *
   * @param {Iterator<string>} chunks The chunks.
   * @yields {string} Each chunk.
   * @throws {FlanRuntimeError} Thrown if the text would be longer than
   *   `StringUtil.MAX_LENGTH`.
   */
  *#teeOf(chunks) {
    const max = StringUtil.MAX_LENGTH;

    for (;;) {
      const { done, value } = chunks.next();

      if (done) {
        return;
      } else if ((typeof value === 'string')
          && ((this.#text.length + value.length) > max)) {
        throw FlanRuntimeError.textTooLong(max);
      }

      this.#text += value;
      yield value;
    }
  }

  //
  // Static members
  //

  /**
   * Indicates whether a code unit is one of Flan's whitespace characters.
   *
   * @param {number} unit The code unit.
   * @returns {boolean} `true` iff it is.
   */
  static #isWhitespace(unit) {
    return (unit === 0x20) || (unit === 0x0a) || (unit === 0x0d)
      || (unit === 0x09);
  }

  static {
    Object.freeze(this);
  }
}
