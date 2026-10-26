import { BaseTokenizer, CharStream } from '@this/lexer';

import { ValueTokenizer } from '#p/ValueTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';


/**
 * Tokenizer for the inside of a bytes literal, `(: 0x ... :)`: the `0x`
 * marker, runs of word characters (which the parser validates as pairs of hex
 * digits), and punctuation (of which only `:)` is valid there; the rest is
 * recognized so that the parser can name a wrong token).
 *
 * The parser also uses this tokenizer to peek just after `(:`, where a `0x`
 * marker means a bytes literal and anything else means an instance.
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
    const stream = this._prot_stream;

    if (stream.startsWith('0x') || stream.startsWith('0X')) {
      stream.advance(2);
      return this._prot_token('hexMarker', mark, null);
    }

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
