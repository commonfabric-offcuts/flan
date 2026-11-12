/**
 * Text gathered from many pieces, held in memory in proportion to its length
 * however small the pieces: we gather the pieces in an array of fixed length,
 * join them into one string, a chunk, each time they fill it or come to
 * {@link #CHUNK_LENGTH} code units, and append the chunks to one another
 * when the text is asked for. A long piece is a chunk of its own. An engine
 * holds the result of appending many pieces to a string with `+=` as a node
 * per append until the string is read (on V8 14.6, Node 26, 32 bytes each),
 * which for text of small pieces is several times the text itself;
 * `TextSink` appends with `+=` while its text is short, and gathers the rest
 * of a long text with an instance of this class.
 *
 * Like `@this/lexer`'s `TextBuilder`, an instance is a stateful handle, not a
 * piece of data, so it is not frozen.
 */
export class TextChunks {
  /** @type {Array<string>} The chunks so far, before {@link #pieces}. */
  #chunks;

  /**
   * @type {Array<string>} The pieces added since the last chunk, in its
   * first {@link #count} slots.
   */
  #pieces;

  /** @type {number} How many pieces there are in {@link #pieces}. */
  #count = 0;

  /** @type {number} The length of the text so far. */
  #length;

  /** @type {number} The length of {@link #chunks}, taken together. */
  #chunksLength;

  /**
   * Constructs an instance.
   *
   * @param {string} text The text to start with, the first chunk.
   */
  constructor(text) {
    this.#chunks       = [text];
    this.#pieces       = new Array(TextChunks.#CHUNK_PIECES);
    this.#length       = text.length;
    this.#chunksLength = text.length;
  }

  //
  // Instance members
  //

  /** @returns {number} The length of the text so far. */
  get length() {
    return this.#length;
  }

  /**
   * @returns {string} The text so far: every piece added, in order. We
   * append the chunks to one another with `+`, so that the text is a node
   * per chunk until it is read, and is copied once, when it is read, rather
   * than once here and again when it is read.
   */
  get text() {
    this.#endChunk();

    const chunks = this.#chunks;
    let   result = chunks[0];

    for (let i = 1; i < chunks.length; i++) {
      result += chunks[i];
    }

    return result;
  }

  /**
   * Adds a piece.
   *
   * @param {string} piece The piece.
   */
  add(piece) {
    if (piece.length >= TextChunks.#LONG_LENGTH) {
      // Long enough to be a chunk of its own, uncopied.
      this.#endChunk();
      this.#chunks.push(piece);
      this.#length       += piece.length;
      this.#chunksLength  = this.#length;
      return;
    }

    const count  = this.#count + 1;
    const length = this.#length + piece.length;

    this.#pieces[count - 1] = piece;
    this.#count             = count;
    this.#length            = length;

    if ((count === TextChunks.#CHUNK_PIECES)
        || ((length - this.#chunksLength) >= TextChunks.#CHUNK_LENGTH)) {
      this.#endChunk();
    }
  }

  /**
   * Joins the pieces added since the last chunk, if there are any, into a
   * chunk.
   */
  #endChunk() {
    const count = this.#count;

    if (count === 0) {
      return;
    }

    const pieces = this.#pieces;

    this.#chunks.push((count === TextChunks.#CHUNK_PIECES)
      ? pieces.join('')
      : pieces.slice(0, count).join(''));
    this.#count        = 0;
    this.#chunksLength = this.#length;
  }

  //
  // Static members
  //

  /**
   * @type {number} About how long, in UTF-16 code units, each chunk is:
   * enough that a join's fixed cost is small, and few enough that the
   * pieces waiting to be joined stay few.
   */
  static #CHUNK_LENGTH = 16 * 1024;

  /**
   * @type {number} The most pieces we gather before joining them into a
   * chunk, which is the length of the array they are gathered in: made once
   * per instance, so that it is not grown as the pieces come.
   */
  static #CHUNK_PIECES = 4096;

  /**
   * @type {number} The length from which a piece is long: made a chunk of
   * its own rather than gathered, since a chunk for it costs a small
   * fraction of its size, and a copy of it would not.
   */
  static #LONG_LENGTH = 1024;

  static {
    Object.freeze(this);
  }
}
