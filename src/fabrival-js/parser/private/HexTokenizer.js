import { BaseTokenizer, CharStream, Token } from '@this/lexer';

import { ValueTokenizer } from '#p/ValueTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

/**
 * Tokenizer for the hex digits of a hash form (the bracketed form of a
 * `bytes` or `hash` value), after its `0x` marker: runs of word characters
 * (which the parser validates as hex digits, taking the runs together), and
 * punctuation (of which only the form's closer is valid there; the rest is
 * recognized so that the parser can name a wrong token).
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

  /** @override */
  _impl_skipLeading() {
    this.#whitespaceTokenizer.skip();
  }

  /**
   * Reads, as one token of kind `hexRuns`, as many whole runs of hex digits
   * as the stream has buffered at the start of the next token, with the
   * whitespace between them and after the last: text a `hexRun` token at a
   * time would read the same way, as runs which are all hex digits. A run
   * the buffer cuts off, and anything else (a comment, a character that is
   * not a hex digit, the closer), is left to {@link #next}. This is for a
   * long payload written in groups, which this reads in a step per chunk
   * of the text rather than per run.
   *
   * @returns {?Token} The token, or `null` if no whole run is there.
   */
  nextRuns() {
    return this._prot_nextBuffered('hexRuns', HexTokenizer.#RUNS_REGEX);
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

  /** @type {RegExp} Run regex for "word" characters. */
  static #WORD_RUN_REGEX = /[0-9A-Za-z_]*/y;

  static {
    Object.freeze(this);
  }
}
