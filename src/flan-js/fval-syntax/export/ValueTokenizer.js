import { FabricInt, FabricSymbol } from '@this/data-model';
import { FlanArgError, FlanSyntaxError } from '@this/error';
import { BaseTokenizer, CharStream, PunctuationSet } from '@this/lexer';
import { IdentifierUtil } from '@this/text-syntax';
import { TagSyntax } from '@this/util';

import { AsciiCodes } from '#p/AsciiCodes';
import { StringTokenizer } from '#p/StringTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * Tokenizer for ordinary value and expression syntax: punctuation, numbers,
 * strings (whose contents a composed `StringTokenizer` reads), words, and
 * symbols. The punctuation is FVAL's ({@link #PUNCTUATION}), unless the
 * grammar gives a set of its own, as Flan's does to add `...`.
 *
 * A number token is scanned greedily and then classified (a `+` or `-`
 * being part of one only as its leading sign or its exponent's, so that any
 * other sign ends it, and a `.` being part of one only where another `.`
 * does not directly follow it, so that `0..3` is `0`, `..`, and `3` for
 * Flan's slice forms rather than one bad number); one that is not a
 * valid integer or float still comes back as a `number` token, with a `null`
 * value, so that the parser can report it in whatever way fits the context (a
 * bad number where a value is expected, a bad record key, and so on). An
 * integer too large for this implementation (`FabricInt.MAX_BITS`) is a
 * syntax error as the token is scanned, located at its start.
 *
 * A word in a tag's place may be hierarchical (`a.b.c@1`), where elsewhere a
 * `.` after a word is its own token. A tag's place is the token right after
 * a pickle opener `#`, which the tokenizer notes itself, and the token
 * after a call to {@link #expectTag}, which is how the parser marks a record
 * key's place.
 *
 * A word begins with an ASCII letter or `_`, the characters an identifier
 * (`@this/util`'s `IdentifierUtil`) begins with. A `word` token whose text is
 * an identifier is flagged as one (`Token`'s `isIdentifier`), and no other
 * token is. The scan shows it at no cost: the word is one identifier exactly
 * when nothing (no `.` part, no `@` part) follows its first run of word
 * characters, and its length is the distance the scan went. The parser takes
 * such a word as a record key or a tag without testing its text again; only
 * other words reach `TagSyntax`.
 */
export class ValueTokenizer extends BaseTokenizer {
  /**
   * @type {WhitespaceTokenizer} Tokenizer for the whitespace and comments
   * allowed before a token.
   */
  #whitespaceTokenizer;

  /** @type {StringTokenizer} Tokenizer for string literals. */
  #stringTokenizer;

  /** @type {PunctuationSet} The punctuation tokens this tokenizer makes. */
  #punctuationSet;

  /**
   * @type {?number} The position of the token in a tag's place (right after
   * a pickle opener `#`, or after {@link #expectTag}), once that token has
   * been scanned,
   * or `null` when the token scanned last was neither in a tag's place nor
   * one that puts the next token there. A word scanned at this position is
   * a tag, which may be hierarchical (`a.b.c@1`); only there: elsewhere a
   * `.` after a word is its own token (as in an expression's getter call).
   * Keyed by position, not by order, so that peeking at the tag (which scans
   * it and then rewinds) does not use the context up.
   */
  #tagPosition = null;

  /**
   * @type {boolean} Whether the next token scanned is in a tag's place: the
   * token scanned last was a pickle opener `#`, or {@link #expectTag} was
   * called since.
   */
  #afterTagOpen = false;

  /**
   * @type {number} The longest text of a number token whose digits are
   * converted with no checks around them: four bits a character, within
   * `FabricInt.SURE_BITS`.
   */
  #sureNumberLength = Math.floor(FabricInt.SURE_BITS / 4);

  /**
   * Constructs an instance.
   *
   * @param {CharStream} stream The stream to tokenize.
   * @param {?BaseTokenizer} [fallback] Tokenizer for text this one does not
   *   recognize; see {@link BaseTokenizer}.
   * @param {PunctuationSet} [punctuationSet] The punctuation tokens to make:
   *   {@link #PUNCTUATION_SET}, FVAL's, unless a grammar with more of them
   *   gives its own.
   */
  constructor(stream, fallback = null,
      punctuationSet = ValueTokenizer.PUNCTUATION_SET) {
    super(stream, fallback);

    if (!(punctuationSet instanceof PunctuationSet)) {
      throw FlanArgError.mustBe('punctuationSet', 'PunctuationSet');
    }

    this.#whitespaceTokenizer = new WhitespaceTokenizer(stream);
    this.#stringTokenizer     = new StringTokenizer(stream);
    this.#punctuationSet      = punctuationSet;
  }

  //
  // Instance members
  //

  /**
   * Puts the next token scanned in a tag's place, so that a word there may
   * be hierarchical (see the class header), as after a pickle opener.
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

    // `#` is the one punctuation token that begins with `#`, so its first
    // character code tells it, with no comparison of strings.
    this.#afterTagOpen = (token.kind === 'punctuation')
      && (token.text.charCodeAt(0) === 0x23); // `#`

    return token;
  }

  /**
   * Scans the next token, with the stream at its first character.
   *
   * @param {boolean} isTag Whether the token is in a tag's place (the token
   *   right after `#`).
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
      return this._prot_token('number',
        isTag ? this.#scanTagNumber() : this.#scanNumber());
    } else if (ValueTokenizer.#isLetter(c) || (c === '_')) {
      const isRun = this.#scanWordRest(isTag);
      const isId  = isRun
        && ((stream.position - stream.tokenStart) <= IdentifierUtil.MAX_LENGTH);

      return this._prot_token('word', null, isId);
    }

    const punctuation = this._prot_punctuation(this.#punctuationSet);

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
    const text  = this.#scanNumberText();
    const value = this.#numberValueOf(text);

    if ((value === null) && text.includes('..')) {
      // The text took a `.` which another `.` directly follows, which is no
      // part of a number (see `#scanNumberText()`). Such a text is never a
      // valid number, so only an invalid one is checked, and the valid ones
      // cost nothing for it.
      this._prot_stream.resetToken();
      return this.#numberValueOf(this.#scanCarefulNumberText());
    }

    return value;
  }

  /**
   * Scans a number token in a tag's place, with the stream at its first
   * character. There a number is a record key, and only its text is used: a
   * key may be a whole number of any length, longer than an `int` can be,
   * and converting a long run of decimal digits takes time growing faster
   * than its length. So a text too long to convert with no checks around it
   * is not converted: its value is {@link ValueTokenizer.DEFERRED_NUMBER},
   * for whatever reads it as a number after all to convert then
   * ({@link ValueTokenizer.numberValueOf}). A shorter text is converted as
   * {@link #scanNumber} converts it.
   *
   * @returns {bigint|number|null|object} The value, `null` if the text is not
   *   a valid number, or {@link ValueTokenizer.DEFERRED_NUMBER}.
   */
  #scanTagNumber() {
    const stream = this._prot_stream;
    let   text   = this.#scanNumberText();

    if ((text.length > this.#sureNumberLength) && text.includes('..')) {
      // As in `#scanNumber()`, but checked before converting.
      stream.resetToken();
      text = this.#scanCarefulNumberText();
    }

    if (text.length > this.#sureNumberLength) {
      return ValueTokenizer.DEFERRED_NUMBER;
    }

    const value = this.#numberValueOf(text);

    if ((value === null) && text.includes('..')) {
      stream.resetToken();
      return this.#numberValueOf(this.#scanCarefulNumberText());
    }

    return value;
  }

  /**
   * Converts the text of a number token to its value.
   *
   * @param {string} text The text.
   * @returns {bigint|number|null} The value, or `null` if the text is not a
   *   valid number.
   */
  #numberValueOf(text) {
    return (text.length <= this.#sureNumberLength)
      ? ValueTokenizer.#numberFromText(text)
      : this.#longNumberFromText(text);
  }

  /**
   * Converts the text of a number token too long for its digits to be converted
   * with no checks around them, throwing a syntax error for an integer too
   * large for this implementation, located at the token's start. (A method of
   * its own so that the common case makes no closures.)
   *
   * @param {string} text The text.
   * @returns {bigint|number|null} The value, or `null` if the text is not a
   *   valid number.
   */
  #longNumberFromText(text) {
    const stream   = this._prot_stream;
    const tooLarge = () => FlanSyntaxError.intTooLarge(
      FabricInt.MAX_BITS, stream.locationAt(stream.tokenStart));

    return ValueTokenizer.#numberFromText(text,
      (digits) => ValueTokenizer.#checkedBigintFrom(digits, tooLarge));
  }

  /**
   * Scans the text of a number token, with the stream at its first character:
   * a sign if the token begins with one, and the maximal run of number
   * characters; plus, where that run is a decimal number up to the `e` or
   * `E` of an exponent and a sign follows, the sign and the run after it
   * (`1e-5`). A sign is part of the token in those two places only: any other
   * `+` or `-` ends the token (`1+1` is the token `1` and then the token
   * `+1`). An exponent is only possible in decimal (non-prefixed) form, since
   * `e` is a digit in hex, so `0x1e+5` is the token `0x1e` and then `+5`.
   *
   * A `.` which another `.` directly follows is not a number character, so
   * that `0..3` is `0`, `..`, and `3` (Flan's slice forms). The run is
   * scanned here by one regex, which takes every `.`; {@link #scanNumber}
   * scans the token again, the careful way (see
   * {@link #scanCarefulNumberText}), where the text is not a valid number and
   * has a `..` in it, which keeps the common case as fast as a regex alone.
   *
   * @returns {string} The text.
   */
  #scanNumberText() {
    const stream = this._prot_stream;
    const first  = stream.peek();
    let   text   = '';

    if ((first === '+') || (first === '-')) {
      text = first;
      stream.advance();
    }

    text += this._prot_scanRun(ValueTokenizer.#NUMBER_RUN_REGEX);

    const last = text[text.length - 1];

    if (((last === 'e') || (last === 'E'))
        && ((stream.peek() === '+') || (stream.peek() === '-'))
        && ValueTokenizer.#TO_EXPONENT_REGEX.test(text)) {
      text += stream.peek();
      stream.advance();
      text += this._prot_scanRun(ValueTokenizer.#NUMBER_RUN_REGEX);
    }

    return text;
  }

  /**
   * Scans the text of a number token as {@link #scanNumberText} does, but
   * with its runs of number characters scanned carefully (see
   * {@link #scanCarefulNumberRun}).
   *
   * @returns {string} The text.
   */
  #scanCarefulNumberText() {
    const stream = this._prot_stream;
    const first  = stream.peek();
    let   text   = '';

    if ((first === '+') || (first === '-')) {
      text = first;
      stream.advance();
    }

    text += this.#scanCarefulNumberRun();

    const last = text[text.length - 1];

    if (((last === 'e') || (last === 'E'))
        && ((stream.peek() === '+') || (stream.peek() === '-'))
        && ValueTokenizer.#TO_EXPONENT_REGEX.test(text)) {
      text += stream.peek();
      stream.advance();
      text += this.#scanCarefulNumberRun();
    }

    return text;
  }

  /**
   * Scans a maximal run of the characters that can be in a number, other
   * than a sign, but for a `.` which another `.` directly follows (which
   * begins a `..` token instead): word characters, and each other `.`. The
   * `.` is checked by peeking rather than in a regex, since a run regex
   * resumes at the start of each chunk of input, with no sight of what came
   * before.
   *
   * @returns {string} The run.
   */
  #scanCarefulNumberRun() {
    const stream = this._prot_stream;
    let   text   = this._prot_scanRun(ValueTokenizer.#WORD_RUN_REGEX);

    while ((stream.peek() === '.') && (stream.peek(1) !== '.')) {
      stream.advance();
      text += '.';
      text += this._prot_scanRun(ValueTokenizer.#WORD_RUN_REGEX);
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
   * @returns {boolean} Whether the word is a single run of word characters:
   *   no `.` or `@` part.
   */
  #scanWordRest(isTag) {
    const stream = this._prot_stream;
    let   isRun  = true;

    stream.skipRun(ValueTokenizer.#WORD_RUN_REGEX);

    let c = stream.peek();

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
      const name = this.#stringTokenizer.readString();

      // An unquoted name is short enough by the tag limits; a quoted one
      // may not be.
      if (FabricSymbol.isTooLong(name)) {
        throw FlanSyntaxError.symbolTooLong(
          FabricSymbol.MAX_LENGTH, stream.locationAt(stream.tokenStart));
      }

      return this._prot_token('symbol', name);
    }

    const namePosition = stream.position;
    const first        = stream.peek();

    if (!ValueTokenizer.#isWordChar(first)) {
      throw FlanSyntaxError.expected(
        'an identifier', stream.locationAt(namePosition));
    }

    const isRun = this.#scanWordRest(true);
    const name  = stream.tokenText().slice(1);

    // A name that is an identifier, as the scan shows, is in the unquoted
    // form without testing it again.
    if (isRun && (ValueTokenizer.#isLetter(first) || (first === '_'))
        && (name.length <= IdentifierUtil.MAX_LENGTH)) {
      return this._prot_token('symbol', name);
    }

    switch (TagSyntax.unquotedFlaw(name)) {
      case null: {
        return this._prot_token('symbol', name);
      }

      case 'name': {
        throw FlanSyntaxError.invalidSymbol(
          name, stream.locationAt(namePosition));
      }

      default: {
        throw FlanSyntaxError.invalidSymbolVersion(
          name, stream.locationAt(namePosition));
      }
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The punctuation tokens of FVAL. */
  static PUNCTUATION = Object.freeze([
    '[', ']', '{', '}', '(', ')', ',', ':', '*', '.', ';', '#'
  ]);

  /**
   * @type {PunctuationSet} The set of {@link #PUNCTUATION}, for
   * `BaseTokenizer`'s `_prot_punctuation()`; the special-context tokenizers
   * of this package use it too.
   */
  static PUNCTUATION_SET = new PunctuationSet(ValueTokenizer.PUNCTUATION);

  /**
   * @type {object} The value of a number token in a tag's place whose text
   * was not converted (see `#scanTagNumber()`); {@link #numberValueOf} converts
   * it when it is wanted as a number.
   */
  static DEFERRED_NUMBER = Object.freeze({ deferredNumber: true });

  /**
   * @type {RegExp} Run regex for the characters that can be in a number,
   * other than a sign, every `.` included (see {@link #scanNumberText}).
   */
  static #NUMBER_RUN_REGEX = /[0-9A-Za-z_.]*/y;

  /**
   * @type {RegExp} Matcher for the text of a decimal number up to and
   * including the `e` or `E` of an exponent, which is where an exponent's
   * sign may follow. A hex or binary number (`0x`, `0b`) does not match:
   * there an `e` is a digit, or no part of a number at all.
   */
  static #TO_EXPONENT_REGEX = /^[+-]?(?![0-9]*[xXbB])[0-9_.]*[eE]$/;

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
   * @type {RegExp} Matcher for the common form of a decimal `int` literal: no
   * `_` and no unnecessary leading zero. Every text it matches is an `int`
   * literal with the value `BigInt()` gives it; a shortcut, as with
   * {@link #SIMPLE_FLOAT_REGEX}.
   */
  static #SIMPLE_INT_REGEX = /^[+-]?(?:0|[1-9][0-9]*)$/;

  /** @type {RegExp} Matcher for a decimal `int` literal, `_` allowed. */
  static #DECIMAL_INT_REGEX = /^[+-]?(?:0|[1-9](?:[0-9_]*[0-9])?)$/;

  /**
   * @type {Uint8Array} Whether each character code below 128 is a hex digit
   * or `_` (`1`) or not (`0`), for {@link #isPrefixedInt}.
   */
  static #HEX_DIGIT_CODES = Uint8Array.from({ length: 128 },
    (_unused, c) => (/[_0-9A-Fa-f]/.test(String.fromCharCode(c)) ? 1 : 0));

  /**
   * @type {Uint8Array} Whether each character code below 128 is a binary
   * digit or `_` (`1`) or not (`0`), for {@link #isPrefixedInt}.
   */
  static #BINARY_DIGIT_CODES = Uint8Array.from({ length: 128 },
    (_unused, c) => (/[_01]/.test(String.fromCharCode(c)) ? 1 : 0));

  /**
   * @type {number} The fewest digits {@link #isPrefixedInt} reads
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
   * Gets the value of a number token, converting its text now if the
   * tokenizer deferred it ({@link #DEFERRED_NUMBER}), with the checks a
   * number token has where it is scanned as a value.
   *
   * @param {Token} token The number token.
   * @returns {bigint|number|null} The value, or `null` if the text is not a
   *   valid number.
   * @throws {FlanSyntaxError} Thrown, located at the token, if the text
   *   is an integer too large for this implementation.
   */
  static numberValueOf(token) {
    const value = token.value;

    if (value !== ValueTokenizer.DEFERRED_NUMBER) {
      return value;
    }

    const tooLarge = () => FlanSyntaxError.intTooLarge(
      FabricInt.MAX_BITS, token.location);

    return ValueTokenizer.#numberFromText(token.text,
      (digits) => ValueTokenizer.#checkedBigintFrom(digits, tooLarge));
  }

  /**
   * Indicates whether text, after any sign, is a hex or binary `int` literal:
   * `0x` or `0b` (in either case), then digits of that base and `_`, ending
   * with a digit. Checks the digits a character code at a time, against a
   * table.
   *
   * @param {string} unsigned The text, after any sign.
   * @returns {boolean} `true` iff so.
   */
  static #isPrefixedInt(unsigned) {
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

    // We read a long run of digits through `AsciiCodes` a slice at a time, and
    // a short one with `charCodeAt()`, which costs less for a few. (A number
    // token is all ASCII.)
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
   * throwing the error `tooLarge` makes for an integer of more bits than
   * `FabricInt.MAX_BITS`: before it is converted, where its digits show it
   * to be too large.
   *
   * @param {string} digits The digits.
   * @param {() => FlanSyntaxError} tooLarge Makes the error for an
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

    // A limit of the engine, as of Node 26 (V8 14.6): `BigInt()` on decimal
    // digits is the one conversion there is, and its time grows faster than
    // the digit count, so that a literal of 10 million digits takes about
    // 4 seconds (hex and binary digits convert in linear time). `labs` has
    // no way around it either. Should the engine's conversion improve, the
    // figure in the manual's limits page is what to re-measure.
    return FabricInt.convertWithin(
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
    if (ValueTokenizer.#SIMPLE_INT_REGEX.test(text)) {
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

    if (ValueTokenizer.#DECIMAL_INT_REGEX.test(text)
        || ValueTokenizer.#isPrefixedInt(unsigned)) {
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
