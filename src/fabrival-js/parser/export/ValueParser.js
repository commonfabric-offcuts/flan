import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricDurationDay,
  FabricDurationNsec, FabricEpochDay, FabricEpochNsec, FabricFloat, FabricHash,
  FabricInstance, FabricInteger, FabricKeyPair, FabricNull, FabricRecord,
  FabricRegExp, FabricString, FabricSymbol, FabricUnavailable, FabricUndefined,
  Hole
} from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';
import { Base64Url, IdentifierUtil } from '@this/util';

import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';
import { HexTokenizer } from '#p/HexTokenizer';
import { BaseParser } from '#x/BaseParser';

/**
 * Parser for `FabricValue` text, per the language manual
 * (`docs/manual/language/`). Use the static methods {@link #parseOne} and
 * {@link #parseStream}; an instance is the state of one parse.
 *
 * Ordinary syntax comes from the base class's tokenizer. The digits of a
 * `[# #]` form have their own tokenizers on the same stream, one per base:
 * {@link HexTokenizer} for hex and {@link Base64UrlTokenizer} for base64.
 * Just after `[#`, the parser looks at the stream itself to tell a base
 * marker (a `bytes` value) from a tag (a `hash` value).
 */
export class ValueParser extends BaseParser {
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
   */
  constructor(source, path = null) {
    super(source, path);

    const stream    = this._prot_stream;
    const tokenizer = this._prot_tokenizer;

    this.#hexTokenizer       = new HexTokenizer(stream, tokenizer);
    this.#base64UrlTokenizer = new Base64UrlTokenizer(stream, tokenizer);
  }

  /**
   * Parses the whole text as a series of zero or more values, yielding each as
   * it is parsed. A syntax error is thrown from the iterator at the point it
   * is found, after all earlier values have been yielded.
   *
   * @yields {BaseFabricValue} Each value, in order.
   */
  *parseAll() {
    for (;;) {
      const { token, prefixed } = this.#topLevelToken();

      if (token.kind === 'end') {
        if (prefixed) {
          throw FabrivalSyntaxError.noValue(token.location);
        }
        return;
      }

      yield this.#valueFrom(token);
    }
  }

