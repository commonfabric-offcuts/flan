import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricDurationDay, FabricDurationNsec, FabricEpochDay,
  FabricEpochNsec, FabricFloat, FabricHash, FabricInstance, FabricInteger, FabricKeyPair, FabricNull, FabricRecord,
  FabricRegExp, FabricString, FabricSymbol, FabricUnavailable, FabricUndefined, Hole
} from '#x/data-model';
import { FabrivalSyntaxError } from '#x/error';
import { BaseParser } from '#x/parser/BaseParser';
import { Base64Url, IdentifierUtil } from '#x/util';


/**
 * Parser for `FabricValue` text, per the language manual
 * (`docs/manual/language/`). Use the static methods {@link #parseOne} and
 * {@link #parseStream}; an instance is the cursor state of one parse.
 */
export class ValueParser extends BaseParser {
  // @defaultConstructor

  /**
   * Parses the whole text as a series of zero or more values, yielding each as
   * it is parsed. A syntax error is thrown from the iterator at the point it
   * is found, after all earlier values have been yielded.
   *
   * @yields {BaseFabricValue} Each value, in order.
   */
  *parseAll() {
    for (;;) {
      this._prot_skipSpace();

      if (this.atEnd) {
        return;
      }

      yield this.parseValue();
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
    this._prot_skipSpace();

    if (this.atEnd) {
      throw FabrivalSyntaxError.noValue(this._prot_location());
    }

    const result = this.parseValue();

    this._prot_skipSpace();
    this._prot_requireEnd('end of input after the value');

    return result;
  }

  /**
   * Parses one value starting at the current position (after any whitespace
   * and comments), leaving the cursor just past it.
   *
   * @returns {BaseFabricValue} The value.
   */
  parseValue() {
    this._prot_skipSpace();

    const c = this._prot_peek();

    switch (c) {
      case '':  throw FabrivalSyntaxError.expected('a value', this._prot_location());
      case '[': return this.#parseArray();
      case '{': return this.#parseRecord();
      case '(': return this.#parseParenForm();
      case '"': return new FabricString(this._prot_parseStringLiteral());
      case '@': return this.#parseSymbol();
    }

    if (/[0-9.+-]/.test(c)) {
      return this.#parseNumberValue();
    } else if (/[A-Za-z]/.test(c)) {
      return this.#parseKeyword();
    }

    throw FabrivalSyntaxError.unexpectedCharacter(c, this._prot_location());
  }

  /**
   * Parses an array, with the cursor at `[`.
   *
   * @returns {FabricArray} The array value.
   */
  #parseArray() {
    this._prot_expect('[');
    this._prot_skipSpace();

    const elements = [];

    if (this._prot_consume(']')) {
      return new FabricArray(elements);
    }

    for (;;) {
      this.#parseElementInto(elements);
      this._prot_skipSpace();

      if (this._prot_consume(']')) {
        return new FabricArray(elements);
      }

      this._prot_expect(',', '`,` or `]`');
    }
  }

  /**
   * Parses the content of a bytes literal, with the cursor just past the `0x`,
   * through and including the closing `:)`.
   *
   * @returns {FabricBytes} The bytes.
   */
  #parseBytesContent() {
    const bytes = [];

