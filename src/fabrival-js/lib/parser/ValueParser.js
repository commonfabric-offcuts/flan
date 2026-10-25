import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat, FabricHash, FabricInstance, FabricInteger,
  FabricNull, FabricRecord, FabricString, FabricSymbol, FabricUndefined, Hole
} from '#x/data-model';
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
   * @throws {Error} Thrown (as a `FabricSyntaxError`) if the text is not
   *   exactly one value.
   */
  parseExactlyOne() {
    this._prot_skipSpace();

    if (this.atEnd) {
      throw this._prot_error('Expected a value; found none.');
    }

    const result = this.parseValue();

    this._prot_skipSpace();
    this._prot_requireEnd('Expected end of input after the value.');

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
      case '':  throw this._prot_error('Expected a value.');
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

    throw this._prot_error(`Unexpected character: \`${c}\`.`);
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
        throw this._prot_error('Expected hex digits or `:)`.');
      } else if (!/^[0-9a-fA-F]*$/.test(run)) {
        throw this._prot_error(`Invalid hex digits: \`${run}\`.`, start);
      } else if ((run.length % 2) !== 0) {
        throw this._prot_error(`Odd number of hex digits: \`${run}\`.`, start);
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
        throw this._prot_error('Hole count must be a positive integer.', start);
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
        throw this._prot_error('Expected `0x` (a bytes literal as hash payload).');
      }
      bytes = this.#parseBytesContent();
    } else {
      const start = this._prot_position();
      const run   = this._prot_scanRun(/[0-9A-Za-z_-]/);

      if (run === '') {
        throw this._prot_error('Expected a hash payload.');
      }

      try {
        bytes = new FabricBytes(Base64Url.decode(run));
      } catch (e) {
        throw this._prot_error(`Invalid hash payload: ${e.message}`, start);
      }
    }

    if (bytes.byteLength === 0) {
      throw this._prot_error('Hash payload must be non-empty.');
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

    throw this._prot_error(`Unexpected word: \`${word}\`.`, start);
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
   * literal or an instance (`(: ... :)`), or a hash (`(# ... #)`).
   *
   * @returns {BaseFabricValue} The value.
   */
  #parseParenForm() {
    if (this._prot_peek(1) === '#') {
      return this.#parseHash();
    }

    this._prot_expect('(:', '`(:` or `(#`');
    this._prot_skipSpace();

    if (this._prot_consume('0x') || this._prot_consume('0X')) {
      return this.#parseBytesContent();
    }

    return this.#parseInstanceRest();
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
      throw this._prot_error('Expected a record key.');
    } else if (!IdentifierUtil.isIdentifier(word) && !/^(?:0|[1-9][0-9]*)$/.test(word)) {
      throw this._prot_error(`Invalid record key: \`${word}\`.`, start);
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
      throw this._prot_error('Expected a tag.');
    }

    const match = /^([^@]*)(?:@(.*))?$/.exec(word);
    const [, name, version] = match;

    if (!IdentifierUtil.isIdentifier(name)) {
      throw this._prot_error(`Invalid tag: \`${word}\`.`, start);
    } else if ((version !== undefined) && !/^(?:0|[1-9][0-9]*)$/.test(version)) {
      throw this._prot_error(`Invalid tag version: \`${word}\`.`, start);
    }

    return word;
  }

  //
  // Static members
  //

  /**
   * Parses text which must contain exactly one value (with whitespace and
   * comments allowed around it).
   *
   * @param {string} text The text.
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabricSyntaxError`) if the text is not
   *   exactly one value.
   */
  static parseOne(text) {
    return new ValueParser(text).parseExactlyOne();
  }

  /**
   * Parses text as a series of zero or more values, yielding each as it is
   * parsed. A syntax error is thrown from the iterator at the point it is
   * found, after all earlier values have been yielded.
   *
   * @param {string} text The text.
   * @returns {object} Iterator over the values, in order.
   */
  static parseStream(text) {
    return new ValueParser(text).parseAll();
  }

  static {
    Object.freeze(this);
  }
}
