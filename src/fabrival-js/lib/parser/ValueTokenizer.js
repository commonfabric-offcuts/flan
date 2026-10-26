import { FabrivalSyntaxError } from '#x/error';
import { BaseTokenizer } from '#x/parser/BaseTokenizer';
import { CharStream } from '#x/parser/CharStream';
import { WhitespaceTokenizer } from '#x/parser/WhitespaceTokenizer';
import { IdentifierUtil } from '#x/util';


/**
 * Tokenizer for ordinary value and expression syntax: punctuation (including
 * the two-character delimiters), numbers, strings, words, and symbols.
 *
 * A number token is scanned greedily and then classified; one that is not a
 * valid integer or float still comes back as a `number` token, with a `null`
 * value, so that the parser can report it in whatever way fits the context (a
 * bad number where a value is expected, a bad record key, and so on).
 */
export class ValueTokenizer extends BaseTokenizer {
  /**
   * @type {WhitespaceTokenizer} Skipper for the whitespace and comments allowed
   * before a token.
   */
  #whitespace;

  /**
   * Constructs an instance.
   *
   * @param {CharStream} stream The stream to tokenize.
   * @param {?BaseTokenizer} [fallback] Tokenizer for text this one does not
   *   recognize; see {@link BaseTokenizer}.
   */
  constructor(stream, fallback = null) {
    super(stream, fallback);
    this.#whitespace = new WhitespaceTokenizer(stream);
  }

  /** @override */
  _impl_skipLeading() {
    this.#whitespace.skip();
  }

  // @defaultConstructor

