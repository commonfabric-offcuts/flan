import { FlanError } from '#x/FlanError';

/**
 * Error reported when the library finds one of its own invariants violated:
 * a bug in the library (or in a subclass that extends it), never a problem
 * with the text being parsed or with a caller's arguments. Construct instances
 * with the static factories, one per situation.
 */
export class FlanInternalError extends FlanError {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static NAME = 'FlanInternalError';

  /**
   * An abstract method which a subclass failed to override.
   *
   * @param {string} methodName The method.
   * @returns {FlanInternalError} The error.
   */
  static abstractMethod(methodName) {
    return new FlanInternalError(`Abstract method \`${methodName}\` was not overridden.`);
  }

  /**
   * A second value class registering under a type name already taken.
   *
   * @param {string} typeName The type name.
   * @returns {FlanInternalError} The error.
   */
  static duplicateTypeName(typeName) {
    return new FlanInternalError(`Duplicate registration of type \`${typeName}\`.`);
  }

  /**
   * A second class registering as the class of a type's values already
   * registered.
   *
   * @param {string} typeName The type name.
   * @returns {FlanInternalError} The error.
   */
  static duplicateTypeClass(typeName) {
    return new FlanInternalError(`Duplicate registration of the class of type \`${typeName}\`.`);
  }

  /**
   * A type whose values' class was looked up but never registered.
   *
   * @param {string} typeName The type name.
   * @returns {FlanInternalError} The error.
   */
  static missingTypeClass(typeName) {
    return new FlanInternalError(`Missing registration of the class of type \`${typeName}\`.`);
  }

  /**
   * A value class registering without a `TYPE_NAME`.
   *
   * @param {string} className The class.
   * @returns {FlanInternalError} The error.
   */
  static missingTypeName(className) {
    return new FlanInternalError(`Missing \`TYPE_NAME\` on class \`${className}\`.`);
  }

  /**
   * A system Flan module (one of the implementation's own, in
   * `src/flan-system/`) which fails to load or to run as written: it does
   * not parse, it names something other than the intrinsics, its result is
   * not a record of functions, or one of its functions fails or gives what
   * it was not written to.
   *
   * @param {string} name The module's name.
   * @param {string} problem What is wrong, as a sentence.
   * @param {*} [cause] The error that was thrown, if any; `undefined` (the
   *   default) for none.
   * @returns {FlanInternalError} The error.
   */
  static systemFlan(name, problem, cause = undefined) {
    return new FlanInternalError(
      `System Flan module \`${name}\`: ${problem}`,
      (cause === undefined) ? undefined : { cause });
  }

  /**
   * A system Flan program (one of the implementation's own, in
   * `src/flan-system/programs/`) which fails to load: it does not parse,
   * does not declare `main`, or cannot be made into a vat (it names
   * something it does not declare or import, or imports what is not
   * there).
   *
   * @param {string} name The program's name.
   * @param {string} problem What is wrong, as a sentence.
   * @param {*} [cause] The error that was thrown, if any; `undefined` (the
   *   default) for none.
   * @returns {FlanInternalError} The error.
   */
  static systemFlanProgram(name, problem, cause = undefined) {
    return new FlanInternalError(
      `System Flan program \`${name}\`: ${problem}`,
      (cause === undefined) ? undefined : { cause });
  }

  /**
   * A node of a parsed program whose kind is not one the code was written to
   * handle.
   *
   * @param {string} kind The kind.
   * @returns {FlanInternalError} The error.
   */
  static unexpectedNodeKind(kind) {
    return new FlanInternalError(`Unexpected node kind: \`${kind}\`.`);
  }

  /**
   * An object or other state found in a state it should not be in.
   *
   * @param {string} what What was found.
   * @returns {FlanInternalError} The error.
   */
  static unexpectedState(what) {
    return new FlanInternalError(`Unexpected state: ${what}.`);
  }

  /**
   * A string with a split surrogate pair, needed as a JS string, where the code
   * should have checked for such a pair first.
   *
   * @returns {FlanInternalError} The error.
   */
  static splitSurrogatePair() {
    return new FlanInternalError(
      'No JS string for a string with a split surrogate pair.');
  }

  /**
   * A value whose type name is not one the code was written to handle.
   *
   * @param {string} typeName The type name.
   * @returns {FlanInternalError} The error.
   */
  static unexpectedTypeName(typeName) {
    return new FlanInternalError(`Unexpected value type: \`${typeName}\`.`);
  }

  static {
    Object.freeze(this);
  }
}
