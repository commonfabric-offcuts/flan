import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat,
  FabricHash, FabricInstance, FabricInteger, FabricKeyPair, FabricNull,
  FabricRecord, FabricRegExp, FabricString, FabricSymbol, FabricUnavailable,
  FabricUndefined, Hole
} from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import { Base64Url, IdentifierUtil, TagSyntax } from '@this/util';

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
   * Parses one value, consuming its tokens.
   *
   * @returns {BaseFabricValue} The value.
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
   * @returns {BaseFabricValue} The value.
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
   * Parses one value whose first token has been read, consuming the rest of
   * its tokens.
   *
   * @param {object} token The first token.
   * @returns {BaseFabricValue} The value.
   */
  #valueFrom(token) {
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
          case '{':  return this.#parseRecordRest();
          case '[:': return this.#parseInstanceRest();
          case '[#': return this.#parseHashFormRest();
        }
        break;
      }
    }

    throw this._prot_mismatch(token, 'a value');
  }

  /**
   * Parses the rest of an array, after the `[`.
   *
   * @returns {FabricArray} The array value.
   */
  #parseArrayRest() {
    const elements = [];
    let   token    = this._prot_next();

    if (token.isPunctuation(']')) {
      return new FabricArray(elements);
    }

    for (;;) {
      this.#parseElementInto(token, elements);

      const separator = this._prot_next();

      if (separator.isPunctuation(']')) {
        return new FabricArray(elements);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `]`');
      }

      token = this._prot_next();
    }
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
   * @returns {FabricBytes|FabricHash} The value.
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

    if ((token.kind !== 'word') && (token.kind !== 'string')) {
      throw this._prot_mismatch(
        token, 'a base marker (`0x` or `base64`) or a tag');
    }

    return this.#parseHashRest();
  }

  /**
   * Parses one array element (a value or a hole run) whose first token has
   * been read, into the given array of elements.
   *
   * @param {object} token The element's first token.
   * @param {Array<BaseFabricValue|Hole>} elements The elements so far.
   */
  #parseElementInto(token, elements) {
    if (!((token.kind === 'word') && (token.text === 'void'))) {
      elements.push(this.#valueFrom(token));
      return;
    }

    let count = 1;

    if (this._prot_consumePunctuation('*')) {
      const countToken = this._prot_next();

      if (countToken.kind !== 'number') {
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
   * Parses the rest of a hash, after the `[#`, when a tag is known to come
   * next: the tag, `:`, an optional base marker (base64 by default), and the
   * digits through the closing `#]`.
   *
   * @returns {FabricHash} The hash value.
   */
  #parseHashRest() {
    const tag = this.#parseTag(true);

    this._prot_expectPunctuation(':');

    const base  = this.#consumeBaseMarker() ?? 'base64';
    const bytes = (base === 'hex')
      ? this.#parseHexContent(false)
      : this.#parseBase64Content(false);

    return new FabricHash(tag, bytes);
  }

  /**
   * Parses the rest of a `[: :]` form, after the `[:`: an instance, or the
   * primitive form if a primitive type name (`/<type>`) comes next.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parseInstanceRest() {
    if (this._prot_peek().kind === 'primitiveType') {
      return this.#parsePrimitiveFormRest();
    }

    const tag = this.#parseTag(false);

    this._prot_expectPunctuation(':');

    const payload = this.parseValue();

    this._prot_expectPunctuation(':]');

    return new FabricInstance(tag, payload);
  }

  /**
   * Parses the rest of the primitive form `[: /<type>: <payload> :]`, after
   * the `[:`, with a primitive type token next. Which types have the form is
   * the data model's to say (each class's `HAS_PRIMITIVE_FORM`, through the
   * type registry), not a list here. For a type with a direct syntax, the
   * payload must be a value of that type and is the result; for the
   * primitive-only types, the payload is an integer or a record of the shape
   * the manual gives for that type.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parsePrimitiveFormRest() {
    const typeToken = this._prot_next();
    const typeName  = typeToken.value;

    if (!BaseFabricValue.hasPrimitiveForm(typeName)) {
      throw FabrivalSyntaxError.notPrimitiveTypeName(
        typeName, typeToken.location);
    }

    this._prot_expectPunctuation(':');

    const first   = this._prot_next();
    const payload = this.#valueFrom(first);
    const result  = this.#primitiveFromPayload(typeName, payload, first);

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
   * Parses the rest of a record, after the `{`.
   *
   * @returns {FabricRecord} The record value.
   */
  #parseRecordRest() {
    const entries = [];
    let   token   = this._prot_next();

    if (token.isPunctuation('}')) {
      return new FabricRecord(entries);
    }

    for (;;) {
      const key = this.#recordKeyFrom(token);

      this._prot_expectPunctuation(':');

      const value = this.parseValue();

      entries.push([key, value]);

      const separator = this._prot_next();

      if (separator.isPunctuation('}')) {
        return new FabricRecord(entries);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `}`');
      }

      token = this._prot_next();
    }
  }

  /**
   * Interprets a token as a record key: a string literal, an identifier, or a
   * minimal whole number. Always yields a string.
   *
   * @param {object} token The token.
   * @returns {string} The key.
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

      default: {
        throw this._prot_mismatch(token, 'a record key');
      }
    }
  }

  /**
   * Parses a tag, for an instance or a hash, in one of the broad forms: a
   * string literal, or an unquoted tag, one or more identifiers joined by `.`
   * (`a.b.c`) with an optional `@<version>` (a whole number), or anything
   * else the interchange tag syntax (`@this/util`'s `TagSyntax`) admits.
   * Then the concrete grammar checks it ({@link #_impl_checkTag}).
   *
   * @param {boolean} isHash Whether it is a hash algorithm tag (else an
   *   instance type tag).
   * @returns {string} The tag.
   */
  #parseTag(isHash) {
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

      default: {
        throw this._prot_mismatch(token, 'a tag');
      }
    }

    this._impl_checkTag(tag, token, isHash);

    return tag;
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
   * Gets the tag an unquoted tag token spells, which must be in the broad
   * unquoted form: the interchange tag syntax, or a `.`-joined run of
   * identifiers with an optional `@<version>` that is a minimal whole number.
   *
   * @param {Token} token The `word` or `number` token.
   * @returns {string} The tag.
   * @throws {FabrivalSyntaxError} Thrown if the token is not such a tag.
   */
  static #unquotedTagFrom(token) {
    const text = token.text;

    if (TagSyntax.isTag(text)) {
      return text;
    }

    const [, name, version] = /^([^@]*)(?:@(.*))?$/.exec(text);

    if (!IdentifierUtil.isHierarchicalIdentifier(name)) {
      throw FabrivalSyntaxError.invalidTag(text, token.location);
    } else if ((version !== undefined)
        && !BaseValueParser.#WHOLE_NUMBER_REGEX.test(version)) {
      throw FabrivalSyntaxError.invalidTagVersion(text, token.location);
    }

    return text;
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
