import { FabrivalArgumentError, FabrivalSyntaxError } from '#x/error';
import { IdentifierUtil } from '#x/util';


/**
 * Base class for the parsers: a cursor over a text, with the lexical layer
 * that values and expressions share (whitespace and comments, string
 * literals, number literals, identifiers) and syntax-error construction with
 * line and column. Subclasses build the grammar on top, PEG style: ordered
 * choice, with explicit backtracking via {@link #_prot_position} where a
 * choice needs it.
 */
export class BaseParser {
  /** @type {string} The text being parsed. */
  #text;

  /** @type {?string} The path (or other designation) of the source, if any. */
  #path;

  /** @type {number} The current position (index into `#text`). */
  #pos = 0;

  /**
   * Constructs an instance.
   *
   * @param {string} text The text to parse.
   * @param {?string} [path] The file path or other designation of the source
   *   (such as `stdin`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   */
  constructor(text, path = null) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if ((path !== null) && (typeof path !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('path', ['string', 'null']);
    }

    this.#text = text;
    this.#path = path;
  }

  /** @returns {boolean} Whether the cursor is at the end of the text. */
  get atEnd() {
    return this.#pos >= this.#text.length;
  }

  /**
   * Consumes the given literal text if it is next, and reports whether it did.
   *
   * @param {string} literal The literal to look for.
   * @returns {boolean} `true` iff `literal` was next (and is now consumed).
   */
  _prot_consume(literal) {
    if (this.#text.startsWith(literal, this.#pos)) {
      this.#pos += literal.length;
      return true;
    }

    return false;
  }

