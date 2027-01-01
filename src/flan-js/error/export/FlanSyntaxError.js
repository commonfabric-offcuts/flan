import { IdentifierUtil, MessageText } from '@this/text-syntax';

import { FlanError } from '#x/FlanError';

/** @typedef {import('#x/FlanRuntimeError').ErrorFrame} ErrorFrame */
/** @typedef {import('#x/FlanRuntimeError').ErrorSpan} ErrorSpan */
/**
 * @typedef {import('#x/FlanRuntimeError').FlanRuntimeError} FlanRuntimeError
 */
/**
 * @typedef {import('#x/StandardPayloadProblem').StandardPayloadProblem}
 *   StandardPayloadProblem
 */

/**
 * Error reported when text (a value, a stream of values, or an expression)
 * does not parse. Construct instances with the static factories, one per
 * situation; each takes the facts of the situation followed by a `location`,
 * `{ path, line, column, valueIndex }`, where all but `line` and `column` may
 * be omitted.
 *
 * A factory shows what its message quotes as the manual's errors page states
 * ("Quoting in messages"), by `MessageText`: a key, a keyword, or a tag it
 * takes as itself, by `contentOf()`; and a token, a character, or a run of
 * the text, which it takes as written, by `visibleOf()`. A name it takes as
 * a program writes it (a variable's, by `VarRef.variableTextOf()`, and a
 * method's, by `IdentifierUtil.nameTextOf()`) is made so by its caller.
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
 *
 * A syntax error raised by a data format a program calls (its `parse` or
 * `read`) also has the name of the format ({@link #formatName}), as the format
 * adds it ({@link FlanSyntaxError.withFormat}); a program can catch such an
 * error, as the problem `core.problem.NotWellFormed@1` (see the manual's errors
 * as values). Where the text is wrong is not where the program was, so the
 * error carries that apart from its location ({@link #callSpan}).
 */
export class FlanSyntaxError extends FlanError {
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

  /** @type {string} The message, without the location. */
  #catalogMessage;

  /**
   * @type {?string} The name of the data format whose text it is about, if
   * a data format raised it for a program, else `null`.
   */
  #formatName = null;

  /**
   * @type {boolean} Whether it ends the run, being about text past one of
   * this implementation's limits (see {@link #endsRun}).
   */
  #endsRun = false;

  /**
   * @type {?ErrorSpan} The span of the call which raised it (see
   * {@link #callSpan}), or `null` for none.
   */
  #callSpan = null;

  /**
   * @type {?ReadonlyArray<ErrorFrame>} The frames of the built-ins which raised
   * this error, which that call called, or `null` if that is not settled.
   */
  #builtIns = null;

  /**
   * Constructs an instance.
   *
   * @param {string} message The message, without any location information.
   * @param {{ path?: ?string, line: ?number, column: ?number,
   *   valueIndex?: ?number }} location Where the problem was detected.
   *   `path` is the file path or other designation of the source (such as
   *   `(stdin)`), or `null` if the source has no name; when present it
   *   prefixes a located message, as it is but for the characters which are
   *   not graphic (see `MessageText.visibleOf()`). `line` and `column` are
   *   both `null` for an error that is not located. `valueIndex` is the
   *   0-based index of the value being read, when a parser's document level
   *   is reading values.
   */
  constructor(message, { path = null, line, column, valueIndex = null }) {
    super((line === null)
      ? message
      : `${(path === null) ? '' : `${MessageText.visibleOf(path)}:`}${line}:`
        + `${column}: ${message}`);
    this.#path           = path;
    this.#line           = line;
    this.#column         = column;
    this.#valueIndex     = valueIndex;
    this.#catalogMessage = message;
  }

  //
  // Instance members
  //

  /**
   * @returns {?ReadonlyArray<ErrorFrame>} For an error raised by a call which a
   * program made as it ran, the frames of the built-ins which raised it (see
   * `FlanRuntimeError#builtIns`), or `null` for any other.
   */
  get builtIns() {
    return this.#builtIns;
  }

  /**
   * @returns {?ErrorSpan} The span of the call which raised it, in the program
   * which made that call as it ran (see {@link #withCallSpan}), or `null` if
   * no call did, or none with a span.
   */
  get callSpan() {
    return this.#callSpan;
  }

  /**
   * @returns {string} The message, without the location: the text the
   * manual's catalog gives.
   */
  get catalogMessage() {
    return this.#catalogMessage;
  }

  /** @returns {?number} The 1-based column number, or `null`. */
  get column() {
    return this.#column;
  }

  /**
   * @returns {boolean} Whether this ends the run: it is about text past one
   * of this implementation's limits (an `int`, an array, a token, or a
   * payload too long or large, or nesting too deep), which is outside the
   * contract, so a `try` does not catch it even when a data format a
   * program calls raises it (see the manual's errors as values, "What can
   * be caught").
   */
  get endsRun() {
    return this.#endsRun;
  }

