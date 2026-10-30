import { BaseTokenizer, CharStream } from '@this/lexer';

import { ValueTokenizer } from '#p/ValueTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

/**
 * Tokenizer for the hex digits of a `(# #)` form, after its `0x` marker: runs
 * of word characters (which the parser validates as hex digits, taking the
 * runs together), and punctuation (of which only `#)` is valid there; the
 * rest is recognized so that the parser can name a wrong token).
 */
export class HexTokenizer extends BaseTokenizer {
  /**
   * @type {WhitespaceTokenizer} Tokenizer for the whitespace and comments
   * allowed before a token.
   */
  #whitespaceTokenizer;

  /**
   * Constructs an instance.
   *
   * @param {CharStream} stream The stream to tokenize.
   * @param {?BaseTokenizer} [fallback] Tokenizer for text this one does not
   *   recognize; see {@link BaseTokenizer}.
   */
  constructor(stream, fallback = null) {
    super(stream, fallback);
    this.#whitespaceTokenizer = new WhitespaceTokenizer(stream);
  }

  /** @override */
  _impl_skipLeading() {
    this.#whitespaceTokenizer.skip();
  }

  /** @override */
  _impl_next(mark) {
    const run = this._prot_scanRun(HexTokenizer.#WORD_CHAR_REGEX);

    if (run !== '') {
      return this._prot_token('hexRun', mark, run);
    }

    const punctuation =
      this._prot_punctuation(mark, ValueTokenizer.PUNCTUATION);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized(mark);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a single "word" character. */
  static #WORD_CHAR_REGEX = /[0-9A-Za-z_]/;

  static {
    Object.freeze(this);
  }
}
