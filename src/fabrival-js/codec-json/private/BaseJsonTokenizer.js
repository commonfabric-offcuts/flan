import { FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer, CharStream, PunctuationSet } from '@this/lexer';

import { JsonStringTokenizer } from '#p/JsonStringTokenizer';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * Base class for the tokenizers of JSON text (RFC 8259) and its relatives: the
 * punctuation `{`, `}`, `[`, `]`, `,`, and `:`; `string` tokens (decoded);
 * `number` tokens (decoded to a `number`, with a number too large in magnitude
 * for a double a syntax error here); and `word` tokens for the literals `true`,
 * `false`, and `null` (decoded to those values). This class holds the whole
 * token grammar; a subclass defines only what may come between tokens beyond
 * JSON whitespace, by overriding {@link #_impl_skipComment}.
 */
export class BaseJsonTokenizer extends BaseTokenizer {
  /** @type {JsonStringTokenizer} Tokenizer for string contents. */
  #stringTokenizer;

  /**
   * Constructs an instance.
   *
   * @param {CharStream} stream The stream to tokenize.
   */
  constructor(stream) {
    super(stream);
    this.#stringTokenizer = new JsonStringTokenizer(stream);
  }

  //
  // Subclass contract
  //

  /**
   * Skips a comment at the stream's current position, if the grammar has
   * comments and one starts there. The base implementation has none, which
   * is JSON itself; a subclass with comments overrides this.
   *
   * @returns {boolean} `true` iff a comment was consumed.
   */
  _impl_skipComment() {
    return false;
  }

  //
  // Instance members
  //

  /** @override */
  _impl_skipLeading() {
    const stream = this._prot_stream;

    for (;;) {
      const c = stream.peek();

      if ((c === ' ') || (c === '\n') || (c === '\r') || (c === '\t')) {
        stream.skipRun(BaseJsonTokenizer.#WHITESPACE_RUN_REGEX);
      } else if (!this._impl_skipComment()) {
        return;
      }
    }
  }

  /** @override */
  _impl_next() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '"') {
      const value = this.#stringTokenizer.readString();
      return this._prot_token('string', value);
    } else if (((c >= '0') && (c <= '9')) || (c === '-')) {
      return this.#scanNumber();
    } else if (((c >= 'a') && (c <= 'z')) || ((c >= 'A') && (c <= 'Z'))) {
      return this.#scanWord();
    }

    const punctuation =
      this._prot_punctuation(BaseJsonTokenizer.#PUNCTUATION_SET);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized();
  }

  /**
   * @returns {object} The location of the current token's start, for an
   * error.
   */
  get #tokenLocation() {
    const stream = this._prot_stream;

    return stream.locationAt(stream.tokenStart);
  }

  /**
   * Scans a number token, with the stream at its first character: takes the
   * maximal run of number-like characters, and then checks it against
   * JSON's number grammar.
   *
   * @returns {Token} The token.
   */
  #scanNumber() {
    const text = this._prot_scanRun(BaseJsonTokenizer.#NUMBER_RUN_REGEX);

    if (!BaseJsonTokenizer.#NUMBER_REGEX.test(text)) {
      throw FabrivalSyntaxError.invalidNumber(text, this.#tokenLocation);
    }

    const value = Number(text);

    if (!Number.isFinite(value)) {
      throw FabrivalSyntaxError.numberOutOfRange(text, this.#tokenLocation);
    }

    return this._prot_token('number', value);
  }

  /**
   * Scans a word, with the stream at its first letter; only the three JSON
   * literals are words.
   *
   * @returns {Token} The token.
   */
  #scanWord() {
    const text  = this._prot_scanRun(BaseJsonTokenizer.#WORD_RUN_REGEX);
    const value = BaseJsonTokenizer.#LITERALS.get(text);

    if (value === undefined) {
      throw FabrivalSyntaxError.unexpectedWord(text, this.#tokenLocation);
    }

    return this._prot_token('word', value);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The punctuation tokens of JSON. */
  static PUNCTUATION = Object.freeze(['{', '}', '[', ']', ',', ':']);

  /** @type {Map<string, *>} The literals and their values. */
  static #LITERALS = new Map([
    ['true', true], ['false', false], ['null', null]
  ]);

  /** @type {RegExp} Run regex for the characters that can be in a number. */
  static #NUMBER_RUN_REGEX = /[-+.0-9eE]*/y;

  /** @type {RegExp} Matcher for a JSON number. */
  static #NUMBER_REGEX = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?$/;

  /** @type {PunctuationSet} The set for {@link #_prot_punctuation}. */
  static #PUNCTUATION_SET =
    new PunctuationSet(BaseJsonTokenizer.PUNCTUATION);

  /** @type {RegExp} Run regex for JSON whitespace. */
  static #WHITESPACE_RUN_REGEX = /[ \t\n\r]*/y;

  /** @type {RegExp} Run regex for the characters of a word. */
  static #WORD_RUN_REGEX = /[A-Za-z0-9_]*/y;

  static {
    Object.freeze(this);
  }
}
