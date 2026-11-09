import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat,
  FabricHash, FabricInstance, FabricInteger, FabricKeyPair, FabricNull,
  FabricRecord, FabricRegExp, FabricString, FabricSymbol, FabricUnavailable,
  FabricUndefined, Hole
} from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import { Base64Url, IdentifierUtil, StringUtil, TagSyntax } from '@this/util';

import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';
import { HexTokenizer } from '#p/HexTokenizer';
import { BaseParser } from '#x/BaseParser';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * Base class for the parsers of `FabricValue` literal text: the productions
 * the value grammars share, per the manual's FVAL1 chapter
 * (`docs/manual/formats/fval1/`) and `fvi` language page
 * (`docs/manual/fvi-lang/`). There are two grammars. FVAL1, the strict
 * interchange syntax, is `@this/codec-fval1`'s `Fval1Parser`, which adds the
 * document level (a series of values, or exactly one, each optionally
 * prefixed `fval1:`); the value grammar of the `fvi` language syntax, a
 * superset of FVAL1's, is `@this/expression`'s, which reads the literals of
 * an expression. The one production they differ in is the tag of an
 * instance or a hash: this class reads the broad tag forms (a quoted string,
 * or an unquoted `.`-joined run of identifiers with an optional whole-number
 * version) and leaves it to a subclass's {@link #_impl_checkTag} to refuse
 * what its grammar does not admit.
 *
 * Ordinary syntax comes from the base class's tokenizer. The digits of a
 * `[# #]` form have their own tokenizers on the same stream, one per base:
 * {@link HexTokenizer} for hex and {@link Base64UrlTokenizer} for base64.
 * Just after `[#`, the parser looks at the stream itself to tell a base
 * marker (a `bytes` value) from a tag (a `hash` value).
 *
 * A grammar may also admit **parts** at the value positions of a compound
 * literal (FVAL1 admits none): each begins with a `(` where FVAL1 would
 * have a value, a key, a tag, a payload, or a hole count, and the concrete
 * grammar reads it ({@link #_impl_parsePart}). A compound literal with any
 * part inside it, at any depth, is not a value but a **construction**,
 * which the concrete grammar makes from the parts this class hands it
 * ({@link #_impl_construct}). One with none is a value, made here exactly
 * as it would be with no such grammar.
 *
 * Every character and token this class reads comes through
 * {@link BaseParser}'s seams: the `CharStream` (`_prot_stream`), the
 * tokenizers built on it, and `_prot_next()` / `_prot_peek()`. Locations are
 * asked of tokens and the stream only to construct errors, never while
 * reading well-formed text, which is what lets the `errors` read option
 * (located or minimal; see `CharStream`) change what an error carries
 * without changing anything here.
 */
export class BaseValueParser extends BaseParser {
  /** @type {HexTokenizer} Tokenizer for hex digits in a `[# #]` form. */
  #hexTokenizer;

  /** @type {Base64UrlTokenizer} Tokenizer for base64 digits in a `[# #]`. */
  #base64UrlTokenizer;

  /**
   * @type {number} How many parts (see {@link #_impl_parsePart}) have been
   * read so far. A compound literal compares the count before and after its
   * contents to tell whether it is a construction.
   */
  #partCount = 0;

  /**
   * @type {number} How many primitive forms are being read, one inside
   * another. No part is admitted anywhere inside one.
   */
  #primitiveDepth = 0;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see `CharStream`.
   * @param {?string} [path] The file path or other designation of the source,
   *   for error locations; `null` if it has none.
   * @param {{ errors?: string }} [options] The read options; see
   *   `CharStream.optionsFrom()`.
   */
  constructor(source, path = null, options = {}) {
    super(source, path, options);

    const stream    = this._prot_stream;
    const tokenizer = this._prot_tokenizer;

    this.#hexTokenizer       = new HexTokenizer(stream, tokenizer);
    this.#base64UrlTokenizer = new Base64UrlTokenizer(stream, tokenizer);
  }

  /**
   * Parses one value, consuming its tokens. In a grammar which admits parts,
   * the result is a construction (see {@link #_impl_construct}) if the
   * value is a compound literal with parts inside it.
   *
   * @returns {BaseFabricValue|object} The value, or the construction.
   */
  parseValue() {
    return this.#valueFrom(this._prot_next());
  }

  /**
   * Consumes the `:` of a format prefix, if the given just-read word token is
   * one: a word immediately followed by `:` (no whitespace between) at the
   * top level is a format prefix, whatever the word. The caller decides what
   * to do with it (FVAL1 recognizes only `fval1:`; an expression takes
   * none).
   *
   * @param {object} token The word token just read.
   * @returns {?string} The prefix as written, colon included, or `null` if
   *   the word is not one (in which case nothing is consumed).
   */
  _prot_consumeFormatPrefix(token) {
    const colon    = this._prot_peek();
    const adjacent = colon.isPunctuation(':')
      && (colon.position === (token.position + token.text.length));

    if (!adjacent) {
      return null;
    }

    this._prot_next(); // The `:`.

    return `${token.text}:`;
  }

  /**
   * Parses one value whose first token has been read, consuming the rest of
   * its tokens. This is {@link #parseValue} for a subclass which has already
   * read the first token to decide what it is looking at.
   *
   * @param {object} token The first token.
   * @returns {BaseFabricValue|object} The value, or the construction.
   */
  _prot_valueFrom(token) {
    return this.#valueFrom(token);
  }

  /**
   * Checks a tag this grammar has read, for an instance or a hash, refusing
   * it if the grammar does not admit it. The base class has already read
   * the tag in one of the broad forms (a string literal, or an unquoted tag
   * whose name is a `.`-joined run of identifiers and whose version, if
   * any, is a minimal whole number); this says whether the concrete grammar
   * takes it.
   *
   * @abstract
   * @param {string} tag_unused The tag.
   * @param {Token} token_unused The tag's token, as written: a `string`
   *   token for a quoted tag, else a `word` or `number` token.
   * @param {boolean} isHash_unused Whether it is a hash algorithm tag (else
   *   an instance type tag).
   * @throws {FabrivalSyntaxError} Thrown if the grammar refuses the tag.
   */
  _impl_checkTag(tag_unused, token_unused, isHash_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_checkTag');
  }

  /**
   * Makes a construction: what a compound literal is when it has parts
   * inside it (see {@link #_impl_parsePart}), directly or within a nested
   * compound literal, which is then a construction itself. This class calls
   * it only once a part has been read, so a grammar which admits none need
   * not implement it. The parts, by type:
   *
   * * `array`: the elements in order, each a value, a hole (`Hole.INSTANCE`,
   *   one per hole of a `void` or a `void * <N>`), a part (the count's, for
   *   a `void * (...)`), or a construction.
   * * `record`: the `[key, value]` entries in order, each key a string or a
   *   part, each value a value, a part, or a construction.
   * * `instance`: `[tag, payload]`, the tag a symbol or a part, the payload a
   *   value, a part, or a construction.
   * * `hash`: `[tag, payload]`, the tag a symbol or a part, the payload a
   *   `bytes` value or a part.
   *
   * @abstract
   * @param {string} type_unused The type: `array`, `record`, `instance`, or
   *   `hash`.
   * @param {Array<*>} parts_unused The parts, as above.
   * @returns {object} The construction, which must not be a value.
   */
  _impl_construct(type_unused, parts_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_construct');
  }

  /**
   * Parses what the grammar admits, beyond FVAL1, between the parentheses
   * of an instance's payload, `#<tag>(...)`, after the `(`, which has just
   * been read, through the `)`. Nothing inside a primitive form is asked. A
   * grammar which admits nothing more leaves this unimplemented: this default
   * returns `null`, and the parentheses then hold a value, as in FVAL1.
   *
   * @returns {?BaseFabricValue|object} The payload: a value, if what was
   *   read denotes one as it stands; else a part (see
   *   {@link #_impl_parsePart}), which makes the instance a construction.
   *   Or `null` if the grammar admits nothing more, with nothing more
   *   consumed.
   */
  _impl_parseParenthesizedPayload() {
    return null;
  }

  /**
   * Parses a part: what the grammar admits, beyond FVAL1, at a value position
   * of a compound literal where the next token is a `(`, which has just been
   * read. The positions: `element` (an array element), `holeCount` (the
   * count of a `void * <N>`), `recordKey`, `recordValue`, `instanceTag`,
   * `hashTag`, and `hashPayload`. (An instance's payload in parentheses has
   * a hook of its own, {@link #_impl_parseParenthesizedPayload}.) Nothing
   * inside a
   * primitive form is such a position. A grammar which admits no parts
   * leaves this unimplemented: this default returns `null`, and the `(` is
   * then the syntax error it would be with no such hook.
   *
   * @param {string} position_unused The position, as above.
   * @returns {?object} The part, which must not be a value, consumed through
   *   its closing `)`; or `null` if the grammar admits none, with nothing
   *   more consumed.
   */
  _impl_parsePart(position_unused) {
    return null;
  }

  /**
   * Parses one value whose first token has been read, consuming the rest of
   * its tokens. At a value position of a compound literal, a part (see
   * {@link #_impl_parsePart}) is admitted in its place.
   *
   * @param {object} token The first token.
   * @param {?string} [position] The value position (as
   *   {@link #_impl_parsePart} names them), if this is one.
   * @returns {BaseFabricValue|object} The value, the construction, or the
   *   part.
   */
  #valueFrom(token, position = null) {
    switch (token.kind) {
      case 'string': {
        return new FabricString(token.value);
      }

      case 'symbol': {
        return new FabricSymbol(token.value);
      }

      case 'number': {
        return BaseValueParser.#valueFromNumber(token);
      }

      case 'word': {
        return BaseValueParser.#valueFromKeyword(token);
      }

      case 'punctuation': {
        switch (token.text) {
          case '[':  return this.#parseArrayRest();
          case '{':  return this.#parseRecordRest(token);
          case '#':  return this.#parseInstanceRest(token);
          case '[:': return this.#parsePrimitiveFormRest();
          case '[#': return this.#parseHashFormRest();
          case '(':  return this.#partOrMismatch(position, token, 'a value');
        }
        break;
      }
    }

    throw this._prot_mismatch(token, 'a value');
  }

  /**
   * Parses a part at a value position, after its `(`, if the grammar admits
   * one there (see {@link #_impl_parsePart}), counting it.
   *
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @returns {?object} The part, or `null` if none is admitted.
   */
  #partAt(position) {
    if ((position === null) || (this.#primitiveDepth !== 0)) {
      return null;
    }

    const part = this._impl_parsePart(position);

    if (part !== null) {
      this.#partCount++;
    }

    return part;
  }

  /**
   * Parses a part at a value position, given the token just read there: if
   * it is a `(` and the grammar admits a part there, the part it begins;
   * otherwise, throws the syntax error the token is.
   *
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @param {Token} open The token.
   * @param {string} what What is required in its place, for the error.
   * @returns {object} The part.
   */
  #partOrMismatch(position, open, what) {
    const part = open.isPunctuation('(') ? this.#partAt(position) : null;

    if (part === null) {
      throw this._prot_mismatch(open, what);
    }

    return part;
  }

  /**
   * Parses the rest of an array, after the `[`.
   *
   * @returns {FabricArray|object} The array value, or the construction.
   */
  #parseArrayRest() {
    const parts    = this.#partCount;
    const elements = [];
    let   token    = this._prot_next();

    if (token.isPunctuation(']')) {
      return new FabricArray(elements);
    }

    for (;;) {
      this.#parseElementInto(token, elements);

      const separator = this._prot_next();

      if (separator.isPunctuation(']')) {
        return (this.#partCount === parts)
          ? new FabricArray(elements)
          : this._impl_construct('array', elements);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `]`');
      }

      token = this._prot_next();
    }
  }

  /**
   * Makes the error for a record literal, just read through its `}`, which
   * names a key twice: located at the first key which repeats an earlier
   * one. Nothing was kept while reading the record to locate it; instead,
   * the record's text, which the stream keeps for locating errors, is read
   * again from its `{` by a fresh parser of this one's grammar, noting each
   * key's position until one repeats. Reading with minimal errors, the
   * stream keeps no text and the error has no line or column to report, so
   * there is no reading again.
   *
   * @param {Array<Array<*>>} entries The `[key, value]` entries, in order,
   *   with a repeated key among them.
   * @param {number} start The position of the record's `{`.
   * @returns {FabrivalSyntaxError} The error.
   */
  #duplicateKeyError(entries, start) {
    const stream = this._prot_stream;
    const seen   = new Set();
    let   at     = 0;

    // There is a repeat, so this stops at it.
    while (!seen.has(entries[at][0])) {
      seen.add(entries[at][0]);
      at++;
    }

    const key  = StringUtil.escapeContent(entries[at][0]);
    const text = stream.retainedTextFrom(start);

    if (text === null) {
      return FabrivalSyntaxError.duplicateKey(key, stream.locationAt(start));
    }

    // The text read already, so it reads the same way again (with no parts:
    // the record is a literal).
    const Parser = /** @type {new (source: string) => BaseValueParser} */
      (this.constructor);
    const offset = new Parser(text).#repeatedKeyOffset();

    return FabrivalSyntaxError.duplicateKey(
      key, stream.locationAt(start + offset));
  }

  /**
   * Parses the hex digits of a `[# #]` form, after the `0x` marker, through
   * and including the closing `#]`: runs of digits with whitespace between,
   * taken together.
   *
   * @param {boolean} allowEmpty Whether no digits at all is acceptable.
   * @returns {FabricBytes} The bytes.
   */
  #parseHexContent(allowEmpty) {
    let run   = '';
    let first = null; // The first digits token, for errors.

    for (;;) {
      const token = this.#hexTokenizer.next();

      if (token.isPunctuation('#]')) {
        if (!allowEmpty && (run === '')) {
          throw FabrivalSyntaxError.emptyHashPayload(token.location);
        }
        break;
      } else if (token.kind !== 'hexRun') {
        throw this._prot_mismatch(token, 'hex digits or `#]`');
      } else if (!/^[0-9a-fA-F]*$/.test(token.value)) {
        throw FabrivalSyntaxError.invalidHexDigits(token.value, token.location);
      }

      first ??= token;
      run    += token.value;
    }

    if ((run.length % 2) !== 0) {
      // There are digits, so there is a first token.
      throw FabrivalSyntaxError.oddHexDigits(
        run, /** @type {Token} */ (first).location);
    }

    const bytes = new Uint8Array(run.length / 2);

    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(run.slice(i * 2, (i * 2) + 2), 16);
    }

    return new FabricBytes(bytes);
  }

  /**
   * Parses the base64 digits of a `[# #]` form, after the marker (or where
   * the default base applies), through and including the closing `#]`: runs
   * of digits with whitespace between, taken together and validated as one
   * base64url text.
   *
   * @param {boolean} allowEmpty Whether no digits at all is acceptable.
   * @returns {FabricBytes} The bytes.
   */
  #parseBase64Content(allowEmpty) {
    let run   = '';
    let first = null; // The first digits token, for errors.

    for (;;) {
      const token = this.#base64UrlTokenizer.next();

      if (token.isPunctuation('#]')) {
        if (!allowEmpty && (run === '')) {
          throw FabrivalSyntaxError.emptyHashPayload(token.location);
        }
        break;
      } else if (token.kind !== 'base64url') {
        throw this._prot_mismatch(token, 'base64 digits or `#]`');
      }

      first ??= token;
      run    += token.value;
    }

    if (run === '') {
      return new FabricBytes(new Uint8Array(0));
    }

    // Recognition rules, in this order: a standard-base64 character, then
    // padding, then what `problemOf()` finds (length, then canonical form).
    // The run can contain nothing else, since the tokenizer scans exactly the
    // base64url alphabet plus `+`, `/`, and `=`. There are digits, so there
    // is a first token, which locates any problem.
    const firstToken = /** @type {Token} */ (first);
    const standard   = /[+/]/.exec(run);

    if (standard !== null) {
      throw FabrivalSyntaxError.hashPayloadStandardBase64Character(
        standard[0], firstToken.location);
    } else if (run.includes('=')) {
      throw FabrivalSyntaxError.hashPayloadPadded(firstToken.location);
    }

    const problem = Base64Url.problemOf(run);

    switch (problem?.kind) {
      case undefined: {
        break;
      }

      case 'badLength': {
        throw FabrivalSyntaxError.hashPayloadBadLength(firstToken.location);
      }

      case 'nonCanonical': {
        throw FabrivalSyntaxError.hashPayloadNonCanonical(firstToken.location);
      }
    }

    return new FabricBytes(Base64Url.decode(run));
  }

  /**
   * Consumes a base marker if one comes next (after whitespace): `0x` in
   * either case, or the word `base64`. A marker is a token which must be
   * followed by whitespace before any digits; with no digits, the closing
   * `#]` may follow it directly.
   *
   * @returns {?string} `hex` or `base64`, or `null` if no marker was there.
   */
  #consumeBaseMarker() {
    const stream = this._prot_stream;

    this._prot_skipWhitespace();

    let marker = null;

    if (stream.startsWith('0x') || stream.startsWith('0X')) {
      marker = stream.peek(0) + stream.peek(1);
    } else if (stream.startsWith('base64')
        && !BaseValueParser.#WORD_CHAR_REGEX.test(stream.peek(6))) {
      marker = 'base64';
    }

    if (marker === null) {
      return null;
    }

    stream.advance(marker.length);

    if (!BaseValueParser.#WHITESPACE_REGEX.test(stream.peek(0))
        && !stream.startsWith('#]')) {
      throw FabrivalSyntaxError.baseMarkerNotSeparated(
        marker, this._prot_location());
    }

    return (marker === 'base64') ? 'base64' : 'hex';
  }

  /**
   * Parses the rest of a `[# ... #]` form, after the `[#`: a bytes value if
   * a base marker comes next, otherwise a hash. `base64` followed by a `:` is
   * a hash tag, not a marker.
   *
   * @returns {FabricBytes|FabricHash|object} The value, or the construction.
   */
  #parseHashFormRest() {
    const stream = this._prot_stream;

    this._prot_skipWhitespace();

    if (stream.startsWith('base64')
        && !BaseValueParser.#WORD_CHAR_REGEX.test(stream.peek(6))) {
      const mark = stream.mark();

      stream.advance(6);
      this._prot_skipWhitespace();

      const isTag = stream.startsWith(':');

      mark.reset();

      if (isTag) {
        return this.#parseHashRest();
      }
    }

    const base = this.#consumeBaseMarker();

    switch (base) {
      case 'hex': {
        return this.#parseHexContent(true);
      }

      case 'base64': {
        return this.#parseBase64Content(true);
      }
    }

    const token = this._prot_peek();
    const what  = 'a base marker (`0x` or `base64`) or a tag';

    if (token.isPunctuation('(')) {
      return this.#parseHashRest(what);
    } else if ((token.kind !== 'word') && (token.kind !== 'string')) {
      throw this._prot_mismatch(token, what);
    }

    return this.#parseHashRest();
  }

  /**
   * Parses one array element (a value or a hole run) whose first token has
   * been read, into the given array of elements.
   *
   * @param {object} token The element's first token.
   * @param {Array<BaseFabricValue|Hole|object>} elements The elements so
   *   far.
   */
  #parseElementInto(token, elements) {
    if (!((token.kind === 'word') && (token.text === 'void'))) {
      elements.push(this.#valueFrom(token, 'element'));
      return;
    }

    let count = 1;

    if (this._prot_consumePunctuation('*')) {
      const countToken = this._prot_next();

      if (countToken.isPunctuation('(')) {
        elements.push(
          this.#partOrMismatch('holeCount', countToken, 'a number'));
        return;
      } else if (countToken.kind !== 'number') {
        throw this._prot_mismatch(countToken, 'a number');
      } else if (countToken.value === null) {
        throw FabrivalSyntaxError.invalidNumber(
          countToken.text, countToken.location);
      } else if ((typeof countToken.value !== 'bigint') || (countToken.value <= 0n)) {
        throw FabrivalSyntaxError.holeCountNotPositive(countToken.location);
      }

      count = Number(countToken.value);
    }

    for (let i = 0; i < count; i++) {
      elements.push(Hole.INSTANCE);
    }
  }

  /**
   * Parses the rest of a hash, after the `[#`, when a tag (or a part in its
   * place) is known to come next: the tag, `:`, and either an optional base
   * marker (base64 by default) and the digits, or a part in their place;
   * then the closing `#]`.
   *
   * @param {string} [tagWhat] What is required in place of the tag, for a
   *   syntax error there.
   * @returns {FabricHash|object} The hash value, or the construction.
   */
  #parseHashRest(tagWhat = 'a tag') {
    const parts = this.#partCount;
    const tag   = this.#parseTag(true, tagWhat);

    this._prot_expectPunctuation(':');

    const base = this.#consumeBaseMarker();
    let   payload;

    if (base === 'hex') {
      payload = this.#parseHexContent(false);
    } else if ((base === null) && this._prot_stream.startsWith('(')) {
      // Not a digit, so read as an ordinary token.
      const open = this._prot_next();

      payload = this.#partOrMismatch(
        'hashPayload', open, 'base64 digits or `#]`');
      this._prot_expectPunctuation('#]');
    } else {
      payload = this.#parseBase64Content(false);
    }

    return (this.#partCount === parts)
      ? new FabricHash(
        /** @type {FabricSymbol} */ (tag),
        /** @type {FabricBytes} */ (payload))
      : this._impl_construct('hash', [tag, payload]);
  }

  /**
   * Parses the rest of an instance, after its `#`: the tag (or a part in its
   * place), which must immediately follow the `#`, and then the payload,
   * which is either in parentheses, `#<tag>(<payload>)` (a value, or what
   * the grammar admits there instead; see
   * {@link #_impl_parseParenthesizedPayload}), or an array or record literal
   * written directly, `#<tag> [...]` or `#<tag> {...}`, with whitespace
   * optional before the `(`, `[`, or `{`.
   *
   * @param {Token} hash The `#` token.
   * @returns {FabricInstance|object} The value, or the construction.
   */
  #parseInstanceRest(hash) {
    const tagPosition = hash.position + hash.text.length;

    if (this._prot_peek().position !== tagPosition) {
      throw FabrivalSyntaxError.expected(
        'a tag', this._prot_stream.locationAt(tagPosition));
    }

    const parts = this.#partCount;
    const tag   = this.#parseTag(false);
    const open  = this._prot_next();
    let   payload;

    if (open.isPunctuation('(')) {
      payload = this.#parseParenthesizedPayload();
    } else if (open.isPunctuation('[')) {
      payload = this.#parseArrayRest();
    } else if (open.isPunctuation('{')) {
      payload = this.#parseRecordRest(open);
    } else {
      throw this._prot_mismatch(open, '`(`, `[`, or `{`');
    }

    return (this.#partCount === parts)
      ? new FabricInstance(
        /** @type {FabricSymbol} */ (tag),
        /** @type {BaseFabricValue} */ (payload))
      : this._impl_construct('instance', [tag, payload]);
  }

  /**
   * Parses an instance's payload in parentheses, after the `(`, through the
   * `)`: what the grammar admits there
   * ({@link #_impl_parseParenthesizedPayload}), or else a value, as in
   * FVAL1. A part read there is counted, as at any value position.
   *
   * @returns {BaseFabricValue|object} The payload: a value or a part.
   */
  #parseParenthesizedPayload() {
    const payload = (this.#primitiveDepth === 0)
      ? this._impl_parseParenthesizedPayload()
      : null;

    if (payload === null) {
      const value = this.#valueFrom(this._prot_next());

      this._prot_expectPunctuation(')');
      return value;
    } else if (!(payload instanceof BaseFabricValue)) {
      this.#partCount++;
    }

    return payload;
  }

  /**
   * Parses the rest of the primitive form `[: /<type>: <payload> :]`, after
   * the `[:`, which a primitive type token must follow. Which types have the
   * form is the data model's to say (each class's `HAS_PRIMITIVE_FORM`,
   * through the type registry), not a list here. For a type with a direct
   * syntax, the
   * payload must be a value of that type and is the result; for the
   * primitive-only types, the payload is an integer or a record of the shape
   * the manual gives for that type. No part is admitted anywhere in the
   * payload.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parsePrimitiveFormRest() {
    const typeToken = this._prot_next();
    const typeName  = typeToken.value;

    if (typeToken.kind !== 'primitiveType') {
      throw this._prot_mismatch(
        typeToken, 'a primitive type name (`/<name>`)');
    } else if (!BaseFabricValue.hasPrimitiveForm(typeName)) {
      throw FabrivalSyntaxError.notPrimitiveTypeName(
        typeName, typeToken.location);
    }

    this._prot_expectPunctuation(':');

    const first = this._prot_next();
    let   payload;

    this.#primitiveDepth++;

    try {
      // With no parts admitted, the payload is a value.
      payload = /** @type {BaseFabricValue} */ (this.#valueFrom(first));
    } finally {
      this.#primitiveDepth--;
    }

    const result = this.#primitiveFromPayload(typeName, payload, first);

    this._prot_expectPunctuation(':]');

    return result;
  }

  /**
   * Converts a primitive form's parsed payload to the value it denotes, or
   * throws a syntax error (located at the payload's first token) if the
   * payload does not fit the type.
   *
   * @param {string} typeName The primitive type name.
   * @param {BaseFabricValue} payload The payload.
   * @param {Token} first The payload's first token, for errors.
   * @returns {BaseFabricValue} The value.
   */
  #primitiveFromPayload(typeName, payload, first) {
    switch (typeName) {
      case 'epochNsec':
      case 'epochDay':
      case 'durationNsec':
      case 'durationDay': {
        if (payload.typeName !== 'integer') {
          throw FabrivalSyntaxError.primitivePayloadWrongType(typeName, 'integer', payload.typeName, first.location);
        }
        return new (BaseFabricValue.classForTypeName(typeName))(payload);
      }

      case 'keyPair': {
        const parts = this.#recordParts(typeName, payload, first,
          { algorithm: 'string', publicKey: 'bytes', privateKey: 'bytes' }, []);
        if (parts.algorithm.value === '') {
          throw FabrivalSyntaxError.primitivePayloadEmptyProperty(typeName, 'algorithm', first.location);
        }
        return new FabricKeyPair(
          parts.algorithm, parts.publicKey, parts.privateKey);
      }

      case 'regExp': {
        const parts = this.#recordParts(typeName, payload, first,
          { source: 'string', flags: 'string', flavor: 'string' }, []);
        return new FabricRegExp(parts.source, parts.flags, parts.flavor);
      }

      case 'unavailable': {
        const parts   = this.#recordParts(typeName, payload, first, { reason: 'string' }, ['errorKind', 'errorMessage']);
        const reason  = parts.reason.value;
        const kind    = parts.errorKind?.value ?? null;
        const message = parts.errorMessage?.value ?? null;
        const isError = (reason === 'error');

        if (!FabricUnavailable.REASONS.includes(reason)) {
          throw FabrivalSyntaxError.unavailableUnknownReason(
            reason, first.location);
        } else if (isError && (kind === null)) {
          throw FabrivalSyntaxError.unavailableErrorNeedsKind(first.location);
        } else if (!isError && (kind !== null)) {
          throw FabrivalSyntaxError.unavailableReasonTakesNoKind(
            reason, first.location);
        } else if (!isError && (message !== null)) {
          throw FabrivalSyntaxError.unavailableReasonTakesNoMessage(
            reason, first.location);
        } else if (isError && !FabricUnavailable.ERROR_KINDS.includes(kind)) {
          throw FabrivalSyntaxError.unavailableUnknownErrorKind(
            kind, first.location);
        }

        return new FabricUnavailable(
          parts.reason, parts.errorKind ?? null, parts.errorMessage ?? null);
      }

      default: {
        // A type with a direct syntax: the payload must simply be of that type.
        if (payload.typeName !== typeName) {
          throw FabrivalSyntaxError.primitivePayloadWrongType(
            typeName, typeName, payload.typeName, first.location);
        }
        return payload;
      }
    }
  }

  /**
   * Validates a primitive form's record payload against a shape, returning its
   * parts.
   *
   * @param {string} typeName The primitive type name, for errors.
   * @param {BaseFabricValue} payload The payload.
   * @param {Token} first The payload's first token, for errors.
   * @param {object} required Map from required key to the type name its value
   *   must have.
   * @param {Array<string>} optional Optional keys, each of which must be a
   *   string if present.
   * @returns {object} Map from key to part value, for the keys present.
   */
  #recordParts(typeName, payload, first, required, optional) {
    if (payload.typeName !== 'record') {
      throw FabrivalSyntaxError.primitivePayloadWrongType(typeName, 'record', payload.typeName, first.location);
    }

    const result = {};

    for (const [key, value] of payload.entries()) {
      const wantType = required[key] ?? (optional.includes(key) ? 'string' : null);

      if (wantType === null) {
        throw FabrivalSyntaxError.primitivePayloadExtraProperty(
          typeName, key, first.location);
      } else if (value.typeName !== wantType) {
        throw FabrivalSyntaxError.primitivePayloadPropertyWrongType(
          typeName, key, wantType, value.typeName, first.location);
      }

      result[key] = value;
    }

    for (const key of Object.keys(required)) {
      if (!(key in result)) {
        throw FabrivalSyntaxError.primitivePayloadMissingProperty(
          typeName, key, first.location);
      }
    }

    return result;
  }

  /**
   * Parses the rest of a record, after the `{`. A record literal may not
   * name a key twice; this is checked once the closing `}` is read, when it
   * is known whether the record is a literal or a construction (which may),
   * and costs nothing more than building the record: a repeat shows as a
   * record with fewer properties than were written, and only then is the
   * repeat located (see {@link #duplicateKeyError}).
   *
   * @param {Token} open The `{` token.
   * @returns {FabricRecord|object} The record value, or the construction.
   */
  #parseRecordRest(open) {
    const parts   = this.#partCount;
    const entries = [];
    let   token   = this._prot_next();

    if (token.isPunctuation('}')) {
      return new FabricRecord(entries);
    }

    for (;;) {
      const key = this.#recordKeyFrom(token);

      this._prot_expectPunctuation(':');

      const value = this.#valueFrom(this._prot_next(), 'recordValue');

      entries.push([key, value]);

      const separator = this._prot_next();

      if (separator.isPunctuation('}')) {
        if (this.#partCount !== parts) {
          return this._impl_construct('record', entries);
        }

        const record = new FabricRecord(entries);

        if (record.size !== entries.length) {
          // The record kept fewer properties than were written.
          throw this.#duplicateKeyError(entries, open.position);
        }

        return record;
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `}`');
      }

      token = this._prot_next();
    }
  }

  /**
   * Reads a record literal which names a key twice, from its `{`, as far as
   * the first key which repeats an earlier one: for {@link
   * #duplicateKeyError}, on a fresh parser over that record's text.
   *
   * @returns {number} The position of that key, in this parser's text.
   */
  #repeatedKeyOffset() {
    const seen = new Set();

    this._prot_next(); // The `{`.

    for (;;) {
      const token = this._prot_next();
      const key   = this.#recordKeyFrom(token);

      if (seen.has(key)) {
        return token.position;
      }

      seen.add(key);
      this._prot_expectPunctuation(':');
      this.#valueFrom(this._prot_next());
      this._prot_next(); // The `,`, since a repeat is yet to come.
    }
  }

  /**
   * Interprets a token as a record key: a string literal, an identifier, or a
   * minimal whole number, which yields a string; or a `(`, which yields the
   * part it begins if the grammar admits one.
   *
   * @param {object} token The token.
   * @returns {string|object} The key, or the part.
   */
  #recordKeyFrom(token) {
    switch (token.kind) {
      case 'string': {
        return token.value;
      }

      case 'word':
      case 'number': {
        const text = token.text;
        if (IdentifierUtil.isIdentifier(text)
            || BaseValueParser.#WHOLE_NUMBER_REGEX.test(text)) {
          return text;
        }
        throw FabrivalSyntaxError.invalidRecordKey(text, token.location);
      }

      case 'punctuation': {
        return this.#partOrMismatch('recordKey', token, 'a record key');
      }

      default: {
        throw this._prot_mismatch(token, 'a record key');
      }
    }
  }

  /**
   * Parses a tag, for an instance or a hash, in one of the broad forms: a
   * string literal, or an unquoted tag, one or more identifiers joined by `.`
   * (`a.b.c`) with an optional `@<version>` (at least 1), or anything
   * else the interchange tag syntax (`@this/util`'s `TagSyntax`) admits.
   * Then the concrete grammar checks it ({@link #_impl_checkTag}). Or a `(`,
   * which begins a part in the tag's place if the grammar admits one.
   *
   * @param {boolean} isHash Whether it is a hash algorithm tag (else an
   *   instance type tag).
   * @param {string} [what] What is required, for a syntax error.
   * @returns {FabricSymbol|object} The tag, a symbol whose string is the tag
   *   text; or the part.
   */
  #parseTag(isHash, what = 'a tag') {
    const token = this._prot_next();
    let   tag;

    switch (token.kind) {
      case 'string': {
        tag = token.value;
        break;
      }

      case 'word':
      case 'number': {
        tag = BaseValueParser.#unquotedTagFrom(token);
        break;
      }

      case 'punctuation': {
        return this.#partOrMismatch(
          isHash ? 'hashTag' : 'instanceTag', token, what);
      }

      default: {
        throw this._prot_mismatch(token, what);
      }
    }

    this._impl_checkTag(tag, token, isHash);

    return new FabricSymbol(tag);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The words the value syntax reserves: the
   * keyword values (`true`, `false`, `null`, `undefined`, `infinity`, `nan`)
   * and `void` (an array hole, which is not a value on its own). No other
   * word is a value, and an expression treats any other word as a variable.
   */
  static RESERVED_WORDS = Object.freeze([
    'true', 'false', 'null', 'undefined', 'infinity', 'nan', 'void'
  ]);

  /** @type {RegExp} Matcher for a single whitespace character. */
  static #WHITESPACE_REGEX = /^[ \t\r\n]$/;

  /** @type {RegExp} Matcher for a whole number in minimal form. */
  static #WHOLE_NUMBER_REGEX = /^(?:0|[1-9][0-9]*)$/;

  /** @type {RegExp} Matcher for a single word character. */
  static #WORD_CHAR_REGEX = /[0-9A-Za-z_]/;

  /**
   * Gets the tag an unquoted tag token spells, which must be in the unquoted
   * form (`@this/util`'s `TagSyntax`): the interchange tag syntax, or a
   * `.`-joined run of identifiers with an optional `@<version>` that is a
   * decimal integer of at least 1 with no leading zero.
   *
   * @param {Token} token The `word` or `number` token.
   * @returns {string} The tag.
   * @throws {FabrivalSyntaxError} Thrown if the token is not such a tag.
   */
  static #unquotedTagFrom(token) {
    const text = token.text;

    switch (TagSyntax.unquotedFlaw(text)) {
      case null: {
        return text;
      }

      case 'name': {
        throw FabrivalSyntaxError.invalidTag(text, token.location);
      }

      default: {
        throw FabrivalSyntaxError.invalidTagVersion(text, token.location);
      }
    }
  }

  /**
   * Converts a keyword token (`true`, `false`, `null`, `undefined`,
   * `infinity`, `nan`) to its value.
   *
   * @param {object} token The word token.
   * @returns {BaseFabricValue} The value.
   */
  static #valueFromKeyword(token) {
    switch (token.text) {
      case 'true':      return FabricBoolean.TRUE;
      case 'false':     return FabricBoolean.FALSE;
      case 'null':      return FabricNull.INSTANCE;
      case 'undefined': return FabricUndefined.INSTANCE;
      case 'infinity':  return new FabricFloat(Infinity);
      case 'nan':       return new FabricFloat(NaN);
    }

    throw FabrivalSyntaxError.unexpectedWord(token.text, token.location);
  }

  /**
   * Converts a number token to its value.
   *
   * @param {object} token The number token.
   * @returns {FabricInteger|FabricFloat} The value.
   */
  static #valueFromNumber(token) {
    const number = token.value;

    if (number === null) {
      throw FabrivalSyntaxError.invalidNumber(token.text, token.location);
    }

    return (typeof number === 'bigint') ? new FabricInteger(number) : new FabricFloat(number);
  }

  static {
    Object.freeze(this);
  }
}