  /**
   * Parses the whole text, which must contain exactly one value (with
   * whitespace and comments allowed around it).
   *
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not
   *   exactly one value.
   */
  parseExactlyOne() {
    const { token: first } = this.#topLevelToken();

    if (first.kind === 'end') {
      throw FabrivalSyntaxError.noValue(first.location);
    }

    const result = this.#valueFrom(first);
    const next   = this._prot_next();

    if (next.kind !== 'end') {
      throw this._prot_mismatch(next, 'end of input after the value');
    }

    return result;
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
   * Reads the first token of a top-level value, consuming the format prefix
   * `fval1:` if one is written there (see {@link #_prot_consumeFormatPrefix}).
   *
   * @returns {{ token: object, prefixed: boolean }} The first token of the
   *   value (or the `end` token), and whether a prefix preceded it.
   * @throws {FabrivalSyntaxError} Thrown if the prefix is not `fval1:`.
   */
  #topLevelToken() {
    const token = this._prot_next();

    if (token.kind !== 'word') {
      return { token, prefixed: false };
    }

    const prefix = this._prot_consumeFormatPrefix(token);

    if (prefix === null) {
      return { token, prefixed: false };
    } else if (token.text !== ValueParser.#FORMAT_PREFIX_WORD) {
      throw FabrivalSyntaxError.unknownFormatPrefix(prefix, token.location);
    }

    return { token: this._prot_next(), prefixed: true };
  }

  /**
   * Consumes the `:` of a format prefix, if the given just-read word token is
   * one: a word immediately followed by `:` (no whitespace between) at the
   * top level is a format prefix, whatever the word. The caller decides what
   * to do with it; only `fval1:` is the recognized prefix.
   *
   * @param {object} token The word token just read.
   * @returns {?string} The prefix as written, colon included, or `null` if
   *   the word is not one (in which case nothing is consumed).
   */
  _prot_consumeFormatPrefix(token) {
    const colon        = this._prot_peek();
    const { location } = token;
    const adjacent     = colon.isPunctuation(':')
      && (colon.location.line === location.line)
      && (colon.location.column === location.column + token.text.length);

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
        return ValueParser.#valueFromNumber(token);
      }

      case 'word': {
        return ValueParser.#valueFromKeyword(token);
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
    let run      = '';
    let location = null;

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

      location ??= token.location;
      run      += token.value;
    }

    if ((run.length % 2) !== 0) {
      throw FabrivalSyntaxError.oddHexDigits(run, location);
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
    let run      = '';
    let location = null;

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

      location ??= token.location;
      run      += token.value;
    }

    if (run === '') {
      return new FabricBytes(new Uint8Array(0));
    }

    // Recognition rules, in this order: a standard-base64 character, then
    // padding, then what `problemOf()` finds (length, then canonical form).
    // The run can contain nothing else, since the tokenizer scans exactly the
    // base64url alphabet plus `+`, `/`, and `=`.
    const standard = /[+/]/.exec(run);

    if (standard !== null) {
      throw FabrivalSyntaxError.hashPayloadStandardBase64Character(
        standard[0], location);
    } else if (run.includes('=')) {
      throw FabrivalSyntaxError.hashPayloadPadded(location);
    }

    const problem = Base64Url.problemOf(run);

    switch (problem?.kind) {
      case undefined: {
        break;
      }

      case 'badLength': {
        throw FabrivalSyntaxError.hashPayloadBadLength(location);
      }

      case 'nonCanonical': {
        throw FabrivalSyntaxError.hashPayloadNonCanonical(location);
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
        && !ValueParser.#WORD_CHAR_REGEX.test(stream.peek(6))) {
      marker = 'base64';
    }

    if (marker === null) {
      return null;
    }

    stream.advance(marker.length);

    if (!ValueParser.#WHITESPACE_REGEX.test(stream.peek(0))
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
        && !ValueParser.#WORD_CHAR_REGEX.test(stream.peek(6))) {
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
    const tag = this.#parseTag(false);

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

    const tag = this.#parseTag(true);

    this._prot_expectPunctuation(':');

    const payload = this.parseValue();

    this._prot_expectPunctuation(':]');

    return new FabricInstance(tag, payload);
  }

  /**
   * Parses the rest of the primitive form `[: /<type>: <payload> :]`, after
   * the `[:`, with a primitive type token next. For a type with a direct
   * syntax, the payload must be a value of that type and is the result; for
   * the primitive-only types, the payload is an integer or a record of the
   * shape the manual gives for that type.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parsePrimitiveFormRest() {
    const typeToken = this._prot_next();
    const typeName  = typeToken.value;

    if (!ValueParser.#PRIMITIVE_TYPE_NAMES.includes(typeName)) {
      throw FabrivalSyntaxError.notPrimitiveTypeName(
        typeName, typeToken.location);
    }

    this._prot_expectPunctuation(':');
    this._prot_skipWhitespace();

    const location = this._prot_location();
    const payload  = this.parseValue();
    const result   = this.#primitiveFromPayload(typeName, payload, location);

    this._prot_expectPunctuation(':]');

    return result;
  }

  /**
   * Converts a primitive form's parsed payload to the value it denotes, or
   * throws a syntax error (positioned at the payload) if the payload does not
   * fit the type.
   *
   * @param {string} typeName The primitive type name.
   * @param {BaseFabricValue} payload The payload.
   * @param {object} location Location of the payload, for errors.
   * @returns {BaseFabricValue} The value.
   */
  #primitiveFromPayload(typeName, payload, location) {
    switch (typeName) {
      case 'epochNsec':
      case 'epochDay':
      case 'durationNsec':
      case 'durationDay': {
        if (payload.typeName !== 'integer') {
          throw FabrivalSyntaxError.primitivePayloadWrongType(typeName, 'integer', payload.typeName, location);
        }
        return new (ValueParser.#TEMPORAL_CLASSES.get(typeName))(payload);
      }

      case 'keyPair': {
        const parts = this.#recordParts(typeName, payload, location,
          { algorithm: 'string', publicKey: 'bytes', privateKey: 'bytes' }, []);
        if (parts.algorithm.value === '') {
          throw FabrivalSyntaxError.primitivePayloadEmptyProperty(typeName, 'algorithm', location);
        }
        return new FabricKeyPair(
          parts.algorithm, parts.publicKey, parts.privateKey);
      }

      case 'regExp': {
        const parts = this.#recordParts(typeName, payload, location,
          { source: 'string', flags: 'string', flavor: 'string' }, []);
        return new FabricRegExp(parts.source, parts.flags, parts.flavor);
      }

      case 'unavailable': {
        const parts   = this.#recordParts(typeName, payload, location, { reason: 'string' }, ['errorKind', 'errorMessage']);
        const reason  = parts.reason.value;
        const kind    = parts.errorKind?.value ?? null;
        const message = parts.errorMessage?.value ?? null;
        const isError = (reason === 'error');

        if (!FabricUnavailable.REASONS.includes(reason)) {
          throw FabrivalSyntaxError.unavailableUnknownReason(reason, location);
        } else if (isError && (kind === null)) {
          throw FabrivalSyntaxError.unavailableErrorNeedsKind(location);
        } else if (!isError && (kind !== null)) {
          throw FabrivalSyntaxError.unavailableReasonTakesNoKind(
            reason, location);
        } else if (!isError && (message !== null)) {
          throw FabrivalSyntaxError.unavailableReasonTakesNoMessage(
            reason, location);
        } else if (isError && !FabricUnavailable.ERROR_KINDS.includes(kind)) {
          throw FabrivalSyntaxError.unavailableUnknownErrorKind(kind, location);
        }

        return new FabricUnavailable(
          parts.reason, parts.errorKind ?? null, parts.errorMessage ?? null);
      }

      default: {
        // A type with a direct syntax: the payload must simply be of that type.
        if (payload.typeName !== typeName) {
          throw FabrivalSyntaxError.primitivePayloadWrongType(
            typeName, typeName, payload.typeName, location);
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
   * @param {object} location Location of the payload, for errors.
   * @param {object} required Map from required key to the type name its value
   *   must have.
   * @param {Array<string>} optional Optional keys, each of which must be a
   *   string if present.
   * @returns {object} Map from key to part value, for the keys present.
   */
  #recordParts(typeName, payload, location, required, optional) {
    if (payload.typeName !== 'record') {
      throw FabrivalSyntaxError.primitivePayloadWrongType(typeName, 'record', payload.typeName, location);
    }

    const result = {};

    for (const [key, value] of payload.entries()) {
      const wantType = required[key] ?? (optional.includes(key) ? 'string' : null);

      if (wantType === null) {
        throw FabrivalSyntaxError.primitivePayloadExtraProperty(
          typeName, key, location);
      } else if (value.typeName !== wantType) {
        throw FabrivalSyntaxError.primitivePayloadPropertyWrongType(
          typeName, key, wantType, value.typeName, location);
      }

      result[key] = value;
    }

    for (const key of Object.keys(required)) {
      if (!(key in result)) {
        throw FabrivalSyntaxError.primitivePayloadMissingProperty(
          typeName, key, location);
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
            || ValueParser.#WHOLE_NUMBER_REGEX.test(text)) {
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
   * Parses a tag, for an instance or a hash: a string literal, or an
   * identifier (for an instance, with an optional `@<version>`).
   *
   * @param {boolean} allowVersion Whether to allow the `@<version>` suffix.
   * @returns {string} The tag.
   */
  #parseTag(allowVersion) {
    const token = this._prot_next();

    switch (token.kind) {
      case 'string': {
        return token.value;
      }

      case 'word':
      case 'number': {
        const text = token.text;
        const [, name, version] = /^([^@]*)(?:@(.*))?$/.exec(text);

        if (!IdentifierUtil.isIdentifier(name)
            || ((version !== undefined) && !allowVersion)) {
          throw FabrivalSyntaxError.invalidTag(text, token.location);
        } else if ((version !== undefined)
            && !ValueParser.#WHOLE_NUMBER_REGEX.test(version)) {
          throw FabrivalSyntaxError.invalidTagVersion(text, token.location);
        }

        return text;
      }

      default: {
        throw this._prot_mismatch(token, 'a tag');
      }
    }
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

  /**
   * @type {ReadonlyArray<string>} The type names accepted in the primitive
   * form: every type other than `array`, `record`, and `instance`.
   */
  static #PRIMITIVE_TYPE_NAMES = Object.freeze([
    'boolean', 'bytes', 'durationDay', 'durationNsec', 'epochDay', 'epochNsec', 'float', 'hash', 'integer',
    'keyPair', 'null', 'regExp', 'string', 'symbol', 'unavailable', 'undefined'
  ]);

  /**
   * @type {Map<string, new (count: FabricInteger) => BaseFabricValue>} The
   * temporal classes, by type name.
   */
  static #TEMPORAL_CLASSES = new Map([
    ['epochNsec', FabricEpochNsec], ['epochDay', FabricEpochDay],
    ['durationNsec', FabricDurationNsec], ['durationDay', FabricDurationDay]
  ]);

  /** @type {RegExp} Matcher for a whole number in minimal form. */
  static #WHOLE_NUMBER_REGEX = /^(?:0|[1-9][0-9]*)$/;

  /** @type {RegExp} Matcher for a single word character. */
  static #WORD_CHAR_REGEX = /[0-9A-Za-z_]/;

  /** @type {RegExp} Matcher for a single whitespace character. */
  static #WHITESPACE_REGEX = /^[ \t\r\n]$/;

  /** @type {string} The word of the one recognized format prefix. */
  static #FORMAT_PREFIX_WORD = 'fval1';

  /**
   * Parses text which must contain exactly one value (with whitespace and
   * comments allowed around it).
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not
   *   exactly one value.
   */
  static parseOne(source, path = null) {
    return new ValueParser(source, path).parseExactlyOne();
  }

  /**
   * Parses text as a series of zero or more values, yielding each as it is
   * parsed. A syntax error is thrown from the iterator at the point it is
   * found, after all earlier values have been yielded.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {object} Iterator over the values, in order.
   */
  static parseStream(source, path = null) {
    return new ValueParser(source, path).parseAll();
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
