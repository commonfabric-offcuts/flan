import {
  FabricInt, FabricPickle, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError, ProblemCatalog } from '@this/error';
import { FabricError } from '@this/std-core';

import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/error').ProblemCatalog} Catalog */

/**
 * The making of `Error`s from the errors the system raises (see the
 * manual's errors as values): a runtime error which is a catalogued problem
 * becomes an `Error`, its problem the pickle of the problem's facts and its
 * stack captured where it is made, which is in the function the problem
 * arose in (on the way out of it) or at the `try` it reaches first.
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
    if (!(error instanceof FlanRuntimeError) || (error.value !== null)
        || (error.problem === null) || (iotaFactory === null)) {
      return error;
    }

    const { name, facts } = error.problem;
    const problem = ErrorValues.problemValueOf(name, facts);
    const value   = new FabricError(iotaFactory.makeIota(), problem, null,
      Frames.capture(error.span));

    return value.carrier;
  }

  /**
   * Makes a system problem's pickle: `core.problem.<name>@1`, its payload a
   * record of its facts (an integer an `int`, a string a `string`, and a
   * value as is).
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts The facts.
   * @returns {FabricPickle} The pickle.
   */
  static problemValueOf(name, facts) {
    const fields = Object.entries(facts).map(([key, fact]) => {
      switch (typeof fact) {
        case 'bigint': {
          return [key, new FabricInt(fact)];
        }

        case 'number': {
          return [key, new FabricInt(BigInt(fact))];
        }

        case 'string': {
          return [key, FabricString.from(fact)];
        }

        default: {
          return [key, fact];
        }
      }
    });

    return new FabricPickle(new FabricSymbol(ProblemCatalog.tagOf(name)),
      new FabricRecord(/** @type {*} */ (fields)));
  }

  static {
    Object.freeze(this);
  }
}
