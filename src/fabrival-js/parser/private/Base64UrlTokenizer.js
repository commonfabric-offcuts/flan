import { BaseTokenizer, CharStream } from '@this/lexer';

import { ValueTokenizer } from '#p/ValueTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';


/**
 * Tokenizer for an unmarked hash payload: one run over the base64url alphabet
 * plus the characters a standard-base64 or padded payload would have (`+`,
 * `/`, `=`), so that the parser can report those topically rather than as
 * stray characters; or punctuation (recognized so that the parser can name a
 * wrong token). The parser validates the run.
 */
export class Base64UrlTokenizer extends BaseTokenizer {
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

  // @defaultConstructor

  /** @override */
  _impl_next(mark) {
    const run    = this._prot_scanRun(Base64UrlTokenizer.#CHAR_REGEX);

    if (run !== '') {
      return this._prot_token('base64url', mark, run);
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

  /**
   * @type {RegExp} Matcher for a single payload character: the base64url
   * alphabet, plus `+`, `/`, and `=`.
   */
  static #CHAR_REGEX = /[0-9A-Za-z_+/=-]/;

  static {
    Object.freeze(this);
  }
}
