import { FabrivalError } from '#x/FabrivalError';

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
export class FabrivalRuntimeError extends FabrivalError {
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
   * @type {?string} For a mismatch of shapes in an intra-type comparison,
   * the message without its place in the compared values; and otherwise
   * `null`. See {@link FabrivalRuntimeError.inComparedPart}.
   */
  #mismatchMessage;

  /**
   * @type {string} For a mismatch of shapes, where in the compared values it
   * was found, as a path of steps (`[1]`, `[@a]`, `.payload`), or `''` at
   * the top. Unused otherwise.
   */
  #mismatchPath;

  /**
   * Constructs an instance. Use the static factories rather than calling
   * this directly.
   *
   * @param {string} message The message, without any location.
   * @param {{ cause?: *, span?: ?ErrorSpan, arg?: ?ErrorArg,
   *   mismatch?: ?{ message: string, path: string } }} [options] Options:
   *   the error's `cause`, if any; its `span`, or `null` (the default) for
   *   none; the method `argument` it is about, or `null` (the default) for
   *   none; and, for a mismatch of shapes in an intra-type comparison, its
   *   message without the place and the place's path (see
   *   {@link FabrivalRuntimeError.inComparedPart}), or `null` (the default)
   *   for an error of another kind.
   */
  constructor(message, options = {}) {
    const { span = null, arg = null, mismatch = null, ...rest } = options;
    const location = (span === null)
      ? null
      : FabrivalRuntimeError.#locationOf(span);

    super((location === null) ? message : `${location}: ${message}`, rest);

    this.#catalogMessage = message;
    this.#span           = (span === null) ? null : Object.freeze({ ...span });
    this.#arg            =
      (arg === null) ? null : Object.freeze({ ...arg });
    this.#mismatchMessage = (mismatch === null) ? null : mismatch.message;
    this.#mismatchPath    = (mismatch === null) ? '' : mismatch.path;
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
  static NAME = 'FabrivalRuntimeError';

  /** @type {string} The name of the intrinsic a template calls. */
  static #INTERPOLATE = 'interpolate';

  /**
   * An array index that lands on a hole.
   *
   * @param {bigint|number} index The index.
   * @returns {FabrivalRuntimeError} The error.
   */
  static indexIsHole(index) {
    return new FabrivalRuntimeError(`Cannot get index ${index}: it is a hole.`);
  }

  /**
   * A bracket-form key on an indexable value which is not an `int`.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static indexNotInt(keyTypeName) {
    return new FabrivalRuntimeError(`Index must be an \`int\`; got a value of type \`${keyTypeName}\`.`);
  }

  /**
   * An index outside `0 <= index < length`.
   *
   * @param {bigint|number} index The index.
   * @param {number} length The length of the thing being indexed.
   * @returns {FabrivalRuntimeError} The error.
   */
  static indexOutOfRange(index, length) {
    return new FabrivalRuntimeError(`Index ${index} out of range (length ${length}).`);
  }

  /**
   * A construction of an array longer than this implementation can hold, as
   * a hole count can make one: an implementation limit, not a rule of Flan.
   *
   * @param {number} max The most elements an array can hold.
   * @returns {FabrivalRuntimeError} The error.
   */
  static arrayTooLong(max) {
    return new FabrivalRuntimeError(`Array too long: more than ${max} elements.`);
  }

  /**
   * An arithmetic operation on values of two types.
   *
   * @param {string} verb What the operation does, as a verb: `add`,
   *   `subtract`, `multiply`, `divide`, `take the remainder of`, and so on.
   * @param {string} first The type name of the first value.
   * @param {string} second The type name of the second value.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCombineTypes(verb, first, second) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotConvert(typeName, className, target) {
    return new FabrivalRuntimeError(
      `Cannot convert ${FabrivalRuntimeError.#describeValue(typeName, className)}`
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotConvertExactly(what, target, why) {
    return new FabrivalRuntimeError(
      `Cannot convert ${what} to \`${target}\`: ${why}.`);
  }

  /**
   * The right-hand side of a coercion, `x as T`, which is neither a type's
   * `symbol` nor a class.
   *
   * @param {string} typeName The type name of what was given.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @returns {FabrivalRuntimeError} The error, about the coercion method's
   *   second argument.
   */
  static coercionTypeWanted(typeName, className) {
    return new FabrivalRuntimeError(
      'The type of an `as` must be a type\'s `symbol` or a class; got'
      + ` ${FabrivalRuntimeError.#describeValue(typeName, className)}.`,
      { arg: { method: 'infix as', index: 2 } });
  }

  /**
   * The right-hand side of a coercion, `x as T`, which is a `symbol` naming
   * no type.
   *
   * @param {string} name The symbol's name.
   * @returns {FabrivalRuntimeError} The error, about the coercion method's
   *   second argument.
   */
  static coercionUnknownType(name) {
    return new FabrivalRuntimeError(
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
    if (!(error instanceof FabrivalRuntimeError)
        || (error.arg !== null) || (error.span !== null)) {
      return error;
    }

    return new FabrivalRuntimeError(error.catalogMessage,
      { cause: error, arg: { method, index } });
  }

  /**
   * A template's call of the intrinsic `interpolate` with a count of pieces
   * which is not one more than its count of holes: possible only in an AST
   * made otherwise than by parsing.
   *
   * @param {number} pieceCount How many literal pieces there are.
   * @param {number} holeCount How many holes there are.
   * @returns {FabrivalRuntimeError} The error, about the first argument.
   */
  static templateHoleCount(pieceCount, holeCount) {
    return new FabrivalRuntimeError(
      `Method \`.${FabrivalRuntimeError.#INTERPOLATE}()\` needs one more piece`
      + ` than holes; got ${pieceCount} and ${holeCount}.`,
      { arg: { method: FabrivalRuntimeError.#INTERPOLATE, index: 1 } });
  }

  /**
   * A template hole with a keyword argument its directive (or, with none,
   * the default rendering) does not take.
   *
   * @param {?string} directive The hole's directive name, or `null` for none.
   * @param {string} key The keyword.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FabrivalRuntimeError} The error, about that argument.
   */
  static templateKeyword(directive, key, index) {
    const what = (directive === null)
      ? 'A template hole without a directive'
      : `Template directive \`${directive}\``;

    return new FabrivalRuntimeError(
      `${what} takes no keyword argument \`${key}\`.`,
      { arg: { method: FabrivalRuntimeError.#INTERPOLATE, index } });
  }

  /**
   * A template hole's `maxWidth` which is less than its `minWidth`.
   *
   * @param {bigint} max The `maxWidth`.
   * @param {bigint} min The `minWidth`.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FabrivalRuntimeError} The error, about that argument.
   */
  static templateMaxBelowMin(max, min, index) {
    return new FabrivalRuntimeError(
      `Keyword argument \`maxWidth\` must not be less than \`minWidth\``
      + ` (\`${min}\`); got \`${max}\`.`,
      { arg: { method: FabrivalRuntimeError.#INTERPOLATE, index } });
  }

  /**
   * A template hole with the directive `quote` whose value is not a
   * `string`.
   *
   * @param {string} typeName The value's type name.
   * @param {?string} className The name of its class, if it is an object,
   *   else `null`.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FabrivalRuntimeError} The error, about that argument.
   */
  static templateQuoteNotString(typeName, className, index) {
    return new FabrivalRuntimeError(
      'Template directive `quote` needs a `string`; got'
      + ` ${FabrivalRuntimeError.#describeValue(typeName, className)}.`,
      { arg: { method: FabrivalRuntimeError.#INTERPOLATE, index } });
  }

  /**
   * A template hole whose directive name names no directive.
   *
   * @param {string} name The name.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FabrivalRuntimeError} The error, about that argument.
   */
  static templateUnknownDirective(name, index) {
    return new FabrivalRuntimeError(
      `Unknown template directive: \`${name}\`.`,
      { arg: { method: FabrivalRuntimeError.#INTERPOLATE, index } });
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static coercionWrongResult(methodName, target, typeName, className) {
    return new FabrivalRuntimeError(
      `The method ${methodName} converting to ${target} produced`
      + ` ${FabrivalRuntimeError.#describeValue(typeName, className)}.`);
  }

  /**
   * A division whose divisor is zero.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static divisionByZero() {
    return new FabrivalRuntimeError('Division by zero.');
  }

  /**
   * An exponentiation of an `int` whose exponent is negative, whose result
   * an `int` cannot hold.
   *
   * @param {string} exponent The exponent, as it is written.
   * @returns {FabrivalRuntimeError} The error.
   */
  static negativeExponent(exponent) {
    return new FabrivalRuntimeError(
      `Exponent must not be negative; got \`${exponent}\`.`);
  }

  /**
   * An `int` result whose magnitude has more bits than this implementation's
   * integers can: an implementation limit, as for a literal (see
   * `FabrivalSyntaxError.intTooLarge()`, whose text this is).
   *
   * @param {number} max The most bits an integer's magnitude can have.
   * @returns {FabrivalRuntimeError} The error.
   */
  static intTooLarge(max) {
    return new FabrivalRuntimeError(`\`int\` too large: more than ${max} bits.`);
  }

  /**
   * An intra-type comparison of two objects of different classes.
   *
   * @param {string} first The first object's class name.
   * @param {string} second The second object's class name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCompareClasses(first, second) {
    return FabrivalRuntimeError.#mismatch(
      `Cannot compare objects of different classes: \`${first}\`, \`${second}\`.`);
  }

  /**
   * An intra-type comparison of two records of different key sets.
   *
   * @param {string} key A key which only one of the two records has.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCompareKeySets(key) {
    return FabrivalRuntimeError.#mismatch(
      `Cannot compare records of different keys: only one has \`${key}\`.`);
  }

  /**
   * An intra-type comparison of two arrays of different lengths.
   *
   * @param {number} first The first array's length.
   * @param {number} second The second array's length.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCompareLengths(first, second) {
    return FabrivalRuntimeError.#mismatch(
      `Cannot compare arrays of different lengths: ${first}, ${second}.`);
  }

  /**
   * An intra-type comparison of two instances of different tags.
   *
   * @param {string} first The first instance's tag.
   * @param {string} second The second instance's tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCompareTags(first, second) {
    return FabrivalRuntimeError.#mismatch(
      `Cannot compare instances of different tags: \`${first}\`, \`${second}\`.`);
  }

  /**
   * An intra-type comparison of values of two types.
   *
   * @param {string} first The type name of the first value.
   * @param {string} second The type name of the second value.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCompareTypes(first, second) {
    return FabrivalRuntimeError.#mismatch(
      `Cannot compare values of different types: \`${first}\`, \`${second}\`.`);
  }

  /**
   * An intra-type comparison of two quants of different units.
   *
   * @param {string} first The first quant's unit.
   * @param {string} second The second quant's unit.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCompareUnits(first, second) {
    return FabrivalRuntimeError.#mismatch(
      `Cannot compare quants of different units: \`${first}\`, \`${second}\`.`);
  }

  /**
   * Values whose comparison for equality goes deeper than is compared: an
   * implementation limit, not a rule of the data model.
   *
   * @param {number} max The most levels a comparison goes through.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotCompareTooDeep(max) {
    return new FabrivalRuntimeError(
      `Cannot compare the values: nesting too deep: more than ${max} levels.`);
  }

  /**
   * A value nested deeper than the format being written is read: an
   * implementation limit on the formats, not a rule of the data model.
   *
   * @param {number} max The most levels the format's reader takes.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotWriteTooDeep(max) {
    return new FabrivalRuntimeError(
      `Cannot write the value: nesting too deep: more than ${max} levels.`);
  }

  /**
   * A value whose written text would be longer than this implementation can
   * hold as one string: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotWriteTooLong(max) {
    return new FabrivalRuntimeError(
      `Cannot write the value: its text would be more than ${max} UTF-16 code units.`);
  }

  /**
   * Text, read as one string (a whole input, one of its lines, or a
   * program), which is longer than this implementation can hold as one: an
   * implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @returns {FabrivalRuntimeError} The error.
   */
  static textTooLong(max) {
    return new FabrivalRuntimeError(`Text too long: more than ${max} UTF-16 code units.`);
  }

  /**
   * The arguments of a call given as one array (an `Apply`), where that array
   * has a hole: an argument is a value, and a hole is never made one.
   *
   * @param {number} index The index of the array's first hole.
   * @returns {FabrivalRuntimeError} The error.
   */
  static argsHaveHole(index) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static partWrongType(partName, expectedTypeNames, actualTypeName) {
    const name     = partName[0].toUpperCase() + partName.slice(1);
    const expected = (typeof expectedTypeNames === 'string')
      ? [expectedTypeNames]
      : expectedTypeNames;
    const types    = expected.map((t) => `\`${t}\``).join(' or ');

    return new FabrivalRuntimeError(
      `${name} must be a value of type ${types}; got \`${actualTypeName}\`.`);
  }

  /**
   * An instance under one of the standard instance tags whose payload is not
   * one the tag takes, and so has no FVJ1 state.
   *
   * @param {StandardPayloadProblem} problem The problem.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1BadPayload(problem) {
    return new FabrivalRuntimeError(
      `Cannot write an instance tagged \`${problem.tag}\` as FVJ1: `
        + problem.detail);
  }

  /**
   * An instance whose tag is one of the FVJ1 standard types that stand for
   * another of this implementation's types (`Bytes@1`, for a `blob`), and so
   * cannot be written as an instance.
   *
   * @param {string} tag The tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1TagIsStandardType(tag) {
    return new FabrivalRuntimeError(
      `Cannot write an instance tagged \`${tag}\` as FVJ1: the tag conflicts`
        + ' with an FVJ1 standard type.');
  }

  /**
   * An instance whose tag is the FVJ1 tag of one of the standard quant units
   * (`EpochDay@1`, for `epochDay`), which FVJ1 gives to a `quant`, and so
   * cannot be written as an instance.
   *
   * @param {string} tag The tag.
   * @param {string} unit The unit whose tag it is.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1TagIsQuantForm(tag, unit) {
    return new FabrivalRuntimeError(
      `Cannot write an instance tagged \`${tag}\` as FVJ1: the tag is FVJ1's`
        + ` form of a \`quant\`, written \`#quant[${unit}: <int>]\`.`);
  }

  /**
   * A `quant` whose unit is not one of the standard quant units, and so has no
   * FVJ1 form.
   *
   * @param {string} unit The unit.
   * @param {ReadonlyArray<string>} units The standard quant units.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1QuantUnitNotEncodable(unit, units) {
    const quoted = units.map((u) => `\`${u}\``);
    const list   = `${quoted.slice(0, -1).join(', ')}, and ${quoted.at(-1)}`;

    return new FabrivalRuntimeError(
      `Cannot write a \`quant\` with the unit \`${unit}\` as FVJ1: FVJ1 has`
        + ` a form only for ${list}.`);
  }

  /**
   * A `quant` under one of the standard quant units whose value is not an
   * `int`, and so has no FVJ1 form.
   *
   * @param {string} unit The unit.
   * @param {string} typeName The type of the value.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1QuantValueNotInt(unit, typeName) {
    return new FabrivalRuntimeError(
      `Cannot write a \`quant\` with the unit \`${unit}\` as FVJ1: expected`
        + ` a value of type \`int\`; got \`${typeName}\`.`);
  }

  /**
   * An instance whose tag does not fit the type tag syntax
   * (`(<prefix>.)*<name>@<version>`), and so cannot be written as FVJ1.
   *
   * @param {string} tag The tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1TagNotEncodable(tag) {
    return new FabrivalRuntimeError(
      `Cannot write the instance tag \`${tag}\` as FVJ1.`);
  }

  /**
   * A hash whose algorithm tag does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVJ1.
   *
   * @param {string} tag The tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1HashTagNotEncodable(tag) {
    return new FabrivalRuntimeError(
      `Cannot write the hash tag \`${tag}\` as FVJ1.`);
  }

  /**
   * A hash whose algorithm tag does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVAL1.
   *
   * @param {string} tag The tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fval1HashTagNotWritable(tag) {
    return new FabrivalRuntimeError(
      `Cannot write the hash tag \`${tag}\` as FVAL1.`);
  }

  /**
   * A `quant` whose unit does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVAL1.
   *
   * @param {string} unit The unit.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fval1QuantUnitNotWritable(unit) {
    return new FabrivalRuntimeError(
      `Cannot write the quant unit \`${unit}\` as FVAL1.`);
  }

  /**
   * An instance whose tag does not fit the type tag syntax
   * (`(<prefix>.)*<name>@<version>`), and so cannot be written as FVAL1. A
   * runtime value, such as `globals` (tagged `core.Globals`), gets this error.
   *
   * @param {string} tag The tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fval1InstanceTagNotWritable(tag) {
    return new FabrivalRuntimeError(
      `Cannot write the instance tag \`${tag}\` as FVAL1.`);
  }

  /**
   * A value of a type FVAL1 has no form for.
   *
   * @param {string} typeName The type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fval1CannotWriteType(typeName) {
    return new FabrivalRuntimeError(
      `Cannot write a value of type \`${typeName}\` as FVAL1.`);
  }

  /**
   * A value of a type FVJ1 has no form for.
   *
   * @param {string} typeName The type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1CannotWriteType(typeName) {
    return new FabrivalRuntimeError(
      `Cannot write a value of type \`${typeName}\` as FVJ1.`);
  }

  /**
   * A value which a hash algorithm does not hash, because the algorithm is
   * not defined for values of its type (as `sha256` is defined only for
   * `blob`).
   *
   * @param {string} typeName The type of the value given.
   * @param {string} name The algorithm name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotHashType(typeName, name) {
    return new FabrivalRuntimeError(
      `Cannot hash a value of type \`${typeName}\` with \`${name}\`.`);
  }

  /**
   * A value of a type JSON has no form for, for which the JSON writer therefore
   * throws this error rather than converting the value. Death before confusion!
   *
   * @param {string} typeName The type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static jsonCannotWriteType(typeName) {
    return new FabrivalRuntimeError(
      `Cannot write a value of type \`${typeName}\` as JSON.`);
  }

  /**
   * A float JSON has no number for (NaN or an infinity), for which the JSON
   * writer therefore throws this error rather than converting the float.
   *
   * @param {string} text The float's text, as Flan writes it.
   * @returns {FabrivalRuntimeError} The error.
   */
  static jsonCannotWriteFloat(text) {
    return new FabrivalRuntimeError(
      `Cannot write the float \`${text}\` as JSON.`);
  }

  /**
   * An array with holes, which JSON has no form for.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static jsonCannotWriteHoles() {
    return new FabrivalRuntimeError('Cannot write an array with holes as JSON.');
  }

  /**
   * A function called with the wrong number of arguments.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} expected How many arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static functionArgCount(name, expected, actual) {
    const noun    = (expected === 1) ? 'argument' : 'arguments';
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FabrivalRuntimeError(
      `${subject} takes ${expected} ${noun}; got ${actual}.`);
  }

  /**
   * A function called with a keyword argument which is not one of its
   * keyword parameters.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {string} key The keyword.
   * @returns {FabrivalRuntimeError} The error.
   */
  static functionNoKeyword(name, key) {
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FabrivalRuntimeError(
      `${subject} takes no keyword argument \`${key}\`.`);
  }

  /**
   * A function called without a keyword argument which one of its keyword
   * parameters requires.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {string} key The keyword.
   * @returns {FabrivalRuntimeError} The error.
   */
  static functionMissingKeyword(name, key) {
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FabrivalRuntimeError(
      `${subject} requires the keyword argument \`${key}\`.`);
  }

  /**
   * A function with a rest parameter called with fewer arguments than it
   * takes at least.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} least The fewest arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static functionArgCountAtLeast(name, least, actual) {
    const noun    = (least === 1) ? 'argument' : 'arguments';
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static functionArgCountRange(name, least, most, actual) {
    const range   = (most === (least + 1))
      ? `${least} or ${most}`
      : `${least} through ${most}`;
    const subject = (name === null) ? 'Function' : `Function \`${name}\``;

    return new FabrivalRuntimeError(
      `${subject} takes ${range} arguments; got ${actual}.`);
  }

  /**
   * A method called with a keyword argument which it does not take.
   *
   * @param {string} name The method's name, as written (without the dot).
   * @param {string} key The keyword.
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodNoKeyword(name, key) {
    return new FabrivalRuntimeError(
      `Method \`.${name}()\` takes no keyword argument \`${key}\`.`);
  }

  /**
   * A method called with the wrong number of arguments.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} expected How many arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgCount(name, expected, actual) {
    const noun = (expected === 1) ? 'argument' : 'arguments';

    return new FabrivalRuntimeError(
      `Method \`.${name}()\` takes ${expected} ${noun}; got ${actual}.`);
  }

  /**
   * An assignment to a name which is not bound to a variable (the binding a
   * mutable declaration, `let`, makes): one which is bound to a value, or to
   * `void`, or not bound at all. A parsed program never makes one (the
   * parser rejects such an assignment); an AST built by other means may.
   *
   * @param {string} name The name, as a program writes a reference to it.
   * @returns {FabrivalRuntimeError} The error.
   */
  static notAVariable(name) {
    return new FabrivalRuntimeError(
      `Cannot assign to \`${name}\`: it is not a \`let\` variable.`);
  }

  /**
   * An expression which produced `void`, where a value is required.
   *
   * @param {string} use What the value was for, in words with their
   *   article, such as `a method argument` or `the receiver of a getter
   *   call`.
   * @returns {FabrivalRuntimeError} The error.
   */
  static voidFor(use) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgCountRange(name, least, most, actual) {
    const range = (most === (least + 1))
      ? `${least} or ${most}`
      : `${least} through ${most}`;

    return new FabrivalRuntimeError(
      `Method \`.${name}()\` takes ${range} arguments; got ${actual}.`);
  }

  /**
   * A string with an unpaired surrogate, given to be printed as text.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotPrintUnpairedSurrogate() {
    return new FabrivalRuntimeError(
      'Cannot print a string with an unpaired surrogate.');
  }

  /**
   * A read of an input stream which its source failed, as a host's input
   * does with an I/O error.
   *
   * @param {?string} objectName The stream's name, or `null` if it has none.
   * @param {string} problem What the source said went wrong: for a host's
   *   input, its error code, such as `EIO`.
   * @returns {FabrivalRuntimeError} The error.
   */
  static inputReadFailed(objectName, problem) {
    const stream = (objectName === null)
      ? 'an input stream'
      : `\`${objectName}\``;

    return new FabrivalRuntimeError(`Cannot read from ${stream}: ${problem}.`);
  }

  /**
   * A use of a stream which the program has closed: a read of an input
   * stream, or a write to an output stream.
   *
   * @param {?string} objectName The stream's name, or `null` if it has none.
   * @param {boolean} input Whether it is an input stream (read from) rather
   *   than an output stream (written to).
   * @returns {FabrivalRuntimeError} The error.
   */
  static streamClosed(objectName, input) {
    const kind   = input ? 'an input stream' : 'an output stream';
    const stream = (objectName === null) ? kind : `\`${objectName}\``;
    const verb   = input ? 'read from' : 'write to';

    return new FabrivalRuntimeError(
      `Cannot ${verb} ${stream}: it is closed.`);
  }

  /**
   * A read of an input of a command-line tool (its input values, a program
   * file, an option file) which the input failed, as a host's input does
   * with an I/O error. The tool names the input before the message.
   *
   * @param {string} problem What the input said went wrong: for a host's
   *   input, its error code, such as `EIO`.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotRead(problem) {
    return new FabrivalRuntimeError(`Cannot read: ${problem}.`);
  }

  /**
   * A file which a command-line tool cannot open, to read or to write. The
   * tool names the file before the message.
   *
   * @param {?string} [problem] What the host said went wrong: its error code,
   *   such as `ENOENT`; or `null` if it gave none.
   * @returns {FabrivalRuntimeError} The error.
   */
  static cannotOpenFile(problem = null) {
    return new FabrivalRuntimeError((problem === null)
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
   *   {@link FabrivalRuntimeError.optionType}).
   * @returns {FabrivalRuntimeError} The error.
   */
  static optionNotForFormat(key, format, subject) {
    return new FabrivalRuntimeError(
      `Cannot use the ${FabrivalRuntimeError.#optionNoun(subject)}`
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
   *   {@link FabrivalRuntimeError.optionType}).
   * @returns {FabrivalRuntimeError} The error.
   */
  static optionWithOption(key, other, subject) {
    return new FabrivalRuntimeError(
      `Cannot use the ${FabrivalRuntimeError.#optionNoun(subject)}`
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static optionType(key, expectedTypeNames, actualTypeName, subject) {
    const expected = expectedTypeNames.map((n) => `\`${n}\``).join(' or ');

    return new FabrivalRuntimeError(
      `${FabrivalRuntimeError.#optionStart(subject)} \`${key}\` must`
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
   *   {@link FabrivalRuntimeError.optionType}).
   * @returns {FabrivalRuntimeError} The error.
   */
  static optionValue(key, expected, problem, joiner, subject) {
    return new FabrivalRuntimeError(
      `${FabrivalRuntimeError.#optionStart(subject)} \`${key}\` must`
      + ` be ${expected}${joiner} ${problem}`);
  }

  /**
   * An option (or a keyword argument) whose value is an integer that may
   * not be negative and is: the keyword argument `from` of the search
   * methods. The counterpart of {@link FabrivalRuntimeError.methodArgNegative}
   * for an option.
   *
   * @param {string} key The option's key.
   * @param {bigint} value The value given.
   * @param {string} subject What the options are of (see
   *   {@link FabrivalRuntimeError.optionType}).
   * @returns {FabrivalRuntimeError} The error.
   */
  static optionNegative(key, value, subject) {
    return new FabrivalRuntimeError(
      `${FabrivalRuntimeError.#optionStart(subject)} \`${key}\` must not`
      + ` be negative; got \`${value}\`.`);
  }

  /**
   * A palette which names `border`, to print by at no width limit: a border
   * is drawn at the output width.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static printBorderNeedsWidth() {
    return new FabrivalRuntimeError(
      'Cannot use a `border` palette entry without a print option `width`'
      + ' of a number of columns.');
  }

  /**
   * A `color` option's name (a color depth, or one of the names beside the
   * depths) which is not one there is.
   *
   * @param {string} name The name given.
   * @param {string} subject What the options are of (see
   *   {@link FabrivalRuntimeError.optionType}).
   * @returns {FabrivalRuntimeError} The error.
   */
  static unknownPrintColor(name, subject) {
    return new FabrivalRuntimeError(
      `Unknown ${FabrivalRuntimeError.#subjectWord(subject)}color:`
      + ` \`${name}\`.`);
  }

  /**
   * A print width given as a symbol which is not the one there is.
   *
   * @param {string} name The name given.
   * @param {string} subject What the options are of (see
   *   {@link FabrivalRuntimeError.optionType}).
   * @returns {FabrivalRuntimeError} The error.
   */
  static unknownPrintWidth(name, subject) {
    return new FabrivalRuntimeError(
      `Unknown ${FabrivalRuntimeError.#subjectWord(subject)}width:`
      + ` \`${name}\`.`);
  }

  /**
   * A print format which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unknownPrintFormat(name) {
    return new FabrivalRuntimeError(`Unknown print format: \`${name}\`.`);
  }

  /**
   * A print layout which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unknownPrintLayout(name) {
    return new FabrivalRuntimeError(`Unknown print layout: \`${name}\`.`);
  }

  /**
   * An option (print, `--tty`, or a keyword argument) which is not one there
   * is.
   *
   * @param {string} key The key given.
   * @param {string} subject What the options are of (see
   *   {@link FabrivalRuntimeError.optionType}).
   * @returns {FabrivalRuntimeError} The error.
   */
  static unknownOption(key, subject) {
    return new FabrivalRuntimeError(
      `Unknown ${FabrivalRuntimeError.#optionNoun(subject)}: \`${key}\`.`);
  }

  /**
   * A way for `string` input to split into strings, for the data format
   * `string`'s `read`, which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unknownReadSplit(name) {
    return new FabrivalRuntimeError(`Unknown read split: \`${name}\`.`);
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static breakerFinished(name = null) {
    switch (name) {
      case 'break return': {
        return new FabrivalRuntimeError(
          'Cannot return: its function call has finished.');
      }

      case 'break break': {
        return new FabrivalRuntimeError(
          'Cannot `break`: its loop has finished.');
      }

      case 'break continue': {
        return new FabrivalRuntimeError(
          'Cannot `continue`: its loop has finished.');
      }

      case 'exit': {
        return new FabrivalRuntimeError(
          'Cannot exit: the program has finished.');
      }

      default: {
        return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgClass(
      name, index, className, actualTypeName, actualClassName) {
    const got = (actualClassName === null)
      ? `a value of type \`${actualTypeName}\``
      : `an object of class \`${actualClassName}\``;

    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodFunctionResult(name, expected, got) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgNegative(name, index, value) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgRange(name, index, least, most, value) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgHole(name, index, holeIndex) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgValue(name, index, expected, got) {
    return new FabrivalRuntimeError(
      `Argument ${index} of \`.${name}()\` must be ${expected}; got ${got}.`,
      { arg: { method: name, index } });
  }

  /**
   * A method argument of the right type which is not well-formed as what
   * the method takes in that place, where what is wrong with it is a
   * problem of its own, such as a palette record with a color which is not
   * a color: the counterpart of {@link FabrivalRuntimeError.optionValue}
   * with a `:` for an argument.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {string} expected What the argument must be, as it reads after
   *   "must be" (e.g. `a palette record`).
   * @param {string} problem What is wrong with it, as a sentence of its
   *   own (e.g. an argument error's message).
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgProblem(name, index, expected, problem) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgType(name, index, expectedTypeNames, actualTypeName) {
    const expected = (typeof expectedTypeNames === 'string')
      ? [expectedTypeNames]
      : expectedTypeNames;
    const types    = expected.map((t) => `\`${t}\``).join(' or ');

    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgsUnpaired(name, actual, single = false) {
    const takes = single
      ? 'one argument or an even number of them'
      : 'an even number of arguments';

    return new FabrivalRuntimeError(
      `Method \`.${name}()\` takes ${takes}; got ${actual}.`);
  }

  /**
   * A record key which is not present.
   *
   * @param {string} key The key.
   * @returns {FabrivalRuntimeError} The error.
   */
  static noSuchKey(key) {
    return new FabrivalRuntimeError(`No such key: \`${key}\`.`);
  }

  /**
   * A call of a value whose type does not have the method `op ()`.
   *
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static notCallable(typeName) {
    return new FabrivalRuntimeError(`Cannot call a value of type \`${typeName}\`.`);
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static objectLacksMethod(kind, objectName, name) {
    // With a name: the object, and then what it lacks. With none: "an
    // object which" lacks it.
    const [object, lacks] = (objectName === null)
      ? ['an object', ' which has']
      : [`\`${objectName}\``, ': it has'];

    switch (kind) {
      case 'getter': {
        return new FabrivalRuntimeError(
          `Cannot get \`.${name}\` of ${object}${lacks} no such getter.`);
      }

      case 'bracket': {
        return new FabrivalRuntimeError(
          `Cannot index ${object}${lacks} no method \`op []\`.`);
      }

      case 'call': {
        return new FabrivalRuntimeError(
          `Cannot call ${object}${lacks} no method \`op ()\`.`);
      }

      case 'slice': {
        return new FabrivalRuntimeError(
          `Cannot slice ${object}${lacks} no method \`${name}\`.`);
      }

      default: {
        return new FabrivalRuntimeError(
          `Cannot call \`.${name}()\` on ${object}${lacks} no such method.`);
      }
    }
  }

  /**
   * A slice form on a value whose type has no slice form.
   *
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static notSliceable(typeName) {
    return new FabrivalRuntimeError(
      `Cannot slice a value of type \`${typeName}\`.`);
  }

  /**
   * A slice's end which is less than its start.
   *
   * @param {string} name The method name (`op [..]` or `op [..!]`).
   * @param {bigint} start The start.
   * @param {bigint} end The end.
   * @returns {FabrivalRuntimeError} The error.
   */
  static sliceEndBeforeStart(name, start, end) {
    return new FabrivalRuntimeError(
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
   * @returns {FabrivalRuntimeError} The error.
   */
  static sliceNotInt(name, index, typeName) {
    const which = (index === 1) ? 'start' : 'end';

    return new FabrivalRuntimeError(
      `Slice ${which} must be an \`int\`; got a value of type`
      + ` \`${typeName}\`.`,
      { arg: { method: name, index } });
  }

  /**
   * A slice's start which is negative.
   *
   * @param {string} name The method name (`op [..]` or `op [..!]`).
   * @param {bigint} start The start.
   * @returns {FabrivalRuntimeError} The error.
   */
  static sliceStartNegative(name, start) {
    return new FabrivalRuntimeError(
      `Slice start must not be negative; got \`${start}\`.`,
      { arg: { method: name, index: 1 } });
  }

  /**
   * A bracket-form access on a value whose type has no bracket form.
   *
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static notIndexable(typeName) {
    return new FabrivalRuntimeError(`Cannot index a value of type \`${typeName}\`.`);
  }

  /**
   * A bracket-form key on a record which is neither a symbol nor a string.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static recordKeyWrongType(keyTypeName) {
    return new FabrivalRuntimeError(`Record key must be a \`symbol\` or \`string\`; got a value of type \`${keyTypeName}\`.`);
  }

  /**
   * A hash algorithm name which Flan does not define.
   *
   * @param {string} name The algorithm name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unknownHashAlgorithm(name) {
    return new FabrivalRuntimeError(`Unknown hash algorithm: \`${name}\`.`);
  }

  /**
   * A variable reference whose name is not bound in the environment the
   * expression is evaluated in.
   *
   * @param {string} reference The reference, as a program writes it: the
   *   name, or the `#ident("<name>")` form for a name which is not written
   *   as a variable by itself.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unboundVariable(reference) {
    return new FabrivalRuntimeError(`Unbound variable: \`${reference}\`.`);
  }

  /**
   * A getter call whose getter the value's type does not have.
   *
   * @param {string} name The name in the getter call, without the dot.
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unsupportedGetter(name, typeName) {
    return new FabrivalRuntimeError(`Cannot get \`.${name}\` of a value of type \`${typeName}\`.`);
  }

  /**
   * A method which the value's type does not have.
   *
   * @param {string} name The method name, without the dot.
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unsupportedMethod(name, typeName) {
    return new FabrivalRuntimeError(`Cannot call \`.${name}()\` on a value of type \`${typeName}\`.`);
  }

  /**
   * Gets the error to throw for one found in comparing a part of two
   * compound values in an intra-type comparison: for a mismatch of shapes
   * (from the `cannotCompare*` factories but `cannotCompareTooDeep`), a new
   * error whose message begins with where in the compared values the
   * mismatch is, `` At `<path>`: ``, the given step being put before the
   * path the error had; and for any other error, the error itself. A
   * mismatch at the top has no such beginning. Each compound type's
   * comparisons call this only as an error passes out through them, so that
   * a comparison which does not fail pays nothing for the path.
   *
   * @param {*} error The error.
   * @param {string} step The step from the compound value to the part being
   *   compared: `[<index>]` for an array element, `[<symbol>]` for a record
   *   property (the key as a Flan symbol), or `.payload` for an instance's
   *   payload.
   * @returns {*} The error to throw.
   */
  static inComparedPart(error, step) {
    if (!(error instanceof FabrivalRuntimeError)
        || (error.#mismatchMessage === null)) {
      return error;
    }

    const message = error.#mismatchMessage;
    const path    = `${step}${error.#mismatchPath}`;

    return new FabrivalRuntimeError(`At \`${path}\`: ${message}`,
      { cause: error, mismatch: { message, path } });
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
    if ((span === null) || !(error instanceof FabrivalRuntimeError)
        || (error.span !== null)) {
      return error;
    }

    return new FabrivalRuntimeError(error.catalogMessage,
      { cause: error, span });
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
   * Makes an error for a mismatch of shapes in an intra-type comparison,
   * found at the top of the compared values. See {@link #inComparedPart}.
   *
   * @param {string} message The message.
   * @returns {FabrivalRuntimeError} The error.
   */
  static #mismatch(message) {
    return new FabrivalRuntimeError(message,
      { mismatch: { message, path: '' } });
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
   * (see {@link FabrivalRuntimeError.optionType}): `keyword argument` for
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
