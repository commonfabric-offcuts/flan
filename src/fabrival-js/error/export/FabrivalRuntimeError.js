import { FabrivalError } from '#x/FabrivalError';

/**
 * @typedef {import('#x/PrimitivePayloadProblem').PrimitivePayloadProblem}
 *   PrimitivePayloadProblem
 */

/**
 * Error reported when an expression cannot be evaluated against a value: a
 * key or index that does not exist, or an accessor the value does not have.
 * Construct instances with the static factories, one per situation.
 */
export class FabrivalRuntimeError extends FabrivalError {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static NAME = 'FabrivalRuntimeError';

  /**
   * An array index that lands on a hole.
   *
   * @param {bigint|number} index The index.
   * @returns {FabrivalRuntimeError} The error.
   */
  static indexIsHole(index) {
    return new FabrivalRuntimeError(`Index ${index} is a hole.`);
  }

  /**
   * A bracket-form key on an indexable value which is not an integer.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static indexNotInteger(keyTypeName) {
    return new FabrivalRuntimeError(`Index must be an integer; got a value of type \`${keyTypeName}\`.`);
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
   * A runtime error which occurred while evaluating one step of an
   * expression, wrapped to say which step.
   *
   * @param {string} stepText Source text of the step.
   * @param {FabrivalRuntimeError} cause The underlying error.
   * @returns {FabrivalRuntimeError} The error, with `cause` set.
   */
  static inStep(stepText, cause) {
    return new FabrivalRuntimeError(`In step \`${stepText}\`: ${cause.message}`, { cause });
  }

  /**
   * A runtime error which occurred while evaluating one part of a
   * construction (a parenthesized expression inside a compound literal),
   * wrapped to say which part.
   *
   * @param {string} partName What the part is, in words, such as `array
   *   element` or `record key`.
   * @param {string} partText Source text of the part, parentheses included.
   * @param {FabrivalRuntimeError} cause The underlying error.
   * @returns {FabrivalRuntimeError} The error, with `cause` set.
   */
  static inPart(partName, partText, cause) {
    return new FabrivalRuntimeError(
      `In ${partName} \`${partText}\`: ${cause.message}`, { cause });
  }

  /**
   * A construction's hash payload which is an empty `bytes` value.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static hashPayloadEmpty() {
    return new FabrivalRuntimeError('Hash payload must be non-empty.');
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
   * A value that would nest deeper than this implementation's values can,
   * as a construction can make one: an implementation limit, not a rule of
   * Flan.
   *
   * @param {number} max The most levels a value can nest.
   * @returns {FabrivalRuntimeError} The error.
   */
  static nestingTooDeep(max) {
    return new FabrivalRuntimeError(`Nesting too deep: more than ${max} levels.`);
  }

  /**
   * A value or program nested too deeply for what remained of the engine's
   * call stack, though within this implementation's limit on nesting: what
   * its stack overflow becomes, for a caller that left a writer, a hash,
   * a comparison, or the runtime too little of it.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static nestingOutOfStack() {
    return new FabrivalRuntimeError('Nesting too deep: the call stack ran out.');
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
   * A construction's hole count which is an integer less than 1.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static holeCountNotPositive() {
    return new FabrivalRuntimeError('Hole count must be a positive integer.');
  }

  /**
   * A part of a construction whose value is of a type its position does not
   * take, such as a record key which is not a string.
   *
   * @param {string} partName What the part is, in words, such as `record
   *   key`; its first letter is capitalized in the message.
   * @param {string} expectedTypeName The type the part must have.
   * @param {string} actualTypeName The type it has.
   * @returns {FabrivalRuntimeError} The error.
   */
  static partWrongType(partName, expectedTypeName, actualTypeName) {
    const name = partName[0].toUpperCase() + partName.slice(1);

    return new FabrivalRuntimeError(
      `${name} must be a value of type \`${expectedTypeName}\`;`
      + ` got \`${actualTypeName}\`.`);
  }

  /**
   * A `.errorKind` access on an `unavailable` whose reason carries no kind.
   *
   * @param {string} reason The value's reason.
   * @returns {FabrivalRuntimeError} The error.
   */
  static noErrorKind(reason) {
    return new FabrivalRuntimeError(`Cannot get \`.errorKind\` of an \`unavailable\` with reason \`${reason}\`.`);
  }

  /**
   * A `.errorMessage` access on an `unavailable` which carries no message.
   *
   * @returns {FabrivalRuntimeError} The error.
   */
  static noErrorMessage() {
    return new FabrivalRuntimeError('Cannot get `.errorMessage` of an `unavailable` that carries no message.');
  }