  /**
   * @returns {?string} The name of the data format whose text this is about,
   * if a data format raised it for a program (see {@link #withFormat}),
   * else `null`.
   */
  get formatName() {
    return this.#formatName;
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
  static NAME = 'FlanSyntaxError';

  /**
   * A `char` whose content is in brackets.
   *
   * @param {object} location Where the `[` is.
   * @returns {FlanSyntaxError} The error.
   */
  static charInBrackets(location) {
    return new FlanSyntaxError(
      'Cannot use a `[` after `#char`: write `#char(<value>)`.', location);
  }

  /**
   * In a program, an impossible literal: a literal form with an invalid part,
   * where that part is itself a literal or `void`. The message is that of the
   * runtime error for such a part.
   *
   * @param {FlanRuntimeError} error The runtime error.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static impossibleLiteral(error, location) {
    return new FlanSyntaxError(error.message, location);
  }

  /**
   * In FVAL1, a `char` whose number is not a code point.
   *
   * @param {string} text The number as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static charOutOfRange(text, location) {
    return new FlanSyntaxError(
      `Code point out of range: \`${text}\`.`, location);
  }

  /**
   * In FVAL1, a `char` whose string or symbol is not one code point.
   *
   * @param {string} typeName Which of the two it is: `string` or `symbol`.
   * @param {number} length How many code points it has.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static charWrongLength(typeName, length, location) {
    return new FlanSyntaxError(
      `A \`char\` must be one code point; got a \`${typeName}\` of ${length} code points.`,
      location);
  }

  /**
   * A `\u{...}` escape whose code point is beyond `10ffff`.
   *
   * @param {string} hex The hex digits as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static codePointOutOfRange(hex, location) {
    return new FlanSyntaxError(`Code point out of range: \`\\u{${hex}}\`.`, location);
  }

  /**
   * Something expected was not found. This is the general-purpose factory for
   * the many "expected X" situations.
   *
   * @param {string} what Description of what was expected, e.g. `` `]` `` or
   *   `a value`.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static expected(what, location) {
    return new FlanSyntaxError(`Expected ${what}.`, location);
  }

  /**
   * A prelude's text (the imports a program is parsed after) with anything
   * but import statements in it.
   *
   * @param {object} location Where the first other statement starts.
   * @returns {FlanSyntaxError} The error.
   */
  static preludeNotImports(location) {
    return new FlanSyntaxError('A prelude has import statements only.',
      location);
  }

  /**
   * The base64 digits of a `blob` or `hash` value containing a
   * standard-base64 character (`+` or `/`), where base64url is required.
   *
   * @param {string} char The character.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static base64PayloadStandardCharacter(char, location) {
    return new FlanSyntaxError(
      `Invalid base64 payload: \`${char}\` is a standard base64 character; base64url uses \`-\` and \`_\`.`,
      location);
  }

  /**
   * A base64 payload whose length is 1 more than a multiple of 4, which no
   * byte sequence encodes to.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static base64PayloadBadLength(location) {
    return new FlanSyntaxError('Invalid base64 payload: Invalid base64url length.', location);
  }

  /**
   * A base64 payload with `=` padding, which is not allowed.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static base64PayloadPadded(location) {
    return new FlanSyntaxError('Invalid base64 payload: Padding is not allowed.', location);
  }

  /**
   * A base64 payload whose final character carries non-zero leftover bits.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static base64PayloadNonCanonical(location) {
    return new FlanSyntaxError('Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.', location);
  }

  /**
   * An array longer than this implementation can hold, as a hole run can
   * make one: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most elements an array can hold.
   * @param {object} location Where: the count that would pass the limit.
   * @returns {FlanSyntaxError} The error.
   */
  static arrayTooLong(max, location) {
    return FlanSyntaxError.#pastLimit(`Array too long: more than ${max} elements.`, location);
  }

  /**
   * An integer whose magnitude has more bits than this implementation's
   * integers can: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most bits an integer's magnitude can have.
   * @param {object} location Where: the literal or state.
   * @returns {FlanSyntaxError} The error.
   */
  static intTooLarge(max, location) {
    return FlanSyntaxError.#pastLimit(`\`int\` too large: more than ${max} bits.`, location);
  }

  /**
   * A container nested deeper than this implementation reads: an
   * implementation limit on the formats, not a rule of the data model.
   *
   * @param {number} max The most levels a reader takes.
   * @param {object} location Where: the token that opens the container.
   * @returns {FlanSyntaxError} The error.
   */
  static nestingTooDeep(max, location) {
    return FlanSyntaxError.#pastLimit(`Nesting too deep: more than ${max} levels.`, location);
  }

  /**
   * The digits of a `blob` or `hash` value, taken together, longer than this
   * implementation can hold as one string: an implementation limit, not a
   * rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @param {object} location Where: the run of digits that would pass the
   *   limit.
   * @returns {FlanSyntaxError} The error.
   */
  static payloadTooLong(max, location) {
    return FlanSyntaxError.#pastLimit(`Payload too long: more than ${max} digits.`, location);
  }

  /**
   * A token whose text is longer than this implementation can hold as one
   * string: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @param {object} location Where: the start of the token.
   * @returns {FlanSyntaxError} The error.
   */
  static tokenTooLong(max, location) {
    return FlanSyntaxError.#pastLimit(`Token too long: more than ${max} UTF-16 code units.`, location);
  }

  /**
   * A `symbol`, a record key, a tag, or a name, whose string is longer than
   * a symbol may be: a rule of the data model and the formats, not an
   * implementation limit.
   *
   * @param {number} max The most code points a symbol's string may have.
   * @param {object} location Where: the literal, key, or state.
   * @returns {FlanSyntaxError} The error.
   */
  static symbolTooLong(max, location) {
    return new FlanSyntaxError(
      `\`symbol\` too long: more than ${max} code points.`, location);
  }

  /**
   * A hole count (`hole * <N>`) which is not a positive integer.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static holeCountNotPositive(location) {
    return new FlanSyntaxError('Hole count must be a positive integer.', location);
  }

  /**
   * A backslash escape in a string which is not one of the recognized ones.
   * The message shows the character after the backslash as
   * {@link #unexpectedCharacter} shows its character.
   *
   * @param {string} char The character after the backslash, whole (both
   *   halves of a surrogate pair).
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidEscape(char, location) {
    return new FlanSyntaxError(
      `Invalid escape: \`\\${MessageText.visibleOf(char)}\`.`, location);
  }

  /**
   * A run of characters among the hex digits of a `blob` or `hash` value
   * which are not all hex digits.
   *
   * @param {string} run The run as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidHexDigits(run, location) {
    return new FlanSyntaxError(`Invalid hex digits: \`${MessageText.visibleOf(run)}\`.`, location);
  }

  /**
   * A token that looks like a number but is not a valid one.
   *
   * @param {string} token The token as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidNumber(token, location) {
    return new FlanSyntaxError(`Invalid number: \`${MessageText.visibleOf(token)}\`.`, location);
  }

  /**
   * An unquoted record key which is neither an identifier nor a minimal whole
   * number.
   *
   * @param {string} word The key as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidRecordKey(word, location) {
    return new FlanSyntaxError(`Invalid record key: \`${MessageText.visibleOf(word)}\`.`, location);
  }

  /**
   * A record entry which is a name alone (`{ a }`, `{ a, b }`), a reserved
   * form; the shorthand for `a: a` is `:a`.
   *
   * @param {string} name The name.
   * @param {object} location Where the name is.
   * @returns {FlanSyntaxError} The error.
   */
  static recordNameAlone(name, location) {
    const shown = MessageText.visibleOf(name);

    return new FlanSyntaxError(
      `A record entry needs a \`:\`; write \`:${shown}\` for `
        + `\`${shown}: ${shown}\`.`,
      location);
  }

  /**
   * An unquoted pickle or hash tag which does not fit the tag syntax, or
   * a `#` and a run beginning with a digit which is not the base `0x`.
   *
   * @param {string} word The tag as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidTag(word, location) {
    return new FlanSyntaxError(`Invalid tag: \`${MessageText.visibleOf(word)}\`.`, location);
  }

  /**
   * A binary operator or a conditional's `?` in an operand marked with a
   * prefix `?` (as an argument in `f(?x)`), which must be one operand, so
   * that what the mark applies to is plain: `f(?a ?? b)` is written
   * `f(?(a ?? b))`.
   *
   * @param {string} operator The operator, as written.
   * @param {object} location Where the operator is.
   * @returns {FlanSyntaxError} The error.
   */
  static compoundMarkedOperand(operator, location) {
    return new FlanSyntaxError(
      `Cannot use \`${operator}\` in an operand marked with \`?\` without`
      + ' parentheses.', location);
  }

  /**
   * An element, a spread, or a run of holes after an indexed entry in an
   * array literal, where the indexed entries come last.
   *
   * @param {string} what What follows the indexed entry: `an element`,
   *   `a spread`, or `a run of holes`.
   * @param {object} location Where: the start of what follows.
   * @returns {FlanSyntaxError} The error.
   */
  static afterIndexedEntry(what, location) {
    return new FlanSyntaxError(
      `Cannot use ${what} after an indexed entry; indexed entries come last`
      + ' in an array literal.', location);
  }

  /**
   * An indexed entry of an array literal whose index is neither an `int`
   * literal nor an expression in parentheses.
   *
   * @param {object} location Where: the index, or the `:` after it.
   * @returns {FlanSyntaxError} The error.
   */
  static indexedEntryIndex(location) {
    return new FlanSyntaxError(
      'An indexed entry\'s index must be an `int` literal or in parentheses.',
      location);
  }

  /**
   * An indexed entry of an array literal whose index is a negative `int`
   * literal.
   *
   * @param {string} index The index, as text.
   * @param {object} location Where: the index.
   * @returns {FlanSyntaxError} The error.
   */
  static indexedEntryNegative(index, location) {
    return new FlanSyntaxError(
      `An indexed entry's index must not be negative; got \`${MessageText.visibleOf(index)}\`.`,
      location);
  }

  /**
   * A slice form with neither a start nor an end (`x[..]`, `x[..!]`), which
   * would be the value itself.
   *
   * @param {string} separator The separator as written: `..` or `..!`.
   * @param {object} location Where: the separator.
   * @returns {FlanSyntaxError} The error.
   */
  static sliceWithoutBounds(separator, location) {
    return new FlanSyntaxError(
      `A slice needs a start, an end, or both; \`x[${separator}]\` would be`
      + ' `x` itself.', location);
  }

  /**
   * A spread in a bracket form, which holds one expression; a spread argument
   * is written in a method call of `op []` instead.
   *
   * @param {object} location Where: the `...`.
   * @returns {FlanSyntaxError} The error.
   */
  static spreadInBracketForm(location) {
    return new FlanSyntaxError(
      'Cannot use a spread in a bracket form; write it in a method call,'
      + ' `."op []"(...)`.', location);
  }

  /**
   * A format prefix written at the start of an expression, where a literal
   * takes none.
   *
   * @param {string} prefix The prefix as written, colon included.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static formatPrefixInExpression(prefix, location) {
    return new FlanSyntaxError(
      `Cannot use the format prefix \`${MessageText.visibleOf(prefix)}\` in an expression.`, location);
  }

  /**
   * An `=`, or a compound assignment operator such as `+=`, inside an
   * expression: an assignment is a statement and not an expression, so
   * `if (x = 1)`, `f(x += 1)`, and `a = b = c` are errors.
   *
   * @param {string} operator The operator, `=` or a compound one.
   * @param {object} location Where the operator is.
   * @returns {FlanSyntaxError} The error.
   */
  static assignmentInExpression(operator, location) {
    return new FlanSyntaxError(
      `Cannot use \`${operator}\` in an expression.`, location);
  }

  /**
   * An `=`, or a compound assignment operator such as `+=`, after an
   * expression statement's whole expression, when that expression is anything
   * but a variable's name: only a variable is assigned, so `x.y = 1`,
   * `(x) += 1`, and `1 = 1` are errors.
   *
   * @param {object} location Where the operator is.
   * @returns {FlanSyntaxError} The error.
   */
  static assignmentToExpression(location) {
    return new FlanSyntaxError(
      'Cannot assign to an expression; only to a variable.', location);
  }

  /**
   * The word which begins a declaration, `const` or `let`, anywhere but at
   * the start of a statement: it begins a declaration, which is a statement
   * and not an expression, and it is not a variable's name.
   *
   * @param {string} word The word.
   * @param {object} location Where the word is.
   * @returns {FlanSyntaxError} The error.
   */
  static constNotStatement(word, location) {
    return new FlanSyntaxError(
      `Cannot use \`${word}\` except to begin a statement.`, location);
  }

  /**
   * A `=>` statement which is not the last of a block: a block's result
   * ends it, so only the `}` (or, for a block without braces, the end of
   * the text) may follow, after an optional `;`.
   *
   * @param {object} location Where what follows the result is.
   * @returns {FlanSyntaxError} The error.
   */
  static resultNotLast(location) {
    return new FlanSyntaxError(
      'Cannot use a `=>` statement except as the last of a block.', location);
  }

  /**
   * A stated result which is not used: a `=>` statement, or a `break` with a
   * value, which gives the value of a construct whose value is discarded, as
   * the AST analysis `IgnoredResults` finds it (which composes the message, by
   * the construct; see the manual's errors page).
   *
   * @param {string} message The message, as `IgnoredResults.messageOf()`
   *   composes it.
   * @param {object} location Where the result's value (or the `break`) is.
   * @returns {FlanSyntaxError} The error.
   */
  static resultNotUsed(message, location) {
    return new FlanSyntaxError(message, location);
  }

  /**
   * A statement which can never run, since one before it in its block cannot
   * complete normally, as the AST analysis `Completion` finds it.
   *
   * @param {?string} form The `return` or `break` before it, as written, if a
   *   line break ended that, so that the statement may have been meant for its
   *   value; or `null` if not.
   * @param {object} location Where the statement is.
   * @returns {FlanSyntaxError} The error.
   */
  static unreachableStatement(form, location) {
    const reason = (form === null)
      ? 'the statement before it cannot complete normally'
      : `a value for the \`${form}\` before it must begin on the same line as `
        + `that \`${form}\``;

    return new FlanSyntaxError(`Unreachable statement: ${reason}.`, location);
  }

  /**
   * The word `void` where a value is required, as the AST analysis
   * `PlainVoids` finds it (which composes the message, by what the value is
   * for; see the manual's errors page).
   *
   * @param {string} message The message, as `PlainVoids.messageOf()` composes
   *   it.
   * @param {object} location Where the `void` is.
   * @returns {FlanSyntaxError} The error.
   */
  static plainVoid(message, location) {
    return new FlanSyntaxError(message, location);
  }

  /**
   * A class's word (`public`, `static`, or `extends`) where the parser expects
   * an operand, which none of them begins: `public` and `static` begin members
   * of a class's body only, and `extends` follows `class` or a class's name.
   * (There, `class` and `final` begin a class expression.)
   *
   * @param {string} word The word: `public`, `static`, or `extends`.
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static classWordMisplaced(word, location) {
    let where;

    if (word === 'public') {
      where = 'except to begin a method in a class\'s body';
    } else if (word === 'static') {
      where = 'except to begin a static member in a class\'s body';
    } else {
      where = 'except after `class` or a class\'s name';
    }

    return new FlanSyntaxError(`Cannot use \`${word}\` ${where}.`, location);
  }

  /**
   * The word `static` after another word which begins a class member
   * (`public static`, `const static`, `fn static`): `static` comes first.
   *
   * @param {string} word The other word.
   * @param {object} location Where `static` is.
   * @returns {FlanSyntaxError} The error.
   */
  static staticNotFirst(word, location) {
    return new FlanSyntaxError(
      `Cannot use \`static\` after \`${word}\`: it comes first, as in `
        + `\`static ${word}\`.`,
      location);
  }

  /**
   * The word `final` after another word which begins a class member
   * (`public final`): `final` comes before `public` (and after `static`).
   *
   * @param {string} word The other word.
   * @param {object} location Where `final` is.
   * @returns {FlanSyntaxError} The error.
   */
  static finalNotBefore(word, location) {
    return new FlanSyntaxError(
      `Cannot use \`final\` after \`${word}\`: it comes first, as in `
        + `\`final ${word}\`.`,
      location);
  }

  /**
   * A second constructor in a class's body: a class has at most one.
   *
   * @param {object} location Where the second is.
   * @returns {FlanSyntaxError} The error.
   */
  static constructorTwice(location) {
    return new FlanSyntaxError(
      'Cannot define a class\'s constructor twice.', location);
  }

  /**
   * A constructor with a `=>` and an expression where its block should be.
   *
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static constructorArrow(location) {
    return new FlanSyntaxError(
      'Cannot use a `=>` in place of a constructor\'s block: write `{ ... }`.',
      location);
  }

  /**
   * A `=>` statement at the top of a constructor's block.
   *
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static resultInConstructor(location) {
    return new FlanSyntaxError(
      'Cannot use a `=>` statement in a constructor: it gives no value.',
      location);
  }

  /**
   * A `=>` statement at the top of a class's static block.
   *
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static resultInStaticBlock(location) {
    return new FlanSyntaxError(
      'Cannot use a `=>` statement in a static block: it gives no value.',
      location);
  }

  /**
   * A `return` with a value (`return void` and `return ?x` included) in a
   * class's constructor, which gives no value.
   *
   * @param {object} location Where the `return` is.
   * @returns {FlanSyntaxError} The error.
   */
  static returnValueInConstructor(location) {
    return new FlanSyntaxError(
      'Cannot return a value from a constructor.', location);
  }

  /**
   * A `return` with a value (`return void` and `return ?x` included) in a
   * class's static block, which gives no value.
   *
   * @param {object} location Where the `return` is.
   * @returns {FlanSyntaxError} The error.
   */
  static returnValueInStaticBlock(location) {
    return new FlanSyntaxError(
      'Cannot return a value from a static block.', location);
  }

  /**
   * A result guard on a class's constructor, which gives no value.
   *
   * @param {object} location Where the `::` is.
   * @returns {FlanSyntaxError} The error.
   */
  static resultGuardOnConstructor(location) {
    return new FlanSyntaxError(
      'Cannot put a result guard on a constructor.', location);
  }

  /**
   * A result guard `:: ?void`: `?` is for a guard whose function may also
   * produce `void`, and `void` is not a guard.
   *
   * @param {object} location Where `void` is.
   * @returns {FlanSyntaxError} The error.
   */
  static optVoidResultGuard(location) {
    return new FlanSyntaxError(
      'Cannot use `void` after `?` in a result guard: write `:: void` for a '
      + 'function which has no result.',
      location);
  }

  /**
   * A `return` with no value, or with `void` for one, inside a function whose
   * result guard does not let it produce `void`.
   *
   * @param {object} location Where the `return` is.
   * @returns {FlanSyntaxError} The error.
   */
  static bareReturnWithResultGuard(location) {
    return new FlanSyntaxError(
      'Cannot use `return` without a value in this function.', location);
  }

  /**
   * A function whose result guard does not let it produce `void`, and whose
   * block body has no `=>` result and no `return` with a value (and does not
   * plainly throw).
   *
   * @param {object} location Where the block's `{` is.
   * @returns {FlanSyntaxError} The error.
   */
  static noResultWithResultGuard(location) {
    return new FlanSyntaxError(
      'Cannot give a result guard to a function whose body has no result.',
      location);
  }

  /**
   * A result expression (`=> ...`, either as the arrow body or as the body
   * block's final `=>`) in a function declared `:: void`.
   *
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static resultInVoidFunction(location) {
    return new FlanSyntaxError(
      'Cannot give a result in this function.', location);
  }

  /**
   * A result (of an arrow body, or a body block's final `=>`) which is `void`,
   * in a function whose result guard does not let it produce that.
   *
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static voidResultWithResultGuard(location) {
    return new FlanSyntaxError(
      'Cannot use `=>` without a value in this function.', location);
  }

  /**
   * A `return` with a value (including `return ?x` or `return ?void`) in a
   * function declared `:: void`.
   *
   * @param {object} location Where the `return` is.
   * @returns {FlanSyntaxError} The error.
   */
  static returnValueInVoidFunction(location) {
    return new FlanSyntaxError(
      'Cannot return a value from this function.', location);
  }

  /**
   * `void` written as the guard of an argument declaration, `:: void` or
   * `:: ?void`, where only a guard's name is allowed.
   *
   * @param {boolean} marked Whether there is a `?` before the `void`.
   * @param {object} location Where `void` is.
   * @returns {FlanSyntaxError} The error.
   */
  static voidArgGuard(marked, location) {
    return new FlanSyntaxError(
      marked
        ? 'Cannot use `void` after `?` in an argument guard: write `?` before '
          + 'the argument\'s name, and no guard, for an optional argument of '
          + 'any value.'
        : 'Cannot use `void` as an argument guard: write `?` for an optional '
          + 'argument.',
      location);
  }

  /**
   * A `?` before the name of an argument which has a guard, where the `?` of
   * an optional argument goes before the guard.
   *
   * @param {object} location Where the `?` is.
   * @returns {FlanSyntaxError} The error.
   */
  static optNameInGuardedArg(location) {
    return new FlanSyntaxError(
      'Cannot use `?` before the name of an argument which has a guard: write '
      + 'it before the guard, right after the `::`.',
      location);
  }

  /**
   * A `?` in the guard of a rest argument, positional or keyword, which is
   * bound to an array or a record in every call.
   *
   * @param {object} location Where the `?` is.
   * @returns {FlanSyntaxError} The error.
   */
  static optRestArgGuard(location) {
    return new FlanSyntaxError(
      'Cannot use `?` in the guard of a rest argument, which is never `void`.',
      location);
  }

  /**
   * A `?` before the name in a declaration which has a guard, where the `?` of
   * one which may be `void` goes before the guard.
   *
   * @param {object} location Where the `?` is.
   * @returns {FlanSyntaxError} The error.
   */
  static optNameInGuardedDecl(location) {
    return new FlanSyntaxError(
      'Cannot use `?` before the name in a declaration which has a guard: '
      + 'write it before the guard, right after the `::`.',
      location);
  }

  /**
   * `void` written as the guard of a declaration, `:: void` or `:: ?void`,
   * where only a guard's name is allowed.
   *
   * @param {boolean} marked Whether there is a `?` before the `void`.
   * @param {object} location Where `void` is.
   * @returns {FlanSyntaxError} The error.
   */
  static voidDeclGuard(marked, location) {
    return new FlanSyntaxError(
      marked
        ? 'Cannot use `void` after `?` in a declaration guard: write `?` '
          + 'before the declared name, and no guard, for one which may be any '
          + 'value or `void`.'
        : 'Cannot use `void` as a declaration guard.',
      location);
  }

  /**
   * `void` written as the guard of an expression, `x :: void` or
   * `x :: ?void`, where only a guard's name is allowed.
   *
   * @param {object} location Where `void` is.
   * @returns {FlanSyntaxError} The error.
   */
  static voidCheckGuard(location) {
    return new FlanSyntaxError(
      'Cannot use `void` as the guard of an expression.', location);
  }

  /**
   * A second static block in a class's body: a class has at most one.
   *
   * @param {object} location Where the second is.
   * @returns {FlanSyntaxError} The error.
   */
  static staticBlockTwice(location) {
    return new FlanSyntaxError(
      'Cannot define a class\'s static block twice.', location);
  }

  /**
   * `this` outside a class's code (its constructor and its instance
   * variables' initializers, its methods, helper functions, and static
   * members, and the functions inside them), where there is no object (or
   * class) for it to be.
   *
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static thisNotAllowed(location) {
    return new FlanSyntaxError(
      'Cannot use `this` outside a class\'s code.',
      location);
  }

  /**
   * An assignment to a class-side reference (`class.<name> = ...`), which is
   * a getter call, as `x.<name>` is, and assigns nothing.
   *
   * @param {string} text The reference, as written (`class.<name>`).
   * @param {object} location Where the assignment operator is.
   * @returns {FlanSyntaxError} The error.
   */
  static sideRefAssigned(text, location) {
    return new FlanSyntaxError(`Cannot assign to \`${text}\`.`, location);
  }

  /**
   * The word `super` outside every class's body, where there is no class
   * for it to refer to the superclass of.
   *
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static superOutsideClass(location) {
    return new FlanSyntaxError(
      'Cannot use `super` outside a class\'s body.', location);
  }

  /**
   * A message applied with `*` other than as a call's only argument
   * (`<target>(*<message>)`): with other arguments, or in another list of
   * arguments.
   *
   * @param {object} location Where the `*` is.
   * @returns {FlanSyntaxError} The error.
   */
  static appliedNotAlone(location) {
    return new FlanSyntaxError(
      'Cannot use `*` except as the only argument of a call, as '
      + '`<target>(*<message>)`.',
      location);
  }

  /**
   * A message applied with `*` in a method call's arguments
   * (`<target>.<name>(*<message>)`), which applies a message to a value,
   * not in a method call.
   *
   * @param {object} location Where the `*` is.
   * @returns {FlanSyntaxError} The error.
   */
  static appliedInMethodCall(location) {
    return new FlanSyntaxError(
      'Cannot apply a message in a method call: to apply one to the value of '
      + 'a getter, write `(<target>.<name>)(*<message>)`.',
      location);
  }

  /**
   * A message applied to `super`, `super(*<message>)`, which names no
   * method of the superclass as written.
   *
   * @param {object} location Where `super` is.
   * @returns {FlanSyntaxError} The error.
   */
  static superApplied(location) {
    return new FlanSyntaxError(
      'Cannot apply a message to `super`: name its method, as '
      + '`super.<name>(...)`.',
      location);
  }

  /**
   * The word `super` other than as the target of a call: `super(<args>)`,
   * or `super.<name>` (and a call of it).
   *
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static superBare(location) {
    return new FlanSyntaxError(
      'Cannot use `super` except as `super(...)` or `super.<name>`.',
      location);
  }

  /**
   * A class-side reference (`class.<name>`) outside every class's body,
   * where there is no class for it to refer to the members of.
   *
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static sideRefOutsideClass(location) {
    return new FlanSyntaxError(
      'Cannot use `class.<name>` outside a class\'s body.', location);
  }

  /**
   * A rule of a class statement broken, which the checks of a parsed tree
   * find (see `@this/flan-ast`'s `ClassChecks`, which words the message):
   * an instance variable not assigned exactly once by the constructor,
   * `this` used before all are, a method named like an instance variable,
   * and the like.
   *
   * @param {string} message The message.
   * @param {object} location Where the broken rule is.
   * @returns {FlanSyntaxError} The error.
   */
  static classRule(message, location) {
    return new FlanSyntaxError(message, location);
  }

  /**
   * A `=>` statement outside every block: in a top-level program, whose
   * statements produce their values one by one and which has no result.
   *
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static resultOutsideBlock(location) {
    return new FlanSyntaxError(
      'Cannot use a `=>` statement outside a block.', location);
  }

  /**
   * An `else` which does not follow the `}` of an `if`'s block on the same
   * line, and so stands where an operand could (as after a line break, which
   * ends the `if`), or after an `if`, a `while`, or a `try` which it cannot go
   * on with.
   *
   * @param {object} location Where the `else` is.
   * @returns {FlanSyntaxError} The error.
   */
  static elseWithoutIf(location) {
    return new FlanSyntaxError(
      'Cannot use `else` except after the `}` of an `if`, on the same line.',
      location);
  }

  /**
   * An unnamed `break` or `continue` which no `while` in its own function
   * encloses, which the checks of a parsed tree find (see `@this/flan-ast`'s
   * `LoopBreaks`, which words the message): those words end the innermost
   * `while` in their function, or its iteration, and their scope stops at a
   * function's boundary.
   *
   * @param {string} message The message.
   * @param {object} location Where the word is.
   * @returns {FlanSyntaxError} The error.
   */
  static loopBreak(message, location) {
    return new FlanSyntaxError(message, location);
  }

  /**
   * A `catch` or a `finally` with no `try` before it, or after an `if`, a
   * `while`, or a `try` which it cannot go on with.
   *
   * @param {string} word The word, `catch` or `finally`.
   * @param {object} location Where the word is.
   * @returns {FlanSyntaxError} The error.
   */
  static catchWithoutTry(word, location) {
    return new FlanSyntaxError(
      `Cannot use \`${word}\` except after the \`}\` of a \`try\`'s block, `
      + 'on the same line.',
      location);
  }

  /**
   * A braced `throw` (`throw { ... }`) whose first item is not its problem
   * (a keyword argument, a spread, or a `?`-marked value), or which is empty.
   *
   * @param {object} location Where the `throw` is.
   * @returns {FlanSyntaxError} The error.
   */
  static throwNoProblem(location) {
    return new FlanSyntaxError(
      'A braced `throw` must begin with its problem.', location);
  }

  /**
   * A braced `throw` with keyword arguments it does not take: keywords other
   * than `cause` and `stack`, one given twice, keyword spreads, or computed
   * keywords.
   *
   * @param {ReadonlyArray<string>} texts Every one of them, each once, as the
   *   message shows it: the keywords, in key order, and then `(...):` for a
   *   computed keyword and `...:` for a spread.
   * @param {object} location Where the first of them is.
   * @returns {FlanSyntaxError} The error.
   */
  static throwKeyword(texts, location) {
    return new FlanSyntaxError(
      `Cannot use ${MessageText.listOfShown(texts, 'and')} in a \`throw\`: it`
      + ' takes the keyword arguments `cause` and `stack`, each at most once.',
      location);
  }

  /**
   * A braced `throw` with more than one problem.
   *
   * @param {object} location Where the `throw` is.
   * @returns {FlanSyntaxError} The error.
   */
  static throwOneProblem(location) {
    return new FlanSyntaxError(
      'A braced `throw` holds one problem, then any keyword arguments.',
      location);
  }

  /**
   * An `extends` with no class after it: neither a name (perhaps a namespace's,
   * `ns.name`) nor a parenthesized expression.
   *
   * @param {object} location Where the `extends` is.
   * @returns {FlanSyntaxError} The error.
   */
  static extendsNoClass(location) {
    return new FlanSyntaxError(
      'An `extends` must be followed by a class, as a name or in '
      + 'parentheses: `extends <class>`.',
      location);
  }

  /**
   * An `extends` whose class goes on past a name or a closing parenthesis (with
   * a getter call, a call, the bracket form, or an operator) before the `{`:
   * such a class is written in parentheses.
   *
   * @param {object} location Where the `extends` is.
   * @returns {FlanSyntaxError} The error.
   */
  static extendsClassForm(location) {
    return new FlanSyntaxError(
      'An `extends`\'s class must be a name or be in parentheses: write '
      + '`extends (<class>)`.',
      location);
  }

  /**
   * A `new` with no class after it: neither a name (perhaps a namespace's,
   * `ns.name`) nor a parenthesized expression.
   *
   * @param {object} location Where the `new` is.
   * @returns {FlanSyntaxError} The error.
   */
  static newNoClass(location) {
    return new FlanSyntaxError(
      'A `new` must be followed by a class, as a name or in parentheses, '
      + 'and its arguments: `new <class>(<args>)`.',
      location);
  }

  /**
   * A `new` whose class goes on past a name (a getter call, a method call,
   * or the bracket form) before its arguments: such a class is written in
   * parentheses.
   *
   * @param {object} location Where the `new` is.
   * @returns {FlanSyntaxError} The error.
   */
  static newClassForm(location) {
    return new FlanSyntaxError(
      'A `new`\'s class must be a name or be in parentheses: write '
      + '`new (<class>)(<args>)`.',
      location);
  }

  /**
   * A `new` whose class has no argument list after it.
   *
   * @param {object} location Where the `new` is.
   * @returns {FlanSyntaxError} The error.
   */
  static newNoArgs(location) {
    return new FlanSyntaxError(
      'A `new` must give its class\'s arguments in parentheses, even none: '
      + '`new <class>(<args>)`.',
      location);
  }

  /**
   * A `throw` with no value after it.
   *
   * @param {object} location Where the `throw` is.
   * @returns {FlanSyntaxError} The error.
   */
  static throwNoValue(location) {
    return new FlanSyntaxError(
      'A `throw` must be followed by what it throws.', location);
  }

  /**
   * A `try` with neither a `catch` nor a `finally` after its block.
   *
   * @param {object} location Where the `try` is.
   * @returns {FlanSyntaxError} The error.
   */
  static tryWithoutCatch(location) {
    return new FlanSyntaxError(
      'A `try` must be followed by a `catch`, a `finally`, or both.',
      location);
  }

  /**
   * A `return` with no function around it: `return` escapes the innermost
   * function it is written in.
   *
   * @param {object} location Where the word is.
   * @returns {FlanSyntaxError} The error.
   */
  static returnOutsideFunction(location) {
    return new FlanSyntaxError(
      'Cannot use `return` outside a function.', location);
  }

  /**
   * A `continue` followed by a value: a `continue` takes none.
   *
   * @param {object} location Where the value begins.
   * @returns {FlanSyntaxError} The error.
   */
  static continueWithValue(location) {
    return new FlanSyntaxError(
      'Cannot give a value to `continue`.', location);
  }

  /**
   * A name used both for a `block` and for a variable, where both are in
   * scope: at whichever declaration comes second. (So that a `break`
   * followed by the name always reads one way.)
   *
   * @param {string} name The name.
   * @param {object} location Where the second declaration is.
   * @returns {FlanSyntaxError} The error.
   */
  static blockNameClash(name, location) {
    return new FlanSyntaxError(
      `Cannot use \`${name}\` as both a block's name and a variable's name `
        + 'where both are in scope.',
      location);
  }

  /**
   * A `=>` directly after a `break`, a named `break`'s name, or a `return`,
   * where the value follows directly.
   *
   * @param {string} form The form as written, `break`, `break <name>`, or
   *   `return`.
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static escapeValueArrow(form, location) {
    return new FlanSyntaxError(
      `Cannot use a \`=>\` after \`${form}\`: write \`${form} <value>\`.`,
      location);
  }

  /**
   * A form which ends the expression it begins (an `if`, a `block`, a
   * `while`, a `fn`, a `break`, a `continue`, or a `return`), used as the
   * operand of an operator, or followed by an access, without parentheses
   * around it: such a form stands as an operand only in parentheses.
   *
   * @param {string} word The word which begins the form: `if`, `block`,
   *   `while`, `fn`, `break`, `continue`, or `return`.
   * @param {object} location Where the operator or access is, or, for an
   *   operator before the form, where the form is.
   * @returns {FlanSyntaxError} The error.
   */
  static formNotOperand(word, location) {
    const article = /^[aeiou]/.test(word) ? 'an' : 'a';

    return new FlanSyntaxError(
      `Cannot use ${article} \`${word}\` as an operand without parentheses.`,
      location);
  }

  /**
   * A postfix form (`.`, `[`, or `(`) right after a presence test `x?`,
   * which ends its operand's postfix forms: `x?.y` would call `y` on the
   * test's `boolean`, which is surely not what was meant.
   *
   * @param {string} text The token which follows the `?`.
   * @param {object} location Where that token is.
   * @returns {FlanSyntaxError} The error.
   */
  static afterPresenceTest(text, location) {
    return new FlanSyntaxError(
      `Cannot use \`${MessageText.visibleOf(text)}\` after a \`?\` test without parentheses.`,
      location);
  }

  /**
   * A second comparison operator after the two operands of a first: the
   * comparison operators do not chain.
   *
   * @param {object} location Where the second operator is.
   * @returns {FlanSyntaxError} The error.
   */
  static chainedComparisons(location) {
    return new FlanSyntaxError(
      'Cannot chain comparison operators.', location);
  }

  /**
   * Two binary operators of different clusters in one expression, with no
   * parentheses to say which operands each takes: there is no precedence
   * between clusters. The `::` of a guard check is as an operator of a cluster
   * by itself, which does not chain, and which mixes with no prefix operator,
   * presence test, or conditional either.
   *
   * @param {string} first The expression's first operator, as written.
   * @param {string} second The other operator, as written.
   * @param {object} location Where the other operator is.
   * @returns {FlanSyntaxError} The error.
   */
  static mixedOperators(first, second, location) {
    return new FlanSyntaxError(
      `Cannot mix \`${first}\` with \`${second}\` without parentheses.`,
      location);
  }

  /**
   * A base of `**` which begins with a sign or a prefix operator (as in
   * `-2 ** 2`), with no parentheses to say whether the sign applies to the
   * base or to the power.
   *
   * @param {object} location Where the `**` is.
   * @returns {FlanSyntaxError} The error.
   */
  static signedPowerBase(location) {
    return new FlanSyntaxError(
      'Cannot use a signed operand as the base of `**` without parentheses.',
      location);
  }

  /**
   * A format prefix at the top level of a text which is not the one FVAL
   * recognizes.
   *
   * @param {string} prefix The prefix as written, colon included.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unknownFormatPrefix(prefix, location) {
    return new FlanSyntaxError(
      `Unknown format prefix \`${MessageText.visibleOf(prefix)}\`.`, location);
  }

  /**
   * An unquoted symbol whose name, after the `@`, is not a `.`-joined run of
   * identifiers.
   *
   * @param {string} name The name as written, without the `@`.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidSymbol(name, location) {
    return new FlanSyntaxError(`Invalid symbol: \`@${MessageText.visibleOf(name)}\`.`, location);
  }

  /**
   * An unquoted symbol whose `@<version>` is not a minimal whole number.
   *
   * @param {string} name The name as written, without the `@`.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidSymbolVersion(name, location) {
    return new FlanSyntaxError(
      `Invalid symbol version: \`@${MessageText.visibleOf(name)}\`.`, location);
  }

  /**
   * A pickle tag whose `@<version>` is not a minimal whole number.
   *
   * @param {string} word The tag as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidTagVersion(word, location) {
    return new FlanSyntaxError(`Invalid tag version: \`${MessageText.visibleOf(word)}\`.`, location);
  }

  /**
   * A hash algorithm tag which FVAL1 does not admit: quoted, or unquoted but
   * outside the tag syntax (`(<prefix>.)*<name>(@<version>)?`, the version
   * required when there is a prefix). Flan admits it.
   *
   * @param {string} text The tag as written, quotes included if quoted.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fval1HashTagOutsideSyntax(text, location) {
    return new FlanSyntaxError(
      `Cannot use the hash tag \`${MessageText.visibleOf(text)}\` in FVAL1: it is not a valid tag.`,
      location);
  }

  /**
   * A `quant` whose unit and value are in brackets.
   *
   * @param {object} location Where the `[` is.
   * @returns {FlanSyntaxError} The error.
   */
  static quantInBrackets(location) {
    return new FlanSyntaxError(
      'Cannot use a `[` after `#quant`: write `#quant(<unit>: <value>)`.',
      location);
  }

  /**
   * A quant unit which FVAL1 does not admit: quoted, or unquoted but outside
   * the tag syntax (`(<prefix>.)*<name>(@<version>)?`, the version required
   * when there is a prefix). Flan admits it.
   *
   * @param {string} text The unit as written, quotes included if quoted.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fval1QuantUnitOutsideSyntax(text, location) {
    return new FlanSyntaxError(
      `Cannot use the quant unit \`${MessageText.visibleOf(text)}\` in FVAL1: it is not a valid tag.`,
      location);
  }

  /**
   * A pickle type tag which FVAL1 does not admit: quoted, or unquoted but
   * outside the type tag syntax (`(<prefix>.)*<name>@<version>`), such as
   * `widget` or `com.example.Draft`. Flan admits it, quoted or (with a prefix)
   * not.
   *
   * @param {string} text The tag as written, quotes included if quoted.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fval1PickleTagOutsideSyntax(text, location) {
    return new FlanSyntaxError(
      `Cannot use the pickle tag \`${MessageText.visibleOf(text)}\` in FVAL1: it is not a valid type tag.`,
      location);
  }

  /**
   * In Flan, a `#` followed by an identifier other than the words that begin
   * forms of their own (`base64`, `char`, `hash`, `quant`), an unquoted tag of
   * one component with no version (`#widget`), which is not a pickle: such a
   * pickle tag is written quoted.
   *
   * @param {string} text The identifier as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static identifierPickleTag(text, location) {
    const shown = MessageText.visibleOf(text);

    return new FlanSyntaxError(
      `The pickle tag \`${shown}\` must be quoted: write \`#"${shown}"\`.`,
      location);
  }

  /**
   * A `\u` escape without a well-formed `{...}` after it.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static invalidUnicodeEscape(location) {
    return new FlanSyntaxError('Invalid `\\u{...}` escape.', location);
  }

  /**
   * A doc comment with a blank line between it and what follows it, where
   * it documents what follows it (anywhere but at the top of a file, where a
   * blank line after one makes it the file's).
   *
   * @param {object} location Where (the doc comment).
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentBlankLine(location) {
    return new FlanSyntaxError(
      'Cannot have a blank line between a doc comment and what it documents.',
      location);
  }

  /**
   * A control character other than a tab in a line of a doc comment, which
   * has no escapes to write one with.
   *
   * @param {number} codePoint The character's code point.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentControlCharacter(codePoint, location) {
    return new FlanSyntaxError(
      `Cannot have control character \`\\u{${codePoint.toString(16)}}\` in a doc comment.`,
      location);
  }

  /**
   * A line of a doc comment which begins with more dashes than the doc
   * comment opens with.
   *
   * @param {number} count How many dashes the line begins with.
   * @param {number} opening How many the doc comment opens with.
   * @param {object} location Where (the dashes).
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentDashes(count, opening, location) {
    return new FlanSyntaxError(
      `Cannot begin a line of a doc comment with ${count} dashes; the doc comment opens with ${opening}.`,
      location);
  }

  /**
   * A line of a doc comment which does not begin with the indentation of
   * its closing dashes (and is not one of nothing but spaces and tabs).
   *
   * @param {object} location Where (the line's start).
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentIndentation(location) {
    return new FlanSyntaxError(
      'A line of a doc comment must match the indentation of its closing dashes.',
      location);
  }

  /**
   * A doc comment with something other than whitespace (a comment) between
   * it and what follows it.
   *
   * @param {object} location Where (the doc comment).
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentInterrupted(location) {
    return new FlanSyntaxError(
      'Cannot have a comment between a doc comment and what it documents.',
      location);
  }

  /**
   * A doc comment followed by nothing it can document: the end of the text,
   * a closing delimiter, or another doc comment.
   *
   * @param {object} location Where (the doc comment).
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentNoTarget(location) {
    return new FlanSyntaxError(
      'A doc comment must be followed by what it documents.', location);
  }

  /**
   * A doc comment where none may be: within an expression, or before a
   * statement which is not one a doc comment documents.
   *
   * @param {object} location Where (the doc comment).
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentNotExpected(location) {
    return new FlanSyntaxError(
      'Unexpected doc comment; a doc comment documents a file, a `const`, `let`, function, or class statement, or a class\'s member.',
      location);
  }

  /**
   * A doc comment which does not close: the text ends before a line which
   * begins with its closing dashes.
   *
   * @param {object} location Where (the end of the text).
   * @returns {FlanSyntaxError} The error.
   */
  static docCommentUnterminated(location) {
    return new FlanSyntaxError('Unterminated doc comment.', location);
  }

  /**
   * A line of a doc comment's `* args:` and `* returns:` section of the form
   * `* args:` with text after it, where each argument's entry is on a line
   * of its own.
   *
   * @param {object} location Where (the text).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionArgsText(location) {
    return new FlanSyntaxError(
      'Expected a line break after `* args:`; each argument\'s entry goes on a line of its own after it.',
      location);
  }

  /**
   * A line of a doc comment's `* args:` which is neither an entry of it nor,
   * after one, a line of the entry's text.
   *
   * @param {boolean} afterEntry Whether the line follows an entry.
   * @param {object} location Where (the line's text).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionEntryExpected(afterEntry, location) {
    const more = afterEntry
      ? ', or a line of an entry\'s text, indented by four'
      : '';

    return new FlanSyntaxError(
      `Expected an entry of \`* args:\`, \`* <name>: <text>\` indented by two spaces${more}.`,
      location);
  }

  /**
   * An entry of a doc comment's `* args:` which names the argument in its
   * place, but not as `* <name>: `: with a space or tab before the name, or
   * none or one between the name and its `:`.
   *
   * @param {string} name The argument's name, as a message shows it.
   * @param {string} reference The argument's name, as a reference to it is
   *   written.
   * @param {object} location Where (the entry's `*`).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionEntryForm(name, reference, location) {
    return new FlanSyntaxError(
      `The entry of \`${name}\` in \`* args:\` must be written \`* ${reference}: <text>\`, with the name right after the \`* \` and the \`:\` right after the name.`,
      location);
  }

  /**
   * An entry of a doc comment's `* args:` past the function's last argument
   * which binds a name.
   *
   * @param {string} got The name the entry gives, as written.
   * @param {string} last The name of the function's last argument which
   *   binds one.
   * @param {object} location Where (the entry's name).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionExtraEntry(got, last, location) {
    return new FlanSyntaxError(
      `Unexpected entry \`${MessageText.visibleOf(got)}\` in \`* args:\`; the function's last argument is \`${last}\`.`,
      location);
  }

  /**
   * A doc comment's `* args:` which has no entry for an argument of the
   * function it documents.
   *
   * @param {string} name The argument's name, as a reference to it is
   *   written.
   * @param {object} location Where (`args`).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionMissingArg(name, location) {
    return new FlanSyntaxError(
      `A doc comment's \`* args:\` must list every argument; it has no entry for \`${name}\`.`,
      location);
  }

  /**
   * A doc comment's `* args:` for a function with no argument which binds
   * a name.
   *
   * @param {object} location Where (`args`).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionNoArgs(location) {
    return new FlanSyntaxError(
      'Cannot use `* args:` in the doc comment of a function with no argument which binds a name.',
      location);
  }

  /**
   * `* returns:`, or an entry of `* args:`, with no text on its line.
   *
   * @param {?string} name The name of the entry's argument, as a reference
   *   to it is written, or `null` for `* returns:`.
   * @param {object} location Where (the end of the line).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionNoText(name, location) {
    const what = (name === null) ? '`* returns:`' : `\`${name}:\` in \`* args:\``;

    return new FlanSyntaxError(`Expected text after ${what}.`, location);
  }

  /**
   * A line of a doc comment which follows its `* args:` and `* returns:`
   * section and is not part of it.
   *
   * @param {object} location Where (the line's start).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionNotLast(location) {
    return new FlanSyntaxError(
      'Unexpected text after a doc comment\'s `* args:` or `* returns:` section, which ends the doc comment.',
      location);
  }

  /**
   * `* args:` or `* returns:` in a doc comment where it may not be: a second
   * of either, or `* args:` after `* returns:`.
   *
   * @param {string} word `args` or `returns`.
   * @param {object} location Where (the word).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionPartOrder(word, location) {
    const more = (word === 'args') ? ', before any `* returns:`' : '';

    return new FlanSyntaxError(
      `Unexpected \`* ${word}:\`; a doc comment has at most one${more}.`,
      location);
  }

  /**
   * A line of the text of a doc comment's `* returns:` which is not indented
   * by two spaces or more.
   *
   * @param {object} location Where (the line's start).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionReturnsIndentation(location) {
    return new FlanSyntaxError(
      'A line of the text of `* returns:` must be indented by at least two spaces.',
      location);
  }

  /**
   * A line of a doc comment's `* args:` and `* returns:` section indented with
   * a tab where its indentation determines what the line is.
   *
   * @param {object} location Where (the tab).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionTab(location) {
    return new FlanSyntaxError(
      'Cannot indent a line of a doc comment\'s `* args:` or `* returns:` section with a tab; indent it with spaces.',
      location);
  }

  /**
   * `* returns:` in the doc comment of a function which the parse can tell
   * always produces `void`.
   *
   * @param {'constructor'|'voidResultGuard'|'noResult'|'voidBody'} reason Why:
   *   it is a constructor, its result guard is `:: void`, its body is a block
   *   with no result (which does not plainly throw), or its body is `void`.
   * @param {object} location Where (`returns`).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionVoidReturns(reason, location) {
    const what = {
      constructor:    'a constructor',
      voidResultGuard: 'a function whose result guard is `:: void`',
      noResult:       'a function whose body has no result',
      voidBody:       'a function whose body is `void`'
    }[reason];

    return new FlanSyntaxError(
      `Cannot use \`* returns:\` in the doc comment of ${what}, which always produces \`void\`.`,
      location);
  }

  /**
   * An entry of a doc comment's `* args:` which names another argument than
   * the one in its place, with what can be told of the mistake: the entry
   * writes the argument with its `?` or `...` (`bare`) or by its keyword
   * (`key`); or it names an argument which comes later (`later`) or which
   * has an entry already (`again`).
   *
   * @param {string} name The name of the argument in the entry's place, as a
   *   reference to it is written.
   * @param {string} got The name the entry gives, as written.
   * @param {?('bare'|'key'|'later'|'again')} why What can be told of the
   *   mistake, or `null` for nothing.
   * @param {object} location Where (the entry's name).
   * @returns {FlanSyntaxError} The error.
   */
  static docSectionWrongArg(name, got, why, location) {
    const head  = `Expected the argument \`${name}\` in \`* args:\``;
    const shown = MessageText.visibleOf(got);
    const rest  = (why === null)
      ? `; got \`${shown}\`.`
      : {
        bare:  `, by its name alone; got \`${shown}\`.`,
        key:   `, by the name it binds, not its keyword; got \`${shown}\`.`,
        later: `; got \`${shown}\`, which comes after it.`,
        again: `; got \`${shown}\`, which has an entry already.`
      }[why];

    return new FlanSyntaxError(`${head}${rest}`, location);
  }

  /**
   * A multi-line string whose closing quotes have a `-` before them, and
   * which has no lines.
   *
   * @param {object} location Where (the `-`).
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineStringDashNoLines(location) {
    return new FlanSyntaxError(
      'Cannot use `-` to end a multi-line string with no lines.', location);
  }

  /**
   * A multi-line string whose closing quotes have a `-` before them, and
   * whose last line ends with a backslash, so that it has no newline for the
   * `-` to take off.
   *
   * @param {object} location Where (the `-`).
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineStringDashNoNewline(location) {
    return new FlanSyntaxError(
      'Cannot use `-` to end a multi-line string whose last line ends with `\\`.',
      location);
  }

  /**
   * A line of a multi-line string which has text and does not begin with the
   * indentation of the string's closing quotes.
   *
   * @param {object} location Where (the line).
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineStringIndentation(location) {
    return new FlanSyntaxError(
      'A line of a multi-line string must match the indentation of its closing quotes.',
      location);
  }

  /**
   * A line of a multi-line string which begins with more quotes than the
   * string opens with, after a `-` or not.
   *
   * @param {number} count How many quotes the line begins with.
   * @param {number} opening How many quotes the string opens with.
   * @param {boolean} hasDash Whether a `-` is before the quotes.
   * @param {object} location Where (the quotes, or the `-` before them).
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineStringQuotes(count, opening, hasDash, location) {
    const begins = hasDash ? `\`-\` and ${count} quotes` : `${count} quotes`;

    return new FlanSyntaxError(
      `Cannot begin a line of a multi-line string with ${begins}; the string opens with ${opening}.`,
      location);
  }

  /**
   * A multi-line template whose closing backticks have a `-` before them, and
   * whose last line ends with a backslash, so that it has no newline for the
   * `-` to take off.
   *
   * @param {object} location Where (the `-`).
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineTemplateDashNoNewline(location) {
    return new FlanSyntaxError(
      'Cannot use `-` to end a multi-line template whose last line ends with'
        + ' `\\`.', location);
  }

  /**
   * A line of a multi-line template which begins with `-` and a closing run of
   * backticks, where the template has no lines for it to take a newline off.
   *
   * @param {object} location Where the `-` is.
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineTemplateDashNoLines(location) {
    return new FlanSyntaxError(
      'Cannot use `-` to end a multi-line template with no lines.', location);
  }

  /**
   * A content line of a multi-line template which does not begin with the
   * indentation of the template's closing line.
   *
   * @param {object} location Where the line begins.
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineTemplateIndentation(location) {
    return new FlanSyntaxError(
      'Cannot begin a line of a multi-line template without the indentation of its closing backticks.',
      location);
  }

  /**
   * A line of a multi-line template which begins with more backticks than its
   * opening run has.
   *
   * @param {number} count How many backticks the line begins with.
   * @param {number} opening How many the opening run has.
   * @param {boolean} hasDash Whether a `-` comes before them.
   * @param {object} location Where the line's `-` or backticks begin.
   * @returns {FlanSyntaxError} The error.
   */
  static multiLineTemplateTicks(count, opening, hasDash, location) {
    const begins = hasDash ? `\`-\` and ${count} backticks` : `${count} backticks`;

    return new FlanSyntaxError(
      `Cannot begin a line of a multi-line template with ${begins}; the template opens with ${opening}.`,
      location);
  }

  /**
   * A raw control character (other than tab, and a line break in a
   * multi-line template) in a template's text, which has no escapes.
   *
   * @param {number} codePoint The character's code point.
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static templateControlCharacter(codePoint, location) {
    return new FlanSyntaxError(
      `Control character \`\\u{${codePoint.toString(16)}}\` cannot appear in a template.`,
      location);
  }

  /**
   * A template hole with no value: nothing in it, or a keyword argument
   * first.
   *
   * @param {object} location Where the hole begins.
   * @returns {FlanSyntaxError} The error.
   */
  static templateHoleNoValue(location) {
    return new FlanSyntaxError(
      'A template hole must begin with its value.', location);
  }

  /**
   * A template hole with more than one value.
   *
   * @param {object} location Where the hole begins.
   * @returns {FlanSyntaxError} The error.
   */
  static templateHoleOneValue(location) {
    return new FlanSyntaxError(
      'A template hole holds one value, then any keyword arguments.',
      location);
  }

  /**
   * A template hole whose value is a spread.
   *
   * @param {object} location Where the spread is.
   * @returns {FlanSyntaxError} The error.
   */
  static templateHoleSpread(location) {
    return new FlanSyntaxError(
      'Cannot use a spread as a template hole\'s value.', location);
  }

  /**
   * A multi-line template's declared hole marker of a single `$`, which is
   * the default marker already.
   *
   * @param {object} location Where the `$` is.
   * @returns {FlanSyntaxError} The error.
   */
  static templateMarkerTooShort(location) {
    return new FlanSyntaxError(
      'A declared hole marker must be two or more `$`.', location);
  }

  /**
   * A template whose text ends (or, for a single-line one, whose line ends)
   * before its close.
   *
   * @param {object} location Where the text or the line ends.
   * @returns {FlanSyntaxError} The error.
   */
  static unterminatedTemplate(location) {
    return new FlanSyntaxError('Unterminated template.', location);
  }

  /**
   * A keyword argument given twice in one call.
   *
   * @param {string} key The keyword.
   * @param {object} location Where the second one is.
   * @returns {FlanSyntaxError} The error.
   */
  static keywordArgTwice(key, location) {
    return new FlanSyntaxError(
      `Cannot give the keyword argument \`${IdentifierUtil.loneNameTextOf(key)}\` twice.`, location);
  }

  /**
   * A keyword argument declared twice in one function's argument list.
   *
   * @param {string} key The keyword.
   * @param {object} location Where the second one is.
   * @returns {FlanSyntaxError} The error.
   */
  static keywordArgDeclTwice(key, location) {
    return new FlanSyntaxError(
      `Cannot declare the keyword argument \`${IdentifierUtil.loneNameTextOf(key)}\` twice.`, location);
  }

  /**
   * A positional argument after a keyword argument, in a call's arguments.
   *
   * @param {object} location Where the positional argument is.
   * @returns {FlanSyntaxError} The error.
   */
  static positionalAfterKeyword(location) {
    return new FlanSyntaxError(
      'Cannot put a positional argument after a keyword argument.',
      location);
  }

  /**
   * A placeholder argument, `-`, marked unused (`unused -`), as only a named
   * argument may be.
   *
   * @param {object} location Where (the mark).
   * @returns {FlanSyntaxError} The error.
   */
  static placeholderArgMarked(location) {
    return new FlanSyntaxError(
      'Cannot mark the placeholder argument `-` `unused`: it binds nothing.',
      location);
  }

  /**
   * A positional argument declared after a keyword argument, in a function's
   * argument list.
   *
   * @param {string} name The positional argument's name, as a reference
   *   to it is written, or `-` for a placeholder.
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static positionalArgAfterKeyword(name, location) {
    return new FlanSyntaxError(
      `Cannot put the positional argument \`${name}\` after a keyword argument.`,
      location);
  }

  /**
   * A required argument declared after an optional one, in a function's
   * argument list.
   *
   * @param {string} name The required argument's name, as a reference to
   *   it is written, or `-` for a placeholder.
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static requiredAfterOpt(name, location) {
    return new FlanSyntaxError(
      `Cannot put the required argument \`${name}\` after an optional one.`,
      location);
  }

  /**
   * A `let` declaration with no `=` and expression, and no `?`: only a
   * variable which may hold `void` (`let ?<name>`, or with a guard,
   * `let <name> :: ?<guard>`) may start out without a value.
   *
   * @param {string} name The name, as a message shows it.
   * @param {string} reference The name, as a program writes a reference to it.
   * @param {?string} guardName The name of its guard, as a program writes a
   *   reference to it, or `null` if it has none.
   * @param {object} location Where the name is.
   * @returns {FlanSyntaxError} The error.
   */
  static letWithoutValue(name, reference, guardName, location) {
    const optForm = (guardName === null)
      ? `let ?${reference}`
      : `let ${reference} :: ?${guardName}`;

    return new FlanSyntaxError(
      `Cannot declare \`${name}\` without a value: only \`${optForm}\` `
        + 'may omit it.',
      location);
  }

  /**
   * An assignment to a name which is not a variable where the assignment is:
   * a `const`, an argument, a catch name, a function's name, a class's name,
   * an import's name, or a name which no `let` visible there declares (one
   * never declared, one a later `let` declares, and one the environment
   * binds, such as `stdout`).
   *
   * @param {string} name The name, as a message shows it, or for a `const`,
   *   as a program writes a reference to it.
   * @param {string} kind What the name is: `const`, `argument`, `catch name`,
   *   `function`, `class`, `import`, or `undeclared`.
   * @param {object} location Where the name is.
   * @returns {FlanSyntaxError} The error.
   */
  static notAssignable(name, kind, location) {
    if (kind === 'undeclared') {
      return new FlanSyntaxError(
        `Cannot assign to undeclared variable \`${name}\`.`, location);
    }

    const subject = (kind === 'const')
      ? `\`const ${name}\``
      : `${kind} \`${name}\``;

    return new FlanSyntaxError(`Cannot assign to ${subject}.`, location);
  }

  /**
   * A use of a name in its own `const` or `let` declaration's expression,
   * as the AST analysis `OwnDeclarationUses` finds it (which composes the
   * message).
   *
   * @param {string} message The message, as `OwnDeclarationUses.messageOf()`
   *   composes it.
   * @param {object} location Where the use is.
   * @returns {FlanSyntaxError} The error.
   */
  static ownDeclarationUse(message, location) {
    return new FlanSyntaxError(message, location);
  }

  /**
   * A binding never used and not marked `unused`, or one marked so which is
   * used, as the AST analysis `UnusedBindings` finds it (which composes the
   * message).
   *
   * @param {string} message The message, as `UnusedBindings.messageOf()`
   *   composes it.
   * @param {object} location Where the binding's definition is.
   * @returns {FlanSyntaxError} The error.
   */
  static unusedBinding(message, location) {
    return new FlanSyntaxError(message, location);
  }

  /**
   * The word `unused` before something which defines no name it could mark:
   * a statement other than a `const`, `let`, function, or class statement, or a
   * class's member other than a variable, a helper function, or a member class.
   *
   * @param {object} location Where the `unused` is.
   * @returns {FlanSyntaxError} The error.
   */
  static unusedNotDefinition(location) {
    return new FlanSyntaxError(
      'Cannot mark anything unused but a definition: a `const`, `let`, '
        + 'function, or class statement, an argument, a catch name, or a '
        + 'class\'s variable, helper function, or member class.',
      location);
  }

  /**
   * An `export` anywhere but at a module's top level: in a program which is
   * not a module's, or inside a block or a function.
   *
   * @param {object} location Where the `export` is.
   * @returns {FlanSyntaxError} The error.
   */
  static exportNotInModule(location) {
    return new FlanSyntaxError(
      'Cannot use `export` except at the top level of a module.', location);
  }

  /**
   * An `export` at the top level of a program, whose text is likely to be a
   * module's.
   *
   * @param {object} location Where the `export` is.
   * @returns {FlanSyntaxError} The error.
   */
  static exportInProgram(location) {
    return new FlanSyntaxError(
      'Cannot use `export` in a program; this text is a module\'s, to be '
        + 'imported by a program.',
      location);
  }

  /**
   * An `export` of a `let` declaration, which an import could only take a
   * copy of, as it binds a `const`.
   *
   * @param {object} location Where the `export` is.
   * @returns {FlanSyntaxError} The error.
   */
  static exportLet(location) {
    return new FlanSyntaxError(
      'Cannot export a `let`: an import binds a `const`.', location);
  }

  /**
   * An `export` of an optional declaration, `const ?<name> = ...` or one with a
   * guard after a `?`, whose name may be `void`.
   *
   * @param {object} location Where the `export` is.
   * @returns {FlanSyntaxError} The error.
   */
  static exportOptional(location) {
    return new FlanSyntaxError(
      'Cannot export an optional declaration: an export must have a value.',
      location);
  }

  /**
   * An `export` of a statement which defines nothing it could export: one
   * which is not a `const` declaration, a function statement, or a class
   * statement.
   *
   * @param {object} location Where the `export` is.
   * @returns {FlanSyntaxError} The error.
   */
  static exportNotDefinition(location) {
    return new FlanSyntaxError(
      'Cannot export anything but a `const`, a function statement, or a '
        + 'class statement.',
      location);
  }

  /**
   * A `.` after the name in an export of a module, which has just one part.
   *
   * @param {object} location Where the `.` is.
   * @returns {FlanSyntaxError} The error.
   */
  static moduleExportDot(location) {
    return new FlanSyntaxError(
      'Cannot use `.` in the name of an exported module; a module exports only '
        + 'the modules directly in it.',
      location);
  }

  /**
   * An `export module` anywhere but among the imports of a program.
   *
   * @param {object} location Where the `export` is.
   * @returns {FlanSyntaxError} The error.
   */
  static moduleExportNotAtTop(location) {
    return new FlanSyntaxError(
      'Cannot use `export module` except at the top of a program, among its '
        + 'imports.',
      location);
  }

  /**
   * A second export of one module.
   *
   * @param {string} name The module's name.
   * @param {object} location Where the second one's name is.
   * @returns {FlanSyntaxError} The error.
   */
  static moduleExportTwice(name, location) {
    return new FlanSyntaxError(
      `Cannot export the module \`${name}\` twice.`, location);
  }

  /**
   * A `=>` statement at a module's top level: a module gives what it
   * exports, and has no result.
   *
   * @param {object} location Where the `=>` is.
   * @returns {FlanSyntaxError} The error.
   */
  static moduleResult(location) {
    return new FlanSyntaxError(
      'Cannot use a `=>` statement at a module\'s top level: a module gives '
        + 'what it exports.',
      location);
  }

  /**
   * An `import` anywhere but at the top of a program, before its other
   * statements: after one, inside a block, or in text which is not a
   * program (an expression).
   *
   * @param {object} location Where the `import` is.
   * @returns {FlanSyntaxError} The error.
   */
  static importNotAtTop(location) {
    return new FlanSyntaxError(
      'Cannot use `import` except at the top of a program, before its other '
        + 'statements.',
      location);
  }

  /**
   * An import's source of a scheme which has only modules by name, `project:`,
   * `module:`, or `this:`, with no name after the `:`.
   *
   * @param {string} scheme The scheme.
   * @param {object} location Where the source is.
   * @returns {FlanSyntaxError} The error.
   */
  static importNoModuleName(scheme, location) {
    return new FlanSyntaxError(
      `Expected a module's name right after \`${scheme}:\`.`, location);
  }

  /**
   * A `/` after a name in an import's source, as if the source were a path.
   *
   * @param {object} location Where the `/` is.
   * @returns {FlanSyntaxError} The error.
   */
  static importSlash(location) {
    return new FlanSyntaxError(
      'Cannot use `/` in a module\'s name; its parts are joined by `.`.',
      location);
  }

  /**
   * A `project` anywhere but at the top of a program, before its imports.
   *
   * @param {object} location Where the `project` is.
   * @returns {FlanSyntaxError} The error.
   */
  static projectNotAtTop(location) {
    return new FlanSyntaxError(
      'Cannot use `project` except at the top of a program, before its '
        + 'imports.',
      location);
  }

  /**
   * A declaration of a project whose record is not a literal.
   *
   * @param {object} location Where the record is.
   * @returns {FlanSyntaxError} The error.
   */
  static projectNotLiteral(location) {
    return new FlanSyntaxError(
      'A project\'s record must be a literal, with nothing in it to evaluate.',
      location);
  }

  /**
   * A declaration of a project in a program which cannot have one, or one whose
   * record has a problem, as `@this/flan-ast`'s `Project` finds it (which
   * composes the message).
   *
   * @param {string} message The message.
   * @param {object} location Where the declaration, or its record, is.
   * @returns {FlanSyntaxError} The error.
   */
  static projectProblem(message, location) {
    return new FlanSyntaxError(message, location);
  }

  /**
   * A second declaration of a project.
   *
   * @param {object} location Where the second `project` is.
   * @returns {FlanSyntaxError} The error.
   */
  static projectTwice(location) {
    return new FlanSyntaxError('Cannot declare a project twice.', location);
  }

  /**
   * The name of a namespace import (`import <namespace> from <source>`) used
   * as a value: a namespace is not a value, and its name is written only before
   * a `.` and the name of one of its bindings.
   *
   * @param {string} name The namespace's name, as a name is shown.
   * @param {string} reference The name, as a program writes it.
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static namespaceAsValue(name, reference, location) {
    return new FlanSyntaxError(
      `Cannot use namespace \`${name}\` as a value; name one of its `
        + `bindings, \`${reference}.<name>\`.`,
      location);
  }

  /**
   * An optional assignment (`<name> = ?<expr>`) to a variable not declared
   * optional (`let <name>` rather than `let ?<name>`, or the same with a
   * guard), which may not hold `void`.
   *
   * @param {string} name The name, as a message shows it.
   * @param {object} location Where the `?` is.
   * @returns {FlanSyntaxError} The error.
   */
  static notOptVariable(name, location) {
    return new FlanSyntaxError(
      `Cannot assign with \`?\` to \`${name}\`: it is declared without `
        + `\`?\`, so it may not hold \`void\`.`,
      location);
  }

  /**
   * A declaration of a name which an earlier statement of the same list
   * declares.
   *
   * @param {string} name The name.
   * @param {object} location Where the second declaration's name is.
   * @returns {FlanSyntaxError} The error.
   */
  static redeclaration(name, location) {
    return new FlanSyntaxError(
      `Cannot declare \`${name}\` twice.`, location);
  }

  /**
   * A declaration, by a function or class statement or a class's member, of a
   * name which code before it uses as a namespace, where the declared name is
   * in scope.
   *
   * @param {string} name The name.
   * @param {object} location Where the declaration's name is.
   * @returns {FlanSyntaxError} The error.
   */
  static declaredNamespace(name, location) {
    return new FlanSyntaxError(
      `Cannot declare \`${name}\`: it is used above as a namespace.`,
      location);
  }

  /**
   * A declaration whose name is a reserved word.
   *
   * @param {string} word The word.
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static reservedName(word, location) {
    return new FlanSyntaxError(
      `Cannot declare \`${word}\`: it is a reserved word.`, location);
  }

  /**
   * A reserved word where a `name` refers to something rather than declaring
   * it: a variable in an expression, the name of a shorthand entry or of a
   * keyword argument's shorthand, the name after a named `break` or after
   * `breaker`, `new`'s class, or a guard.
   *
   * @param {string} word The word.
   * @param {object} location Where it is.
   * @returns {FlanSyntaxError} The error.
   */
  static reservedNameUse(word, location) {
    return new FlanSyntaxError(
      `Cannot use \`${word}\` as a name: it is a reserved word.`, location);
  }

  /**
   * A word where an identifier was required, which is not one.
   *
   * @param {string} word The word as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static notIdentifier(word, location) {
    return new FlanSyntaxError(`Not an identifier: \`${MessageText.visibleOf(word)}\`.`, location);
  }

  /**
   * Input which was required to hold a value but holds none.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static noValue(location) {
    return new FlanSyntaxError('Expected a value; found none.', location);
  }

  /**
   * A number literal out of a double's range: in JSON and FVJ1, one too large
   * in magnitude; in FVAL1, a float literal that would round to an infinity,
   * or a nonzero one that would round to zero.
   *
   * @param {string} token The number as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static numberOutOfRange(token, location) {
    return new FlanSyntaxError(`Number out of range: \`${MessageText.visibleOf(token)}\`.`, location);
  }

  /**
   * The hex digits of a `blob` or `hash` value, taken together, with an odd
   * count.
   *
   * @param {string} run The run as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static oddHexDigits(run, location) {
    return new FlanSyntaxError(`Odd number of hex digits: \`${MessageText.visibleOf(run)}\`.`, location);
  }

  /**
   * An ASCII control character, other than a tab or one of a line break,
   * appearing raw inside a string literal.
   *
   * @param {number} codePoint The character's code point.
   * @param {object} location Where (the character).
   * @returns {FlanSyntaxError} The error.
   */
  static stringControlCharacter(codePoint, location) {
    return new FlanSyntaxError(
      `Control character \`\\u{${codePoint.toString(16)}}\` in a string must be escaped.`,
      location);
  }

  /**
   * A character which cannot begin a value. The message shows a character
   * that is not graphic (a control, format, separator, or otherwise invisible
   * character) as its `\u{...}` escape, so that it shows something visible
   * (see `MessageText.visibleOf()`).
   *
   * @param {string} char The character, whole (both halves of a surrogate
   *   pair).
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unexpectedCharacter(char, location) {
    return new FlanSyntaxError(
      `Unexpected character: \`${MessageText.visibleOf(char)}\`.`,
      location);
  }

  /**
   * A token which is present but not allowed where it is, where something
   * else was required.
   *
   * @param {string} tokenText The token's source text.
   * @param {string} what Description of what was expected instead, in the
   *   same terms as {@link #expected}.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unexpectedToken(tokenText, what, location) {
    return new FlanSyntaxError(`Unexpected token \`${MessageText.visibleOf(tokenText)}\`; expected ${what}.`, location);
  }

  /**
   * A token which follows something complete, where nothing may follow it: text
   * after the one value or the one expression which was expected.
   *
   * @param {string} tokenText The token's source text.
   * @param {string} what What is complete, with its article: `the value` or
   *   `the expression`.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unexpectedTokenAfter(tokenText, what, location) {
    return new FlanSyntaxError(
      `Unexpected token \`${MessageText.visibleOf(tokenText)}\` after ${what}.`, location);
  }

  /**
   * A `,` directly before the closing delimiter of a list: no list, in
   * Flan or in FVAL1, ends with a `,`.
   *
   * @param {object} location Where the `,` is.
   * @returns {FlanSyntaxError} The error.
   */
  static trailingComma(location) {
    return new FlanSyntaxError('Trailing comma not allowed.', location);
  }

  /**
   * A closing delimiter where nothing which it could close is open.
   *
   * @param {string} closer The delimiter: `)`, `]`, or `}`.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unmatchedCloser(closer, location) {
    return new FlanSyntaxError(`Unmatched \`${closer}\`.`, location);
  }

  /**
   * A word where a keyword value (`true`, `null`, and so on) was expected.
   *
   * @param {string} word The word as written.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unexpectedWord(word, location) {
    return new FlanSyntaxError(`Unexpected word: \`${MessageText.visibleOf(word)}\`.`, location);
  }

  /**
   * A `/*` comment with no `*\/`.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unterminatedBlockComment(location) {
    return new FlanSyntaxError('Unterminated block comment.', location);
  }

  /**
   * A string literal which does not close: a single-line string with no
   * closing quote on its line, or a multi-line string with no closing run.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static unterminatedString(location) {
    return new FlanSyntaxError('Unterminated string.', location);
  }

  /**
   * A reserved key which is just `/`, naming no tag.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1EmptyTag(location) {
    return new FlanSyntaxError('Reserved key `/` must name a tag.', location);
  }

  /**
   * An `/object` escape whose state is not an object.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1EscapeNotObject(location) {
    return new FlanSyntaxError('`/object` must hold an object.', location);
  }

  /**
   * A `/hole` marker whose count is not a positive integer.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1HoleCountInvalid(location) {
    return new FlanSyntaxError('`/hole` must be a positive integer.', location);
  }

  /**
   * A `/hole` marker somewhere other than directly inside an array.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1HoleOutsideArray(location) {
    return new FlanSyntaxError('`/hole` must be an array element.', location);
  }

  /**
   * A reserved key (one beginning with `/`) which is not a type tag, an
   * escape, or `/hole`.
   *
   * @param {string} key The key, slash included.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1NotATypeTag(key, location) {
    return new FlanSyntaxError(
      `Reserved key \`${MessageText.contentOf(key)}\` must be a type tag.`, location);
  }

  /**
   * Text which does not begin with the `fvj1:` prefix.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1PrefixMissing(location) {
    return new FlanSyntaxError('Expected the `fvj1:` prefix.', location);
  }

  /**
   * A reserved key in an object which has other keys too.
   *
   * @param {string} key The reserved key, slash included.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1ReservedKeyAmongOthers(key, location) {
    return new FlanSyntaxError(
      `Reserved key \`${MessageText.contentOf(key)}\` must be the only key of its object.`, location);
  }

  /**
   * A standard type's state which is not of the expected kind.
   *
   * @param {string} tag The type tag, e.g. `Bytes@1`.
   * @param {string} what What was expected, e.g. `a string`.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateBadKind(tag, what, location) {
    return FlanSyntaxError.#badState(tag, `expected ${what}.`, location);
  }

  /**
   * A `Symbol@1` state whose string is longer than a symbol's may be.
   *
   * @param {string} tag The type tag.
   * @param {number} max The most code points a symbol's string may have.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateSymbolTooLong(tag, max, location) {
    return FlanSyntaxError.#badState(tag,
      `a symbol's string is at most ${max} code points.`, location);
  }

  /**
   * A base64url state whose character is outside the alphabet.
   *
   * @param {string} tag The type tag.
   * @param {string} char The character.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateBase64urlBadCharacter(tag, char, location) {
    return FlanSyntaxError.#badState(
      tag, `Invalid base64url character: \`${MessageText.visibleOf(char)}\`.`, location);
  }

  /**
   * A base64url state whose length is 1 more than a multiple of 4.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateBase64urlBadLength(tag, location) {
    return FlanSyntaxError.#badState(tag, 'Invalid base64url length.', location);
  }

  /**
   * A base64url state whose padding is not what standard base64 would write.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateBase64urlBadPadding(tag, location) {
    return FlanSyntaxError.#badState(
      tag, 'Invalid base64url padding.', location);
  }

  /**
   * A base64url state whose final character carries non-zero leftover bits.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateBase64urlNonCanonical(tag, location) {
    return FlanSyntaxError.#badState(
      tag, 'Non-canonical base64url: leftover bits are not zero.', location);
  }

  /**
   * A state object with a property the type does not allow.
   *
   * @param {string} tag The type tag.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateExtraProperty(tag, key, location) {
    return FlanSyntaxError.#badState(
      tag, `unexpected property \`${MessageText.contentOf(key)}\`.`, location);
  }

  /**
   * A `Hash@1` state whose `tag` does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix).
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateHashTagOutsideSyntax(tag, location) {
    return FlanSyntaxError.#badState(
      tag, '`tag` is outside the tag syntax.', location);
  }

  /**
   * An integer state (a `BigInt@1`, or the count under a standard pickle
   * tag) with no bytes.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateIntegerEmpty(tag, location) {
    return FlanSyntaxError.#badState(
      tag, 'an integer needs at least one byte.', location);
  }

  /**
   * An integer state whose two's-complement bytes are not minimal.
   *
   * @param {string} tag The type tag.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateIntegerNotMinimal(tag, location) {
    return FlanSyntaxError.#badState(
      tag, 'integer bytes are not minimal.', location);
  }

  /**
   * A state object missing a required property.
   *
   * @param {string} tag The type tag.
   * @param {string} key The property.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateMissingProperty(tag, key, location) {
    return FlanSyntaxError.#badState(
      tag, `missing property \`${MessageText.contentOf(key)}\`.`, location);
  }

  /**
   * A state property of the wrong kind.
   *
   * @param {string} tag The type tag.
   * @param {string} key The property.
   * @param {string} what What was expected, e.g. `a string`.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StatePropertyBadKind(tag, key, what, location) {
    return FlanSyntaxError.#badState(
      tag, `\`${MessageText.contentOf(key)}\` must be ${what}.`, location);
  }

  /**
   * A state property which is a string longer than it may be.
   *
   * @param {string} tag The standard type's tag.
   * @param {string} key The property.
   * @param {number} max The most code points it may have.
   * @param {object} location Where the property's value is.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StatePropertyTooLong(tag, key, max, location) {
    return FlanSyntaxError.#badState(
      tag, `\`${MessageText.contentOf(key)}\` is at most ${max} code points.`, location);
  }

  /**
   * A `Message@1` state whose `args` has a hole.
   *
   * @param {string} tag The standard type's tag.
   * @param {object} location Where `args` is.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateArgsHole(tag, location) {
    return FlanSyntaxError.#badState(
      tag, '`args` must have no holes.', location);
  }

  /**
   * A state of `KeyPair@1` or `Unavailable@1` which, read as a payload, is
   * not one the tag takes (a property missing, extra, or of the wrong class, an
   * empty `algorithm`, an `Unavailable@1` reason outside its vocabulary).
   *
   * @param {StandardPayloadProblem} problem The problem.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static fvj1StateProblem(problem, location) {
    return FlanSyntaxError.#badState(
      problem.tag, problem.detail, location);
  }

  /**
   * A byte sequence which is not well-formed UTF-8, in text carried as
   * bytes.
   *
   * @param {number} byteOffset The offset of the first byte of the sequence.
   * @param {object} location Where (the start of the sequence, in the text
   *   decoded so far).
   * @returns {FlanSyntaxError} The error.
   */
  static invalidUtf8(byteOffset, location) {
    return new FlanSyntaxError(
      `Invalid UTF-8 byte sequence at byte ${byteOffset}.`, location);
  }

  /**
   * A JSON string containing an unescaped control character.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static jsonControlCharacter(location) {
    return new FlanSyntaxError(
      'Control character in a string must be escaped.', location);
  }

  /**
   * A record literal (FVAL1, or a literal in Flan) or a JSON object naming
   * one key twice.
   *
   * @param {string} key The key.
   * @param {object} location Where: the key's second occurrence.
   * @returns {FlanSyntaxError} The error.
   */
  static duplicateKey(key, location) {
    return new FlanSyntaxError(`Duplicate key: \`${MessageText.contentOf(key)}\`.`, location);
  }

  /**
   * A JSON `\u` escape not followed by four hex digits.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static jsonInvalidUnicodeEscape(location) {
    return new FlanSyntaxError(
      'Invalid `\\u` escape; four hex digits must follow.', location);
  }

  /**
   * The JSON number literal for negative zero, read as FVJ1, which writes that
   * value only as `SpecialNumber@1`.
   *
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static jsonNegativeZero(location) {
    return new FlanSyntaxError(
      'Negative zero must be written as `SpecialNumber@1`.', location);
  }

  /**
   * Gets an error as it leaves a call the program made, with the call's span
   * ({@link #callSpan}): the error itself, which is given the span unless it
   * has one already, that of the call inside this one which raised it.
   *
   * Likewise with the frames of the built-ins it arose in ({@link #builtIns}).
   *
   * @param {FlanSyntaxError} error The error.
   * @param {?ErrorSpan} span The call's span, or `null` for none.
   * @param {?ReadonlyArray<ErrorFrame>} [builtIns] The frames, or `null` (the
   *   default) not to settle that.
   * @returns {FlanSyntaxError} `error`.
   */
  static withCallSpan(error, span, builtIns = null) {
    if (error.#callSpan === null) {
      error.#builtIns ??= builtIns;
      error.#callSpan   = span;
    }

    return error;
  }

  /**
   * Gets the same error, as the data format whose text it is about raises
   * it: with the format's name ({@link #formatName}), and otherwise the same.
   * An error which already has a format is given back as it is.
   *
   * @param {FlanSyntaxError} error The error.
   * @param {string} formatName The format's name.
   * @returns {FlanSyntaxError} The error with the format.
   */
  static withFormat(error, formatName) {
    if (error.#formatName !== null) {
      return error;
    }

    const result = new FlanSyntaxError(error.#catalogMessage, {
      path:       error.#path,
      line:       error.#line,
      column:     error.#column,
      valueIndex: error.#valueIndex
    });

    result.#formatName = formatName;
    result.#endsRun    = error.#endsRun;
    result.#callSpan   = error.#callSpan;
    result.#builtIns   = error.#builtIns;

    return result;
  }

  /**
   * Constructs an error about text past one of this implementation's
   * limits, which ends the run (see {@link #endsRun}).
   *
   * @param {string} message The message, without any location information.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static #pastLimit(message, location) {
    const result = new FlanSyntaxError(message, location);

    result.#endsRun = true;

    return result;
  }

  /**
   * Constructs a "bad state" error for a standard type.
   *
   * @param {string} tag The type tag.
   * @param {string} why What is wrong, a sentence fragment or sentence.
   * @param {object} location Where.
   * @returns {FlanSyntaxError} The error.
   */
  static #badState(tag, why, location) {
    return new FlanSyntaxError(`Bad state for \`${MessageText.contentOf(tag)}\`: ${why}`, location);
  }

  static {
    Object.freeze(this);
  }
}
