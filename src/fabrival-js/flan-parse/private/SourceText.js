import { FabrivalArgumentError } from '@this/error';

/**
 * @typedef {{ path: string, start: number, length: number }} FlanSpan A
 * node's span, as `@this/flan-ast` defines it.
 */

/**
 * The text of a Flan source as it is parsed, kept for the parse alone, so
 * that the parser can give each node its span (see the manual's page on Flan
 * AST types): the source's path, and the node's start and length in code
 * points. The stream the parser reads positions text in UTF-16 code units;
 * this turns a range of those into a span. A source given as chunks is
 * passed through {@link #chunksOf}, which keeps each chunk as the stream
 * takes it. Nothing here outlives the parse: the AST keeps only the spans.
 */
export class SourceText {
  /** @type {?string} The path, or `null` if there is none. */
  #path;

  /** @type {string} The text taken so far. */
  #text = '';

  /**
   * @type {Array<number>} The index of every surrogate pair's second unit
   * in {@link #text} up to {@link #scanned}, in order.
   */
  #pairEnds = [];

  /** @type {number} How much of {@link #text} has been scanned for pairs. */
  #scanned = 0;

  /**
   * Constructs an instance.
   *
   * @param {?string} path The source's path (or other designation), or
   *   `null` for none, in which case nodes get no spans.
   */
  constructor(path) {
    if ((path !== null) && (typeof path !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('path', ['string', 'null']);
    }

    this.#path = path;
  }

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
   * whitespace at its start and end, or `null` if the source has no path.
   *
   * @param {number} start The start, in UTF-16 code units.
   * @param {number} end The end (exclusive), likewise.
   * @returns {?FlanSpan} The span, or `null` if there is no path.
   */
  spanOf(start, end) {
    if (this.#path === null) {
      return null;
    }

    const raw       = this.#text.slice(start, end);
    const trimStart = raw.length - raw.trimStart().length;
    const from      = start + trimStart;
    const to        = Math.max(from, start + raw.trimEnd().length);
    const cpFrom    = this.#codePointsBefore(from);

    return Object.freeze({
      path:   this.#path,
      start:  cpFrom,
      length: this.#codePointsBefore(to) - cpFrom
    });
  }

  /**
   * Counts the code points before a position.
   *
   * @param {number} position The position, in UTF-16 code units.
   * @returns {number} The count.
   */
  #codePointsBefore(position) {
    this.#scanTo(position);

    // The number of pair ends below `position`, by binary search.
    const ends = this.#pairEnds;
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
   * Scans the text for surrogate pairs, through a position.
   *
   * @param {number} position The position, in UTF-16 code units.
   */
  #scanTo(position) {
    const text = this.#text;
    const end  = Math.min(position + 1, text.length);

    for (let i = Math.max(this.#scanned, 1); i < end; i++) {
      const code = text.charCodeAt(i);

      if ((code >= 0xdc00) && (code <= 0xdfff)) {
        const prev = text.charCodeAt(i - 1);

        if ((prev >= 0xd800) && (prev <= 0xdbff)) {
          this.#pairEnds.push(i);
        }
      }
    }

    this.#scanned = Math.max(this.#scanned, end);
  }

  /**
   * Passes chunks through, keeping each.
   *
   * @param {Iterator<string>} chunks The chunks.
   * @yields {string} Each chunk.
   */
  *#teeOf(chunks) {
    for (;;) {
      const { done, value } = chunks.next();

      if (done) {
        return;
      }

      this.#text += value;
      yield value;
    }
  }

  static {
    Object.freeze(this);
  }
}
