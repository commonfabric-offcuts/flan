import { FabrivalError } from '#x/FabrivalError';

/**
 * Error reported when the library finds one of its own invariants violated:
 * a bug in the library (or in a subclass that extends it), never a problem
 * with the text being parsed or with a caller's arguments. Construct instances
 * with the static factories, one per situation.
 */
export class FabrivalInternalError extends FabrivalError {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static NAME = 'FabrivalInternalError';

  /**
   * An abstract method which a subclass failed to override.
   *
   * @param {string} methodName The method.
   * @returns {FabrivalInternalError} The error.
   */
  static abstractMethod(methodName) {
    return new FabrivalInternalError(`Abstract method \`${methodName}\` was not overridden.`);
  }

  /**
   * A second value class registering under a type name already taken.
   *
   * @param {string} typeName The type name.
   * @returns {FabrivalInternalError} The error.
   */
  static duplicateTypeName(typeName) {
    return new FabrivalInternalError(`Duplicate registration of type \`${typeName}\`.`);
  }

  /**
   * A value class registering without a `TYPE_NAME`.
   *
   * @param {string} className The class.
   * @returns {FabrivalInternalError} The error.
   */
  static missingTypeName(className) {
    return new FabrivalInternalError(`Missing \`TYPE_NAME\` on class \`${className}\`.`);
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
   * @returns {FabrivalInternalError} The error.
   */
  static systemFlan(name, problem, cause = undefined) {
    return new FabrivalInternalError(
      `System Flan module \`${name}\`: ${problem}`,
      (cause === undefined) ? undefined : { cause });
  }

  /**
   * A node of a parsed program whose kind is not one the code was written to
   * handle.
   *
   * @param {string} kind The kind.
   * @returns {FabrivalInternalError} The error.
   */
  static unexpectedNodeKind(kind) {
    return new FabrivalInternalError(`Unexpected node kind: \`${kind}\`.`);
  }

  /**
   * A value whose type name is not one the code was written to handle.
   *
   * @param {string} typeName The type name.
   * @returns {FabrivalInternalError} The error.
   */
  static unexpectedTypeName(typeName) {
    return new FabrivalInternalError(`Unexpected value type: \`${typeName}\`.`);
  }

  static {
    Object.freeze(this);
  }
}
