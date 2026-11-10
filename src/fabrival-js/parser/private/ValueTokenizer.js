import { FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer, CharStream } from '@this/lexer';
import { TagSyntax } from '@this/util';

import { StringTokenizer } from '#p/StringTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * Tokenizer for ordinary value and expression syntax: punctuation (including
 * the two-character delimiters and markers), numbers, strings (whose
 * contents a composed `StringTokenizer` reads), words, and symbols.
 *
 * A number token is scanned greedily and then classified; one that is not a
 * valid integer or float still comes back as a `number` token, with a `null`
 * value, so that the parser can report it in whatever way fits the context (a
 * bad number where a value is expected, a bad record key, and so on).
 *
 * A word in a tag's place may be hierarchical (`a.b.c@1`), where elsewhere a
 * `.` after a word is its own token. A tag's place is the token right after
 * an instance opener `#`, a primitive form opener `##`, or a hash form
 * opener, which the tokenizer notes itself, and the token after a call to
 * {@link #expectTag}, which is how the parser marks a record key's place.
 */
export class ValueTokenizer extends BaseTokenizer {
  /**
   * @type {WhitespaceTokenizer} Tokenizer for the whitespace and comments
   * allowed before a token.
   */
  #whitespaceTokenizer;

  /** @type {StringTokenizer} Tokenizer for string literals. */
  #stringTokenizer;

  /**
   * @type {?number} The position of the token in a tag's place (right after
   * an instance opener `#`, a primitive form opener `##`, or a hash form
   * opener, or after {@link #expectTag}), once that token has been scanned,
   * or `null` when the token scanned last was neither in a tag's place nor
   * one that puts the next token there. A word scanned at this position is
   * a tag, which may be hierarchical (`a.b.c@1`); only there: elsewhere a
   * `.` after a word is its own token (an expression's getter step). Keyed
   * by position, not by order, so that peeking at the tag (which scans it
   * and then rewinds) does not use the context up.
   */
  #tagPosition = null;

  /**
   * @type {boolean} Whether the next token scanned is in a tag's place: the
   * token scanned last was an instance opener `#`, a primitive form opener
   * `##`, or a hash form opener, or {@link #expectTag} was called since.
   */
  #afterTagOpen = false;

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
    this.#stringTokenizer     = new StringTokenizer(stream);
  }

  /**
   * Puts the next token scanned in a tag's place, so that a word there may
   * be hierarchical (see the class header), as after an instance opener.
   * The parser calls this right before reading a record key, whose unquoted
   * form is the tag syntax. Like the place an opener makes, it is keyed by
   * the position of that token, so peeking at the token and then reading it
   * scans it the same way both times; and it lasts for that one token, so
   * what follows is scanned as usual.
   */
  expectTag() {
    this.#afterTagOpen = true;
  }

  /** @override */
  _impl_skipLeading() {
    this.#whitespaceTokenizer.skip();
  }

  /** @override */
  _impl_next() {
    const position = this._prot_stream.tokenStart;

    if (this.#afterTagOpen) {
      this.#tagPosition = position;
    } else if (this.#tagPosition !== position) {
      this.#tagPosition = null;
    }

    const token = this.#next(this.#tagPosition === position);
    const text  = token.text;

    this.#afterTagOpen = (token.kind === 'punctuation')
      && ((text === '#') || (text === '##')
        || (text === ValueTokenizer.HASH_FORM_OPENER));

    return token;
  }

  /**
   * Scans the next token, with the stream at its first character.
   *
   * @param {boolean} isTag Whether the token is in a tag's place (the token
   *   right after `#`, `##`, or a hash form opener).
   * @returns {Token} The token.
   */
  #next(isTag) {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '"') {
      return this._prot_token('string', this.#stringTokenizer.readString());
    } else if (c === '@') {
      return this.#scanSymbol();
    } else if (ValueTokenizer.#isNumberStart(c, stream)) {
      const text = this.#scanNumberText();
      return this._prot_token('number', ValueTokenizer.#numberFromText(text));
    } else if (ValueTokenizer.#isLetter(c)) {
      this.#scanWordRest(isTag);
      return this._prot_token('word', null);
    }

    const punctuation =
      this._prot_punctuation(ValueTokenizer.PUNCTUATION_REGEX);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized();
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
    let   text   = this._prot_scanRun(ValueTokenizer.#NUMBER_RUN_REGEX);
    const last   = text[text.length - 1];

    if (((last === 'e') || (last === 'E'))
        && /^[+-]?(?![0-9]*[xXbB])[0-9_.]*[eE]$/.test(text)
        && ((stream.peek() === '+') || (stream.peek() === '-'))) {
      text += stream.peek();
      stream.advance();
      text += this._prot_scanRun(ValueTokenizer.#NUMBER_RUN_REGEX);
    }

    return text;
  }

  /**
   * Scans the rest of a word, with the stream at its first character: the
   * run of word characters, then (for a tag only) each `.` that a word
   * character immediately follows along with the run after it, plus a
   * version if one follows (one `@` and whatever word characters follow it
   * are part of the word). A `.` not followed by a word character, or
   * anywhere but in a tag, is not part of the word.
   *
   * @param {boolean} isTag Whether the word is in a tag's place, where it may
   *   be hierarchical.
   */
  #scanWordRest(isTag) {
    const stream = this._prot_stream;

    stream.skipRun(ValueTokenizer.#WORD_RUN_REGEX);
    while (isTag && (stream.peek() === '.')
        && ValueTokenizer.#isWordChar(stream.peek(1))) {
      stream.advance();
      stream.skipRun(ValueTokenizer.#WORD_RUN_REGEX);
    }
    if (stream.peek() === '@') {
      stream.advance();
      stream.skipRun(ValueTokenizer.#WORD_RUN_REGEX);
    }
  }

  /**
   * Scans a symbol, with the stream at `@`. The name must immediately follow:
   * a string literal, or an unquoted name, which is scanned as an unquoted
   * tag is ({@link #scanWordRest}, so `@a.b.c@2` is one token) and must be
   * in the unquoted form (`@this/util`'s `TagSyntax`). So a `.` that a word
   * character follows continues the name: `@sym.name` is one symbol.
   *
   * @returns {object} The symbol token.
   */
  #scanSymbol() {
    const stream = this._prot_stream;

    stream.advance(); // The `@`.

    if (stream.peek() === '"') {
      return this._prot_token('symbol', this.#stringTokenizer.readString());
    }

    const namePosition = stream.position;

    if (!ValueTokenizer.#isWordChar(stream.peek())) {
      throw FabrivalSyntaxError.expected(
        'an identifier', stream.locationAt(namePosition));
    }

    this.#scanWordRest(true);

    const name     = stream.tokenText().slice(1);
    const location = stream.locationAt(namePosition);

    switch (TagSyntax.unquotedFlaw(name)) {
      case null: {
        return this._prot_token('symbol', name);
      }

      case 'name': {
        throw FabrivalSyntaxError.invalidSymbol(name, location);
      }

      default: {
        throw FabrivalSyntaxError.invalidSymbolVersion(name, location);
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {string} The opener of a hash form, the bracketed form of a
   * `bytes` or `hash` value. This and {@link #HASH_FORM_CLOSER} are the one
   * place the reading side spells the form's delimiters.
   */
  static HASH_FORM_OPENER = '[:';

  /**
   * @type {string} The closer of a hash form; see {@link #HASH_FORM_OPENER}.
   */
  static HASH_FORM_CLOSER = ':]';

  /**
   * @type {ReadonlyArray<string>} The punctuation tokens of FVAL,
   * longest first so that the longest match wins. Two of the
   * two-character ones overlap, at `[:]`, which is `[:` and then `]`: the
   * one that begins first wins.
   */
  static PUNCTUATION = Object.freeze([
    ValueTokenizer.HASH_FORM_OPENER, ValueTokenizer.HASH_FORM_CLOSER, '##',
    '[', ']', '{', '}', '(', ')', ',', ':', '*', '.', ';', '#'
  ]);

  /**
   * @type {RegExp} The regex for {@link #PUNCTUATION}, for `BaseTokenizer`'s
   * `_prot_punctuation()`; the special-context tokenizers of this package
   * use it too.
   */
  static PUNCTUATION_REGEX =
    BaseTokenizer.punctuationRegexFrom(ValueTokenizer.PUNCTUATION);

  /** @type {RegExp} Run regex for the characters that can be in a number. */
  static #NUMBER_RUN_REGEX = /[0-9A-Za-z_.+-]*/y;

  /** @type {RegExp} Run regex for "word" characters. */
  static #WORD_RUN_REGEX = /[0-9A-Za-z_]*/y;

  /**
   * @type {RegExp} Matcher for the common form of a decimal float: no `_`,
   * no unnecessary leading zero, and a fraction or an exponent (or both).
   * Every text it matches is a float with the value `Number()` gives it, as
   * the general rules in {@link #numberFromText} also say; it is a shortcut.
   */
  static #SIMPLE_FLOAT_REGEX =
    /^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]*(?:[eE][+-]?[0-9]+)?|[eE][+-]?[0-9]+)$/;

  /**
   * @type {RegExp} Matcher for the common form of a decimal integer: no `_`
   * and no unnecessary leading zero. Every text it matches is an integer
   * with the value `BigInt()` gives it; a shortcut, as with
   * {@link #SIMPLE_FLOAT_REGEX}.
   */
  static #SIMPLE_INTEGER_REGEX = /^[+-]?(?:0|[1-9][0-9]*)$/;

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
   * Indicates whether a character is an ASCII letter.
   *
   * @param {string} c The character, or `''`.
   * @returns {boolean} `true` iff so.
   */
  static #isLetter(c) {
    return ((c >= 'a') && (c <= 'z')) || ((c >= 'A') && (c <= 'Z'));
  }

  /**
   * Indicates whether a number token starts at the stream's position, whose
   * character is given: a digit, a sign, or a `.` followed by a digit.
   *
   * @param {string} c The character at the position.
   * @param {CharStream} stream The stream.
   * @returns {boolean} `true` iff so.
   */
  static #isNumberStart(c, stream) {
    if (((c >= '0') && (c <= '9')) || (c === '+') || (c === '-')) {
      return true;
    } else if (c !== '.') {
      return false;
    }

    const next = stream.peek(1);

    return (next >= '0') && (next <= '9');
  }

  /**
   * Indicates whether a character is a "word" character: an ASCII letter or
   * digit, or `_`.
   *
   * @param {string} c The character, or `''`.
   * @returns {boolean} `true` iff so.
   */
  static #isWordChar(c) {
    return ValueTokenizer.#isLetter(c) || ((c >= '0') && (c <= '9'))
      || (c === '_');
  }

  /**
   * Converts the text of a number token to its value, or returns `null` if
   * the text is not a valid number.
   *
   * @param {string} text The text.
   * @returns {bigint|number|null} The value, or `null`.
   */
  static #numberFromText(text) {
    if (ValueTokenizer.#SIMPLE_INTEGER_REGEX.test(text)) {
      return BigInt(text);
    } else if (ValueTokenizer.#SIMPLE_FLOAT_REGEX.test(text)) {
      return Number(text);
    }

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
