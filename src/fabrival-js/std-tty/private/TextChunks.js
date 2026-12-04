import { TextBatcher } from '@this/output';

/**
 * Collector of text made a piece at a time, for `AnsiRenderer`'s whole-text
 * rendering, which holds the text in chunks rather than in its pieces. A
 * rendering writes many short pieces per line (each part's style sequence,
 * its text, the reset sequence, a wrap's marker, a newline), so holding
 * every piece until the end would cost memory in proportion to the number of
 * pieces, several times the text itself for wrapped lines. Instead, the
 * pieces are joined into a chunk once they reach a chunk's length, and only
 * the chunks are held; a piece at least that long is a chunk of its own, as
 * it is, without being copied.
 */
export class TextChunks {
  /** @type {string[]} The finished chunks, in order. */
  #chunks = [];

  /** @type {string[]} The pieces since the last chunk, in order. */
  #pieces = [];

  /** @type {number} The total length of {@link #pieces}. */
  #length = 0;

  /** @type {number} The length at which pieces are joined into a chunk. */
  #chunkLength;

  /**
   * Constructs an instance.
   *
   * @param {number} [chunkLength] The length at which pieces are joined into
   *   a chunk.
   */
  constructor(chunkLength = TextChunks.DEFAULT_CHUNK_LENGTH) {
    this.#chunkLength = chunkLength;
  }

  //
  // Instance members
  //

  /**
   * Adds a piece of text, after the ones added before it.
   *
   * @param {string} text The piece.
   */
  add(text) {
    if (text.length >= this.#chunkLength) {
      this.#endChunk();
      this.#chunks.push(text);
      return;
    }

    this.#pieces.push(text);
    this.#length += text.length;

    if (this.#length >= this.#chunkLength) {
      this.#endChunk();
    }
  }

  /**
   * Gets the text added so far, whole.
   *
   * @returns {string} The text.
   */
  text() {
    this.#endChunk();

    const chunks = this.#chunks;

    return (chunks.length === 1) ? chunks[0] : chunks.join('');
  }

  /**
   * Joins the pieces since the last chunk into a chunk, if there are any.
   */
  #endChunk() {
    const pieces = this.#pieces;

    if (pieces.length !== 0) {
      this.#chunks.push((pieces.length === 1) ? pieces[0] : pieces.join(''));
      this.#pieces = [];
      this.#length = 0;
    }
  }

  //
  // Static members
  //

  /** @type {number} The default length at which pieces become a chunk. */
  static DEFAULT_CHUNK_LENGTH = TextBatcher.DEFAULT_LENGTH;

  static {
    Object.freeze(this);
  }
}
