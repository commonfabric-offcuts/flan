import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricClass, FabricInt,
  FabricPickle, FabricRecord, FabricString, FabricSymbol, SystemIotas
} from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import { Call, Throw } from '@this/flan-ast';
import { FabricBreaker, FabricError } from '@this/std-core';
import { MessageText } from '@this/text-syntax';

import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/Frames').RawFrame} RawFrame */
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
 * no `Error`: it passes through every `try`. Its stack is captured all the
 * same, where an `Error`'s would be, for the vat's controller to see in
 * the `VatEnded` error's cause (see {@link #endingStackOf}).
 *
 * It is also where an `Error` is made on purpose ({@link #makeError}): by
 * `new Error(...)` (the class's `op new`, registered with `FabricClass`
 * here), and by a `throw` of a pickle, which is the same construction.
 */
export class ErrorValues {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {WeakMap<object, ReadonlyArray<RawFrame>>} The stacks of the errors
   * which end the run, each captured once (see {@link #endingStackOf}).
   */
  static #endingStacks = new WeakMap();

  /**
   * Makes an `Error`: the one construction which `new Error(...)` and a
   * `throw` of a pickle share. With no stack given, the stack is captured
   * here, its first frame the given site (the `new` or the `throw`).
   *
   * @param {FabricPickle} problem The problem.
   * @param {?FabricError} cause The cause, or `null` for none.
   * @param {?FabricArray} stack The stack to give it, or `null` to capture
   *   one.
   * @param {?FlanSpan} site The span of the construction, for the first
   *   frame of a captured stack.
   * @param {IotaFactory} iotaFactory The factory of the vat's identities.
   * @returns {FabricError} The error.
   */
  static makeError(problem, cause, stack, site, iotaFactory) {
    return new FabricError(iotaFactory.makeIota(), problem, cause,
      stack ?? Frames.capture(site));
  }

  /**
   * Gets the error to throw on, for an error caught on its way out of a
   * function or into a `try`: for a runtime error which is a catalogued
   * problem and carries no `Error` yet, the carrier of a new `Error` (its
   * stack captured now, its first frame with the error's span); for one which
   * carries an `Error` with an internal `iota`, which the system's own code
   * made (that of a `core:` source written in Flan, say), the carrier of the
   * same with an `iota` of the vat's, now that the program can reach it, just
   * as if a built-in had raised it; and for any other, the error itself. An
   * error which ends the run has its stack captured the first time (see
   * {@link #endingStackOf}), and one which arose in the system's own Flan code
   * is located where the program called that, as an `Error`'s carrier is.
   *
   * @param {*} error The error.
   * @param {?IotaFactory} iotaFactory The factory of the vat's identities,
   *   or `null` if there is none (and so no `Error` can be made).
   * @param {boolean} [fromUnlocated] Whether the error is on its way out of
   *   a function which has no span, being none of a program's text (code
   *   which a desugaring made): an error which ends the run, and which
   *   nothing in that function located, is then located by nothing outside
   *   it either (see `FlanRuntimeError.unlocated()`), as the function's
   *   frame is not. `false` (the default) for any other.
   * @returns {*} The error to throw on.
   */
  static carrierOf(error, iotaFactory, fromUnlocated = false) {
    if (ErrorValues.endsRun(error)) {
      if (!ErrorValues.#endingStacks.has(error)) {
        // The innermost function it leaves: where its stack is.
        const isSyntax = (error instanceof FlanSyntaxError);
        const stack    = Frames.capture(
          isSyntax ? error.callSpan : error.span, error.builtIns);
        const result   = (!isSyntax && Frames.isInSystem())
          ? FlanRuntimeError.relocated(error, FabricError.reportSpanOf(stack))
          : error;

        ErrorValues.#endingStacks.set(result, stack);

        if (result !== error) {
          return result;
        }
      }

      if (fromUnlocated) {
        FlanRuntimeError.unlocated(error);
      }

      return error;
    } else if (iotaFactory === null) {
      return error;
    } else if (error instanceof FlanSyntaxError) {
      return ErrorValues.#syntaxCarrierOf(error, iotaFactory);
    } else if (!(error instanceof FlanRuntimeError)) {
      return error;
    } else if (error.value !== null) {
      const value = /** @type {FabricError} */ (error.value);

      return (SystemIotas.isInternal(value.iota) && !iotaFactory.isInternal)
        ? ErrorValues.#numbered(value, iotaFactory).carrier
        : error;
    } else if (error.problem === null) {
      return error;
    }

    const { name, facts } = error.problem;
    const problem = ErrorValues.problemValueOf(name, facts);
    const value   = new FabricError(iotaFactory.makeIota(), problem, null,
      Frames.capture(error.span, error.builtIns));

    return value.carrier;
  }

  /**
   * Gets the stack of an error which ends the run, as {@link #carrierOf}
   * captured it in the innermost function the error left: the frames of
   * where it arose, as an `Error`'s stack would be, though no `Error` is
   * made of it.
   *
   * @param {*} error The error.
   * @returns {ReadonlyArray<RawFrame>} The frames, or none if the error left
   *   no function (or does not end the run).
   */
  static endingStackOf(error) {
    return ErrorValues.#endingStacks.get(error) ?? [];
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
   * Indicates whether something thrown ends the vat it was thrown in, with no
   * more of the vat's program run: an error which ends the run (see {@link
   * #endsRun}), a call of the vat's `exit`, a failure of the engine, or any
   * other error of which no `Error` is made (an internal error, say). A
   * breaker's escape is none of these: it ends what it ends once each `finally`
   * on its way has run.
   *
   * @param {*} thrown What was thrown.
   * @returns {boolean} `true` if it ends the vat.
   */
  static endsVat(thrown) {
    if (thrown instanceof FlanRuntimeError) {
      return ErrorValues.endsRun(thrown)
        || ((thrown.value === null) && (thrown.problem === null));
    } else if (thrown instanceof FlanSyntaxError) {
      return thrown.endsRun;
    }

    return FabricBreaker.escapeBreakerElseNull(thrown) === null;
  }

  /**
   * Gets the problem of an error, as the `Error` made of it has it: for a
   * syntax error, `NotWellFormed`, of its facts; for a runtime error which
   * is a catalogued problem, that problem's pickle (see
   * {@link #problemValueOf}).
   *
   * @param {*} error The error.
   * @returns {?FabricPickle} The problem, or `null` if the error is neither.
   */
  static problemOfElseNull(error) {
    if (error instanceof FlanSyntaxError) {
      return ErrorValues.#syntaxProblemOf(error);
    } else if ((error instanceof FlanRuntimeError)
        && (error.problem !== null)) {
      return ErrorValues.problemValueOf(
        error.problem.name, error.problem.facts);
    }

    return null;
  }

  /**
   * Makes a system problem's pickle: `core.problem.<name>@1`, its payload a
   * record of its facts, each field made the Flan value its kind says (see
   * the catalog's `FactKind`): an `int` an `int`, a `symbol` a `symbol`, a
   * `string` a `string`, `symbols` an array of symbols, a `boolean` a
   * `boolean`, and a `span` a record as a stack frame's `span` is. A fact
   * which is absent (`null` or left out) is left out of the payload.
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
   * Makes an `Error` which has an internal `iota` again, with the vat's next
   * one, and then its cause, likewise, and so on.
   *
   * @param {FabricError} error The error.
   * @param {IotaFactory} iotaFactory The factory of the vat's identities.
   * @returns {FabricError} The error made again, or `error` itself if its
   *   `iota` is not internal.
   */
  static #numbered(error, iotaFactory) {
    /** @type {Array<{ iota: FabricIota, error: FabricError }>} */
    const again  = [];
    /** @type {?FabricError} */
    let   result = error;

    while ((result !== null) && SystemIotas.isInternal(result.iota)) {
      again.push({ iota: iotaFactory.makeIota(), error: result });
      result = result.cause;
    }

    for (const { iota, error: { problem, stack } } of again.reverse()) {
      result = new FabricError(iota, problem, result, stack);
    }

    return /** @type {FabricError} */ (result);
  }

  /**
   * Gets the carrier of a new `Error` for a syntax error raised as the
   * program runs: its problem `NotWellFormed`, of the syntax error's facts,
   * and its stack's first frame the call which raised it, which the error
   * carries (see `FlanSyntaxError#callSpan`): what the program has called
   * since, as in a `finally` on the error's way, is no part of the stack.
   *
   * @param {FlanSyntaxError} error The syntax error.
   * @param {IotaFactory} iotaFactory The factory of the vat's identities.
   * @returns {FlanRuntimeError} The carrier.
   */
  static #syntaxCarrierOf(error, iotaFactory) {
    const problem = ErrorValues.#syntaxProblemOf(error);
    const value   = new FabricError(iotaFactory.makeIota(), problem, null,
      Frames.capture(error.callSpan, error.builtIns));

    return value.carrier;
  }

  /**
   * Makes the problem of a syntax error: `NotWellFormed`, of its facts.
   *
   * @param {FlanSyntaxError} error The syntax error.
   * @returns {FabricPickle} The problem.
   */
  static #syntaxProblemOf(error) {
    return ErrorValues.problemValueOf('NotWellFormed', {
      formatName: error.formatName,
      message:    error.catalogMessage,
      path:       error.path,
      line:       error.line,
      column:     error.column
    });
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

      case 'strings': {
        return new FabricArray(
          [...fact].map((s) => FabricString.from(String(s))));
      }

      case 'boolean': {
        return FabricBoolean.from(Boolean(fact));
      }

      case 'span': {
        return FabricError.spanValueOf(fact);
      }

      default: {
        return FabricString.from(String(fact));
      }
    }
  }

  /**
   * Constructs an `Error`, as the class's `op new` (`new Error(problem,
   * cause: c, stack: s)`): its one argument, the problem, a pickle; the
   * keyword arguments `cause`, an `Error`, and `stack`, an `array` (`[]` for
   * none), each optional. The stack is captured at the `new` unless one is
   * given, as a `throw` of a pickle does.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   * @returns {FabricError} The error.
   * @throws {FlanRuntimeError} Thrown if an argument is wrong: of the keyword
   *   arguments, for the ones not taken if there are any, and otherwise for the
   *   first in key order with a wrong value.
   */
  static #constructError(args, keywords) {
    const method = Call.NEW_METHOD;

    if (args.length !== 1) {
      throw FlanRuntimeError.methodArgCount(method, 1, args.length);
    }

    const problem = args[0];

    if (!(problem instanceof FabricPickle)) {
      throw FlanRuntimeError.methodArgClass(
        method, 1, 'Pickle', problem.className);
    }

    for (const key of keywords.keys()) {
      if (!Throw.KEYWORD_NAMES.includes(key)) {
        throw FlanRuntimeError.methodNoKeyword(method,
          BaseFabricValue.keysNotTaken(keywords.keys(),
            (k) => Throw.KEYWORD_NAMES.includes(k)));
      }
    }

    const cause = keywords.get('cause') ?? null;
    const stack = keywords.get('stack') ?? null;

    if ((cause !== null) && !(cause instanceof FabricError)) {
      throw FlanRuntimeError.optionWrongValue('cause', 'an `Error`',
        ErrorValues.#describe(cause), 'keyword');
    }

    if (stack !== null) {
      if (!(stack instanceof FabricArray)) {
        throw FlanRuntimeError.optionClass(
          'stack', ['Array'], stack.className, 'keyword');
      }

      const why = FabricError.stackProblemElseNull(stack);

      if (why !== null) {
        throw FlanRuntimeError.optionNotWellFormed(
          'stack', 'an `array` of stack frames', why, 'keyword');
      }
    }

    const iotaFactory = Frames.iotaFactoryElseNull();

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('the evaluation', 'one of a vat');
    }

    return ErrorValues.makeError(problem, cause, stack,
      Frames.state.callSite?.span ?? null, iotaFactory);
  }

  /**
   * Describes a value as a message says what it got: its type, or the class
   * of an object.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The description.
   */
  static #describe(value) {
    return `a value of class \`${MessageText.contentOf(value.className)}\``;
  }

  static {
    FabricClass.registerConstructor(FabricError.CLASS,
      (args, keywords) => ErrorValues.#constructError(args, keywords));
    Object.freeze(this);
  }
}
