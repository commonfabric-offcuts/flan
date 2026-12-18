import {
  BaseFabricValue, FabricFunction, FabricObject, FabricRecord, FabricString,
  FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { FabricGuard } from '#x/FabricGuard';

/** @typedef {{ key: string, opt: boolean }} KeywordArg */

/**
 * The namespace `core:guards` (see the manual's guards page): the built-in
 * guard constructors, a record whose values are function objects shared by
 * every vat, as `core:errors`' are.
 *
 * * `exact(value)`: a guard accepting only values equal to `value` by `:==:`.
 * * `union(...members)`: a guard accepting what any member accepts.
 * * `oneOf(...values)`: a union of exact guards.
 * * `arrayOf(element)`: a guard accepting dense arrays whose elements all pass
 *   `element`.
 * * `from(predicate, name: ?name)`: a guard wrapping a callable returning a
 *   `Boolean`.
 */
export class FabricGuards {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {?(() => ?IotaFactory)} Provider of the current vat's factory. */
  static #iotaFactoryProvider = null;

  /** @type {ReadonlyArray<KeywordArg>} Keyword arguments of `from()`. */
  static #FROM_KEYWORDS = Object.freeze([{ key: 'name', opt: true }]);

  /** @type {FabricRecord} The namespace, as `core:guards` serves it. */
  static RECORD = new FabricRecord([
    ['arrayOf', FabricGuards.#functionOf(
      'arrayOf', -87n, 1, false, null, FabricGuards.#arrayOf)],
    ['exact', FabricGuards.#functionOf(
      'exact', -84n, 1, false, null, FabricGuards.#exact)],
    ['from', FabricGuards.#functionOf(
      'from', -88n, 1, false, FabricGuards.#FROM_KEYWORDS, FabricGuards.#from)],
    ['oneOf', FabricGuards.#functionOf(
      'oneOf', -86n, 1, true, null, FabricGuards.#oneOf)],
    ['union', FabricGuards.#functionOf(
      'union', -85n, 1, true, null, FabricGuards.#union)]
  ]);

  /**
   * Registers the provider that supplies the current vat's `IotaFactory`
   * during evaluation (called once by `@this/flan-exec`'s `Frames`).
   *
   * @param {() => ?IotaFactory} provider The provider.
   */
  static registerIotaFactory(provider) {
    if (typeof provider !== 'function') {
      throw FlanArgError.mustBe('provider', 'function');
    }

    FabricGuards.#iotaFactoryProvider = provider;
  }

  /**
   * Gets the current vat's `IotaFactory`.
   *
   * @returns {IotaFactory} The factory.
   */
  static #iotaFactory() {
    const factory = FabricGuards.#iotaFactoryProvider?.() ?? null;

    if (factory === null) {
      throw FlanArgError.mustBe('the evaluation', 'one of a vat');
    }

    return factory;
  }

  /**
   * The function `exact(value)`.
   *
   * @param {BaseFabricValue} value The value to match by `:==:`.
   * @returns {FabricGuard} The guard.
   */
  static #exact(value) {
    return FabricGuard.exact(FabricGuards.#iotaFactory(), value);
  }

  /**
   * The function `union(...members)`.
   *
   * @param {...BaseFabricValue} members The member guards (at least one).
   * @returns {BaseFabricValue} The union guard, or the lone member.
   */
  static #union(...members) {
    for (let i = 0; i < members.length; i++) {
      const member = members[i];

      if (!FabricGuard.isGuard(member)) {
        throw FlanRuntimeError.methodArgValue('union', i + 1, 'a guard',
          `a value of class \`${member.className}\``);
      }
    }

    return FabricGuard.union(FabricGuards.#iotaFactory(), members);
  }

  /**
   * The function `oneOf(...values)`.
   *
   * @param {...BaseFabricValue} values The values (at least one).
   * @returns {FabricGuard} The guard.
   */
  static #oneOf(...values) {
    return FabricGuard.oneOf(FabricGuards.#iotaFactory(), values);
  }

  /**
   * The function `arrayOf(element)`.
   *
   * @param {BaseFabricValue} element The element guard.
   * @returns {FabricGuard} The guard.
   */
  static #arrayOf(element) {
    if (!FabricGuard.isGuard(element)) {
      throw FlanRuntimeError.methodArgValue('arrayOf', 1, 'a guard',
        `a value of class \`${element.className}\``);
    }

    return FabricGuard.arrayOf(FabricGuards.#iotaFactory(), element);
  }

  /**
   * The function `from(predicate, name: ?name)`.
   *
   * @param {BaseFabricValue} predicate The predicate callable.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {FabricGuard} The guard.
   */
  static #from(predicate, keywords) {
    const caller  = FabricObject.callerForArg('from', 1, predicate);
    const nameVal = keywords.get('name');
    let   explicitName = null;

    if (nameVal !== undefined) {
      if (nameVal instanceof FabricSymbol) {
        explicitName = nameVal.string;
      } else if (nameVal instanceof FabricString) {
        explicitName = nameVal.value;
      } else {
        throw FlanRuntimeError.optionClass(
          'name', ['Symbol', 'String'], nameVal.className, 'keyword');
      }
    }

    return FabricGuard.from(
      FabricGuards.#iotaFactory(), predicate, caller, explicitName);
  }

  /**
   * Makes one of the namespace's function objects.
   *
   * @param {string} name The function's name.
   * @param {bigint} sequence Its sequence number.
   * @param {number} arity How many positional arguments it requires.
   * @param {boolean} hasRest Whether it accepts extra positional arguments.
   * @param {?ReadonlyArray<KeywordArg>} keywords Declared keywords, or `null`.
   * @param {(...args: Array<*>) => ?BaseFabricValue} impl What it does.
   * @returns {FabricFunction} The function.
   */
  static #functionOf(name, sequence, arity, hasRest, keywords, impl) {
    return new FabricFunction(IotaFactory.builtIn(sequence, name), arity,
      (/** @type {Array<*>} */ ...args) => {
        try {
          return impl(...args);
        } catch (e) {
          throw FlanRuntimeError.forFunction(e, name);
        }
      }, hasRest, 0, keywords);
  }

  static {
    Object.freeze(this);
  }
}
