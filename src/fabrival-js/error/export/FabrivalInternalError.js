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
   * A method name listed in `METHOD_NAMES` but absent from `METHOD_ARITIES`.
   *
   * @param {string} name The method name.
   * @returns {FabrivalInternalError} The error.
   */
  static methodWithoutArity(name) {
    return new FabrivalInternalError(`No arity for method \`${name}\`.`);
  }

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
   * A hash algorithm listed in `HASH_ALGORITHMS` for which no implementation
   * has registered.
   *
   * @param {string} name The algorithm name.
   * @returns {FabrivalInternalError} The error.
   */
  static hashAlgorithmNotRegistered(name) {
    return new FabrivalInternalError(`No implementation registered for hash algorithm \`${name}\`.`);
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
   * A hash implementation registering under a name which is not one of the
   * language's algorithms, or which is already taken.
   *
   * @param {string} name The algorithm name.
   * @returns {FabrivalInternalError} The error.
   */
  static unexpectedHashAlgorithm(name) {
    return new FabrivalInternalError(`Unexpected hash algorithm registration: \`${name}\`.`);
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
