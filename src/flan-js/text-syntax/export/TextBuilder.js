import { FlanText } from '#x/FlanText';

/**
 * Builds a text from pieces appended in order, as `FlanText` joins texts, in
 * time and memory in proportion to its length however many pieces there are: a
 * string literal's runs and escapes, say, or an array's elements, of which
 * there can be millions.
 *
 * A string node costs several times the size of a short piece, but nothing else
 * until the string is read, so the first pieces are appended to a string. Past
 * a number of those ({@link TextBuilder.#FEW}) we gather short pieces and join
 * them in batches, a node per batch, and append a long piece (such as a run
 * that a `CharStream` gives out, which may be millions of characters) as it is,
 * uncopied, a node to itself.
 *
 * An instance is a stateful handle, not a piece of data, so it is not frozen.
 */
export class TextBuilder {
  /** @type {string} The text of the pieces joined so far. */
  #text = '';

  /** @type {number} How many pieces have been appended to a string. */
  #count = 0;

  /**
   * @type {string} The end of the text so far, pending pieces and all, which
   * says whether it could have the first part of a split surrogate pair there
   * (see `FlanText.endsOpen()`). It is the last piece, but with what was before
   * it too if it is all `U+FFFF`s, since such a piece leaves the
   * text as open as it was. It is not looked at until the next piece comes, and
   * then only if the answer may matter: see {@link #add}.
   */
  #last = '';

  /**
   * @type {?Array<string>} The short pieces since, not yet joined, or `null` if
   * none have been gathered.
   */
  #pending = null;

  /** @type {number} The length of the pending pieces, in code units. */
  #pendingLength = 0;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * @returns {number} The length of the text built so far, in UTF-16 code
   * units: what is held to the bound on strings.
   */
  get length() {
    return this.#text.length + this.#pendingLength;
  }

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
    if (piece === '') {
      return;
    }

    const last = this.#last;

    this.#last = piece;

    // As for `FlanText.join()`, the longer of the two is looked at only if the
    // shorter could have a part of a split pair, or could be all `U+FFFF`s. (A
    // piece of either kind starts with `U+DC00` or a unit past it.)
    const mayMatter = (last.length < piece.length)
      ? FlanText.endsOpen(last)
      : (piece.charCodeAt(0) >= 0xdc00);

    if (mayMatter) {
      if (FlanText.startsClosing(piece)) {
        if (FlanText.endsOpen(last)) {
          this.#append(FlanText.MARK);
        }
      } else if (!TextBuilder.#NOT_MARK.test(piece)) {
        this.#last = last + piece;
      }
    }

    this.#append(piece);
  }

  /**
   * Appends a piece, or a mark, as it is.
   *
   * @param {string} piece The piece.
   */
  #append(piece) {
    if (this.#count < TextBuilder.#FEW) {
      this.#count++;
      this.#text += piece;
    } else if (piece.length >= TextBuilder.#LONG_LENGTH) {
      this.#join();
      this.#text += piece;
    } else {
      const pending = (this.#pending ??= []);

      pending.push(piece);
      this.#pendingLength += piece.length;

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

    if (pending !== null) {
      this.#text          += pending.join('');
      this.#pending        = null;
      this.#pendingLength  = 0;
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
   * @type {number} How many pieces are appended to a string before they are
   * gathered: up to this, appending is faster, and the string nodes it makes
   * are a small, bounded cost.
   */
  static #FEW = 1024;

  /**
   * @type {number} The length from which a piece is long: appended as it is
   * rather than gathered, since a string node for it is then a small fraction
   * of its size, and a copy of it would not be.
   */
  static #LONG_LENGTH = 256;

  /** @type {RegExp} Matcher for anything but the mark. */
  static #NOT_MARK = /[^\uffff]/;

  static {
    Object.freeze(this);
  }
}
