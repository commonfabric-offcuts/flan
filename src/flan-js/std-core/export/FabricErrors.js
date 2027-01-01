import {
  BaseFabricValue, FabricFunction, FabricInt, FabricPickle, FabricRecord,
  FabricString, SystemIotas
} from '@this/data-model';
import { FlanRuntimeError, LineLocator, SpanText } from '@this/error';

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
 *   lines and columns with the source text, by code points without it; given
 *   an `Error`, where a host reports that it is.
 */
export class FabricErrors {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {FabricRecord} The namespace, as `core:errors` serves it. */
  static RECORD = new FabricRecord([
    ['locationOf', FabricErrors.#functionOf(
      'locationOf', 1, 1, FabricErrors.#locationOf)],
    ['messageOf', FabricErrors.#functionOf(
      'messageOf', 1, 0, FabricErrors.#messageOf)]
  ]);

  /**
   * The function `locationOf()`.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The span, a record of `path`,
   *   `start`, and `length`, any of which may be absent, or an `Error`; and
   *   then, if to hand, the source text.
   * @returns {?FabricString} The location, or `null` (`void`) for none.
   */
  static #locationOf([span, text]) {
    const name = 'locationOf';

    BaseFabricValue.mustBeValue(span);

    const isError = (span instanceof FabricError);

    if (!(isError || (span instanceof FabricRecord))) {
      throw FlanRuntimeError.methodArgClass(name, 1, 'Record', span.className);
    } else if ((text !== undefined) && !(text instanceof FabricString)) {
      BaseFabricValue.mustBeValue(text);
      throw FlanRuntimeError.methodArgClass(name, 2, 'String', text.className);
    }

    const theSpan = isError
      ? (span.reportSpan ?? {})
      : FabricErrors.#spanOf(name, span);
    const result  = SpanText.locationOf(
      (text === undefined) ? null : new LineLocator(text.text), null, theSpan);

    return (result === null) ? null : FabricString.from(result);
  }

  /**
   * Gets a span from the record of one which a function is given.
   *
   * @param {string} name The function's name.
   * @param {FabricRecord} span The record, the function's first argument.
   * @returns {{ path?: string, start?: number, length?: number }} The span.
   * @throws {FlanRuntimeError} Thrown if a field of it is wrong.
   */
  static #spanOf(name, span) {
    /** @type {{ path?: string, start?: number, length?: number }} */
    const theSpan = {};

    for (const key of ['start', 'length']) {
      const value = span.getElseNull(key);

      if (value === null) {
        continue;
      } else if (!(value instanceof FabricInt) || (value.value < 0n)) {
        throw FlanRuntimeError.methodArgProblem(name, 1, 'a span record',
          `\`${key}\` must be an \`int\`, not negative.`);
      } else if (value.value > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw FlanRuntimeError.methodArgProblem(name, 1, 'a span record',
          `\`${key}\` too large: more than ${Number.MAX_SAFE_INTEGER}.`);
      }

      theSpan[/** @type {'start'|'length'} */ (key)] = Number(value.value);
    }

    const path = span.getElseNull('path');

    if (path !== null) {
      if (!(path instanceof FabricString)) {
        throw FlanRuntimeError.methodArgProblem(name, 1, 'a span record',
          '`path` must be a `string`.');
      }

      theSpan.path = path.text;
    }

    return theSpan;
  }

  /**
   * The function `messageOf()`.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The problem, or an `Error`.
   * @returns {FabricString} The message.
   */
  static #messageOf([problem]) {
    BaseFabricValue.mustBeValue(problem);

    if (problem instanceof FabricError) {
      return FabricString.from(FabricError.messageOf(problem.problem));
    } else if (!(problem instanceof FabricPickle)) {
      throw FlanRuntimeError.methodArgClass('messageOf', 1,
        'Pickle', problem.className);
    }

    return FabricString.from(FabricError.messageOf(problem));
  }

  /**
   * Makes one of the namespace's function objects.
   *
   * @param {string} name The function's name.
   * @param {number} arity How many arguments it requires.
   * @param {number} optCount How many optional arguments it takes after them.
   * @param {(args: ReadonlyArray<BaseFabricValue>) => ?BaseFabricValue}
   *   impl What it does.
   * @returns {FabricFunction} The function.
   */
  static #functionOf(name, arity, optCount, impl) {
    return new FabricFunction(
      SystemIotas.sharedExport('core:errors', name), arity,
      (args) => {
        try {
          return impl(args);
        } catch (e) {
          throw FlanRuntimeError.forFunction(e, name, 'core:errors');
        }
      }, false, optCount);
  }

  static {
    Object.freeze(this);
  }
}
