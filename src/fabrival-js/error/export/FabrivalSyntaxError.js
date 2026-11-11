import { FabrivalError } from '#x/FabrivalError';

/**
 * @typedef {import('#x/PrimitivePayloadProblem').PrimitivePayloadProblem}
 *   PrimitivePayloadProblem
 */

/**
 * Error reported when text (a value, a stream of values, or an expression)
 * does not parse. Construct instances with the static factories, one per
 * situation; each takes the facts of the situation followed by a `location`,
 * `{ path, line, column, valueIndex }`, where all but `line` and `column` may
 * be omitted.
 *
 * A located error carries the 1-based line and column at which the problem
 * was detected, and its message begins with them (and the source path, if
 * any): `<path>:<line>:<column>: <message>`. A parser asked for minimal
 * errors (the `errors: 'minimal'` read option) does not track positions, and
 * its errors have `null` for the line and column; the message is then the
 * bare message text. Either way, an error from a parser's document level
 * (reading a series of values, or exactly one) carries the 0-based index of
 * the value being read, which is the count of values read before it (so
 * always `0` when reading exactly one value); an error from anywhere else
 * carries `null`.
 */
export class FabrivalSyntaxError extends FabrivalError {
  /** @type {?string} The path (or other designation) of the source, if any. */
  #path;

  /** @type {?number} The 1-based line number, or `null` if not located. */
  #line;

  /** @type {?number} The 1-based column number, or `null` if not located. */
  #column;

  /**
   * @type {?number} The 0-based index of the value being read, in a series,
   * or `null`.
   */
  #valueIndex;

  /**
   * Constructs an instance.
   *
   * @param {string} message The message, without any location information.
   * @param {{ path?: ?string, line: ?number, column: ?number,
   *   valueIndex?: ?number }} location Where the problem was detected.
   *   `path` is the file path or other designation of the source (such as
   *   `stdin`), or `null` if the source has no name; when present it
   *   prefixes a located message. `line` and `column` are both `null` for an
   *   error that is not located. `valueIndex` is the 0-based index of the
   *   value being read, when a parser's document level is reading values.
   */
  constructor(message, { path = null, line, column, valueIndex = null }) {
    super((line === null)
      ? message
      : `${(path === null) ? '' : `${path}:`}${line}:${column}: ${message}`);
    this.#path       = path;
    this.#line       = line;
    this.#column     = column;
    this.#valueIndex = valueIndex;
  }

  /** @returns {?number} The 1-based column number, or `null`. */
  get column() {
    return this.#column;
  }

  /** @returns {?number} The 1-based line number, or `null`. */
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