  /** @override */
  _impl_next(mark) {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '"') {
      return this._prot_token('string', mark, this.#scanString());
    } else if (c === '@') {
      return this.#scanSymbol(mark);
    } else if (/[0-9+-]/.test(c) || ((c === '.') && /[0-9]/.test(stream.peek(1)))) {
      const text = this.#scanNumberText();
      return this._prot_token('number', mark, ValueTokenizer.#numberFromText(text));
    } else if (/[A-Za-z]/.test(c)) {
      this._prot_scanRun(ValueTokenizer.#WORD_CHAR_REGEX);
      if (stream.peek() === '@') {
        // An instance tag's version: one `@` and whatever word characters
        // follow it are part of the word.
        stream.advance();
        this._prot_scanRun(ValueTokenizer.#WORD_CHAR_REGEX);
      }
      return this._prot_token('word', mark, null);
    }

    const punctuation = this._prot_punctuation(mark);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized(mark);
  }

  /**
   * Scans a backslash escape within a string literal, with the stream at the
   * backslash.
   *
   * @returns {string} The text the escape stands for (possibly empty).
   */
  #scanEscape() {
    const stream   = this._prot_stream;
    const location = stream.location;
    const c        = stream.peek(1);

    stream.advance(2);

    switch (c) {
      case '\\': return '\\';
      case '"':  return '"';
      case 'n':  return '\n';
      case 't':  return '\t';
      case 'r':  return '\r';
      case '\n': return '';
      case 'u': {
        if (stream.peek() !== '{') {
          throw FabrivalSyntaxError.expected('`{` after `\\u`', location);
        }
        stream.advance();
        const hex = this._prot_scanRun(/[0-9a-fA-F]/);
        if ((hex === '') || (stream.peek() !== '}')) {
          throw FabrivalSyntaxError.invalidUnicodeEscape(location);
        }
        stream.advance();
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) {
          throw FabrivalSyntaxError.codePointOutOfRange(hex, location);
        }
        return String.fromCodePoint(codePoint);
      }
      default: {
        if (c === '') {
          throw FabrivalSyntaxError.unterminatedString(location);
        }
        throw FabrivalSyntaxError.invalidEscape(c, location);
      }
    }
  }

  /**
   * Scans the text of a number token, with the stream at its first character:
   * the maximal run of number characters, plus an exponent sign and what
   * follows it (`1e-5`), which is only possible in decimal (non-prefixed)
   * form, since `e` is a digit in hex.
   *
   * @returns {string} The text.
   */
  #scanNumberText() {
    const stream = this._prot_stream;
    let   text   = this._prot_scanRun(ValueTokenizer.#NUMBER_CHAR_REGEX);

    if (/^[+-]?(?![0-9]*[xXbB])[0-9_.]*[eE]$/.test(text) && /^[+-]$/.test(stream.peek())) {
      text += stream.peek();
      stream.advance();
      text += this._prot_scanRun(ValueTokenizer.#NUMBER_CHAR_REGEX);
    }

    return text;
  }

  /**
   * Scans a double-quoted string literal, with the stream at the opening
   * quote, returning its decoded value.
   *
   * @returns {string} The string's value.
   */
  #scanString() {
    const stream = this._prot_stream;
    const parts  = [];

    stream.advance(); // The opening quote.

    let runMark = stream.mark();

    for (;;) {
      if (stream.atEnd) {
        throw FabrivalSyntaxError.unterminatedString(stream.location);
      }

      const c = stream.peek();

      if (c === '"') {
        parts.push(runMark.textSince());
        stream.advance();
        return parts.join('');
      } else if (c === '\\') {
        parts.push(runMark.textSince());
        parts.push(this.#scanEscape());
        runMark = stream.mark();
      } else {
        stream.advance();
      }
    }
  }

  /**
   * Scans a symbol, with the stream at `@`. The name must immediately follow:
   * an identifier, or a string literal.
   *
   * @param {object} mark Mark at the `@`.
   * @returns {object} The symbol token.
   */
  #scanSymbol(mark) {
    const stream = this._prot_stream;

    stream.advance(); // The `@`.

    if (stream.peek() === '"') {
      return this._prot_token('symbol', mark, this.#scanString());
    }

    const nameLocation = stream.location;
    const name         = this._prot_scanRun(ValueTokenizer.#WORD_CHAR_REGEX);

    if (name === '') {
      throw FabrivalSyntaxError.expected('an identifier', nameLocation);
    } else if (!IdentifierUtil.isIdentifier(name)) {
      throw FabrivalSyntaxError.notIdentifier(name, nameLocation);
    }

    return this._prot_token('symbol', mark, name);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a single character that can be in a number. */
  static #NUMBER_CHAR_REGEX = /[0-9A-Za-z_.+-]/;

  /** @type {RegExp} Matcher for a single "word" character. */
  static #WORD_CHAR_REGEX = /[0-9A-Za-z_]/;

  /** @type {RegExp} Matcher for a decimal integer, `_` allowed. */
  static #DECIMAL_INTEGER_REGEX = /^[+-]?(?:0|[1-9](?:[0-9_]*[0-9])?)$/;

  /** @type {RegExp} Matcher for a hex integer, `_` allowed. */
  static #HEX_INTEGER_REGEX = /^[+-]?0[xX](?:[0-9a-fA-F_]*[0-9a-fA-F])$/;

  /** @type {RegExp} Matcher for a binary integer, `_` allowed. */
  static #BINARY_INTEGER_REGEX = /^[+-]?0[bB](?:[01_]*[01])$/;

  /**
   * @type {RegExp} Matcher for a finite float with all `_`s removed. Requires
   * a dot or an exponent.
   */
  static #FLOAT_REGEX =
    /^[+-]?(?:[0-9]+\.[0-9]*(?:[eE][+-]?[0-9]+)?|\.[0-9]+(?:[eE][+-]?[0-9]+)?|[0-9]+[eE][+-]?[0-9]+)$/;

  /**
   * Converts the text of a number token to its value, or returns `null` if
   * the text is not a valid number.
   *
   * @param {string} text The text.
   * @returns {bigint|number|null} The value, or `null`.
   */
  static #numberFromText(text) {
    const sign     = /^[+-]/.test(text) ? text[0] : '';
    const unsigned = sign ? text.slice(1) : text;

    switch (unsigned) {
      case 'infinity': return (sign === '-') ? -Infinity : Infinity;
      case 'nan':      return (sign === '') ? NaN : null;
    }

    // `_` is allowed in the middle of a number, not at the start or end
    // (the sign does not count as part of "the number" for this purpose).
    if (unsigned.startsWith('_') || unsigned.endsWith('_')) {
      return null;
    }

    if (ValueTokenizer.#DECIMAL_INTEGER_REGEX.test(text)
        || ValueTokenizer.#HEX_INTEGER_REGEX.test(text)
        || ValueTokenizer.#BINARY_INTEGER_REGEX.test(text)) {
      const digits = unsigned.replaceAll('_', '');
      const result = BigInt(digits.replace(/^0[bB]/, '0b').replace(/^0[xX]/, '0x'));
      return (sign === '-') ? -result : result;
    }

    const stripped = sign + unsigned.replaceAll('_', '');

    if (!ValueTokenizer.#FLOAT_REGEX.test(stripped)) {
      return null;
    } else if (/^[+-]?0[0-9]/.test(stripped)) {
      // Unnecessary leading zero.
      return null;
    }

    return Number(stripped);
  }

  static {
    Object.freeze(this);
  }
}
