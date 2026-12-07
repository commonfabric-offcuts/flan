import {
  FabricArray, FabricBoolean, FabricInt, FabricPickle, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError, ProblemCatalog } from '@this/error';
import { FabricError } from '@this/std-core';

import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/error').ProblemCatalog} Catalog */

/**
 * The making of `Error`s from the errors the system raises (see the
 * manual's errors as values): a runtime error which is a catalogued problem
 * becomes an `Error`, its problem the pickle of the problem's facts and its
 * stack captured where it is made, which is in the function the problem
 * arose in (on the way out of it) or at the `try` it reaches first. So does
 * a syntax error raised as the program runs (a data format's `parse` or
 * `read`), as the problem `NotWellFormed`, its first frame the call which
 * raised it. An error which ends the run (see {@link #endsRun}) becomes
 * no `Error`: it passes through every `try`.
 */
export class ErrorValues {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Gets the error to throw on, for an error caught on its way out of a
   * function or into a `try`: for a runtime error which is a catalogued
   * problem and carries no `Error` yet, the carrier of a new `Error` (its
   * stack captured now, its first frame with the error's span); and for any
   * other, the error itself.
   *
   * @param {*} error The error.
   * @param {?IotaFactory} iotaFactory The factory of the vat's identities,
   *   or `null` if there is none (and so no `Error` can be made).
   * @returns {*} The error to throw on.
   */
  static carrierOf(error, iotaFactory) {
    if ((iotaFactory === null) || ErrorValues.endsRun(error)) {
      return error;
    } else if (error instanceof FlanSyntaxError) {
      return ErrorValues.#syntaxCarrierOf(error, iotaFactory);
    } else if (!(error instanceof FlanRuntimeError) || (error.value !== null)
        || (error.problem === null)) {
      return error;
    }

    const { name, facts } = error.problem;
    const problem = ErrorValues.problemValueOf(name, facts);
    const value   = new FabricError(iotaFactory.makeIota(), problem, null,
      Frames.capture(error.span));

    return value.carrier;
  }

  /**
   * Indicates whether an error ends the run: a runtime error whose problem
   * the catalog says does (see `ProblemCatalog.endsRun()`), or a syntax
   * error about text past one of the implementation's limits. Such an error
   * is past a stated limit, outside the contract, so no `try` in the vat
   * catches it, and no `Error` is made of it.
   *
   * @param {*} error The error.
   * @returns {boolean} `true` if it ends the run.
   */
  static endsRun(error) {
    if (error instanceof FlanRuntimeError) {
      const problem = error.problem;

      return (problem !== null) && ProblemCatalog.endsRun(problem.name);
    } else if (error instanceof FlanSyntaxError) {
      return error.endsRun;
    } else {
      return false;
    }
  }

  /**
   * Makes a system problem's pickle: `core.problem.<name>@1`, its payload a
   * record of its facts, each field made the Flan value its kind says (see
   * the catalog's `FactKind`): an `int` an `int`, a `symbol` a `symbol`, a
   * `string` a `string`, `symbols` an array of symbols, and a `boolean` a
   * `boolean`. A fact which is absent (`null` or left out) is left out of
   * the payload.
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts The facts.
   * @returns {FabricPickle} The pickle.
   */
  static problemValueOf(name, facts) {
    const specs  = ProblemCatalog.fieldsOf(name) ?? [];
    /** @type {Array<[string, *]>} */
    const fields = [];

    for (const { name: field, kind } of specs) {
      const fact = facts[field];

      if ((fact === null) || (fact === undefined)) {
        continue;
      }

      fields.push([field, ErrorValues.#valueOf(kind, fact)]);
    }

    return new FabricPickle(new FabricSymbol(ProblemCatalog.tagOf(name)),
      new FabricRecord(/** @type {*} */ (fields)));
  }

  /**
   * Gets the carrier of a new `Error` for a syntax error raised as the
   * program runs: its problem `NotWellFormed`, of the syntax error's facts,
   * and its stack's first frame the call which raised it (the call site the
   * innermost activation recorded last).
   *
   * @param {FlanSyntaxError} error The syntax error.
   * @param {IotaFactory} iotaFactory The factory of the vat's identities.
   * @returns {FlanRuntimeError} The carrier.
   */
  static #syntaxCarrierOf(error, iotaFactory) {
    const problem = ErrorValues.problemValueOf('NotWellFormed', {
      format:  error.format,
      message: error.catalogMessage,
      path:    error.path,
      line:    error.line,
      column:  error.column
    });
    const value   = new FabricError(iotaFactory.makeIota(), problem, null,
      Frames.capture(Frames.state.callSite));

    return value.carrier;
  }

  /**
   * Makes the Flan value of one fact, by its kind.
   *
   * @param {string} kind The fact's kind.
   * @param {*} fact The fact.
   * @returns {*} The value.
   */
  static #valueOf(kind, fact) {
    switch (kind) {
      case 'int': {
        return new FabricInt(BigInt(fact));
      }

      case 'symbol': {
        return new FabricSymbol(String(fact));
      }

      case 'symbols': {
        return new FabricArray(
          [...fact].map((s) => new FabricSymbol(String(s))));
      }

      case 'boolean': {
        return FabricBoolean.from(Boolean(fact));
      }

      default: {
        return FabricString.from(String(fact));
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