  /**
   * @returns {?number} The 0-based index of the value being read when the
   * problem was found (so also the count of values read before it), when a
   * parser's document level was reading values; else `null`.
   */
  get valueIndex() {
    return this.#valueIndex;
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
   * A base64 payload (of a bytes or hash value) containing a standard-base64
   * character (`+` or `/`), where base64url is required.
   *
   * @param {string} char The character.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadStandardBase64Character(char, location) {
    return new FabrivalSyntaxError(
      `Invalid base64 payload: \`${char}\` is a standard base64 character; base64url uses \`-\` and \`_\`.`,
      location);
  }

  /**
   * A base64 payload whose length is 1 more than a multiple of 4, which no
   * byte sequence encodes to.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadBadLength(location) {
    return new FabrivalSyntaxError('Invalid base64 payload: Invalid base64url length.', location);
  }

  /**
   * A base64 payload with `=` padding, which is not allowed.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadPadded(location) {
    return new FabrivalSyntaxError('Invalid base64 payload: Padding is not allowed.', location);
  }

  /**
   * A base64 payload whose final character carries non-zero leftover bits.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static hashPayloadNonCanonical(location) {
    return new FabrivalSyntaxError('Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.', location);
  }

  /**
   * An array longer than this implementation can hold, as a hole run can
   * make one: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most elements an array can hold.
   * @param {object} location Where: the count that would pass the limit.
   * @returns {FabrivalSyntaxError} The error.
   */
  static arrayTooLong(max, location) {
    return new FabrivalSyntaxError(`Array too long: more than ${max} elements.`, location);
  }

  /**
   * An integer whose magnitude has more bits than this implementation's
   * integers can: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most bits an integer's magnitude can have.
   * @param {object} location Where: the literal or state.
   * @returns {FabrivalSyntaxError} The error.
   */
  static integerTooLarge(max, location) {
    return new FabrivalSyntaxError(`Integer too large: more than ${max} bits.`, location);
  }

  /**
   * A container that would nest deeper than this implementation's values
   * can: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most levels a value can nest.
   * @param {object} location Where: the token that opens the container.
   * @returns {FabrivalSyntaxError} The error.
   */
  static nestingTooDeep(max, location) {
    return new FabrivalSyntaxError(`Nesting too deep: more than ${max} levels.`, location);
  }

  /**
   * Text nested too deeply for what remained of the engine's call stack,
   * though within this implementation's limit on nesting: what its stack
   * overflow becomes, for a caller that left the reader too little of it.
   *
   * @param {object} location Where: how far the reader had read.
   * @returns {FabrivalSyntaxError} The error.
   */
  static nestingOutOfStack(location) {
    return new FabrivalSyntaxError('Nesting too deep: the call stack ran out.', location);
  }

  /**
   * The digits of a hash form's payload, taken together, longer than this
   * implementation can hold as one string: an implementation limit, not a
   * rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @param {object} location Where: the run of digits that would pass the
   *   limit.
   * @returns {FabrivalSyntaxError} The error.
   */
  static payloadTooLong(max, location) {
    return new FabrivalSyntaxError(`Payload too long: more than ${max} digits.`, location);
  }

  /**
   * A token whose text is longer than this implementation can hold as one
   * string: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @param {object} location Where: the start of the token.
   * @returns {FabrivalSyntaxError} The error.
   */
  static tokenTooLong(max, location) {
    return new FabrivalSyntaxError(`Token too long: more than ${max} UTF-16 code units.`, location);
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
   * A primitive form's payload which does not fit its type, in a literal
   * primitive form. (A primitive form with parts is checked when it is
   * evaluated; see `FabrivalRuntimeError.badPrimitivePayload()`.)
   *
   * @param {PrimitivePayloadProblem} problem The problem.
   * @param {object} location Where (the payload's first token).
   * @returns {FabrivalSyntaxError} The error.
   */
  static badPrimitivePayload(problem, location) {
    return new FabrivalSyntaxError(problem.message, location);
  }

  /**
   * A base marker (`0x` or `base64`) in a `[: :]` form followed by digits
   * with no whitespace between.
   *
   * @param {string} marker The marker as written.
   * @param {object} location Where (the character after the marker).
   * @returns {FabrivalSyntaxError} The error.
   */
  static baseMarkerNotSeparated(marker, location) {
    return new FabrivalSyntaxError(
      `Base marker \`${marker}\` must be followed by whitespace.`, location);
  }

  /**
   * A run of characters among the hex digits of a `[: :]` form which are not
   * all hex digits.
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
   * A format prefix written at the start of an expression, where a literal
   * takes none.
   *
   * @param {string} prefix The prefix as written, colon included.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static formatPrefixInExpression(prefix, location) {
    return new FabrivalSyntaxError(
      `Format prefix \`${prefix}\` is not allowed in an expression.`, location);
  }

  /**
   * A format prefix at the top level of a text which is not the one FVAL
   * recognizes.
   *
   * @param {string} prefix The prefix as written, colon included.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unknownFormatPrefix(prefix, location) {
    return new FabrivalSyntaxError(
      `Unknown format prefix \`${prefix}\`.`, location);
  }

  /**
   * An unquoted symbol whose name, after the `@`, is not a `.`-joined run of
   * identifiers.
   *
   * @param {string} name The name as written, without the `@`.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidSymbol(name, location) {
    return new FabrivalSyntaxError(`Invalid symbol: \`@${name}\`.`, location);
  }

  /**
   * An unquoted symbol whose `@<version>` is not a minimal whole number.
   *
   * @param {string} name The name as written, without the `@`.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidSymbolVersion(name, location) {
    return new FabrivalSyntaxError(
      `Invalid symbol version: \`@${name}\`.`, location);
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
   * A hash algorithm tag which FVAL1 does not admit: quoted, or unquoted but
   * outside the tag syntax (`(<prefix>.)*<name>(@<version>)?`, the version
   * required when there is a prefix). Flan admits it.
   *
   * @param {string} text The tag as written, quotes included if quoted.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fval1HashTagOutsideSyntax(text, location) {
    return new FabrivalSyntaxError(
      `Hash tag \`${text}\` is outside the FVAL1 tag syntax.`, location);
  }

  /**
   * An instance type tag which FVAL1 does not admit: quoted, or unquoted but
   * outside the type tag syntax (`(<prefix>.)*<name>@<version>`), such as
   * `widget` or `core.Globals`. Flan admits it.
   *
   * @param {string} text The tag as written, quotes included if quoted.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fval1InstanceTagOutsideSyntax(text, location) {
    return new FabrivalSyntaxError(
      `Instance tag \`${text}\` is outside the FVAL1 type tag syntax.`,
      location);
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
   * A number literal out of a double's range: in JSON and FVJ1, one too large
   * in magnitude; in FVAL1, a float literal that would round to an infinity,
   * or a nonzero one that would round to zero.
   *
   * @param {string} token The number as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static numberOutOfRange(token, location) {
    return new FabrivalSyntaxError(`Number out of range: \`${token}\`.`, location);
  }

  /**
   * The hex digits of a `[: :]` form, taken together, with an odd count.
   *
   * @param {string} run The run as written.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static oddHexDigits(run, location) {
    return new FabrivalSyntaxError(`Odd number of hex digits: \`${run}\`.`, location);
  }

  /**
   * An ASCII control character, other than newline, carriage return, or tab,
   * appearing raw inside a string literal.
   *
   * @param {number} codePoint The character's code point.
   * @param {object} location Where (the character).
   * @returns {FabrivalSyntaxError} The error.
   */
  static stringControlCharacter(codePoint, location) {
    return new FabrivalSyntaxError(
      `Unescaped control character \`\\u{${codePoint.toString(16)}}\` in string.`,
      location);
  }

  /**
   * A character which cannot begin a value. A character that is not graphic
   * (a control, format, separator, or otherwise invisible character) is shown
   * as its `\u{...}` escape, so that the message shows something.
   *
   * @param {string} char The character.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static unexpectedCharacter(char, location) {
    const shown = FabrivalSyntaxError.#NON_GRAPHIC_REGEX.test(char)
      ? `\\u{${char.codePointAt(0).toString(16)}}`
      : char;

    return new FabrivalSyntaxError(`Unexpected character: \`${shown}\`.`, location);
  }

  /**
   * @type {RegExp} Matcher for a single character which is not graphic: a
   * control, format, surrogate, private-use, or unassigned character, or a
   * separator other than an ordinary space.
   */
  static #NON_GRAPHIC_REGEX = /^(?:\p{C}|\p{Zl}|\p{Zp}|[^\P{Zs} ])$/u;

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
   * A reserved key which is just `/`, naming no tag.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1EmptyTag(location) {
    return new FabrivalSyntaxError('Reserved key `/` names no tag.', location);
  }

  /**
   * An `/object` escape whose state is not an object.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1EscapeNotObject(location) {
    return new FabrivalSyntaxError('`/object` must hold an object.', location);
  }

  /**
   * A `/hole` marker whose count is not a positive integer.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1HoleCountInvalid(location) {
    return new FabrivalSyntaxError('`/hole` must be a positive integer.', location);
  }

  /**
   * A `/hole` marker somewhere other than directly inside an array.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1HoleOutsideArray(location) {
    return new FabrivalSyntaxError('`/hole` is allowed only as an array element.', location);
  }

  /**
   * A reserved key (one beginning with `/`) which is not a type tag, an
   * escape, or `/hole`.
   *
   * @param {string} key The key, slash included.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1NotATypeTag(key, location) {
    return new FabrivalSyntaxError(
      `Reserved key \`${key}\` is not a type tag.`, location);
  }

  /**
   * Text which does not begin with the `fvj1:` prefix.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1PrefixMissing(location) {
    return new FabrivalSyntaxError('Expected the `fvj1:` prefix.', location);
  }

  /**
   * A reserved key in an object which has other keys too.
   *
   * @param {string} key The reserved key, slash included.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1ReservedKeyAmongOthers(key, location) {
    return new FabrivalSyntaxError(
      `Reserved key \`${key}\` must be the only key of its object.`, location);
  }

  /**
   * A standard type's state which is not of the expected kind.
   *
   * @param {string} tag The type tag, e.g. `Bytes@1`.
   * @param {string} what What was expected, e.g. `a string`.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateBadKind(tag, what, location) {
    return FabrivalSyntaxError.#badState(tag, `expected ${what}.`, location);
  }

  /**
   * A base64url state whose character is outside the alphabet.
   *
   * @param {string} tag The type tag.
   * @param {string} char The character.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateBase64urlBadCharacter(tag, char, location) {
    return FabrivalSyntaxError.#badState(
      tag, `Invalid base64url character: \`${char}\`.`, location);
  }

  /**
   * A base64url state whose length is 1 more than a multiple of 4.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateBase64urlBadLength(tag, location) {
    return FabrivalSyntaxError.#badState(tag, 'Invalid base64url length.', location);
  }

  /**
   * A base64url state whose padding is not what standard base64 would write.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateBase64urlBadPadding(tag, location) {
    return FabrivalSyntaxError.#badState(
      tag, 'Invalid base64url padding.', location);
  }

  /**
   * A base64url state whose final character carries non-zero leftover bits.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateBase64urlNonCanonical(tag, location) {
    return FabrivalSyntaxError.#badState(
      tag, 'Non-canonical base64url: leftover bits are not zero.', location);
  }

  /**
   * A string-valued property of a state which must be non-empty but is empty.
   *
   * @param {string} tag The type tag.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateEmptyProperty(tag, key, location) {
    return FabrivalSyntaxError.#badState(
      tag, `\`${key}\` must be non-empty.`, location);
  }

  /**
   * A state object with a property the type does not allow.
   *
   * @param {string} tag The type tag.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateExtraProperty(tag, key, location) {
    return FabrivalSyntaxError.#badState(
      tag, `unexpected property \`${key}\`.`, location);
  }

  /**
   * A `Hash@1` state whose `tag` does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix).
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateHashTagOutsideSyntax(tag, location) {
    return FabrivalSyntaxError.#badState(
      tag, '`tag` is outside the tag syntax.', location);
  }

  /**
   * An integer state (a `BigInt@1` or temporal quantity) with no bytes.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateIntegerEmpty(tag, location) {
    return FabrivalSyntaxError.#badState(
      tag, 'an integer needs at least one byte.', location);
  }

  /**
   * An integer state whose two's-complement bytes are not minimal.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateIntegerNotMinimal(tag, location) {
    return FabrivalSyntaxError.#badState(
      tag, 'integer bytes are not minimal.', location);
  }

  /**
   * A state object missing a required property.
   *
   * @param {string} tag The type tag.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateMissingProperty(tag, key, location) {
    return FabrivalSyntaxError.#badState(
      tag, `missing property \`${key}\`.`, location);
  }

  /**
   * A state property of the wrong kind.
   *
   * @param {string} tag The type tag.
   * @param {string} key The property.
   * @param {string} what What was expected, e.g. `a string`.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StatePropertyBadKind(tag, key, what, location) {
    return FabrivalSyntaxError.#badState(
      tag, `\`${key}\` must be ${what}.`, location);
  }

  /**
   * An `Unavailable@1` state with reason `error` but no error kind.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateUnavailableErrorNeedsKind(location) {
    return FabrivalSyntaxError.#badState('Unavailable@1',
      'Unavailable reason `error` requires an error kind.', location);
  }

  /**
   * An `Unavailable@1` state with an error kind but a reason other than
   * `error`.
   *
   * @param {string} reason The reason.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateUnavailableReasonTakesNoKind(reason, location) {
    return FabrivalSyntaxError.#badState('Unavailable@1',
      `Unavailable reason \`${reason}\` does not take an error kind.`, location);
  }

  /**
   * An `Unavailable@1` state with an error message but a reason other than
   * `error`.
   *
   * @param {string} reason The reason.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateUnavailableReasonTakesNoMessage(reason, location) {
    return FabrivalSyntaxError.#badState('Unavailable@1',
      `Unavailable reason \`${reason}\` does not take an error message.`, location);
  }

  /**
   * An `Unavailable@1` state whose error kind is not one of the kinds.
   *
   * @param {string} kind The error kind.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateUnavailableUnknownErrorKind(kind, location) {
    return FabrivalSyntaxError.#badState('Unavailable@1',
      `Unknown unavailable error kind: \`${kind}\`.`, location);
  }

  /**
   * An `Unavailable@1` state whose reason is not one of the reasons.
   *
   * @param {string} reason The reason.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static fvj1StateUnavailableUnknownReason(reason, location) {
    return FabrivalSyntaxError.#badState('Unavailable@1',
      `Unknown unavailable reason: \`${reason}\`.`, location);
  }

  /**
   * A byte sequence which is not well-formed UTF-8, in text carried as
   * bytes.
   *
   * @param {number} byteOffset The offset of the first byte of the sequence.
   * @param {object} location Where (the start of the sequence, in the text
   *   decoded so far).
   * @returns {FabrivalSyntaxError} The error.
   */
  static invalidUtf8(byteOffset, location) {
    return new FabrivalSyntaxError(
      `Invalid UTF-8 byte sequence at byte ${byteOffset}.`, location);
  }

  /**
   * A JSON string containing an unescaped control character.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static jsonControlCharacter(location) {
    return new FabrivalSyntaxError(
      'Control character in a string must be escaped.', location);
  }

  /**
   * A record literal (FVAL1, or a literal in Flan) or a JSON object naming
   * one key twice.
   *
   * @param {string} key The key, as a message spells it.
   * @param {object} location Where: the key's second occurrence.
   * @returns {FabrivalSyntaxError} The error.
   */
  static duplicateKey(key, location) {
    return new FabrivalSyntaxError(`Duplicate key: \`${key}\`.`, location);
  }

  /**
   * A JSON `\u` escape not followed by four hex digits.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static jsonInvalidUnicodeEscape(location) {
    return new FabrivalSyntaxError(
      'Invalid `\\u` escape; four hex digits must follow.', location);
  }

  /**
   * The JSON number literal for negative zero, which the format refuses.
   *
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static jsonNegativeZero(location) {
    return new FabrivalSyntaxError(
      'Negative zero is written only as `SpecialNumber@1`.', location);
  }

  /**
   * Constructs a "bad state" error for a standard type.
   *
   * @param {string} tag The type tag.
   * @param {string} why What is wrong, a sentence fragment or sentence.
   * @param {object} location Where.
   * @returns {FabrivalSyntaxError} The error.
   */
  static #badState(tag, why, location) {
    return new FabrivalSyntaxError(`Bad state for \`${tag}\`: ${why}`, location);
  }

  static {
    Object.freeze(this);
  }
}
