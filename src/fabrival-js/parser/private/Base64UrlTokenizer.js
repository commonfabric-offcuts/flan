import { BaseTokenizer, CharStream } from '@this/lexer';

import { ValueTokenizer } from '#p/ValueTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

/**
 * Tokenizer for the base64 digits of a hash form (the bracketed form of a
 * `bytes` or `hash` value): runs over the base64url alphabet plus the
 * characters a standard-base64 or padded text would have (`+`, `/`, `=`), so
 * that the parser can report those topically rather than as stray
 * characters; or punctuation (recognized so that the parser can name a wrong
 * token). The parser takes the runs together and validates them.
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
  _impl_next() {
    const run = this._prot_scanRun(Base64UrlTokenizer.#RUN_REGEX);

    if (run !== '') {
      return this._prot_token('base64url', run);
    }

    const punctuation =
      this._prot_punctuation(ValueTokenizer.PUNCTUATION_REGEX);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized();
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Run regex for payload characters: the base64url alphabet,
   * plus `+`, `/`, and `=`.
   */
  static #RUN_REGEX = /[0-9A-Za-z_+/=-]*/y;

  static {
    Object.freeze(this);
  }
}
