import { FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer, CharStream } from '@this/lexer';

import { JsonStringTokenizer } from '#p/JsonStringTokenizer';


/** @typedef {import('@this/lexer').Mark} Mark */
/** @typedef {import('@this/lexer').Token} Token */

/**
 * Tokenizer for JSON text (RFC 8259): the punctuation `{`, `}`, `[`, `]`,
 * `,`, and `:`; `string` tokens (decoded); `number` tokens (decoded to a
 * `number`, with the format's two refusals, negative zero and overflow,
 * reported here); and `word` tokens for the literals `true`, `false`, and
 * `null` (decoded to those values). JSON whitespace before a token is
 * skipped.
 */
export class JsonTokenizer extends BaseTokenizer {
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

  /** @override */
  _impl_skipLeading() {
    const stream = this._prot_stream;

    for (;;) {
      const c = stream.peek();

      if ((c === ' ') || (c === '\t') || (c === '\n') || (c === '\r')) {
        stream.advance();
      } else {
        return;
      }
    }
  }

  /** @override */
  _impl_next(mark) {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '"') {
      const value = this.#stringTokenizer.readString();
      return this._prot_token('string', mark, value);
    } else if (/[-0-9]/.test(c)) {
      return this.#scanNumber(mark);
    } else if (/[A-Za-z]/.test(c)) {
      return this.#scanWord(mark);
    }

    const punctuation =
      this._prot_punctuation(mark, JsonTokenizer.PUNCTUATION);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized(mark);
  }

  /**
   * Scans a number token, with the stream at its first character. The
   * maximal run of number-like characters is taken and then checked against
   * JSON's number grammar.
   *
   * @param {Mark} mark Mark at the first character.
   * @returns {Token} The token.
   */
  #scanNumber(mark) {
    const location = mark.location;
    const text     = this._prot_scanRun(JsonTokenizer.#NUMBER_CHAR_REGEX);

    if (!JsonTokenizer.#NUMBER_REGEX.test(text)) {
      throw FabrivalSyntaxError.invalidNumber(text, location);
    }

    const value = Number(text);

    if (Object.is(value, -0)) {
      throw FabrivalSyntaxError.jsonNegativeZero(location);
    } else if (!Number.isFinite(value)) {
      throw FabrivalSyntaxError.jsonNumberOutOfRange(text, location);
    }

    return this._prot_token('number', mark, value);
  }

  /**
   * Scans a word, with the stream at its first letter; only the three JSON
   * literals are words.
   *
   * @param {Mark} mark Mark at the first character.
   * @returns {Token} The token.
   */
  #scanWord(mark) {
    const location = mark.location;
    const text     = this._prot_scanRun(/[A-Za-z0-9_]/);
    const value    = JsonTokenizer.#LITERALS.get(text);

    if (value === undefined) {
      throw FabrivalSyntaxError.unexpectedWord(text, location);
    }

    return this._prot_token('word', mark, value);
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

  /** @type {RegExp} Matcher for a character that can be in a number. */
  static #NUMBER_CHAR_REGEX = /[-+.0-9eE]/;

  /** @type {RegExp} Matcher for a JSON number. */
  static #NUMBER_REGEX = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?$/;

  static {
    Object.freeze(this);
  }
}
