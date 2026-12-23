import {
  BaseFabricValue, FabricFunction, FabricInt, FabricObject, FabricRecord,
  FabricString, FabricSymbol, SystemIotas
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { MessageText } from '@this/text-syntax';

import { FabricGuard } from '#x/FabricGuard';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan */
/** @typedef {{ key: string, opt: boolean }} KeywordArg */

/**
 * The namespace `core:guards` (see the manual's guards page): the built-in
 * guard constructors, a record whose values are function objects shared by
 * every vat, as `core:errors`' are. Every constructor accepts optional
 * keyword arguments `name: ?name` (`Symbol | String`) and `span: ?span`
 * (`Span`, `{ path?, start?, length? }`):
 *
 * * `exact(value, name: ?name, span: ?span)`: a guard accepting only values
 *   equal to `value` by `:==:`.
 * * `union(...members, name: ?name, span: ?span)`: a guard accepting what any
 *   member accepts.
 * * `oneOf(...values, name: ?name, span: ?span)`: a union of exact guards.
 * * `arrayOf(element, name: ?name, span: ?span)`: a guard accepting dense
 *   arrays whose elements all pass `element`.
 * * `from(predicate, name: ?name, span: ?span)`: a guard wrapping a callable
 *   returning a `Boolean`.
 */
export class FabricGuards {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {?(() => ?IotaFactory)} Provider of the current vat's factory. */
  static #iotaFactoryProvider = null;

  /**
   * @type {ReadonlyArray<KeywordArg>} Keyword arguments accepted by every
   * guard constructor.
   */
  static #KEYWORDS = Object.freeze([
    { key: 'name', opt: true },
    { key: 'span', opt: true }
  ]);

  /** @type {FabricRecord} The namespace, as `core:guards` serves it. */
  static RECORD = new FabricRecord([
    ['arrayOf', FabricGuards.#functionOf(
      'arrayOf', 1, false, FabricGuards.#KEYWORDS, FabricGuards.#arrayOf)],
    ['exact', FabricGuards.#functionOf(
      'exact', 1, false, FabricGuards.#KEYWORDS, FabricGuards.#exact)],
    ['from', FabricGuards.#functionOf(
      'from', 1, false, FabricGuards.#KEYWORDS, FabricGuards.#from)],
    ['oneOf', FabricGuards.#functionOf(
      'oneOf', 1, true, FabricGuards.#KEYWORDS, FabricGuards.#oneOf)],
    ['union', FabricGuards.#functionOf(
      'union', 1, true, FabricGuards.#KEYWORDS, FabricGuards.#union)]
  ]);

  /**
   * Registers the provider that supplies the current vat's `IotaFactory`
   * during evaluation, as `@this/flan-exec`'s `Frames` does. It is registered
   * once.
   *
   * @param {() => ?IotaFactory} provider The provider.
   */
  static registerIotaFactory(provider) {
    if (typeof provider !== 'function') {
      throw FlanArgError.mustBe('provider', 'function');
    } else if (FabricGuards.#iotaFactoryProvider !== null) {
      throw FlanArgError.mustBe('provider', 'the only one registered');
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
   * Validates the optional `name:` and `span:` keyword arguments shared by
   * every `core:guards` constructor.
   *
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {{ name: ?string, span: ?ErrorSpan }} The validated values.
   */
  static #parseKeywords(keywords) {
    const nameVal = keywords.get('name');
    let   name    = null;

    if (nameVal !== undefined) {
      if (nameVal instanceof FabricSymbol) {
        name = nameVal.string;
      } else if (nameVal instanceof FabricString) {
        name = nameVal.value;
      } else {
        throw FlanRuntimeError.optionClass(
          'name', ['Symbol', 'String'], nameVal.className, 'keyword');
      }
    }

    const spanVal = keywords.get('span');
    const span    = (spanVal === undefined)
      ? null
      : FabricGuards.#parseSpan(spanVal);

    return { name, span };
  }

  /**
   * Validates a `span:` keyword argument as a `Span` record
   * (`{ path :: ?String, start :: ?Int, length :: ?Int }`).
   *
   * @param {BaseFabricValue} value The keyword's value.
   * @returns {ErrorSpan} The validated, frozen span.
   */
  static #parseSpan(value) {
    if (!(value instanceof FabricRecord)) {
      throw FlanRuntimeError.optionClass(
        'span', ['Record'], value.className, 'keyword');
    }

    const unknown = BaseFabricValue.keysNotTakenElseNull(value.keys(),
      (k) => ((k === 'path') || (k === 'start') || (k === 'length')));

    if (unknown !== null) {
      const list = MessageText.listOf(unknown, 'and');

      throw FlanRuntimeError.optionNotWellFormed(
        'span', 'a span record',
        (unknown.length === 1)
          ? `It has an unknown key, ${list}.`
          : `It has unknown keys, ${list}.`,
        'keyword');
    }

    /** @type {ErrorSpan} */
    const result = {};

    for (const [key, fieldValue] of value.entries()) {
      if (key === 'path') {
        if (!(fieldValue instanceof FabricString)) {
          throw FlanRuntimeError.optionNotWellFormed(
            'span', 'a span record', '`path` must be a `string`.', 'keyword');
        }

        result.path = fieldValue.value;
      } else {
        // `start` or `length`, the only others.
        if (!(fieldValue instanceof FabricInt) || (fieldValue.value < 0n)) {
          throw FlanRuntimeError.optionNotWellFormed(
            'span', 'a span record',
            `\`${key}\` must be an \`int\`, not negative.`, 'keyword');
        } else if (fieldValue.value > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw FlanRuntimeError.optionNotWellFormed(
            'span', 'a span record',
            `\`${key}\` too large: more than ${Number.MAX_SAFE_INTEGER}.`,
            'keyword');
        }

        result[/** @type {'length'|'start'} */ (key)] =
          Number(fieldValue.value);
      }
    }

    return Object.freeze(result);
  }

  /**
   * The function `exact(value, name: ?name, span: ?span)`.
   *
   * @param {BaseFabricValue} value The value to match by `:==:`.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {FabricGuard} The guard.
   */
  static #exact(value, keywords) {
    const { name, span } = FabricGuards.#parseKeywords(keywords);

    return FabricGuard.exact(FabricGuards.#iotaFactory(), value, name, span);
  }

  /**
   * The function `union(...members, name: ?name, span: ?span)`.
   *
   * @param {...*} args The member guards (at least one), followed by the
   *   checked keyword map.
   * @returns {BaseFabricValue} The union guard, or the lone member.
   */
  static #union(...args) {
    const keywords = /** @type {ReadonlyMap<string, BaseFabricValue>} */ (
      args.pop());
    const members  = /** @type {Array<BaseFabricValue>} */ (args);

    for (let i = 0; i < members.length; i++) {
      const member = members[i];

      if (!FabricGuard.isGuard(member)) {
        throw FlanRuntimeError.methodArgValue('union', i + 1, 'a guard',
          `a value of class \`${MessageText.contentOf(member.className)}\``);
      }
    }

    const { name, span } = FabricGuards.#parseKeywords(keywords);

    return FabricGuard.union(FabricGuards.#iotaFactory(), members, name, span);
  }

  /**
   * The function `oneOf(...values, name: ?name, span: ?span)`.
   *
   * @param {...*} args The values (at least one), followed by the checked
   *   keyword map.
   * @returns {FabricGuard} The guard.
   */
  static #oneOf(...args) {
    const keywords = /** @type {ReadonlyMap<string, BaseFabricValue>} */ (
      args.pop());
    const values   = /** @type {Array<BaseFabricValue>} */ (args);
    const { name, span } = FabricGuards.#parseKeywords(keywords);

    return FabricGuard.oneOf(FabricGuards.#iotaFactory(), values, name, span);
  }

  /**
   * The function `arrayOf(element, name: ?name, span: ?span)`.
   *
   * @param {BaseFabricValue} element The element guard.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {FabricGuard} The guard.
   */
  static #arrayOf(element, keywords) {
    if (!FabricGuard.isGuard(element)) {
      throw FlanRuntimeError.methodArgValue('arrayOf', 1, 'a guard',
        `a value of class \`${MessageText.contentOf(element.className)}\``);
    }

    const { name, span } = FabricGuards.#parseKeywords(keywords);

    return FabricGuard.arrayOf(
      FabricGuards.#iotaFactory(), element, name, span);
  }

  /**
   * The function `from(predicate, name: ?name, span: ?span)`.
   *
   * @param {BaseFabricValue} predicate The predicate callable.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {FabricGuard} The guard.
   */
  static #from(predicate, keywords) {
    const caller = FabricObject.callerForLater('from', 1, predicate);
    const { name, span } = FabricGuards.#parseKeywords(keywords);

    return FabricGuard.from(
      FabricGuards.#iotaFactory(), predicate, caller, name, span);
  }

  /**
   * Makes one of the namespace's function objects.
   *
   * @param {string} name The function's name.
   * @param {number} arity How many positional arguments it requires.
   * @param {boolean} hasRest Whether it accepts extra positional arguments.
   * @param {?ReadonlyArray<KeywordArg>} keywords Declared keywords, or `null`.
   * @param {(...args: Array<*>) => ?BaseFabricValue} impl What it does.
   * @returns {FabricFunction} The function.
   */
  static #functionOf(name, arity, hasRest, keywords, impl) {
    return new FabricFunction(
      SystemIotas.sharedExport('core:guards', name), arity,
      (/** @type {Array<*>} */ ...args) => {
        try {
          return impl(...args);
        } catch (e) {
          throw FlanRuntimeError.forFunction(e, name, 'core:guards');
        }
      }, hasRest, 0, keywords);
  }

  static {
    Object.freeze(this);
  }
}
