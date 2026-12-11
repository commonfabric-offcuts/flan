import {
  BaseFabricValue, FabricFunction, FabricInt, FabricPickle, FabricRecord,
  FabricString, IotaFactory
} from '@this/data-model';
import { FlanRuntimeError, SpanText } from '@this/error';

import { FabricError } from '#x/FabricError';

/**
 * The namespace `core:errors` (see the manual's errors as values): the
 * functions which render errors' parts as text, a record whose values are
 * function objects shared by every vat, as `core:tty`'s are.
 *
 * * `messageOf(problem)`: a problem's message, the catalog's for a system
 *   problem and the `debug` form of any other; given an `Error`, its
 *   problem's.
 * * `locationOf(span, ?text)`: where a span is, as a host reports it: by
 *   lines and columns with the source text, by code points without it.
 */
export class FabricErrors {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {FabricRecord} The namespace, as `core:errors` serves it. */
  static RECORD = new FabricRecord([
    ['locationOf', FabricErrors.#functionOf(
      'locationOf', -24n, 1, 1, FabricErrors.#locationOf)],
    ['messageOf', FabricErrors.#functionOf(
      'messageOf', -23n, 1, 0, FabricErrors.#messageOf)]
  ]);

  /**
   * The function `locationOf()`.
   *
   * @param {BaseFabricValue} span The span, a record of `path`, `start`, and
   *   `length`, any of which may be absent.
   * @param {BaseFabricValue} [text] The source text, if to hand.
   * @returns {?FabricString} The location, or `null` (`void`) for none.
   */
  static #locationOf(span, text = undefined) {
    const name = 'locationOf';

    BaseFabricValue.mustBeValue(span);

    if (!(span instanceof FabricRecord)) {
      throw FlanRuntimeError.methodArgType(name, 1, 'record', span.typeName);
    } else if ((text !== undefined) && !(text instanceof FabricString)) {
      BaseFabricValue.mustBeValue(text);
      throw FlanRuntimeError.methodArgType(name, 2, 'string', text.typeName);
    }

    /** @type {{ path?: string, start?: number, length?: number }} */
    const theSpan = {};

    for (const key of ['start', 'length']) {
      const value = span.getElseNull(key);

      if (value === null) {
        continue;
      } else if (!(value instanceof FabricInt) || (value.value < 0n)
          || (value.value > BigInt(Number.MAX_SAFE_INTEGER))) {
        throw FlanRuntimeError.methodArgProblem(name, 1, 'a span record',
          `\`${key}\` must be an \`int\`, not negative.`);
      }

      theSpan[/** @type {'start'|'length'} */ (key)] = Number(value.value);
    }

    const path = span.getElseNull('path');

    if (path !== null) {
      if (!(path instanceof FabricString)) {
        throw FlanRuntimeError.methodArgProblem(name, 1, 'a span record',
          '`path` must be a `string`.');
      }

      theSpan.path = path.value;
    }

    const result = SpanText.locationOf(
      (text === undefined) ? null : text.value, null, theSpan);

    return (result === null) ? null : FabricString.from(result);
  }

  /**
   * The function `messageOf()`.
   *
   * @param {BaseFabricValue} problem The problem, or an `Error`.
   * @returns {FabricString} The message.
   */
  static #messageOf(problem) {
    BaseFabricValue.mustBeValue(problem);

    if (problem instanceof FabricError) {
      return FabricString.from(FabricError.messageOf(problem.problem));
    } else if (!(problem instanceof FabricPickle)) {
      throw FlanRuntimeError.methodArgType('messageOf', 1,
        'pickle', problem.typeName);
    }

    return FabricString.from(FabricError.messageOf(problem));
  }

  /**
   * Makes one of the namespace's function objects.
   *
   * @param {string} name The function's name.
   * @param {bigint} sequence Its sequence number.
   * @param {number} arity How many arguments it requires.
   * @param {number} optCount How many optional arguments it takes after them.
   * @param {(...args: Array<*>) => ?BaseFabricValue} impl What it does.
   * @returns {FabricFunction} The function.
   */
  static #functionOf(name, sequence, arity, optCount, impl) {
    return new FabricFunction(IotaFactory.builtIn(sequence, name), arity,
      (/** @type {Array<BaseFabricValue>} */ ...args) => {
        try {
          return impl(...args);
        } catch (e) {
          throw FlanRuntimeError.forFunction(e, name);
        }
      }, false, optCount);
  }

  static {
    Object.freeze(this);
  }
}
