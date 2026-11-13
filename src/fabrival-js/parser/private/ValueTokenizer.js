import { FabricInteger } from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';
import { BaseTokenizer, CharStream, PunctuationSet } from '@this/lexer';
import { IdentifierUtil, TagSyntax } from '@this/util';

import { AsciiCodes } from '#p/AsciiCodes';
import { StringTokenizer } from '#p/StringTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * Tokenizer for ordinary value and expression syntax: punctuation (including
 * the two-character marker `##`), numbers, strings (whose contents a
 * composed `StringTokenizer` reads), words, and symbols.
 *
 * A number token is scanned greedily and then classified; one that is not a
 * valid integer or float still comes back as a `number` token, with a `null`
 * value, so that the parser can report it in whatever way fits the context (a
 * bad number where a value is expected, a bad record key, and so on). An
 * integer too large for this implementation (`FabricInteger.MAX_BITS`) is
 * refused as the token is scanned, located at its start.
 *
 * A word in a tag's place may be hierarchical (`a.b.c@1`), where elsewhere a
 * `.` after a word is its own token. A tag's place is the token right after
 * an instance opener `#` or a primitive form opener `##`, which the tokenizer
 * notes itself, and the token after a call to {@link #expectTag}, which is
 * how the parser marks a record key's place.
 *
 * A `word` token whose text is an identifier (`@this/util`'s
 * `IdentifierUtil`) says so (`Token`'s `isIdentifier`), and no other token
 * does. The scan shows it for free: the word's first run is scanned without
 * `_`, so the word is one identifier exactly when nothing (no `_`, no `.`
 * part, no `@` part) follows that run, and its length is the distance the
 * scan went. The parser takes such a word as a record key or a tag without
 * testing its text again; only other words reach `TagSyntax`.
 *
 * For the statements of a program, which a line break can end, the parser
 * turns on the tokenizer's **line mode** ({@link #endAtLineBreaks}): a line
 * break which is not inside a comment then ends the text, so that the token
 * there is an `end` token, at the line break, which is left unconsumed.
 * Inside a delimiter a line break is whitespace, so an opening `(`, `[`, or
 * `{` turns the mode off (noted as the whitespace before it is skipped, so
 * peeking at the opener does too), and the parser turns it back on where it
 * is again outside every delimiter ({@link #resumeAtLineBreaks} after a
 * closing `)` that a parser of the value grammar reads, and
 * {@link #endAtLineBreaks} after anything else).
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
   * an instance opener `#` or a primitive form opener `##`, or after
   * {@link #expectTag}), once that token has been scanned,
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
   * token scanned last was an instance opener `#` or a primitive form opener
   * `##`, or {@link #expectTag} was called since.
   */
  #afterTagOpen = false;

  /**
   * @type {number} The longest text of a number token whose digits are
   * converted with no checks around them: four bits a character, within
   * `FabricInteger.SURE_BITS`.
   */
  #sureNumberLength = Math.floor(FabricInteger.SURE_BITS / 4);

  /**
   * @type {boolean} Whether line mode is on: a line break outside a comment
   * ends the text.
   */
  #lineMode = false;

  /**
   * @type {number} The position of the opening delimiter that last turned
   * line mode off, or `-1` if none did since {@link #endAtLineBreaks}.
   */
  #lineModeOpener = -1;

  /**
   * @type {boolean} Whether the whitespace and comments before the current
   * token, skipped in line mode, ended at a line break. Only line mode ever
   * sets it, and a line break leaves the mode on.
   */
  #atLineBreak = false;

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

  //
  // Instance members
  //

  /**
   * Turns line mode on (see the class header): from the next token on, a line
   * break outside a comment ends the text, until an opening delimiter turns
   * the mode off.
   */
  endAtLineBreaks() {
    this.#lineMode       = true;
    this.#lineModeOpener = -1;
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

  /**
   * Turns line mode back on after the closing delimiter that matches the
   * opening one at the given position, if that opener is the one that turned
   * it off; otherwise the delimiter was inside another, and the mode stays
   * off.
   *
   * @param {number} openerPosition The position of the opening delimiter.
   */
  resumeAtLineBreaks(openerPosition) {
    if (openerPosition === this.#lineModeOpener) {
      this.endAtLineBreaks();
    }
  }

  /** @override */
  _impl_skipLeading() {
    if (this.#lineMode) {
      this.#skipInLineMode();
    } else {
      this.#whitespaceTokenizer.skip();
    }
  }

  /** @override */
  _impl_next() {
    if (this.#atLineBreak) {
      return this._prot_token('end', null);
    }

    const position = this._prot_stream.tokenStart;

    if (this.#afterTagOpen) {
      this.#tagPosition = position;
    } else if (this.#tagPosition !== position) {
      this.#tagPosition = null;
    }

    const token = this.#next(this.#tagPosition === position);
    const text  = token.text;

    this.#afterTagOpen = (token.kind === 'punctuation')
      && ((text === '#') || (text === '##'));

    return token;
  }

  /**
   * Skips the whitespace and comments before a token in line mode, up to a
   * line break outside a comment, noting whether it stopped at one, and
   * turning the mode off if the token is an opening delimiter.
   */
  #skipInLineMode() {
    const c = this.#whitespaceTokenizer.skipWithinLine();

    this.#atLineBreak = (c === '\n') || (c === '\r');

    if ((c === '(') || (c === '[') || (c === '{')) {
      // Inside a delimiter, a line break is whitespace.
      this.#lineMode       = false;
      this.#lineModeOpener = this._prot_stream.position;
    }
  }

  /**
   * Scans the next token, with the stream at its first character.
   *
   * @param {boolean} isTag Whether the token is in a tag's place (the token
   *   right after `#` or `##`).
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
      return this._prot_token('number', this.#scanNumber());
    } else if (ValueTokenizer.#isLetter(c)) {
      const isRun = this.#scanWordRest(isTag);
      const isId  = isRun
        && ((stream.position - stream.tokenStart) <= IdentifierUtil.MAX_LENGTH);

      return this._prot_token('word', null, isId);
    }

    const punctuation =
      this._prot_punctuation(ValueTokenizer.PUNCTUATION_SET);

    if (punctuation !== null) {
      return punctuation;
    }

    return this._prot_unrecognized();
  }

  /**
   * Scans a number token, with the stream at its first character, and
   * converts its text to its value.
   *
   * @returns {bigint|number|null} The value, or `null` if the text is not a
   *   valid number.
   */
  #scanNumber() {
    const text = this.#scanNumberText();

    return (text.length <= this.#sureNumberLength)
      ? ValueTokenizer.#numberFromText(text)
      : this.#longNumberFromText(text);
  }

  /**
   * Converts the text of a number token too long for its digits to be
   * converted with no checks around them, refusing an integer too large for
   * this implementation, located at the token's start. (A method of its own
   * so that the common case makes no closures.)
   *
   * @param {string} text The text.
   * @returns {bigint|number|null} The value, or `null` if the text is not a
   *   valid number.
   */
  #longNumberFromText(text) {
    const stream   = this._prot_stream;
    const tooLarge = () => FabrivalSyntaxError.integerTooLarge(
      FabricInteger.MAX_BITS, stream.locationAt(stream.tokenStart));

    return ValueTokenizer.#numberFromText(text,
      (digits) => ValueTokenizer.#checkedBigintFrom(digits, tooLarge));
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
   * The first run is scanned in two steps, letters and digits first and then
   * the rest of the word characters if a `_` follows, so that the scan shows
   * whether the word is a single run of letters and digits.
   *
   * @param {boolean} isTag Whether the word is in a tag's place, where it may
   *   be hierarchical.
   * @returns {boolean} Whether the word is a single run of ASCII letters and
   *   digits: no `_`, and no `.` or `@` part.
   */
  #scanWordRest(isTag) {
    const stream = this._prot_stream;
    let   isRun  = true;

    stream.skipRun(ValueTokenizer.#ALPHANUMERIC_RUN_REGEX);

    let c = stream.peek();

    if (c === '_') {
      isRun = false;
      stream.skipRun(ValueTokenizer.#WORD_RUN_REGEX);
      c = stream.peek();
    }

    while (isTag && (c === '.')
        && ValueTokenizer.#isWordChar(stream.peek(1))) {
      isRun = false;
      stream.advance();
      stream.skipRun(ValueTokenizer.#WORD_RUN_REGEX);
      c = stream.peek();
    }

    if (c === '@') {
      isRun = false;
      stream.advance();
      stream.skipRun(ValueTokenizer.#WORD_RUN_REGEX);
    }

    return isRun;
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
    const first        = stream.peek();

    if (!ValueTokenizer.#isWordChar(first)) {
      throw FabrivalSyntaxError.expected(
        'an identifier', stream.locationAt(namePosition));
    }

    const isRun = this.#scanWordRest(true);
    const name  = stream.tokenText().slice(1);

    // A name that is an identifier, as the scan shows, is in the unquoted
    // form without testing it again.
    if (isRun && ValueTokenizer.#isLetter(first)
        && (name.length <= IdentifierUtil.MAX_LENGTH)) {
      return this._prot_token('symbol', name);
    }

    switch (TagSyntax.unquotedFlaw(name)) {
      case null: {
        return this._prot_token('symbol', name);
      }

      case 'name': {
        throw FabrivalSyntaxError.invalidSymbol(
          name, stream.locationAt(namePosition));
      }

      default: {
        throw FabrivalSyntaxError.invalidSymbolVersion(
          name, stream.locationAt(namePosition));
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The punctuation tokens of FVAL, longest
   * first so that the longest match wins.
   */
  static PUNCTUATION = Object.freeze([
    '##', '[', ']', '{', '}', '(', ')', ',', ':', '*', '.', ';', '#'
  ]);

  /**
   * @type {PunctuationSet} The set of {@link #PUNCTUATION}, for
   * `BaseTokenizer`'s `_prot_punctuation()`; the special-context tokenizers
   * of this package use it too.
   */
  static PUNCTUATION_SET = new PunctuationSet(ValueTokenizer.PUNCTUATION);

  /** @type {RegExp} Run regex for the characters that can be in a number. */
  static #NUMBER_RUN_REGEX = /[0-9A-Za-z_.+-]*/y;

  /**
   * @type {RegExp} Run regex for ASCII letters and digits, the "word"
   * characters other than `_`.
   */
  static #ALPHANUMERIC_RUN_REGEX = /[0-9A-Za-z]*/y;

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

  /**
   * @type {Uint8Array} Whether each character code below 128 is a hex digit
   * or `_` (`1`) or not (`0`), for {@link #isPrefixedInteger}.
   */
  static #HEX_DIGIT_CODES = Uint8Array.from({ length: 128 },
    (_unused, c) => (/[_0-9A-Fa-f]/.test(String.fromCharCode(c)) ? 1 : 0));

  /**
   * @type {Uint8Array} Whether each character code below 128 is a binary
   * digit or `_` (`1`) or not (`0`), for {@link #isPrefixedInteger}.
   */
  static #BINARY_DIGIT_CODES = Uint8Array.from({ length: 128 },
    (_unused, c) => (/[_01]/.test(String.fromCharCode(c)) ? 1 : 0));

  /**
   * @type {number} The fewest digits {@link #isPrefixedInteger} reads
   * through `AsciiCodes` rather than with `charCodeAt()`: about where that
   * costs less.
   */
  static #LONG_DIGITS = 256;

  /** @type {number} `log2(10)`, the bits per decimal digit. */
  static #LOG2_10 = Math.log2(10);

  /**
   * @type {RegExp} Matcher for a finite float with all `_`s removed. Requires
   * a dot or an exponent.
   */
  static #FLOAT_REGEX =
    /^[+-]?(?:[0-9]+\.[0-9]*(?:[eE][+-]?[0-9]+)?|\.[0-9]+(?:[eE][+-]?[0-9]+)?|[0-9]+[eE][+-]?[0-9]+)$/;

  /**
   * Indicates whether text, after any sign, is a hex or binary integer: `0x`
   * or `0b` (in either case), then digits of that base and `_`, ending with
   * a digit. The digits are checked a character code at a time, against a
   * table.
   *
   * @param {string} unsigned The text, after any sign.
   * @returns {boolean} `true` iff so.
   */
  static #isPrefixedInteger(unsigned) {
    let codes;

    if (unsigned.startsWith('0x') || unsigned.startsWith('0X')) {
      codes = ValueTokenizer.#HEX_DIGIT_CODES;
    } else if (unsigned.startsWith('0b') || unsigned.startsWith('0B')) {
      codes = ValueTokenizer.#BINARY_DIGIT_CODES;
    } else {
      return false;
    }

    const length = unsigned.length;

    // At least one digit, and the last not `_`.
    if ((length === 2) || unsigned.endsWith('_')) {
      return false;
    }

    // A long run of digits is read through `AsciiCodes` a slice at a time,
    // and a short one with `charCodeAt()`, which costs less for a few. (A
    // number token is all ASCII.)
    if (length < ValueTokenizer.#LONG_DIGITS) {
      for (let i = 2; i < length; i++) {
        const c = unsigned.charCodeAt(i);

        if ((c >= 128) || (codes[c] === 0)) {
          return false;
        }
      }

      return true;
    }

    const slice = AsciiCodes.SLICE_LENGTH;

    for (let start = 2; start < length; start += slice) {
      const chars = AsciiCodes.of(
        unsigned, start, Math.min(start + slice, length));

      for (let i = 0; i < chars.length; i++) {
        if (codes[chars[i]] !== 1) {
          return false;
        }
      }
    }

    return true;
  }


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
   * Converts the digits of an integer to its value, as `BigInt()` does (a
   * decimal integer with an optional sign, or `0x` or `0b` and digits),
   * refusing an integer of more bits than `FabricInteger.MAX_BITS`: before
   * it is converted, where its digits show it to be too large.
   *
   * @param {string} digits The digits.
   * @param {() => FabrivalSyntaxError} tooLarge Makes the error for an
   *   integer too large.
   * @returns {bigint} The value.
   */
  static #checkedBigintFrom(digits, tooLarge) {
    // The least and greatest bit lengths the digits allow: exact for hex
    // and binary but for the bits of the first nonzero digit, and within a
    // digit's worth for decimal (which has no leading zeros).
    const body   = digits.replace(/^[+-]/, '');
    const prefix = body.slice(0, 2).toLowerCase();
    let   least;
    let   most;

    if ((prefix === '0x') || (prefix === '0b')) {
      const first = body.slice(2).search(/[^0]/); // -1 if all zeros.
      const count = (first < 0) ? 0 : (body.length - 2 - first);
      const width = (prefix === '0x') ? 4 : 1;

      most  = count * width;
      least = (count === 0) ? 0 : (most - width + 1);
    } else {
      least = Math.floor((body.length - 1) * ValueTokenizer.#LOG2_10);
      most  = Math.ceil(body.length * ValueTokenizer.#LOG2_10);
    }

    return FabricInteger.convertWithin(
      () => BigInt(digits), least, most, tooLarge);
  }

  /**
   * Converts the text of a number token to its value, or returns `null` if
   * the text is not a valid number.
   *
   * @param {string} text The text.
   * @param {(digits: string) => bigint} [toBigint] Converts an integer's
   *   digits, as `BigInt()` takes them; default `BigInt()` itself, for text
   *   short enough that its integer cannot be too large.
   * @returns {bigint|number|null} The value, or `null`.
   */
  static #numberFromText(text, toBigint = BigInt) {
    if (ValueTokenizer.#SIMPLE_INTEGER_REGEX.test(text)) {
      return toBigint(text);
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
        || ValueTokenizer.#isPrefixedInteger(unsigned)) {
      // `BigInt()` takes only a lowercase prefix. Each step copies the text
      // only if it changes something.
      const digits = unsigned.includes('_')
        ? unsigned.replaceAll('_', '')
        : unsigned;
      const result = toBigint(/^0[BX]/.test(digits)
        ? `0${digits[1].toLowerCase()}${digits.slice(2)}`
        : digits);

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