  /**
   * Gets the location (1-based line and column) of the given position
   * (default: the current one), for constructing a syntax error. Per the
   * manual's errors page: lines are separated by `\n` alone, and a column
   * counts code points (a surrogate pair is one column), with every other
   * character, including `\r` and tab, counting as one.
   *
   * @param {number} [pos] The position.
   * @returns {{ path: ?string, line: number, column: number }} The location.
   */
  _prot_location(pos = this.#pos) {
    const text   = this.#text;
    let   line   = 1;
    let   column = 1;

    for (let i = 0; (i < pos) && (i < text.length); i++) {
      const c = text[i];

      if (c === '\n') {
        line++;
        column = 1;
      } else if ((c >= '\ud800') && (c <= '\udbff') && (i + 1 < pos)
          && (text[i + 1] >= '\udc00') && (text[i + 1] <= '\udfff')) {
        // A surrogate pair is one code point, hence one column.
        column++;
        i++;
      } else {
        column++;
      }
    }

    return { path: this.#path, line, column };
  }

  /**
   * Consumes the given literal text, or throws a syntax error saying what was
   * expected.
   *
   * @param {string} literal The literal to look for.
   * @param {string} [what] Description of what was expected, for the error.
   *   Defaults to the literal itself.
   */
  _prot_expect(literal, what = `\`${literal}\``) {
    if (!this._prot_consume(literal)) {
      throw FabrivalSyntaxError.expected(what, this._prot_location());
    }
  }

  /**
   * Parses an identifier at the current position, or throws.
   *
   * @returns {string} The identifier.
   */
  _prot_parseIdentifier() {
    const start = this.#pos;
    const word  = this._prot_scanRun(BaseParser.#WORD_CHAR_REGEX);

    if (word === '') {
      throw FabrivalSyntaxError.expected('an identifier', this._prot_location());
    } else if (!IdentifierUtil.isIdentifier(word)) {
      throw FabrivalSyntaxError.notIdentifier(word, this._prot_location(start));
    }

    return word;
  }

  /**
   * Parses a number literal (integer or float) at the current position, or
   * throws. Also recognizes the signed non-finite floats `infinity`,
   * `+infinity`, and `-infinity`, and `nan`.
   *
   * @returns {bigint|number} The number: a `bigint` for an integer, a `number`
   *   for a float.
   */
  _prot_parseNumber() {
    const start = this.#pos;
    let   token = this._prot_scanRun(BaseParser.#NUMBER_CHAR_REGEX);

    // An exponent sign: `1e-5`. Only in decimal (non-prefixed) form, since
    // `e` is a digit in hex.
    if (/^[+-]?(?![0-9]*[xXbB])[0-9_.]*[eE]$/.test(token) && /^[+-]$/.test(this._prot_peek())) {
      this.#pos++;
      token += this.#text[this.#pos - 1] + this._prot_scanRun(BaseParser.#NUMBER_CHAR_REGEX);
    }

    if (token === '') {
      throw FabrivalSyntaxError.expected('a number', this._prot_location());
    }

    const result = BaseParser.#numberFromToken(token);

    if (result === null) {
      throw FabrivalSyntaxError.invalidNumber(token, this._prot_location(start));
    }

    return result;
  }

  /**
   * Parses a double-quoted string literal at the current position, or throws.
   *
   * @returns {string} The string's value.
   */
  _prot_parseStringLiteral() {
    const text = this.#text;

    this._prot_expect('"', 'a string');

    const parts = [];
    let   runStart = this.#pos;

    for (;;) {
      if (this.#pos >= text.length) {
        throw FabrivalSyntaxError.unterminatedString(this._prot_location());
      }

      const c = text[this.#pos];

      if (c === '"') {
        parts.push(text.slice(runStart, this.#pos));
        this.#pos++;
        return parts.join('');
      } else if (c === '\\') {
        parts.push(text.slice(runStart, this.#pos));
        parts.push(this.#parseEscape());
        runStart = this.#pos;
      } else {
        this.#pos++;
      }
    }
  }

  /**
   * Peeks at the character at the current position (plus an optional offset),
   * without consuming it.
   *
   * @param {number} [offset] The offset from the current position.
   * @returns {string} The character, or `''` if past the end.
   */
  _prot_peek(offset = 0) {
    return this.#text[this.#pos + offset] ?? '';
  }

  /**
   * Peeks at the "word" (run of ASCII alphanumerics and `_`) at the current
   * position, without consuming it.
   *
   * @returns {string} The word, possibly empty.
   */
  _prot_peekWord() {
    const match = BaseParser.#WORD_REGEX.exec(this.#text.slice(this.#pos, this.#pos + 300));
    return match ? match[0] : '';
  }

  /**
   * Gets or sets the current position. Setting is how a subclass backtracks.
   *
   * @param {?number} [pos] The new position, or `null` to just get it.
   * @returns {number} The (possibly new) position.
   */
  _prot_position(pos = null) {
    if (pos !== null) {
      this.#pos = pos;
    }

    return this.#pos;
  }

  /**
   * Throws a syntax error unless the cursor is at the end of the text.
   *
   * @param {string} what Description of what was expected instead of more
   *   text, for the error.
   */
  _prot_requireEnd(what) {
    if (!this.atEnd) {
      throw FabrivalSyntaxError.expected(what, this._prot_location());
    }
  }

  /**
   * Consumes the maximal run of characters matching the given single-character
   * regex, returning it.
   *
   * @param {RegExp} charRegex Regex which must match a single character.
   * @returns {string} The run, possibly empty.
   */
  _prot_scanRun(charRegex) {
    const text  = this.#text;
    const start = this.#pos;

    while ((this.#pos < text.length) && charRegex.test(text[this.#pos])) {
      this.#pos++;
    }

    return text.slice(start, this.#pos);
  }

  /**
   * Gets the source text between two positions, with whitespace trimmed.
   *
   * @param {number} start The starting position.
   * @param {number} end The ending position (exclusive).
   * @returns {string} The text.
   */
  _prot_sliceText(start, end) {
    return this.#text.slice(start, end).trim();
  }

  /**
   * Skips whitespace and comments. Throws on an unterminated block comment.
   */
  _prot_skipSpace() {
    const text = this.#text;

    for (;;) {
      const c = text[this.#pos];

      if ((c === ' ') || (c === '\n') || (c === '\r') || (c === '\t')) {
        this.#pos++;
      } else if ((c === '/') && (text[this.#pos + 1] === '/')) {
        const end = text.indexOf('\n', this.#pos);
        this.#pos = (end === -1) ? text.length : end;
      } else if ((c === '/') && (text[this.#pos + 1] === '*')) {
        const end = text.indexOf('*/', this.#pos + 2);
        if (end === -1) {
          throw FabrivalSyntaxError.unterminatedBlockComment(this._prot_location());
        }
        this.#pos = end + 2;
      } else {
        return;
      }
    }
  }

  /**
   * Parses a backslash escape within a string literal, with the cursor at the
   * backslash.
   *
   * @returns {string} The text the escape stands for (possibly empty).
   */
  #parseEscape() {
    const text  = this.#text;
    const start = this.#pos;
    const c     = text[this.#pos + 1];

    this.#pos += 2;

    switch (c) {
      case '\\': return '\\';
      case '"':  return '"';
      case 'n':  return '\n';
      case 't':  return '\t';
      case 'r':  return '\r';
      case '\n': return '';
      case 'u': {
        if (text[this.#pos] !== '{') {
          throw FabrivalSyntaxError.expected('`{` after `\\u`', this._prot_location(start));
        }
        this.#pos++;
        const hex = this._prot_scanRun(/[0-9a-fA-F]/);
        if ((hex === '') || (text[this.#pos] !== '}')) {
          throw FabrivalSyntaxError.invalidUnicodeEscape(this._prot_location(start));
        }
        this.#pos++;
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) {
          throw FabrivalSyntaxError.codePointOutOfRange(hex, this._prot_location(start));
        }
        return String.fromCodePoint(codePoint);
      }
      default: {
        if (c === undefined) {
          throw FabrivalSyntaxError.unterminatedString(this._prot_location(start));
        }
        throw FabrivalSyntaxError.invalidEscape(c, this._prot_location(start));
      }
    }
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a single character that can be in a number. */
  static #NUMBER_CHAR_REGEX = /[0-9A-Za-z_.+-]/;

  /** @type {RegExp} Matcher for a single "word" character. */
  static #WORD_CHAR_REGEX = /[0-9A-Za-z_]/;

  /** @type {RegExp} Matcher for a leading word. */
  static #WORD_REGEX = /^[0-9A-Za-z_]*/;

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
   * Converts a number token to its value, or returns `null` if the token is
   * not a valid number.
   *
   * @param {string} token The token.
   * @returns {bigint|number|null} The value, or `null`.
   */
  static #numberFromToken(token) {
    const sign     = /^[+-]/.test(token) ? token[0] : '';
    const unsigned = sign ? token.slice(1) : token;

    switch (unsigned) {
      case 'infinity': return (sign === '-') ? -Infinity : Infinity;
      case 'nan':      return (sign === '') ? NaN : null;
    }

    // `_` is allowed in the middle of a number, not at the start or end
    // (the sign does not count as part of "the number" for this purpose).
    if (unsigned.startsWith('_') || unsigned.endsWith('_')) {
      return null;
    }

    if (BaseParser.#DECIMAL_INTEGER_REGEX.test(token)
        || BaseParser.#HEX_INTEGER_REGEX.test(token)
        || BaseParser.#BINARY_INTEGER_REGEX.test(token)) {
      const digits = unsigned.replaceAll('_', '');
      const result = BigInt(digits.replace(/^0[bB]/, '0b').replace(/^0[xX]/, '0x'));
      return (sign === '-') ? -result : result;
    }

    const stripped = sign + unsigned.replaceAll('_', '');

    if (!BaseParser.#FLOAT_REGEX.test(stripped)) {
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