  /**
   * An instance whose tag is one of the standard types the FVJ1 format
   * defines, and so cannot be written as an instance.
   *
   * @param {string} tag The tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fvj1TagIsStandardType(tag) {
    return new FabrivalRuntimeError(
      `Instance tag \`${tag}\` is an FVJ1 standard type.`);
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
   * An instance whose tag does not fit the type tag syntax
   * (`(<prefix>.)*<name>@<version>`), and so cannot be written as FVAL1. A
   * runtime value, such as `globals` (tagged `core.Globals`), is refused
   * this way.
   *
   * @param {string} tag The tag.
   * @returns {FabrivalRuntimeError} The error.
   */
  static fval1InstanceTagNotWritable(tag) {
    return new FabrivalRuntimeError(
      `Cannot write the instance tag \`${tag}\` as FVAL1.`);
  }

  /**
   * A primitive form with parts whose payload, once evaluated, does not fit
   * its type. The text is the one a literal primitive form's syntax error
   * has for the same problem.
   *
   * @param {PrimitivePayloadProblem} problem The problem.
   * @returns {FabrivalRuntimeError} The error.
   */
  static badPrimitivePayload(problem) {
    return new FabrivalRuntimeError(problem.message);
  }

  /**
   * A value which a hash algorithm does not hash, because the algorithm is
   * not defined for values of its type (as `sha256` is defined only for
   * `bytes`).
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
   * A value of a type JSON has no form for, which the JSON writer therefore
   * refuses rather than converts. Death before confusion!
   *
   * @param {string} typeName The type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static jsonCannotWriteType(typeName) {
    return new FabrivalRuntimeError(
      `Cannot write a value of type \`${typeName}\` as JSON.`);
  }

  /**
   * A float JSON has no number for (NaN or an infinity), which the JSON
   * writer therefore refuses rather than converts.
   *
   * @param {string} spelling The float as Flan spells it.
   * @returns {FabrivalRuntimeError} The error.
   */
  static jsonCannotWriteFloat(spelling) {
    return new FabrivalRuntimeError(
      `Cannot write the float \`${spelling}\` as JSON.`);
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
   * A method called with the wrong number of arguments.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} expected How many arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgumentCount(name, expected, actual) {
    const noun = (expected === 1) ? 'argument' : 'arguments';

    return new FabrivalRuntimeError(
      `Method \`.${name}()\` takes ${expected} ${noun}; got ${actual}.`);
  }

  /**
   * A method argument of the wrong type.
   *
   * @param {string} name The method name, without the dot.
   * @param {number} index The argument's position, 1-based.
   * @param {string} expectedTypeName The type the argument must have.
   * @param {string} actualTypeName The type it has.
   * @returns {FabrivalRuntimeError} The error.
   */
  static methodArgumentType(name, index, expectedTypeName, actualTypeName) {
    return new FabrivalRuntimeError(
      `Argument ${index} of \`.${name}()\` must be a value of type`
      + ` \`${expectedTypeName}\`; got \`${actualTypeName}\`.`);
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
   * A bracket-form access on a value whose type has no bracket form.
   *
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static notIndexable(typeName) {
    return new FabrivalRuntimeError(`Cannot index a value of type \`${typeName}\`.`);
  }

  /**
   * A bracket-form key on a record which is not a string.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FabrivalRuntimeError} The error.
   */
  static recordKeyNotString(keyTypeName) {
    return new FabrivalRuntimeError(`Record keys are strings; got a key of type \`${keyTypeName}\`.`);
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
   * @param {string} name The variable name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unboundVariable(name) {
    return new FabrivalRuntimeError(`Unbound variable: \`${name}\`.`);
  }

  /**
   * A getter-form accessor which the value's type does not have.
   *
   * @param {string} name The accessor name, without the dot.
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unsupportedGetter(name, typeName) {
    return new FabrivalRuntimeError(`Cannot get \`.${name}\` of a value of type \`${typeName}\`.`);
  }

  /**
   * A method-form accessor which the value's type does not have.
   *
   * @param {string} name The method name, without the dot.
   * @param {string} typeName The value's type name.
   * @returns {FabrivalRuntimeError} The error.
   */
  static unsupportedMethod(name, typeName) {
    return new FabrivalRuntimeError(`Cannot call \`.${name}()\` on a value of type \`${typeName}\`.`);
  }

  static {
    Object.freeze(this);
  }
}
