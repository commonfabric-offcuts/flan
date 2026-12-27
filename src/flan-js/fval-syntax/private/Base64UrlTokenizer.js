import { BaseTokenizer, CharStream, Token } from '@this/lexer';

import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';
import { ValueTokenizer } from '#x/ValueTokenizer';

/**
 * Tokenizer for the base64 digits of a digits form (`#base64[...]`, a `blob`
 * or `hash` value in base64): runs over the base64url alphabet plus the
 * characters a standard-base64 or padded text would have (`+`, `/`, `=`), so
 * that the parser can report those topically rather than as stray
 * characters, a `/` that begins a comment ending a run; or punctuation
 * (recognized so that the parser can name a wrong token). The parser takes
 * the runs together and validates them.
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

  //
  // Instance members
  //

  /**
   * Reads the first token of a digits form's content, which may be a hash's
   * tag rather than digits: as {@link #next}, except that a run which a `.`
   * or `@` follows goes on through it and the run characters, `.`s, and
   * `@`s after it, as a tag may, and is then a `tagRun` token, which cannot
   * be digits. A tag with neither is a `base64url` token, as digits are: what
   * follows it decides which it is.
   *
   * @returns {Token} The token.
   */
  nextLead() {
    const token = this.next();

    if (token.kind !== 'base64url') {
      // What follows this token does not affect it, and may not have arrived
      // yet.
      return token;
    }

    const stream = this._prot_stream;
    const c      = stream.peek();

    if ((c !== '.') && (c !== '@')) {
      return token;
    }

    stream.skipRun(Base64UrlTokenizer.#TAG_RUN_REGEX);
    return this._prot_token('tagRun', null);
  }

  /**
   * Reads, as one token of kind `base64urlRuns`, as many whole runs of
   * base64url digits as the stream has buffered at the start of the next
   * token, with the whitespace between them and after the last: text a
   * `base64url` token at a time would read the same way, as runs with no
   * `+`, `/`, or `=`. A run the buffer cuts off, and anything else (a
   * comment, one of those three characters, the `]`), is left to
   * {@link #next}. This is for a long payload written in groups, which this
   * reads in a step per chunk of the text rather than per run.
   *
   * @returns {?Token} The token, or `null` if no whole run is there.
   */
  nextRuns() {
    return this._prot_nextBuffered(
      'base64urlRuns', Base64UrlTokenizer.#RUNS_REGEX);
  }

  /** @override */
  _impl_skipLeading() {
    this.#whitespaceTokenizer.skip();
  }

  /** @override */
  _impl_next() {
    let run = this._prot_scanRun(Base64UrlTokenizer.#RUN_REGEX);

    // A `/` goes into the run, unless it begins a comment.
    while (this.#atSlashDigit()) {
      this._prot_stream.advance();
      run += `/${this._prot_scanRun(Base64UrlTokenizer.#RUN_REGEX)}`;
    }

    if (run !== '') {
      return this._prot_token('base64url', run);
    }

    const punctuation =
      this._prot_punctuation(ValueTokenizer.PUNCTUATION_SET);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized();
  }

  /**
   * Indicates whether the stream is at a `/` that is a payload character (to
   * be reported as a standard base64 character), rather than the start of a
   * comment.
   *
   * @returns {boolean} `true` iff so.
   */
  #atSlashDigit() {
    const stream = this._prot_stream;

    if (stream.peek() !== '/') {
      return false;
    }

    const next = stream.peek(1);

    return (next !== '/') && (next !== '*');
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Run regex for payload characters other than `/`: the
   * base64url alphabet, plus `+` and `=`. A run also takes each `/` that does
   * not begin a comment, which `_impl_next()` finds itself.
   */
  static #RUN_REGEX = /[0-9A-Za-z_+=-]*/y;

  /**
   * @type {RegExp} Regex for whole runs of base64url digits, each followed
   * by whitespace, for {@link #nextRuns}.
   */
  static #RUNS_REGEX = /[0-9A-Za-z_-][0-9A-Za-z_ \t\n\r-]*[ \t\n\r]/y;

  /**
   * @type {RegExp} Run regex for the rest of a `tagRun` token, for
   * {@link #nextLead}: the run characters other than `/`, `.`, and `@`.
   */
  static #TAG_RUN_REGEX = /[0-9A-Za-z_.@+=-]*/y;

  static {
    Object.freeze(this);
  }
}
