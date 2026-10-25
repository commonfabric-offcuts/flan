import { FabrivalError } from '#x/error/FabrivalError';


/**
 * Error reported when an expression cannot be evaluated against a value: a
 * key or index that does not exist, or a getter the value does not support.
 * Construct instances with the static factories, one per situation.
 */
export class FabrivalAccessError extends FabrivalError {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * An array index that lands on a hole.
   *
   * @param {bigint|number} index The index.
   * @returns {FabrivalAccessError} The error.
   */
  static indexIsHole(index) {
    return new FabrivalAccessError(`Index ${index} is a hole.`);
  }

  /**
   * A bracket-form key on an indexable value which is not an integer.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FabrivalAccessError} The error.
   */
  static indexNotInteger(keyTypeName) {
    return new FabrivalAccessError(`Index must be an integer; got a value of type \`${keyTypeName}\`.`);
  }

  /**
   * An index outside `0 <= index < length`.
   *
   * @param {bigint|number} index The index.
   * @param {number} length The length of the thing being indexed.
   * @returns {FabrivalAccessError} The error.
   */
  static indexOutOfRange(index, length) {
    return new FabrivalAccessError(`Index ${index} out of range (length ${length}).`);
  }

  /**
   * An access error which occurred while evaluating one step of an
   * expression, wrapped to say which step.
   *
   * @param {string} stepText Source text of the step.
   * @param {FabrivalAccessError} cause The underlying error.
   * @returns {FabrivalAccessError} The error, with `cause` set.
   */
  static inStep(stepText, cause) {
    return new FabrivalAccessError(`In step \`${stepText}\`: ${cause.message}`, { cause });
  }

  /**
   * A `.errorKind` access on an `unavailable` whose reason carries no kind.
   *
   * @param {string} reason The value's reason.
   * @returns {FabrivalAccessError} The error.
   */
  static noErrorKind(reason) {
    return new FabrivalAccessError(`Cannot get \`.errorKind\` of an \`unavailable\` with reason \`${reason}\`.`);
  }

  /**
   * A `.errorMessage` access on an `unavailable` which carries no message.
   *
   * @returns {FabrivalAccessError} The error.
   */
  static noErrorMessage() {
    return new FabrivalAccessError('Cannot get `.errorMessage` of an `unavailable` that carries no message.');
  }

  /**
   * A record key which is not present.
   *
   * @param {string} key The key.
   * @returns {FabrivalAccessError} The error.
   */
  static noSuchKey(key) {
    return new FabrivalAccessError(`No such key: ${JSON.stringify(key)}.`);
  }

  /**
   * A bracket-form access on a value whose type has no bracket form.
   *
   * @param {string} typeName The value's type name.
   * @returns {FabrivalAccessError} The error.
   */
  static notIndexable(typeName) {
    return new FabrivalAccessError(`Cannot index a value of type \`${typeName}\`.`);
  }

  /**
   * A bracket-form key on a record which is not a string.
   *
   * @param {string} keyTypeName Type name of the key that was given.
   * @returns {FabrivalAccessError} The error.
   */
  static recordKeyNotString(keyTypeName) {
    return new FabrivalAccessError(`Record keys are strings; got a key of type \`${keyTypeName}\`.`);
  }

  /**
   * A getter name which is not one of the language's accessors at all.
   *
   * @param {string} name The getter name, without the dot.
   * @returns {FabrivalAccessError} The error.
   */
  static unknownGetter(name) {
    return new FabrivalAccessError(`Unknown getter \`.${name}\`.`);
  }

  /**
   * An accessor which the value's type does not support.
   *
   * @param {string} name The accessor name, without the dot.
   * @param {string} typeName The value's type name.
   * @returns {FabrivalAccessError} The error.
   */
  static unsupportedGetter(name, typeName) {
    return new FabrivalAccessError(`Cannot get \`.${name}\` of a value of type \`${typeName}\`.`);
  }

  static {
    Object.freeze(this);
  }
}
