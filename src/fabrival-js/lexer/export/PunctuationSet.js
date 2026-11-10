import { FabrivalArgumentError } from '@this/error';

import { CharStream } from '#x/CharStream';

/**
 * A tokenizer's fixed set of punctuation tokens, ready for
 * `BaseTokenizer`'s `_prot_punctuation()` to match: the texts, a sticky
 * regex which tries them in order (so that listing longer texts first makes
 * the longest match win), and the length of the longest, which is as far as
 * the stream needs to look ahead to match one.
 */
export class PunctuationSet {
  /** @type {ReadonlyArray<string>} The texts, in the order tried. */
  #texts;

  /** @type {RegExp} The sticky regex that tries the texts in order. */
  #regex;

  /** @type {number} The length of the longest text. */
  #longest;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<string>} texts The punctuation texts, longest
   *   first, each non-empty and no longer than `CharStream.MAX_LOOKAHEAD`.
   */
  constructor(texts) {
    if (!Array.isArray(texts) || (texts.length === 0)
        || !texts.every((t) => (typeof t === 'string') && (t !== '')
          && (t.length <= CharStream.MAX_LOOKAHEAD))) {
      throw FabrivalArgumentError.mustBe('texts', 'non-empty Array<string>');
    }

    const alternatives =
      texts.map((t) => t.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'));

    this.#texts   = Object.freeze([...texts]);
    this.#regex   = new RegExp(alternatives.join('|'), 'y');
    this.#longest = Math.max(...texts.map((t) => t.length));
    Object.freeze(this);
  }

  /** @returns {number} The length of the longest text. */
  get longest() {
    return this.#longest;
  }

  /**
   * @returns {RegExp} The sticky regex that tries the texts in order. It is
   * stateful (its `lastIndex`), as any sticky regex is, for the stream to
   * set before each match.
   */
  get regex() {
    return this.#regex;
  }

  /** @returns {ReadonlyArray<string>} The texts, in the order tried. */
  get texts() {
    return this.#texts;
  }

  static {
    Object.freeze(this);
  }
}