    for (;;) {
      this._prot_skipSpace();

      if (this._prot_consume(':)')) {
        return new FabricBytes(new Uint8Array(bytes));
      }

      const start = this._prot_position();
      const run   = this._prot_scanRun(/[0-9A-Za-z_]/);

      if (run === '') {
        throw FabrivalSyntaxError.expected('hex digits or `:)`', this._prot_location());
      } else if (!/^[0-9a-fA-F]*$/.test(run)) {
        throw FabrivalSyntaxError.invalidHexDigits(run, this._prot_location(start));
      } else if ((run.length % 2) !== 0) {
        throw FabrivalSyntaxError.oddHexDigits(run, this._prot_location(start));
      }

      for (let i = 0; i < run.length; i += 2) {
        bytes.push(parseInt(run.slice(i, i + 2), 16));
      }
    }
  }

  /**
   * Parses one array element (a value or a hole run) into the given array of
   * elements.
   *
   * @param {Array<BaseFabricValue|Hole>} elements The elements so far.
   */
  #parseElementInto(elements) {
    this._prot_skipSpace();

    if (this._prot_peekWord() !== 'void') {
      elements.push(this.parseValue());
      return;
    }

    this._prot_consume('void');
    this._prot_skipSpace();

    let count = 1;

    if (this._prot_consume('*')) {
      this._prot_skipSpace();

      const start = this._prot_position();
      const n     = this._prot_parseNumber();

      if ((typeof n !== 'bigint') || (n <= 0n)) {
        throw FabrivalSyntaxError.holeCountNotPositive(this._prot_location(start));
      }

      count = Number(n);
    }

    for (let i = 0; i < count; i++) {
      elements.push(Hole.INSTANCE);
    }
  }

  /**
   * Parses a hash, with the cursor at `(#`.
   *
   * @returns {FabricHash} The hash value.
   */
  #parseHash() {
    this._prot_expect('(#');
    this._prot_skipSpace();

    const tag = this.#parseTag(false);

    this._prot_skipSpace();
    this._prot_expect(':');
    this._prot_skipSpace();

    let bytes;

    if (this._prot_consume('(:')) {
      this._prot_skipSpace();
      if (!(this._prot_consume('0x') || this._prot_consume('0X'))) {
        throw FabrivalSyntaxError.expected('`0x` (a bytes literal as hash payload)', this._prot_location());
      }
      bytes = this.#parseBytesContent();
    } else {
      const start = this._prot_position();
      const run   = this._prot_scanRun(/[0-9A-Za-z_-]/);

      if (run === '') {
        throw FabrivalSyntaxError.expected('a hash payload', this._prot_location());
      }

      const problem = Base64Url.problemOf(run);

      switch (problem?.kind) {
        case undefined:      break;
        case 'badLength':    throw FabrivalSyntaxError.hashPayloadBadLength(this._prot_location(start));
        case 'badCharacter': throw FabrivalSyntaxError.hashPayloadBadCharacter(problem.char, this._prot_location(start));
        case 'nonCanonical': throw FabrivalSyntaxError.hashPayloadNonCanonical(this._prot_location(start));
      }

      bytes = new FabricBytes(Base64Url.decode(run));
    }

    if (bytes.length === 0) {
      throw FabrivalSyntaxError.emptyHashPayload(this._prot_location());
    }

    this._prot_skipSpace();
    this._prot_expect('#)');

    return new FabricHash(tag, bytes);
  }

  /**
   * Parses an instance, with the cursor just past `(:` and any whitespace, at
   * the tag.
   *
   * @returns {FabricInstance} The instance value.
   */
  #parseInstanceRest() {
    const tag = this.#parseTag(true);

    this._prot_skipSpace();
    this._prot_expect(':');

    const payload = this.parseValue();

    this._prot_skipSpace();
    this._prot_expect(':)');

    return new FabricInstance(tag, payload);
  }

  /**
   * Parses a keyword value (`true`, `false`, `null`, `undefined`, `infinity`,
   * `nan`), with the cursor at its first letter.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parseKeyword() {
    const start = this._prot_position();
    const word  = this._prot_scanRun(/[0-9A-Za-z_]/);

    switch (word) {
      case 'true':      return FabricBoolean.TRUE;
      case 'false':     return FabricBoolean.FALSE;
      case 'null':      return FabricNull.INSTANCE;
      case 'undefined': return FabricUndefined.INSTANCE;
      case 'infinity':  return new FabricFloat(Infinity);
      case 'nan':       return new FabricFloat(NaN);
    }

    throw FabrivalSyntaxError.unexpectedWord(word, this._prot_location(start));
  }

  /**
   * Parses a number value (integer or float, including signed `infinity`),
   * with the cursor at its first character.
   *
   * @returns {FabricInteger|FabricFloat} The value.
   */
  #parseNumberValue() {
    const number = this._prot_parseNumber();

    return (typeof number === 'bigint') ? new FabricInteger(number) : new FabricFloat(number);
  }

  /**
   * Parses one of the paren-delimited forms, with the cursor at `(`: a bytes
   * literal or an instance (`(: ... :)`), a hash (`(# ... #)`), or the
   * primitive form (`(= ... =)`).
   *
   * @returns {BaseFabricValue} The value.
   */
  #parseParenForm() {
    switch (this._prot_peek(1)) {
      case '#': return this.#parseHash();
      case '=': return this.#parsePrimitiveForm();
    }

    this._prot_expect('(:', '`(:`, `(#`, or `(=`');
    this._prot_skipSpace();

    if (this._prot_consume('0x') || this._prot_consume('0X')) {
      return this.#parseBytesContent();
    }

    return this.#parseInstanceRest();
  }

  /**
   * Parses the primitive form `(= <type>: <payload> =)`, with the cursor at
   * `(=`. For a type with a direct syntax, the payload must be a value of that
   * type and is the result; for the primitive-only types, the payload is an
   * integer or a record of the shape the manual gives for that type.
   *
   * @returns {BaseFabricValue} The value.
   */
  #parsePrimitiveForm() {
    this._prot_expect('(=');
    this._prot_skipSpace();

    const typeStart = this._prot_position();
    const typeName  = this._prot_scanRun(/[0-9A-Za-z_]/);

    if (typeName === '') {
      throw FabrivalSyntaxError.expected('a primitive type name', this._prot_location());
    } else if (!ValueParser.#PRIMITIVE_TYPE_NAMES.includes(typeName)) {
      throw FabrivalSyntaxError.notPrimitiveTypeName(typeName, this._prot_location(typeStart));
    }

    this._prot_skipSpace();
    this._prot_expect(':');

    const payloadStart = this._prot_position();
    const payload      = this.parseValue();
    const result       = this.#primitiveFromPayload(typeName, payload, payloadStart);

    this._prot_skipSpace();
    this._prot_expect('=)');

    return result;
  }

  /**
   * Converts a primitive form's parsed payload to the value it denotes, or
   * throws a syntax error (positioned at the payload) if the payload does not
   * fit the type.
   *
   * @param {string} typeName The primitive type name.
   * @param {BaseFabricValue} payload The payload.
   * @param {number} start Position of the payload, for errors.
   * @returns {BaseFabricValue} The value.
   */
  #primitiveFromPayload(typeName, payload, start) {
    const location = this._prot_location(start);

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
        return new FabricKeyPair(parts.algorithm, parts.publicKey, parts.privateKey);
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
          throw FabrivalSyntaxError.unavailableReasonTakesNoKind(reason, location);
        } else if (!isError && (message !== null)) {
          throw FabrivalSyntaxError.unavailableReasonTakesNoMessage(reason, location);
        } else if (isError && !FabricUnavailable.ERROR_KINDS.includes(kind)) {
          throw FabrivalSyntaxError.unavailableUnknownErrorKind(kind, location);
        }

        return new FabricUnavailable(parts.reason, parts.errorKind ?? null, parts.errorMessage ?? null);
      }
      default: {
        // A type with a direct syntax: the payload must simply be of that type.
        if (payload.typeName !== typeName) {
          throw FabrivalSyntaxError.primitivePayloadWrongType(typeName, typeName, payload.typeName, location);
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
        throw FabrivalSyntaxError.primitivePayloadExtraProperty(typeName, key, location);
      } else if (value.typeName !== wantType) {
        throw FabrivalSyntaxError.primitivePayloadPropertyWrongType(typeName, key, wantType, value.typeName, location);
      }

      result[key] = value;
    }

    for (const key of Object.keys(required)) {
      if (!(key in result)) {
        throw FabrivalSyntaxError.primitivePayloadMissingProperty(typeName, key, location);
      }
    }

    return result;
  }

  /**
   * Parses a record, with the cursor at `{`.
   *
   * @returns {FabricRecord} The record value.
   */
  #parseRecord() {
    this._prot_expect('{');
    this._prot_skipSpace();

    const entries = [];

    if (this._prot_consume('}')) {
      return new FabricRecord(entries);
    }

    for (;;) {
      this._prot_skipSpace();

      const key = this.#parseRecordKey();

      this._prot_skipSpace();
      this._prot_expect(':');

      const value = this.parseValue();

      entries.push([key, value]);
      this._prot_skipSpace();

      if (this._prot_consume('}')) {
        return new FabricRecord(entries);
      }

      this._prot_expect(',', '`,` or `}`');
    }
  }

  /**
   * Parses a record key: a string literal, an identifier, or a minimal whole
   * number. Always yields a string.
   *
   * @returns {string} The key.
   */
  #parseRecordKey() {
    if (this._prot_peek() === '"') {
      return this._prot_parseStringLiteral();
    }

    const start = this._prot_position();
    const word  = this._prot_scanRun(/[0-9A-Za-z_]/);

    if (word === '') {
      throw FabrivalSyntaxError.expected('a record key', this._prot_location());
    } else if (!IdentifierUtil.isIdentifier(word) && !/^(?:0|[1-9][0-9]*)$/.test(word)) {
      throw FabrivalSyntaxError.invalidRecordKey(word, this._prot_location(start));
    }

    return word;
  }

  /**
   * Parses a symbol, with the cursor at `@`.
   *
   * @returns {FabricSymbol} The symbol value.
   */
  #parseSymbol() {
    this._prot_expect('@');

    if (this._prot_peek() === '"') {
      return new FabricSymbol(this._prot_parseStringLiteral());
    }

    return new FabricSymbol(this._prot_parseIdentifier());
  }

  /**
   * Parses a tag, for an instance or a hash: a string literal, or an
   * identifier (for an instance, with an optional `@<version>`).
   *
   * @param {boolean} allowVersion Whether to allow the `@<version>` suffix.
   * @returns {string} The tag.
   */
  #parseTag(allowVersion) {
    if (this._prot_peek() === '"') {
      return this._prot_parseStringLiteral();
    }

    const start = this._prot_position();
    const word  = this._prot_scanRun(allowVersion ? /[0-9A-Za-z_@]/ : /[0-9A-Za-z_]/);

    if (word === '') {
      throw FabrivalSyntaxError.expected('a tag', this._prot_location());
    }

    const match = /^([^@]*)(?:@(.*))?$/.exec(word);
    const [, name, version] = match;

    if (!IdentifierUtil.isIdentifier(name)) {
      throw FabrivalSyntaxError.invalidTag(word, this._prot_location(start));
    } else if ((version !== undefined) && !/^(?:0|[1-9][0-9]*)$/.test(version)) {
      throw FabrivalSyntaxError.invalidTagVersion(word, this._prot_location(start));
    }

    return word;
  }

  //
  // Static members
  //

  /**
   * @type {Array<string>} The type names accepted in the primitive form: every
   * type other than `array`, `record`, and `instance`.
   */
  static #PRIMITIVE_TYPE_NAMES = Object.freeze([
    'boolean', 'bytes', 'durationDay', 'durationNsec', 'epochDay', 'epochNsec', 'float', 'hash', 'integer',
    'keyPair', 'null', 'regExp', 'string', 'symbol', 'unavailable', 'undefined'
  ]);

  /**
   * @type {Map<string, function(new:BaseFabricValue)>} The temporal classes,
   * by type name.
   */
  static #TEMPORAL_CLASSES = new Map([
    ['epochNsec', FabricEpochNsec], ['epochDay', FabricEpochDay],
    ['durationNsec', FabricDurationNsec], ['durationDay', FabricDurationDay]
  ]);

  /**
   * Parses text which must contain exactly one value (with whitespace and
   * comments allowed around it).
   *
   * @param {string} text The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not
   *   exactly one value.
   */
  static parseOne(text, path = null) {
    return new ValueParser(text, path).parseExactlyOne();
  }

  /**
   * Parses text as a series of zero or more values, yielding each as it is
   * parsed. A syntax error is thrown from the iterator at the point it is
   * found, after all earlier values have been yielded.
   *
   * @param {string} text The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {object} Iterator over the values, in order.
   */
  static parseStream(text, path = null) {
    return new ValueParser(text, path).parseAll();
  }

  static {
    Object.freeze(this);
  }
}
