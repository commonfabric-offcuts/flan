import { FabrivalError } from '#x/FabrivalError';


/**
 * Error reported when text (a value, a stream of values, or an expression)
 * does not parse. Carries the 1-based line and column at which the problem
 * was detected. Construct instances with the static factories, one per
 * situation; each takes the facts of the situation followed by a `location`,
 * `{ line, column }`.
 */
export class FabrivalSyntaxError extends FabrivalError {
  /** @type {?string} The path (or other designation) of the source, if any. */
  #path;

  /** @type {number} The 1-based line number. */
  #line;

  /** @type {number} The 1-based column number. */
  #column;

  /**
   * Constructs an instance.
   *
   * @param {string} message The message, without any location information.
   * @param {{ path: ?string, line: number, column: number }} location Where
   *   the problem was detected. `path` is the file path or other designation
   *   of the source (such as `stdin`), or `null` if the source has no name;
   *   when present it prefixes the message.
   */
  constructor(message, { path = null, line, column }) {
    super(`${(path === null) ? '' : `${path}:`}${line}:${column}: ${message}`);
    this.#path   = path;
    this.#line   = line;
    this.#column = column;
  }

  /** @returns {number} The 1-based column number. */
  get column() {
    return this.#column;
  }

  /** @returns {number} The 1-based line number. */
  get line() {
    return this.#line;
  }

  /**
   * @returns {?string} The path (or other designation) of the source text, or
   * `null` if it has none.
   */
  get path() {
    return this.#path;
  }

  //
  // Static members
  //

  /** @override */
  static NAME = 'FabrivalSyntaxError';

