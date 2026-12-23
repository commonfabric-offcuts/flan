import { FlanText } from '@this/text-syntax';

/**
 * Builds a string from pieces appended in order, in time and memory in
 * proportion to its length however many pieces there are: for a tokenizer
 * assembling a token's value from its runs and escapes, of which a long token
 * can have millions. A string node costs several times the size of a short
 * piece, so we gather short pieces and join them in batches, a node per batch,
 * and append a long piece (such as a run that a `CharStream` gives out, which
 * may be millions of characters) as it is, uncopied, a node to itself. The
 * pieces are joined as {@link FlanText} joins text.
 *
 * Gathering and joining cost more per piece than appending to a string, whose
 * string nodes cost nothing until the string is read, so a tokenizer builds a
 * string of a few pieces with `FlanText.join()`, and only one of more than
 * {@link TextBuilder.MIN_PIECES} with an instance of this class.
 *
 * Like a `CharStream`, an instance is a stateful handle, not a piece of data,
 * so it is not frozen.
 */
export class TextBuilder {
  /** @type {string} The text of the pieces joined so far. */
  #text = '';

  /** @type {Array<string>} The short pieces since, not yet joined. */
  #pending = [];

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * @returns {string} The text built so far: every piece appended, in
   * order.
   */
  get text() {
    this.#join();
    return this.#text;
  }

  /**
   * Appends a piece.
   *
   * @param {string} piece The piece.
   */
  add(piece) {
    if (piece.length >= TextBuilder.#LONG_LENGTH) {
      this.#join();
      this.#text = FlanText.join(this.#text, piece);
    } else {
      const pending = this.#pending;

      pending.push(piece);

      if (pending.length === TextBuilder.#BATCH_COUNT) {
        this.#join();
      }
    }
  }

  /**
   * Joins the pending pieces, if any, onto the text.
   */
  #join() {
    const pending = this.#pending;

    if (pending.length !== 0) {
      this.#text    = FlanText.join(this.#text, FlanText.joinAll(pending));
      this.#pending = [];
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} How many short pieces are gathered before they are
   * joined: enough that the joins' own string nodes are a small fraction of
   * the text, few enough that the array of them stays small.
   */
  static #BATCH_COUNT = 1024;

  /**
   * @type {number} How many pieces a string is built from before an
   * instance of this class is worth its cost: below this, appending to a
   * string is faster, and the string nodes it makes are a small, bounded cost.
   */
  static MIN_PIECES = 1024;

  /**
   * @type {number} The length from which a piece is long: appended as it is
   * rather than gathered, since a string node for it is then a small fraction
   * of its size, and a copy of it would not be.
   */
  static #LONG_LENGTH = 256;

  static {
    Object.freeze(this);
  }
}
