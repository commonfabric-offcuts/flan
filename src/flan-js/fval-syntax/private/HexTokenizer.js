import { BaseTokenizer, CharStream, Token } from '@this/lexer';

import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';
import { ValueTokenizer } from '#x/ValueTokenizer';

/**
 * Tokenizer for the hex digits of a digits form (`#0x[...]`, a `blob` or
 * `hash` value in hex): runs of word characters (which the parser validates
 * as hex digits, taking the runs together), and punctuation (of which only
 * the closing `]` is valid there; the rest is recognized so that the parser
 * can name a wrong token).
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

  //
  // Instance members
  //

  /**
   * Reads the first token of a digits form's content, which may be a hash's
   * tag rather than digits: as {@link #next}, except that a run which a `.`
   * or `@` follows goes on through it and the run characters, `.`s, and
   * `@`s after it, as a tag may, and is then a `tagRun` token, which cannot
   * be digits. A tag with neither is a `hexRun` token, as digits are: what
   * follows it decides which it is.
   *
   * @returns {Token} The token.
   */
  nextLead() {
    const token = this.next();

    if (token.kind !== 'hexRun') {
      // What follows this token does not affect it, and may not have arrived
      // yet.
      return token;
    }

    const stream = this._prot_stream;
    const c      = stream.peek();

    if ((c !== '.') && (c !== '@')) {
      return token;
    }

    stream.skipRun(HexTokenizer.#TAG_RUN_REGEX);
    return this._prot_token('tagRun', null);
  }

  /**
   * Reads, as one token of kind `hexRuns`, as many whole runs of hex digits
   * as the stream has buffered at the start of the next token, with the
   * whitespace between them and after the last: text a `hexRun` token at a
   * time would read the same way, as runs which are all hex digits. A run
   * the buffer cuts off, and anything else (a comment, a character that is
   * not a hex digit, the `]`), is left to {@link #next}. This is for a
   * long payload written in groups, which this reads in a step per chunk
   * of the text rather than per run.
   *
   * @returns {?Token} The token, or `null` if no whole run is there.
   */
  nextRuns() {
    return this._prot_nextBuffered('hexRuns', HexTokenizer.#RUNS_REGEX);
  }

  /** @override */
  _impl_skipLeading() {
    this.#whitespaceTokenizer.skip();
  }

  /** @override */
  _impl_next() {
    const run = this._prot_scanRun(HexTokenizer.#WORD_RUN_REGEX);

    if (run !== '') {
      return this._prot_token('hexRun', run);
    }

    const punctuation =
      this._prot_punctuation(ValueTokenizer.PUNCTUATION_SET);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized();
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Regex for whole runs of hex digits, each followed by
   * whitespace, for {@link #nextRuns}.
   */
  static #RUNS_REGEX = /[0-9A-Fa-f][0-9A-Fa-f \t\n\r]*[ \t\n\r]/y;

  /**
   * @type {RegExp} Run regex for the rest of a `tagRun` token, for
   * {@link #nextLead}: the run characters, `.`, and `@`.
   */
  static #TAG_RUN_REGEX = /[0-9A-Za-z_.@]*/y;

  /** @type {RegExp} Run regex for "word" characters. */
  static #WORD_RUN_REGEX = /[0-9A-Za-z_]*/y;

  static {
    Object.freeze(this);
  }
}
