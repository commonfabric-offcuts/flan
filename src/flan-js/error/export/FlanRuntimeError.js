import { FlanError } from '#x/FlanError';
import { ProblemCatalog } from '#x/ProblemCatalog';

/** @typedef {import('#x/ProblemCatalog').Problem} Problem */

/**
 * @typedef {import('#x/StandardPayloadProblem').StandardPayloadProblem}
 *   StandardPayloadProblem
 */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan
 * Where in a Flan program's source the problem arose: the source's path, and
 * the text's start and length in code points, as the span of a Flan AST node
 * gives them (see the manual's page on Flan AST types), each of which may be
 * absent.
 */

/**
 * @typedef {{ method: string, index: number }} ErrorArg Which method
 * argument a problem is about: the method's name and the argument's position,
 * 1-based.
 */

/**
 * Error reported when a program cannot be evaluated (a key or index that
 * does not exist, a method the value does not have, an argument of the wrong
 * type, and so on), or a value cannot be written in a format. Construct
 * instances with the static factories, one per situation. An
 * instance may carry the span of the part of the program being evaluated
 * when the problem arose ({@link #span}); the message then begins with the
 * span's path, start, and length, `<path>@<start>+<length>: `, and
 * {@link #catalogMessage} is the message without it. A host with the
 * program's source can say where the span is by lines and columns instead
 * (see the manual's errors page). An error about one of a method's arguments
 * says which ({@link #arg}), so that the call can give it the
 * argument's span rather than its own.
 */
export class FlanRuntimeError extends FlanError {
  /** @type {string} The message, without the span's location. */
  #catalogMessage;

  /** @type {?ErrorSpan} The span, or `null` if there is none. */
  #span;

  /**
   * @type {?ErrorArg} The method argument the problem is about, or
   * `null` if it is about none.
   */
  #arg;

  /**
   * @type {?Problem} The problem, if the error is one the catalog of
   * problems has (see {@link ProblemCatalog}), else `null`.
   */
  #problem;

  /**
   * @type {*} The Flan `Error` this carries, if it is one thrown in a
   * program (or a problem caught as one), else `null`.
   */
  #value;

  /**
   * Constructs an instance. Use the static factories rather than calling
   * this directly.
   *
   * @param {string} message The message, without any location.
   * @param {{ cause?: *, span?: ?ErrorSpan, arg?: ?ErrorArg,
   *   problem?: ?Problem, value?: * }} [options]
   *   Options: the error's `cause`, if any; its `span`, or `null` (the
   *   default) for none; the method `argument` it is about, or `null` (the
   *   default) for none; its `problem`, if it is a catalogued one, or `null`
   *   (the default); and the Flan `Error` `value` it carries, or `null` (the
   *   default) for none.
   */
  constructor(message, options = {}) {
    const {
      span = null, arg = null, problem = null, value = null, ...rest
    } = options;
    const location = (span === null)
      ? null
      : FlanRuntimeError.#locationOf(span);

    super((location === null) ? message : `${location}: ${message}`, rest);

    this.#catalogMessage = message;
    this.#span           = (span === null) ? null : Object.freeze({ ...span });
    this.#arg            =
      (arg === null) ? null : Object.freeze({ ...arg });
    this.#problem        = problem;
    this.#value          = value;
  }

  //
  // Instance members
  //

  /**
   * @returns {?ErrorArg} The method argument the problem is about, or
   * `null` if it is about none.
   */
  get arg() {
    return this.#arg;
  }

  /**
   * @returns {?Problem} The problem, if the error is one the catalog of
   * problems has, else `null`.
   */
  get problem() {
    return this.#problem;
  }

  /**
   * @returns {*} The Flan `Error` this carries, if it is one thrown in a
   * program (or a problem caught as one), else `null`.
   */
  get value() {
    return this.#value;
  }

  /**
   * @returns {string} The message, without the span's location: the text
   * the manual's catalog gives.
   */
  get catalogMessage() {
    return this.#catalogMessage;
  }

  /**
   * @returns {?ErrorSpan} The span of the part of the program being
   * evaluated when the problem arose, or `null` if there is none.
   */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @override */
  static NAME = 'FlanRuntimeError';

  /** @type {string} The name of the intrinsic a template calls. */
  static #INTERPOLATE = 'interpolate';

  /**
   * An import whose source has no binding of the name it imports. Found
   * when the program is prepared, before anything is evaluated.
   *
   * @param {string} name The name, as the import writes it (the source's
   *   binding's, before any renaming).
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {FlanRuntimeError} The error.
   */
  static importNoName(name, source) {
    return new FlanRuntimeError(
      `Cannot import \`${name}\` from \`${source}\`: it has no \`${name}\`.`);
  }

  /**
   * A reference to a binding of a namespace import, `<namespace>.<name>`,
   * whose source has no binding of the name. Found when the program is
   * prepared, before anything is evaluated.
   *
   * @param {string} namespace The namespace's name.
   * @param {string} name The name of the source's binding.
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {FlanRuntimeError} The error.
   */
  static importNoNamespaceName(namespace, name, source) {
    return new FlanRuntimeError(
      `Cannot import \`${namespace}.${name}\`: \`${source}\` has no `
        + `\`${name}\`.`);
  }

  /**
   * An import from a source which the context the program is prepared in
   * does not offer: one no context has, or one this one leaves out (`cap:`
   * in a system Flan module, say). Found when the program is prepared,
   * before anything is evaluated.
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {FlanRuntimeError} The error.
   */
  static importNoSource(source) {
    return new FlanRuntimeError(
      `Cannot import from \`${source}\`: no such source.`);
  }

  /**
   * An array index that lands on a hole.
   *
   * @param {bigint|number} index The index.
   * @returns {FlanRuntimeError} The error.
   */
  static indexIsHole(index) {
    return new FlanRuntimeError(`Cannot get index ${index}: it is a hole.`);
  }

  /**
   * A bracket-form key on an indexable value which is not an `int`.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FlanRuntimeError} The error.
   */
  static indexNotInt(keyTypeName) {
    return new FlanRuntimeError(`Index must be an \`int\`; got a value of type \`${keyTypeName}\`.`);
  }

  /**
   * An index outside `0 <= index < length`.
   *
   * @param {bigint|number} index The index.
   * @param {number} length The length of the thing being indexed.
   * @returns {FlanRuntimeError} The error.
   */
  static indexOutOfRange(index, length) {
    return FlanRuntimeError.ofProblem('IndexOutOfRange', { index, length });
  }

  /**
   * An error which is a catalogued problem (see {@link ProblemCatalog}),
   * whose message the catalog renders from its facts. It becomes a Flan
   * `Error` where a program can catch it (see the manual's errors as
   * values).
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts Its facts.
   * @returns {FlanRuntimeError} The error.
   */
  static ofProblem(name, facts) {
    const message = /** @type {string} */
      (ProblemCatalog.messageOf(name, facts));

    return new FlanRuntimeError(message,
      { problem: Object.freeze({ name, facts: Object.freeze({ ...facts }) }) });
  }

  /**
   * A `throw` whose `cause` is not an `Error`.
   *
   * @param {string} typeName The value's type name.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @returns {FlanRuntimeError} The error.
   */
  static throwCauseNotError(typeName, className) {
    return new FlanRuntimeError(
      'The `cause` of a `throw` must be an `Error`; got '
      + `${FlanRuntimeError.#describeValue(typeName, className)}.`);
  }

  /**
   * A `throw` with a keyword argument it does not take (only `cause` and
   * `stack`), which only an AST built by other means than parsing can have.
   *
   * @param {string} key The keyword.
   * @returns {FlanRuntimeError} The error.
   */
  static throwKeyword(key) {
    return new FlanRuntimeError(
      `Cannot use keyword \`${key}\` in a \`throw\`: it takes only `
      + '`cause` and `stack`.');
  }

  /**
   * A `throw` whose `stack` is not an `array`.
   *
   * @param {string} typeName The value's type name.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @returns {FlanRuntimeError} The error.
   */
  static throwStackNotArray(typeName, className) {
    return new FlanRuntimeError(
      'The `stack` of a `throw` must be an `array`; got '
      + `${FlanRuntimeError.#describeValue(typeName, className)}.`);
  }

  /**
   * A `throw` of a value which is neither an `Error` nor a pickle, or a
   * braced `throw` (`throw { <problem>, ... }`) whose problem is not a
   * pickle.
   *
   * @param {string} typeName The value's type name.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @param {boolean} braced Whether the `throw` is the braced form.
   * @returns {FlanRuntimeError} The error.
   */
  static throwWrongValue(typeName, className, braced) {
    const what = FlanRuntimeError.#describeValue(typeName, className);

    return new FlanRuntimeError(braced
      ? `Cannot throw ${what}: the problem of a braced \`throw\` must be a `
        + 'pickle.'
      : `Cannot throw ${what}: a \`throw\` takes an \`Error\` or a pickle.`);
  }

  /**
   * The error which carries a Flan `Error` out of a program's evaluation,
   * with the error's message and the span of the first frame of its stack.
   *
   * @param {string} message The message (from the error's problem).
   * @param {?ErrorSpan} span The span, or `null` for none.
   * @param {*} value The Flan `Error`.
   * @returns {FlanRuntimeError} The error.
   */
  static carrying(message, span, value) {
    return new FlanRuntimeError(message, { span, value });
  }

  /**
   * A construction of an array longer than this implementation can hold, as
   * a hole count can make one: an implementation limit, not a rule of Flan.
   *
   * @param {number} max The most elements an array can hold.
   * @returns {FlanRuntimeError} The error.
   */
  static arrayTooLong(max) {
    return new FlanRuntimeError(`Array too long: more than ${max} elements.`);
  }

  /**
   * An arithmetic operation on values of two types.
   *
   * @param {string} verb What the operation does, as a verb: `add`,
   *   `subtract`, `multiply`, `divide`, `take the remainder of`, and so on.
   * @param {string} first The type name of the first value.
   * @param {string} second The type name of the second value.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCombineTypes(verb, first, second) {
    return new FlanRuntimeError(
      `Cannot ${verb} values of different types: \`${first}\`, \`${second}\`.`);
  }

  /**
   * A coercion, `x as T`, of a value to a type or class which neither the
   * value's side nor the target's side converts it to.
   *
   * @param {string} typeName The value's type name.
   * @param {?string} className The name of the value's class, if it is an
   *   object, else `null`.
   * @param {string} target What it was to be converted to, as the message
   *   names it: a type name, or `class <name>`, with its backticks.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotConvert(typeName, className, target) {
    return new FlanRuntimeError(
      `Cannot convert ${FlanRuntimeError.#describeValue(typeName, className)}`
      + ` to ${target}.`);
  }

  /**
   * A coercion, `x as T`, which the value's type has but which this value
   * cannot be converted by exactly (as a `float` which is not integral cannot
   * be an `int`).
   *
   * @param {string} what The value, as the message names it, with its
   *   backticks: `a \`float\``, `an \`int\``. The value itself is not
   *   shown, since an `int` may be enormous.
   * @param {string} target The type it was to be converted to.
   * @param {string} why Why not, as a clause: `it is not integral`, and so
   *   on.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotConvertExactly(what, target, why) {
    return new FlanRuntimeError(
      `Cannot convert ${what} to \`${target}\`: ${why}.`);
  }

  /**
   * The right-hand side of a coercion, `x as T`, which is neither a type's
   * `symbol` nor a class.
   *
   * @param {string} typeName The type name of what was given.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @returns {FlanRuntimeError} The error, about the coercion method's
   *   second argument.
   */
  static coercionTypeWanted(typeName, className) {
    return new FlanRuntimeError(
      'The type of an `as` must be a type\'s `symbol` or a class; got'
      + ` ${FlanRuntimeError.#describeValue(typeName, className)}.`,
      { arg: { method: 'infix as', index: 2 } });
  }

  /**
   * The right-hand side of a coercion, `x as T`, which is a `symbol` naming
   * no type.
   *
   * @param {string} name The symbol's name.
   * @returns {FlanRuntimeError} The error, about the coercion method's
   *   second argument.
   */
  static coercionUnknownType(name) {
    return new FlanRuntimeError(
      `Unknown type: \`${name}\`.`,
      { arg: { method: 'infix as', index: 2 } });
  }

  /**
   * Gives an error about a method's argument, if it is about none yet and
   * has no span: for an error thrown by code which knows nothing of the
   * call (an option reader, say), which the method then attributes to the
   * argument it was checking, so that the call gives it that argument's
   * span. Any other error is returned as is.
   *
   * @param {*} error The error.
   * @param {string} method The method's name.
   * @param {number} index Which argument (1-based).
   * @returns {*} The error to throw.
   */
  static forArg(error, method, index) {
    if (!(error instanceof FlanRuntimeError)
        || (error.arg !== null) || (error.span !== null)) {
      return error;
    }

    return new FlanRuntimeError(error.catalogMessage,
      { cause: error, arg: { method, index } });
  }

  /**
   * Rewords an error about an argument of a method as the same error about
   * an argument of a function of the same name: for a built-in function
   * which checks its arguments with the method argument errors' factories
   * (which word the call as `.<name>()`), so that its errors word the call
   * as `<name>()`, as a call of the function is written. Any other error is
   * returned as is.
   *
   * @param {*} error The error.
   * @param {string} name The function's name, which is the method's.
   * @returns {*} The error to throw.
   */
  static forFunction(error, name) {
    if (!(error instanceof FlanRuntimeError)
        || (error.arg === null) || (error.arg.method !== name)) {
      return error;
    }

    const message = error.catalogMessage
      .replace(`\`.${name}()\``, `\`${name}()\``);

    return new FlanRuntimeError(message, { cause: error });
  }

  /**
   * A template's call of the intrinsic `interpolate` with a count of pieces
   * which is not one more than its count of holes: possible only in an AST
   * made otherwise than by parsing.
   *
   * @param {number} pieceCount How many literal pieces there are.
   * @param {number} holeCount How many holes there are.
   * @returns {FlanRuntimeError} The error, about the first argument.
   */
  static templateHoleCount(pieceCount, holeCount) {
    return new FlanRuntimeError(
      `Method \`.${FlanRuntimeError.#INTERPOLATE}()\` needs one more piece`
      + ` than holes; got ${pieceCount} and ${holeCount}.`,
      { arg: { method: FlanRuntimeError.#INTERPOLATE, index: 1 } });
  }

  /**
   * A template hole with a keyword argument its directive (or, with none,
   * the default rendering) does not take.
   *
   * @param {?string} directive The hole's directive name, or `null` for none.
   * @param {string} key The keyword.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FlanRuntimeError} The error, about that argument.
   */
  static templateKeyword(directive, key, index) {
    const what = (directive === null)
      ? 'A template hole without a directive'
      : `Template directive \`${directive}\``;

    return new FlanRuntimeError(
      `${what} takes no keyword argument \`${key}\`.`,
      { arg: { method: FlanRuntimeError.#INTERPOLATE, index } });
  }

  /**
   * A template hole's `maxWidth` which is less than its `minWidth`.
   *
   * @param {bigint} max The `maxWidth`.
   * @param {bigint} min The `minWidth`.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FlanRuntimeError} The error, about that argument.
   */
  static templateMaxBelowMin(max, min, index) {
    return new FlanRuntimeError(
      `Keyword argument \`maxWidth\` must not be less than \`minWidth\``
      + ` (\`${min}\`); got \`${max}\`.`,
      { arg: { method: FlanRuntimeError.#INTERPOLATE, index } });
  }

  /**
   * A template hole with the directive `quote` whose value is not a
   * `string`.
   *
   * @param {string} typeName The value's type name.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FlanRuntimeError} The error, about that argument.
   */
  static templateQuoteNotString(typeName, className, index) {
    return new FlanRuntimeError(
      'Template directive `quote` needs a `string`; got'
      + ` ${FlanRuntimeError.#describeValue(typeName, className)}.`,
      { arg: { method: FlanRuntimeError.#INTERPOLATE, index } });
  }

  /**
   * A template hole whose directive name names no directive.
   *
   * @param {string} name The name.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FlanRuntimeError} The error, about that argument.
   */
  static templateUnknownDirective(name, index) {
    return new FlanRuntimeError(
      `Unknown template directive: \`${name}\`.`,
      { arg: { method: FlanRuntimeError.#INTERPOLATE, index } });
  }

  /**
   * A coercion, `x as T`, whose converting method (a value's `op as`, or a
   * class's `op as from`) produced a value which is not of the target type.
   *
   * @param {string} methodName The method, as written in Flan with its
   *   backticks.
   * @param {string} target What it was to convert to, as the message names
   *   it, with its backticks.
   * @param {string} typeName The type name of what the method produced.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @returns {FlanRuntimeError} The error.
   */
  static coercionWrongResult(methodName, target, typeName, className) {
    return new FlanRuntimeError(
      `The method ${methodName} converting to ${target} produced`
      + ` ${FlanRuntimeError.#describeValue(typeName, className)}.`);
  }

  /**
   * A division whose divisor is zero.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static divisionByZero() {
    return new FlanRuntimeError('Division by zero.');
  }

  /**
   * An exponentiation of an `int` whose exponent is negative, whose result
   * an `int` cannot hold.
   *
   * @param {string} exponent The exponent, as it is written.
   * @returns {FlanRuntimeError} The error.
   */
  static negativeExponent(exponent) {
    return new FlanRuntimeError(
      `Exponent must not be negative; got \`${exponent}\`.`);
  }

  /**
   * An `int` result whose magnitude has more bits than this implementation's
   * integers can: an implementation limit, as for a literal (see
   * `FlanSyntaxError.intTooLarge()`, whose text this is).
   *
   * @param {number} max The most bits an integer's magnitude can have.
   * @returns {FlanRuntimeError} The error.
   */
  static intTooLarge(max) {
    return new FlanRuntimeError(`\`int\` too large: more than ${max} bits.`);
  }

  /**
   * An intra-type comparison of values of two types.
   *
   * @param {string} first The type name of the first value.
   * @param {string} second The type name of the second value.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCompareTypes(first, second) {
    return new FlanRuntimeError(
      `Cannot compare values of different types: \`${first}\`, \`${second}\`.`);
  }

  /**
   * An intra-type comparison of two quants of different units.
   *
   * @param {string} first The first quant's unit.
   * @param {string} second The second quant's unit.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCompareUnits(first, second) {
    return new FlanRuntimeError(
      `Cannot compare quants of different units: \`${first}\`, \`${second}\`.`);
  }

  /**
   * Values whose comparison for equality goes deeper than is compared: an
   * implementation limit, not a rule of the data model.
   *
   * @param {number} max The most levels a comparison goes through.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCompareTooDeep(max) {
    return new FlanRuntimeError(
      `Cannot compare the values: nesting too deep: more than ${max} levels.`);
  }

  /**
   * A value nested deeper than the format being written is read: an
   * implementation limit on the formats, not a rule of the data model.
   *
   * @param {number} max The most levels the format's reader takes.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotWriteTooDeep(max) {
    return new FlanRuntimeError(
      `Cannot write the value: nesting too deep: more than ${max} levels.`);
  }

  /**
   * A value whose written text would be longer than this implementation can
   * hold as one string: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotWriteTooLong(max) {
    return new FlanRuntimeError(
      `Cannot write the value: its text would be more than ${max} UTF-16 code units.`);
  }

  /**
   * Text, read as one string (a whole input, one of its lines, or a
   * program), which is longer than this implementation can hold as one: an
   * implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @returns {FlanRuntimeError} The error.
   */
  static textTooLong(max) {
    return new FlanRuntimeError(`Text too long: more than ${max} UTF-16 code units.`);
  }

  /**
   * The arguments of a call given as one array (an `Apply`), where that array
   * has a hole: an argument is a value, and a hole is never made one.
   *
   * @param {number} index The index of the array's first hole.
   * @returns {FlanRuntimeError} The error.
   */
  static argsHaveHole(index) {
    return new FlanRuntimeError(
      `Arguments must not have holes; index ${index} is a hole.`);
  }

  /**
   * A part of a construction whose value is of a type its position does not
   * take, such as a record key which is neither a symbol nor a string.
   *
   * @param {string} partName What the part is, in words, such as `record
   *   key`; its first letter is capitalized in the message.
   * @param {string|ReadonlyArray<string>} expectedTypeNames The type the part
   *   must have, or the types it may have, named in the message joined by
   *   `or`.
   * @param {string} actualTypeName The type it has.
   * @returns {FlanRuntimeError} The error.
   */
  static partWrongType(partName, expectedTypeNames, actualTypeName) {
    const name     = partName[0].toUpperCase() + partName.slice(1);
    const expected = (typeof expectedTypeNames === 'string')
      ? [expectedTypeNames]
      : expectedTypeNames;
    const types    = expected.map((t) => `\`${t}\``).join(' or ');

    return new FlanRuntimeError(
      `${name} must be a value of type ${types}; got \`${actualTypeName}\`.`);
  }

  /**
   * A pickle under one of the standard pickle tags whose payload is not
   * one the tag takes, and so has no FVJ1 state.
   *
   * @param {StandardPayloadProblem} problem The problem.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1BadPayload(problem) {
    return new FlanRuntimeError(
      `Cannot write a pickle tagged \`${problem.tag}\` as FVJ1: `
        + problem.detail);
  }

  /**
   * A pickle whose tag is one of the FVJ1 standard types that stand for
   * another of this implementation's types (`Bytes@1`, for a `blob`), and so
   * cannot be written as a pickle.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1TagIsStandardType(tag) {
    return new FlanRuntimeError(
      `Cannot write a pickle tagged \`${tag}\` as FVJ1: the tag conflicts`
        + ' with an FVJ1 standard type.');
  }

  /**
   * A pickle whose tag is the FVJ1 tag of one of the standard quant units
   * (`EpochDay@1`, for `epochDay`), which FVJ1 gives to a `quant`, and so
   * cannot be written as a pickle.
   *
   * @param {string} tag The tag.
   * @param {string} unit The unit whose tag it is.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1TagIsQuantForm(tag, unit) {
    return new FlanRuntimeError(
      `Cannot write a pickle tagged \`${tag}\` as FVJ1: the tag is FVJ1's`
        + ` form of a \`quant\`, written \`#quant[${unit}: <int>]\`.`);
  }

  /**
   * A `quant` whose unit is not one of the standard quant units, and so has no
   * FVJ1 form.
   *
   * @param {string} unit The unit.
   * @param {ReadonlyArray<string>} units The standard quant units.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1QuantUnitNotEncodable(unit, units) {
    const quoted = units.map((u) => `\`${u}\``);
    const list   = `${quoted.slice(0, -1).join(', ')}, and ${quoted.at(-1)}`;

    return new FlanRuntimeError(
      `Cannot write a \`quant\` with the unit \`${unit}\` as FVJ1: FVJ1 has`
        + ` a form only for ${list}.`);
  }

  /**
   * A `quant` under one of the standard quant units whose value is not an
   * `int`, and so has no FVJ1 form.
   *
   * @param {string} unit The unit.
   * @param {string} typeName The type of the value.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1QuantValueNotInt(unit, typeName) {
    return new FlanRuntimeError(
      `Cannot write a \`quant\` with the unit \`${unit}\` as FVJ1: expected`
        + ` a value of type \`int\`; got \`${typeName}\`.`);
  }

  /**
   * A pickle whose tag does not fit the type tag syntax
   * (`(<prefix>.)*<name>@<version>`), and so cannot be written as FVJ1.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1TagNotEncodable(tag) {
    return new FlanRuntimeError(
      `Cannot write the pickle tag \`${tag}\` as FVJ1.`);
  }

  /**
   * A hash whose algorithm tag does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVJ1.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1HashTagNotEncodable(tag) {
    return new FlanRuntimeError(
      `Cannot write the hash tag \`${tag}\` as FVJ1.`);
  }

  /**
   * A hash whose algorithm tag does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVAL1.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1HashTagNotWritable(tag) {
    return new FlanRuntimeError(
      `Cannot write the hash tag \`${tag}\` as FVAL1.`);
  }

  /**
   * A `quant` whose unit does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVAL1.
   *
   * @param {string} unit The unit.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1QuantUnitNotWritable(unit) {
    return new FlanRuntimeError(
      `Cannot write the quant unit \`${unit}\` as FVAL1.`);
  }

  /**
   * A pickle whose tag does not fit the type tag syntax
   * (`(<prefix>.)*<name>@<version>`), and so cannot be written as FVAL1. A
   * runtime value, such as a data format (tagged `core.DataFormat`), gets
   * this error.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1PickleTagNotWritable(tag) {
    return new FlanRuntimeError(
      `Cannot write the pickle tag \`${tag}\` as FVAL1.`);
  }

  /**
   * A value of a type FVAL1 has no form for.
   *
   * @param {string} typeName The type name.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1CannotWriteType(typeName) {
    return new FlanRuntimeError(
      `Cannot write a value of type \`${typeName}\` as FVAL1.`);
  }

  /**
   * A value of a type FVJ1 has no form for.
   *
   * @param {string} typeName The type name.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1CannotWriteType(typeName) {
    return new FlanRuntimeError(
      `Cannot write a value of type \`${typeName}\` as FVJ1.`);
  }

  /**
   * A value which a hash algorithm does not hash, because the algorithm is
   * not defined for values of its type (as `sha256` is defined only for
   * `blob`).
   *
   * @param {string} typeName The type of the value given.
   * @param {string} name The algorithm name.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotHashType(typeName, name) {
    return new FlanRuntimeError(
      `Cannot hash a value of type \`${typeName}\` with \`${name}\`.`);
  }

  /**
   * A value of a type JSON has no form for, for which the JSON writer therefore
   * throws this error rather than converting the value. Death before confusion!
   *
   * @param {string} typeName The type name.
   * @returns {FlanRuntimeError} The error.
   */
  static jsonCannotWriteType(typeName) {
    return new FlanRuntimeError(
      `Cannot write a value of type \`${typeName}\` as JSON.`);
  }

  /**
   * A float JSON has no number for (NaN or an infinity), for which the JSON
   * writer therefore throws this error rather than converting the float.
   *
   * @param {string} text The float's text, as Flan writes it.
   * @returns {FlanRuntimeError} The error.
   */
  static jsonCannotWriteFloat(text) {
    return new FlanRuntimeError(
      `Cannot write the float \`${text}\` as JSON.`);
  }

  /**
   * An array with holes, which JSON has no form for.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static jsonCannotWriteHoles() {
    return new FlanRuntimeError('Cannot write an array with holes as JSON.');
  }

  /**
   * A function called with the wrong number of arguments.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} expected How many arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static functionArgCount(name, expected, actual) {
    const noun    = (expected === 1) ? 'argument' : 'arguments';
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FlanRuntimeError(
      `${subject} takes ${expected} ${noun}; got ${actual}.`);
  }

  /**
   * A function called with a keyword argument which is not one of its
   * keyword parameters.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {string} key The keyword.
   * @returns {FlanRuntimeError} The error.
   */
  static functionNoKeyword(name, key) {
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FlanRuntimeError(
      `${subject} takes no keyword argument \`${key}\`.`);
  }

  /**
   * A function called without a keyword argument which one of its keyword
   * parameters requires.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {string} key The keyword.
   * @returns {FlanRuntimeError} The error.
   */
  static functionMissingKeyword(name, key) {
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FlanRuntimeError(
      `${subject} requires the keyword argument \`${key}\`.`);
  }

  /**
   * A function with a rest parameter called with fewer arguments than it
   * takes at least.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} least The fewest arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static functionArgCountAtLeast(name, least, actual) {
    const noun    = (least === 1) ? 'argument' : 'arguments';
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FlanRuntimeError(
      `${subject} takes at least ${least} ${noun}; got ${actual}.`);
  }

  /**
   * A function with optional parameters called with a count of arguments
   * outside the range it takes.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} least The fewest arguments it takes.
   * @param {number} most The most arguments it takes, more than `least`.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static functionArgCountRange(name, least, most, actual) {
    const range   = (most === (least + 1))
      ? `${least} or ${most}`
      : `${least} through ${most}`;
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FlanRuntimeError(
      `${subject} takes ${range} arguments; got ${actual}.`);
  }

  /**
   * A method called with a keyword argument which it does not take.
   *
   * @param {string} name The method's name, as written (without the dot).
   * @param {string} key The keyword.
   * @returns {FlanRuntimeError} The error.
   */
  static methodNoKeyword(name, key) {
    return new FlanRuntimeError(
      `Method \`.${name}()\` takes no keyword argument \`${key}\`.`);
  }

  /**
   * A method called with the wrong number of arguments.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} expected How many arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgCount(name, expected, actual) {
    const noun = (expected === 1) ? 'argument' : 'arguments';

    return new FlanRuntimeError(
      `Method \`.${name}()\` takes ${expected} ${noun}; got ${actual}.`);
  }

  /**
   * An assignment to a name which is not bound to a variable (the binding a
   * mutable declaration, `let`, makes): one which is bound to a value, or to
   * `void`, or not bound at all. A parsed program never makes one (the
   * parser rejects such an assignment); an AST built by other means may.
   *
   * @param {string} name The name, as a program writes a reference to it.
   * @returns {FlanRuntimeError} The error.
   */
  static notAVariable(name) {
    return new FlanRuntimeError(
      `Cannot assign to \`${name}\`: it is not a \`let\` variable.`);
  }

  /**
   * An expression which produced `void`, where a value is required.
   *
   * @param {string} use What the value was for, in words with their
   *   article, such as `a method argument` or `the receiver of a getter
   *   call`.
   * @returns {FlanRuntimeError} The error.
   */
  static voidFor(use) {
    return new FlanRuntimeError(
      `Cannot use an expression which produces \`void\` as ${use}.`);
  }

  /**
   * A method which takes a range of argument counts, called with a count
   * outside it.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} least The fewest arguments it takes.
   * @param {number} most The most arguments it takes, more than `least`.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgCountRange(name, least, most, actual) {
    const range = (most === (least + 1))
      ? `${least} or ${most}`
      : `${least} through ${most}`;

    return new FlanRuntimeError(
      `Method \`.${name}()\` takes ${range} arguments; got ${actual}.`);
  }

  /**
   * A string with an unpaired surrogate, given to be printed as text.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static cannotPrintUnpairedSurrogate() {
    return new FlanRuntimeError(
      'Cannot print a string with an unpaired surrogate.');
  }

  /**
   * A read of an input stream which its source failed, as a host's input
   * does with an I/O error.
   *
   * @param {?string} objectName The stream's name, or `null` if it has none.
   * @param {string} problem What the source said went wrong: for a host's
   *   input, its error code, such as `EIO`.
   * @returns {FlanRuntimeError} The error.
   */
  static inputReadFailed(objectName, problem) {
    const stream = (objectName === null)
      ? 'an input stream'
      : `\`${objectName}\``;

    return new FlanRuntimeError(`Cannot read from ${stream}: ${problem}.`);
  }

  /**
   * A use of a stream which the program has closed: a read of an input
   * stream, or a write to an output stream.
   *
   * @param {?string} objectName The stream's name, or `null` if it has none.
   * @param {boolean} input Whether it is an input stream (read from) rather
   *   than an output stream (written to).
   * @returns {FlanRuntimeError} The error.
   */
  static streamClosed(objectName, input) {
    const kind   = input ? 'an input stream' : 'an output stream';
    const stream = (objectName === null) ? kind : `\`${objectName}\``;
    const verb   = input ? 'read from' : 'write to';

    return new FlanRuntimeError(
      `Cannot ${verb} ${stream}: it is closed.`);
  }

  /**
   * A read of an input of a command-line tool (its input values, a program
   * file, an option file) which the input failed, as a host's input does
   * with an I/O error. The tool names the input before the message.
   *
   * @param {string} problem What the input said went wrong: for a host's
   *   input, its error code, such as `EIO`.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotRead(problem) {
    return new FlanRuntimeError(`Cannot read: ${problem}.`);
  }

  /**
   * A file which a command-line tool cannot open, to read or to write. The
   * tool names the file before the message.
   *
   * @param {?string} [problem] What the host said went wrong: its error code,
   *   such as `ENOENT`; or `null` if it gave none.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotOpenFile(problem = null) {
    return new FlanRuntimeError((problem === null)
      ? 'Cannot open file.'
      : `Cannot open file: ${problem}.`);
  }

  /**
   * An option (print, or a keyword argument) which the chosen format does
   * not take.
   *
   * @param {string} key The option's key.
   * @param {string} format The format's name.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionType}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionNotForFormat(key, format, subject) {
    return new FlanRuntimeError(
      `Cannot use the ${FlanRuntimeError.#optionNoun(subject)}`
      + ` \`${key}\` with the format \`${format}\`.`);
  }

  /**
   * An option (print, or a keyword argument) which another option given
   * excludes.
   *
   * @param {string} key The option's key.
   * @param {string} other The other option, as written in the message (a
   *   key, or a key and its value, such as `toEnd: true`).
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionType}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionWithOption(key, other, subject) {
    return new FlanRuntimeError(
      `Cannot use the ${FlanRuntimeError.#optionNoun(subject)}`
      + ` \`${key}\` with \`${other}\`.`);
  }

  /**
   * An option (print, `--tty`, or a keyword argument) whose value is of the
   * wrong type.
   *
   * @param {string} key The option's key.
   * @param {Array<string>} expectedTypeNames The types the value may have,
   *   one or two.
   * @param {string} actualTypeName The type it has.
   * @param {string} subject What the options are of, which every caller
   *   states: `print` for print options (`fvi`'s and `flan`'s own, and those
   *   checked as a value is printed), `keyword` for a method's keyword
   *   arguments, or another name for another options record read by the
   *   same rules (`tty`, for `--tty`), written as it is, after "The", where
   *   it starts a sentence.
   * @returns {FlanRuntimeError} The error.
   */
  static optionType(key, expectedTypeNames, actualTypeName, subject) {
    const expected = expectedTypeNames.map((n) => `\`${n}\``).join(' or ');

    return new FlanRuntimeError(
      `${FlanRuntimeError.#optionStart(subject)} \`${key}\` must`
      + ` be a value of type ${expected}; got \`${actualTypeName}\`.`);
  }

  /**
   * An option whose value is of the right type and is not one the option
   * takes: a width out of range, or a palette record which is not
   * well-formed.
   *
   * @param {string} key The option's key.
   * @param {string} expected What the value must be, as it reads after
   *   "must be".
   * @param {string} problem What is wrong with the value given, as it reads
   *   after a semicolon or a colon: `got 12` or a palette's problem.
   * @param {string} joiner What joins the two: `;` or `:`.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionType}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionValue(key, expected, problem, joiner, subject) {
    return new FlanRuntimeError(
      `${FlanRuntimeError.#optionStart(subject)} \`${key}\` must`
      + ` be ${expected}${joiner} ${problem}`);
  }

  /**
   * An option (or a keyword argument) whose value is an integer that may
   * not be negative and is: the keyword argument `from` of the search
   * methods. The counterpart of {@link FlanRuntimeError.methodArgNegative}
   * for an option.
   *
   * @param {string} key The option's key.
   * @param {bigint} value The value given.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionType}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionNegative(key, value, subject) {
    return new FlanRuntimeError(
      `${FlanRuntimeError.#optionStart(subject)} \`${key}\` must not`
      + ` be negative; got \`${value}\`.`);
  }

  /**
   * A palette which names `border`, to print by at no width limit: a border
   * is drawn at the output width.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static printBorderNeedsWidth() {
    return new FlanRuntimeError(
      'Cannot use a `border` palette entry without a print option `width`'
      + ' of a number of columns.');
  }

  /**
   * A `color` option's name (a color depth, or one of the names beside the
   * depths) which is not one there is.
   *
   * @param {string} name The name given.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionType}).
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintColor(name, subject) {
    return new FlanRuntimeError(
      `Unknown ${FlanRuntimeError.#subjectWord(subject)}color:`
      + ` \`${name}\`.`);
  }

  /**
   * A print width given as a symbol which is not the one there is.
   *
   * @param {string} name The name given.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionType}).
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintWidth(name, subject) {
    return new FlanRuntimeError(
      `Unknown ${FlanRuntimeError.#subjectWord(subject)}width:`
      + ` \`${name}\`.`);
  }

  /**
   * A print format which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintFormat(name) {
    return new FlanRuntimeError(`Unknown print format: \`${name}\`.`);
  }

  /**
   * A print layout which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintLayout(name) {
    return new FlanRuntimeError(`Unknown print layout: \`${name}\`.`);
  }

  /**
   * An option (print, `--tty`, or a keyword argument) which is not one there
   * is.
   *
   * @param {string} key The key given.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionType}).
   * @returns {FlanRuntimeError} The error.
   */
  static unknownOption(key, subject) {
    return new FlanRuntimeError(
      `Unknown ${FlanRuntimeError.#optionNoun(subject)}: \`${key}\`.`);
  }

  /**
   * A way for `string` input to split into strings, for the data format
   * `string`'s `read`, which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownReadSplit(name) {
    return new FlanRuntimeError(`Unknown read split: \`${name}\`.`);
  }

  /**
   * A call of a breaker's `break` after the evaluation which made it has
   * finished, so there is no evaluation left for it to end. The wording
   * follows the name the breaker is bound to, and that alone: a `return`
   * names its function call, a `break` or `continue` its loop (whichever
   * form made it), `exit` (a vat's exit breaker) the program, and any other
   * breaker its `block` (which a named `break` ends).
   *
   * @param {?string} [name] The name the breaker is bound to (e.g. `break
   *   return`), or `null` (the default) if unknown.
   * @returns {FlanRuntimeError} The error.
   */
  static breakerFinished(name = null) {
    switch (name) {
      case 'break return': {
        return new FlanRuntimeError(
          'Cannot return: its function call has finished.');
      }

      case 'break break': {
        return new FlanRuntimeError(
          'Cannot `break`: its loop has finished.');
      }

      case 'break continue': {
        return new FlanRuntimeError(
          'Cannot `continue`: its loop has finished.');
      }

      case 'exit': {
        return new FlanRuntimeError(
          'Cannot exit: the program has finished.');
      }

      default: {
        return new FlanRuntimeError(
          'Cannot `break`: its block has finished.');
      }
    }
  }

  /**
   * A method argument which is not an object of the class the method needs
   * (as a data format's `read` and `write` need a stream).
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index Which argument (1-based).
   * @param {string} className The name of the class it must be of.
   * @param {string} actualTypeName The type the argument has.
   * @param {?string} actualClassName The name of its class, if it is an
   *   object, else `null`.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgClass(
      name, index, className, actualTypeName, actualClassName) {
    const got = (actualClassName === null)
      ? `a value of type \`${actualTypeName}\``
      : `an object of class \`${actualClassName}\``;

    return new FlanRuntimeError(
      `Argument ${index} of \`.${name}()\` must be an object of class`
      + ` \`${className}\`; got ${got}.`,
      { arg: { method: name, index } });
  }

  /**
   * A result of the function given to a method (as to `map`) which is not
   * what the method needs of it.
   *
   * @param {string} name The method name, without the dot.
   * @param {string} expected What the result must be, in words with their
   *   article, such as ``an `int` from 0 to 255``.
   * @param {string} got What it was instead, in words, such as `` `void` ``
   *   or `` `string` ``.
   * @returns {FlanRuntimeError} The error.
   */
  static methodFunctionResult(name, expected, got) {
    return new FlanRuntimeError(
      `The result of the function given to \`.${name}()\` must be`
      + ` ${expected}; got ${got}.`);
  }

  /**
   * A method argument which is an integer less than 0, where the method
   * takes a count or an index.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {bigint} value The argument's value.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgNegative(name, index, value) {
    return new FlanRuntimeError(
      `Argument ${index} of \`.${name}()\` must not be negative; got`
      + ` \`${value}\`.`,
      { arg: { method: name, index } });
  }

  /**
   * A method argument which is an integer outside the range the method
   * takes (as an exit status must be from 0 to 255).
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {bigint} least The least value it may have.
   * @param {bigint} most The greatest value it may have.
   * @param {bigint} value The argument's value.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgRange(name, index, least, most, value) {
    return new FlanRuntimeError(
      `Argument ${index} of \`.${name}()\` must be from ${least} to ${most};`
      + ` got \`${value}\`.`,
      { arg: { method: name, index } });
  }

  /**
   * A method argument, an array, which has a hole where the method takes
   * only elements (as a sequence to search for).
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {number} holeIndex The index of the argument's first hole.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgHole(name, index, holeIndex) {
    return new FlanRuntimeError(
      `Argument ${index} of \`.${name}()\` must not have holes; index`
      + ` ${holeIndex} is a hole.`,
      { arg: { method: name, index } });
  }

  /**
   * A method argument of the right type which is not a value the method
   * takes in that place, such as a `string` of more than one code point
   * where one code point is wanted.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {string} expected What the argument must be, as it reads after
   *   "must be" (e.g. ``a one-code-point `string` ``).
   * @param {string} got What it is, as it reads after "got".
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgValue(name, index, expected, got) {
    return new FlanRuntimeError(
      `Argument ${index} of \`.${name}()\` must be ${expected}; got ${got}.`,
      { arg: { method: name, index } });
  }

  /**
   * A method argument of the right type which is not well-formed as what
   * the method takes in that place, where what is wrong with it is a
   * problem of its own, such as a palette record with a color which is not
   * a color: the counterpart of {@link FlanRuntimeError.optionValue}
   * with a `:` for an argument.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {string} expected What the argument must be, as it reads after
   *   "must be" (e.g. `a palette record`).
   * @param {string} problem What is wrong with it, as a sentence of its
   *   own (e.g. an argument error's message).
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgProblem(name, index, expected, problem) {
    return new FlanRuntimeError(
      `Argument ${index} of \`.${name}()\` must be ${expected}: ${problem}`,
      { arg: { method: name, index } });
  }

  /**
   * A method argument of the wrong type.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {string|Array<string>} expectedTypeNames The type the argument
   *   must have, or the types it may have, given joined by `or`.
   * @param {string} actualTypeName The type it has.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgType(name, index, expectedTypeNames, actualTypeName) {
    const expected = (typeof expectedTypeNames === 'string')
      ? [expectedTypeNames]
      : expectedTypeNames;
    const types    = expected.map((t) => `\`${t}\``).join(' or ');

    return new FlanRuntimeError(
      `Argument ${index} of \`.${name}()\` must be a value of type ${types};`
      + ` got \`${actualTypeName}\`.`,
      { arg: { method: name, index } });
  }

  /**
   * A method which takes its arguments in pairs, called with an odd number of
   * them (other than one, for a method which also takes one alone).
   *
   * @param {string} name The method name, without the dot.
   * @param {number} actual How many arguments it was given.
   * @param {boolean} [single] Whether the method also takes one argument
   *   alone. Default `false`.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgsUnpaired(name, actual, single = false) {
    const takes = single
      ? 'one argument or an even number of them'
      : 'an even number of arguments';

    return new FlanRuntimeError(
      `Method \`.${name}()\` takes ${takes}; got ${actual}.`);
  }

  /**
   * A record key which is not present.
   *
   * @param {string} key The key.
   * @returns {FlanRuntimeError} The error.
   */
  static noSuchKey(key) {
    return new FlanRuntimeError(`No such key: \`${key}\`.`);
  }

  /**
   * A call of a value whose type does not have the method `op ()`.
   *
   * @param {string} typeName The value's type name.
   * @returns {FlanRuntimeError} The error.
   */
  static notCallable(typeName) {
    return new FlanRuntimeError(`Cannot call a value of type \`${typeName}\`.`);
  }

  /**
   * A getter call, a method call, a bracket form, or a call whose receiver
   * is an object which does not have the method the form calls. Which
   * methods an object has is a matter of the object and not of its type, so
   * the message names the object, if it has a name, and the method.
   *
   * @param {string} kind What was applied: `getter`, `method`, `bracket`,
   *   `slice`, or `call`.
   * @param {?string} objectName The object's name, or `null` if it has
   *   none.
   * @param {?string} name For a getter call and a method call, the name as
   *   written, as a message writes it; for a slice form, the method's name
   *   (`op [..]` or `op [..!]`); otherwise `null`.
   * @returns {FlanRuntimeError} The error.
   */
  static objectLacksMethod(kind, objectName, name) {
    // With a name: the object, and then what it lacks. With none: "an
    // object which" lacks it.
    const [object, lacks] = (objectName === null)
      ? ['an object', ' which has']
      : [`\`${objectName}\``, ': it has'];

    switch (kind) {
      case 'getter': {
        return new FlanRuntimeError(
          `Cannot get \`.${name}\` of ${object}${lacks} no such getter.`);
      }

      case 'bracket': {
        return new FlanRuntimeError(
          `Cannot index ${object}${lacks} no method \`op []\`.`);
      }

      case 'call': {
        return new FlanRuntimeError(
          `Cannot call ${object}${lacks} no method \`op ()\`.`);
      }

      case 'slice': {
        return new FlanRuntimeError(
          `Cannot slice ${object}${lacks} no method \`${name}\`.`);
      }

      default: {
        return new FlanRuntimeError(
          `Cannot call \`.${name}()\` on ${object}${lacks} no such method.`);
      }
    }
  }

  /**
   * A slice form on a value whose type has no slice form.
   *
   * @param {string} typeName The value's type name.
   * @returns {FlanRuntimeError} The error.
   */
  static notSliceable(typeName) {
    return new FlanRuntimeError(
      `Cannot slice a value of type \`${typeName}\`.`);
  }

  /**
   * A slice's end which is less than its start.
   *
   * @param {string} name The method name (`op [..]` or `op [..!]`).
   * @param {bigint} start The start.
   * @param {bigint} end The end.
   * @returns {FlanRuntimeError} The error.
   */
  static sliceEndBeforeStart(name, start, end) {
    return new FlanRuntimeError(
      `Slice end must not be less than its start (\`${start}\`); got`
      + ` \`${end}\`.`,
      { arg: { method: name, index: 2 } });
  }

  /**
   * A slice's start or end which is not an `int`.
   *
   * @param {string} name The method name (`op [..]` or `op [..!]`).
   * @param {number} index Which bound: 1 for the start, 2 for the end.
   * @param {string} typeName The bound's type name.
   * @returns {FlanRuntimeError} The error.
   */
  static sliceNotInt(name, index, typeName) {
    const which = (index === 1) ? 'start' : 'end';

    return new FlanRuntimeError(
      `Slice ${which} must be an \`int\`; got a value of type`
      + ` \`${typeName}\`.`,
      { arg: { method: name, index } });
  }

  /**
   * A slice's start which is negative.
   *
   * @param {string} name The method name (`op [..]` or `op [..!]`).
   * @param {bigint} start The start.
   * @returns {FlanRuntimeError} The error.
   */
  static sliceStartNegative(name, start) {
    return new FlanRuntimeError(
      `Slice start must not be negative; got \`${start}\`.`,
      { arg: { method: name, index: 1 } });
  }

  /**
   * A bracket-form access on a value whose type has no bracket form.
   *
   * @param {string} typeName The value's type name.
   * @returns {FlanRuntimeError} The error.
   */
  static notIndexable(typeName) {
    return new FlanRuntimeError(`Cannot index a value of type \`${typeName}\`.`);
  }

  /**
   * A bracket-form key on a record which is neither a symbol nor a string.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FlanRuntimeError} The error.
   */
  static recordKeyWrongType(keyTypeName) {
    return new FlanRuntimeError(`Record key must be a \`symbol\` or \`string\`; got a value of type \`${keyTypeName}\`.`);
  }

  /**
   * A hash algorithm name which Flan does not define.
   *
   * @param {string} name The algorithm name.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownHashAlgorithm(name) {
    return new FlanRuntimeError(`Unknown hash algorithm: \`${name}\`.`);
  }

  /**
   * A variable reference whose name is not bound in the environment the
   * expression is evaluated in.
   *
   * @param {string} reference The reference, as a program writes it: the
   *   name, or the `#ident("<name>")` form for a name which is not written
   *   as a variable by itself.
   * @returns {FlanRuntimeError} The error.
   */
  static unboundVariable(reference) {
    const hint = FlanRuntimeError.importHintOf(reference);

    return new FlanRuntimeError(`Unbound variable: \`${reference}\`${hint}.`);
  }

  /**
   * Gets the hint an unbound variable's error gives for a name which was
   * once bound in every program's global environment, and is now imported:
   * how to import it, to add to the message just before its final period.
   *
   * @param {string} name The name.
   * @returns {string} The hint, beginning with `; `, or `''` for a name
   *   which is not one of those.
   */
  static importHintOf(name) {
    switch (name) {
      case 'args':
      case 'argv':
      case 'env':
      case 'exit':
      case 'fileSystem':
      case 'iota':
      case 'stderr':
      case 'stdin':
      case 'stdout':
      case 'terminal': {
        return `; import it with \`import { ${name} } from cap:\``;
      }

      case 'intrinsics': {
        return '; import it with `import { intrinsics } from core:intrinsics`';
      }

      case 'core': {
        return '; import what is used from a `core:` source, such as'
          + ' `import { json } from core:dataFormats`';
      }

      case 'globals': {
        return '; import `args`, `argv`, or `env` from `cap:`';
      }

      default: {
        return '';
      }
    }
  }

  /**
   * A getter call whose getter the value's type does not have.
   *
   * @param {string} name The name in the getter call, without the dot.
   * @param {string} typeName The value's type name.
   * @returns {FlanRuntimeError} The error.
   */
  static unsupportedGetter(name, typeName) {
    return new FlanRuntimeError(`Cannot get \`.${name}\` of a value of type \`${typeName}\`.`);
  }

  /**
   * A method which the value's type does not have.
   *
   * @param {string} name The method name, without the dot.
   * @param {string} typeName The value's type name.
   * @returns {FlanRuntimeError} The error.
   */
  static unsupportedMethod(name, typeName) {
    return new FlanRuntimeError(`Cannot call \`.${name}()\` on a value of type \`${typeName}\`.`);
  }

  /**
   * Gets an error with the given span: the error itself if it has a span
   * already (the span of where it arose, which no outer part replaces) or if
   * there is no span to give it, or if it is not a runtime error; and
   * otherwise a new one with the same message, the span, and the error as
   * its `cause`.
   *
   * @param {*} error The error.
   * @param {?ErrorSpan} span The span, or `null` for none.
   * @returns {*} The error to throw.
   */
  static withSpan(error, span) {
    if ((span === null) || !(error instanceof FlanRuntimeError)
        || (error.span !== null) || (error.value !== null)) {
      // An error which carries a Flan `Error` has its location from the
      // error's stack, or none if the stack is empty.
      return error;
    }

    return new FlanRuntimeError(error.catalogMessage,
      { cause: error, span, problem: error.problem, value: error.value });
  }

  /**
   * Describes a value by its type, or by its class if it is an object, as a
   * message names a value it does not show: `a value of type \`<type>\``, or
   * `an object of class \`<class>\``.
   *
   * @param {string} typeName The value's type name.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @returns {string} The description.
   */
  static #describeValue(typeName, className) {
    return (className === null)
      ? `a value of type \`${typeName}\``
      : `an object of class \`${className}\``;
  }

  /**
   * Gets the location a message begins with, for a span:
   * `<path>@<start>+<length>`, or as much of that as the span has (no
   * `+<length>` for a length which is absent or `0`), or `null` if it has
   * neither a path nor a start.
   *
   * @param {ErrorSpan} span The span.
   * @returns {?string} The location, or `null` for none.
   */
  static #locationOf(span) {
    const path   = span.path ?? null;
    const start  = span.start ?? null;
    const length = span.length ?? 0;

    if (start === null) {
      return path;
    }

    const where = `${path ?? ''}@${start}`;

    return (length > 0) ? `${where}+${length}` : where;
  }

  /**
   * Gets the start of a message about one option of an options record:
   * `Print option` for print options, `Keyword argument` for a method's
   * keyword arguments; for another subject, `The <subject> option`, the
   * subject being a name which is written as it is.
   *
   * @param {string} subject What the options are of.
   * @returns {string} The start of the message.
   */
  static #optionStart(subject) {
    switch (subject) {
      case 'keyword': {
        return 'Keyword argument';
      }

      case 'print': {
        return 'Print option';
      }

      default: {
        return `The ${subject} option`;
      }
    }
  }

  /**
   * Gets what an option is called, after "the", for what the options are of
   * (see {@link FlanRuntimeError.optionType}): `keyword argument` for
   * a method's keyword arguments, and otherwise `<subject> option`.
   *
   * @param {string} subject What the options are of.
   * @returns {string} The noun phrase.
   */
  static #optionNoun(subject) {
    return (subject === 'keyword') ? 'keyword argument' : `${subject} option`;
  }

  /**
   * Gets the word naming what the options are of, as it reads before a noun
   * such as "color", with a space after it; or nothing for a method's keyword
   * arguments, which are not named so.
   *
   * @param {string} subject What the options are of.
   * @returns {string} The word and a space, or the empty string.
   */
  static #subjectWord(subject) {
    return (subject === 'keyword') ? '' : `${subject} `;
  }


  static {
    Object.freeze(this);
  }
}