  /**
   * A `\u{...}` escape whose code point is beyond `10ffff`.
   *
   * @param {string} hex The hex digits as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static codePointOutOfRange(hex, location) {
    return new FabrivalSyntaxError(`Code point out of range: \`\\u{${hex}}\`.`, location);
  }

  /**
   * A hash payload with no bytes.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static emptyHashPayload(location) {
    return new FabrivalSyntaxError('Hash payload must be non-empty.', location);
  }

  /**
   * Something expected was not found. This is the general-purpose factory for
   * the many "expected X" situations.
   *
   * @param {string} what Description of what was expected, e.g. `` `]` `` or
   *   `a value`.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static expected(what, location) {
    return new FabrivalSyntaxError(`Expected ${what}.`, location);
  }

  /**
   * An unmarked hash payload containing a standard-base64 character (`+` or
   * `/`), where base64url is required.
   *
   * @param {string} char The character.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadStandardBase64Character(char, location) {
    return new FabrivalSyntaxError(
      `Invalid hash payload: \`${char}\` is a standard base64 character; base64url uses \`-\` and \`_\`.`,
      location);
  }

  /**
   * An unmarked hash payload whose length is 1 more than a multiple of 4,
   * which no byte sequence encodes to.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadBadLength(location) {
    return new FabrivalSyntaxError('Invalid hash payload: Invalid base64url length.', location);
  }

  /**
   * An unmarked hash payload with `=` padding, which is not allowed.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadPadded(location) {
    return new FabrivalSyntaxError('Invalid hash payload: Padding is not allowed.', location);
  }

  /**
   * An unmarked hash payload whose final character carries non-zero leftover
   * bits.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadNonCanonical(location) {
    return new FabrivalSyntaxError('Invalid hash payload: Non-canonical base64url: leftover bits are not zero.', location);
  }

  /**
   * A hole count (`void * <N>`) which is not a positive integer.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static holeCountNotPositive(location) {
    return new FabrivalSyntaxError('Hole count must be a positive integer.', location);
  }

  /**
   * A backslash escape in a string which is not one of the recognized ones.
   *
   * @param {string} char The character after the backslash.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidEscape(char, location) {
    return new FabrivalSyntaxError(`Invalid escape: \`\\${char}\`.`, location);
  }

  /**
   * A run of characters in a bytes literal which are not all hex digits.
   *
   * @param {string} run The run as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidHexDigits(run, location) {
    return new FabrivalSyntaxError(`Invalid hex digits: \`${run}\`.`, location);
  }

  /**
   * A token that looks like a number but is not a valid one.
   *
   * @param {string} token The token as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidNumber(token, location) {
    return new FabrivalSyntaxError(`Invalid number: \`${token}\`.`, location);
  }

  /**
   * An unquoted record key which is neither an identifier nor a minimal whole
   * number.
   *
   * @param {string} word The key as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidRecordKey(word, location) {
    return new FabrivalSyntaxError(`Invalid record key: \`${word}\`.`, location);
  }

  /**
   * An unquoted instance or hash tag which does not fit the tag syntax.
   *
   * @param {string} word The tag as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidTag(word, location) {
    return new FabrivalSyntaxError(`Invalid tag: \`${word}\`.`, location);
  }

  /**
   * An instance tag whose `@<version>` is not a minimal whole number.
   *
   * @param {string} word The tag as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidTagVersion(word, location) {
    return new FabrivalSyntaxError(`Invalid tag version: \`${word}\`.`, location);
  }

  /**
   * A `\u` escape without a well-formed `{...}` after it.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidUnicodeEscape(location) {
    return new FabrivalSyntaxError('Invalid `\\u{...}` escape.', location);
  }

  /**
   * A word where an identifier was required, which is not one.
   *
   * @param {string} word The word as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static notIdentifier(word, location) {
    return new FabrivalSyntaxError(`Not an identifier: \`${word}\`.`, location);
  }

  /**
   * A primitive form whose type name is not one of the primitive types.
   *
   * @param {string} name The name as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static notPrimitiveTypeName(name, location) {
    return new FabrivalSyntaxError(`Not a primitive type name: \`${name}\`.`, location);
  }

  /**
   * Input which was required to hold a value but holds none.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static noValue(location) {
    return new FabrivalSyntaxError('Expected a value; found none.', location);
  }

  /**
   * A run of hex digits in a bytes literal with an odd count.
   *
   * @param {string} run The run as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static oddHexDigits(run, location) {
    return new FabrivalSyntaxError(`Odd number of hex digits: \`${run}\`.`, location);
  }

  /**
   * A record-payload property (in a primitive form) which must be non-empty
   * but is empty.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static primitivePayloadEmptyProperty(typeName, key, location) {
    return FabrivalSyntaxError.#badPayload(typeName, `\`${key}\` must be non-empty.`, location);
  }

  /**
   * A record-payload property (in a primitive form) which is not allowed for
   * the type.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static primitivePayloadExtraProperty(typeName, key, location) {
    return FabrivalSyntaxError.#badPayload(typeName, `unexpected property \`${key}\`.`, location);
  }

  /**
   * A record-payload property (in a primitive form) which is required but
   * absent.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static primitivePayloadMissingProperty(typeName, key, location) {
    return FabrivalSyntaxError.#badPayload(typeName, `missing property \`${key}\`.`, location);
  }

  /**
   * A record-payload property (in a primitive form) whose value is of the
   * wrong type.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @param {string} expectedTypeName The type the property must have.
   * @param {string} actualTypeName The type it has.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static primitivePayloadPropertyWrongType(
      typeName, key, expectedTypeName, actualTypeName, location) {
    return FabrivalSyntaxError.#badPayload(typeName,
      `\`${key}\` must be a value of type \`${expectedTypeName}\`; got \`${actualTypeName}\`.`, location);
  }

  /**
   * A primitive-form payload of the wrong type altogether.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} expectedTypeName The type the payload must have.
   * @param {string} actualTypeName The type it has.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static primitivePayloadWrongType(
      typeName, expectedTypeName, actualTypeName, location) {
    return FabrivalSyntaxError.#badPayload(typeName,
      `expected a value of type \`${expectedTypeName}\`; got \`${actualTypeName}\`.`, location);
  }

  /**
   * An `unavailable` payload with reason `error` but no error kind.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unavailableErrorNeedsKind(location) {
    return FabrivalSyntaxError.#badPayload('unavailable', 'Unavailable reason `error` requires an error kind.', location);
  }

  /**
   * An `unavailable` payload whose reason does not take an error kind, but
   * which has one.
   *
   * @param {string} reason The reason.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unavailableReasonTakesNoKind(reason, location) {
    return FabrivalSyntaxError.#badPayload('unavailable',
      `Unavailable reason \`${reason}\` does not take an error kind.`, location);
  }

  /**
   * An `unavailable` payload whose reason does not take an error message, but
   * which has one.
   *
   * @param {string} reason The reason.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unavailableReasonTakesNoMessage(reason, location) {
    return FabrivalSyntaxError.#badPayload('unavailable',
      `Unavailable reason \`${reason}\` does not take an error message.`, location);
  }

  /**
   * An `unavailable` payload whose error kind is outside the allowed set.
   *
   * @param {string} kind The kind as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unavailableUnknownErrorKind(kind, location) {
    return FabrivalSyntaxError.#badPayload('unavailable', `Unknown unavailable error kind: \`${kind}\`.`, location);
  }

  /**
   * An `unavailable` payload whose reason is outside the allowed set.
   *
   * @param {string} reason The reason as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unavailableUnknownReason(reason, location) {
    return FabrivalSyntaxError.#badPayload('unavailable', `Unknown unavailable reason: \`${reason}\`.`, location);
  }

  /**
   * A character which cannot begin a value.
   *
   * @param {string} char The character.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unexpectedCharacter(char, location) {
    return new FabrivalSyntaxError(`Unexpected character: \`${char}\`.`, location);
  }

  /**
   * A token which is present but not allowed where it is, where something
   * else was required.
   *
   * @param {string} tokenText The token's source text.
   * @param {string} what Description of what was expected instead, in the
   *   same terms as {@link #expected}.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unexpectedToken(tokenText, what, location) {
    return new FabrivalSyntaxError(`Unexpected token \`${tokenText}\`; expected ${what}.`, location);
  }

  /**
   * A word where a keyword value (`true`, `null`, and so on) was expected.
   *
   * @param {string} word The word as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unexpectedWord(word, location) {
    return new FabrivalSyntaxError(`Unexpected word: \`${word}\`.`, location);
  }

  /**
   * A `/*` comment with no `*\/`.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unterminatedBlockComment(location) {
    return new FabrivalSyntaxError('Unterminated block comment.', location);
  }

  /**
   * A string literal with no closing quote.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unterminatedString(location) {
    return new FabrivalSyntaxError('Unterminated string.', location);
  }

  /**
   * Common form of the primitive-payload errors.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} why The rest of the sentence.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static #badPayload(typeName, why, location) {
    return new FabrivalSyntaxError(`Bad payload for \`${typeName}\`: ${why}`, location);
  }

  static {
    Object.freeze(this);
  }
}
