import {
  FabricArray, FabricClass, FabricFunction, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, ProblemCatalog } from '@this/error';
import { FabricError } from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').CaptureSpec} CaptureSpec */
/**
 * @typedef {{ key: string, slot: number, opt: boolean }} KeywordParamSpec
 * A keyword parameter: its keyword, the local slot index it writes into (`-1`
 * for a placeholder), and whether a call may omit it.
 */
/**
 * @typedef {{ name: string, slot: number, type: ExpressionExec }}
 *   ParamTypeCheck
 * A parameter's type annotation check: the parameter's name for `NotAccepted`
 * (its keyword for a keyword parameter, otherwise its binding name), its local
 * slot index in the activation frame, and the translated type predicate
 * reference (resolved in the scope around the function).
 */
/**
 * @typedef {{
 *   requiredCount: number,
 *   requiredSlots: ?ReadonlyArray<number>,
 *   optCount: number,
 *   optSlots: ?ReadonlyArray<number>,
 *   hasRest: boolean,
 *   restSlot: number,
 *   keywords: ReadonlyArray<KeywordParamSpec>,
 *   hasKeywordRest: boolean,
 *   keywordRestSlot: number
 * }} ParamLayout
 * Parameter counts and local slot indices for a `FunctionExec`. When
 * `requiredSlots` is `null`, required positional arguments map directly to
 * slots `0..requiredCount-1` and optional positional arguments map directly to
 * `requiredCount..requiredCount+optCount-1`; otherwise `requiredSlots` and
 * `optSlots` give each positional parameter's slot index (`-1` for a
 * placeholder).
 */

/**
 * The executable form of a `Function`: what evaluating an `fn` does, which is
 * to make a new `FabricFunction` (with the next `iota` of the frame's vat,
 * named after the function if it has a name) with a flat capture array holding
 * only the free bindings its body (and nested closures) actually refer to. A
 * call allocates one flat local array of length `frameSize` (or reuses a
 * pre-allocated `ExecFrame` when `frameSize` is zero), stores each named
 * parameter's argument into its local slot (a placeholder parameter takes its
 * argument, or a rest one its arguments, and binds nothing), and evaluates the
 * body. One of the internal objects that `Translator` makes from a parsed
 * expression.
 */
export class FunctionExec {
  /** @type {?string} The function's name, or `null` for none. */
  #name;

  /** @type {number} Number of required positional parameters. */
  #requiredCount;

  /**
   * @type {?ReadonlyArray<number>} Local slot index for each required
   * positional parameter (`-1` for a placeholder), or `null` when all required
   * and optional positional parameters are named and occupy contiguous slots
   * starting at `0`.
   */
  #requiredSlots;

  /** @type {number} Number of optional positional parameters. */
  #optCount;

  /**
   * @type {?ReadonlyArray<number>} Local slot index for each optional
   * positional parameter (`-1` for a placeholder), or `null` when
   * {@link #requiredSlots} is `null`.
   */
  #optSlots;

  /** @type {boolean} Whether there is a rest parameter (placeholder or not). */
  #hasRest;

  /**
   * @type {number} Local slot index for the rest parameter, or `-1` for none
   * or a placeholder.
   */
  #restSlot;

  /** @type {ReadonlyArray<KeywordParamSpec>} The keyword parameters. */
  #keywords;

  /**
   * @type {?ReadonlyArray<{ key: string, opt: boolean }>} Precomputed keyword
   * descriptors passed to `FabricFunction`, or `null` when there are none.
   */
  #keywordSpecs;

  /**
   * @type {boolean} Whether there is a keyword rest parameter (placeholder or
   * not).
   */
  #hasKeywordRest;

  /**
   * @type {number} Local slot index for the keyword rest parameter, or `-1` for
   * none or a placeholder.
   */
  #keywordRestSlot;

  /** @type {boolean} Whether the function takes any keyword parameters. */
  #hasKeywords;

  /** @type {number} Number of local slots an activation needs. */
  #frameSize;

  /** @type {ReadonlyArray<CaptureSpec>} Flat capture descriptors. */
  #captureSpecs;

  /**
   * @type {number} Capture slot index filled with the constructed function
   * itself (for a standalone function expression referring to its own name),
   * or `-1` for none.
   */
  #selfCaptureSlot;

  /** @type {ExpressionExec} The expression a call evaluates. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /** @type {boolean} Whether this function has no span. */
  #unlocated;

  /** @type {boolean} Whether a call may produce `void`. */
  #resultOpt;

  /**
   * @type {?ReadonlyArray<ParamTypeCheck>} The parameter type checks, in
   * parameter order, or `null` when no parameter has a type annotation.
   */
  #paramChecks;

  /**
   * Constructs an instance.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ParamLayout} paramLayout Parameter counts and local slot indices.
   * @param {number} frameSize Number of local slots an activation needs.
   * @param {ReadonlyArray<CaptureSpec>} captureSpecs Flat capture descriptors.
   * @param {ExpressionExec} expr The expression a call evaluates, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {number} [selfCaptureSlot] Capture slot index for the function's
   *   own name, or `-1` (the default) for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (the
   *   node's `resultOpt`); `true` (the default) for one which may.
   * @param {?ReadonlyArray<ParamTypeCheck>} [paramChecks] Parameter type
   *   checks in parameter order, or `null` (the default) when no parameter
   *   has a type annotation.
   */
  constructor(name, paramLayout, frameSize, captureSpecs, expr, span,
      selfCaptureSlot = -1, resultOpt = true, paramChecks = null) {
    this.#name            = name;
    this.#requiredCount   = paramLayout.requiredCount;
    this.#requiredSlots   = (paramLayout.requiredSlots === null)
      ? null
      : Object.freeze([...paramLayout.requiredSlots]);
    this.#optCount        = paramLayout.optCount;
    this.#optSlots        = (paramLayout.optSlots === null)
      ? null
      : Object.freeze([...paramLayout.optSlots]);
    this.#hasRest         = paramLayout.hasRest;
    this.#restSlot        = paramLayout.restSlot;
    this.#keywords        = Object.freeze(
      paramLayout.keywords.map((k) => Object.freeze({ ...k })));
    this.#keywordSpecs    = (this.#keywords.length === 0)
      ? null
      : Object.freeze(
        this.#keywords.map(({ key, opt }) => Object.freeze({ key, opt })));
    this.#hasKeywordRest  = paramLayout.hasKeywordRest;
    this.#keywordRestSlot = paramLayout.keywordRestSlot;
    this.#hasKeywords     = (this.#keywords.length !== 0)
      || this.#hasKeywordRest;
    this.#frameSize       = frameSize;
    this.#captureSpecs    = captureSpecs;
    this.#selfCaptureSlot = selfCaptureSlot;
    this.#expr            = expr;
    this.#span            = span;
    this.#unlocated       = (span === null);
    this.#resultOpt       = resultOpt;
    this.#paramChecks     = (paramChecks === null)
      ? null
      : Object.freeze(paramChecks.map((c) => Object.freeze({ ...c })));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<CaptureSpec>} The flat capture descriptors. */
  get captureSpecs() {
    return this.#captureSpecs;
  }

  /** @returns {?string} The function's name, or `null` for none. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {?FlanSpan} The span an error about this function's expression
   * carries, or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Makes a new function closing over its flat captures from `frame`.
   *
   * @param {ExecFrame} frame The enclosing activation frame, which must be of
   *   a vat.
   * @returns {FabricFunction} The function.
   */
  evaluateElseNull(frame) {
    return this.makeFunction(frame);
  }

  /**
   * Makes a new function closing over `capturesOverride` if given (used by a
   * function-only `FuncsExec` run, which fills each function's captures in a
   * second pass once every function in the run is created), or over a newly
   * captured array from `frame` otherwise.
   *
   * @param {ExecFrame} frame The enclosing activation frame, which must be of
   *   a vat (which it takes its `iota` from).
   * @param {?Array<*>} [capturesOverride] Pre-allocated capture array to close
   *   over, or `null` (the default) to capture now from `frame`.
   * @returns {FabricFunction} The function.
   */
  makeFunction(frame, capturesOverride = null) {
    const iotaFactory = frame.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('frame', 'a frame of a vat');
    }

    let captures;

    if (capturesOverride !== null) {
      captures = capturesOverride;
    } else if (this.#captureSpecs.length === 0) {
      captures = /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY));
    } else {
      captures = ExecFrame.capture(frame, this.#captureSpecs);
    }

    let body;

    if (this.#frameSize === 0) {
      const callFrame = new ExecFrame(
        /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY)),
        captures, iotaFactory);

      body = () => {
        const state    = Frames.state;
        const caller   = state.top;
        const callSite = state.callSite;

        state.top = { name: this.#name, callSite, caller, iotaFactory };

        try {
          const result = this.#expr.evaluateElseNull(callFrame);

          if ((result === null) && !this.#resultOpt) {
            throw FlanRuntimeError.withSpan(
              FlanRuntimeError.voidFor(FunctionExec.#RESULT_USE),
              this.#expr.span);
          }

          return result;
        } catch (e) {
          throw ErrorValues.carrierOf(e, iotaFactory, this.#unlocated);
        } finally {
          state.top      = caller;
          state.callSite = callSite;
        }
      };
    } else if (this.#paramChecks === null) {
      body = (/** @type {Array<*>} */ ...args) => {
        const locals = new Array(this.#frameSize);

        if (this.#hasKeywords) {
          // The keyword arguments, which the function has checked, come last
          // (see `FabricFunction`). They are bound by a helper of their own,
          // which keeps this function's engine stack frame, which every level
          // of a recursion holds, small.
          FunctionExec.#bindKeywords(locals,
            /** @type {ReadonlyMap<string, BaseFabricValue>} */ (args.pop()),
            this.#keywords, this.#keywordRestSlot);
        }

        const requiredCount = this.#requiredCount;
        const requiredSlots = this.#requiredSlots;
        const optCount      = this.#optCount;

        if (requiredSlots === null) {
          for (let i = 0; i < requiredCount; i++) {
            locals[i] = args[i];
          }

          for (let i = 0; i < optCount; i++) {
            const at = requiredCount + i;

            locals[at] = (at < args.length) ? args[at] : null;
          }
        } else {
          const optSlots = /** @type {ReadonlyArray<number>} */ (
            this.#optSlots);

          for (let i = 0; i < requiredCount; i++) {
            const slot = requiredSlots[i];

            if (slot >= 0) {
              locals[slot] = args[i];
            }
          }

          for (let i = 0; i < optCount; i++) {
            const slot = optSlots[i];

            if (slot >= 0) {
              const at = requiredCount + i;

              locals[slot] = (at < args.length) ? args[at] : null;
            }
          }
        }

        if (this.#restSlot >= 0) {
          locals[this.#restSlot] =
            new FabricArray(args.slice(requiredCount + optCount));
        }

        const callFrame = new ExecFrame(locals, captures, iotaFactory);

        // The activation, for stack traces (see `Frames`): pushed here, with
        // the call site the caller recorded, and popped on the way out, which
        // restores the call site too, for a native method which calls this
        // again. An error which is a catalogued problem becomes an `Error`
        // on its way out, its stack captured with this activation innermost.
        const state    = Frames.state;
        const caller   = state.top;
        const callSite = state.callSite;

        state.top = { name: this.#name, callSite, caller, iotaFactory };

        try {
          const result = this.#expr.evaluateElseNull(callFrame);

          if ((result === null) && !this.#resultOpt) {
            // A function whose result is not marked `=> ?` must give a value.
            throw FlanRuntimeError.withSpan(
              FlanRuntimeError.voidFor(FunctionExec.#RESULT_USE),
              this.#expr.span);
          }

          return result;
        } catch (e) {
          throw ErrorValues.carrierOf(e, iotaFactory, this.#unlocated);
        } finally {
          state.top      = caller;
          state.callSite = callSite;
        }
      };
    } else {
      body = (/** @type {Array<*>} */ ...args) => {
        const locals = new Array(this.#frameSize);

        this.#bindArgs(locals, args);

        const callFrame = new ExecFrame(locals, captures, iotaFactory);

        this.#checkParams(callFrame);

        const state    = Frames.state;
        const caller   = state.top;
        const callSite = state.callSite;

        state.top = { name: this.#name, callSite, caller, iotaFactory };

        try {
          const result = this.#expr.evaluateElseNull(callFrame);

          if ((result === null) && !this.#resultOpt) {
            throw FlanRuntimeError.withSpan(
              FlanRuntimeError.voidFor(FunctionExec.#RESULT_USE),
              this.#expr.span);
          }

          return result;
        } catch (e) {
          throw ErrorValues.carrierOf(e, iotaFactory, this.#unlocated);
        } finally {
          state.top      = caller;
          state.callSite = callSite;
        }
      };
    }

    const self = new FabricFunction(iotaFactory.makeIota(this.#name),
      this.#requiredCount, body, this.#hasRest, this.#optCount,
      this.#keywordSpecs, this.#hasKeywordRest);

    if (this.#selfCaptureSlot >= 0) {
      captures[this.#selfCaptureSlot] = self;
    }

    return self;
  }

  /**
   * Stores a call's positional, rest, and keyword arguments into `locals`.
   * Used by the closure for functions with parameter type checks.
   *
   * @param {Array<*>} locals The activation's local slots.
   * @param {Array<*>} args The arguments passed to the body closure.
   */
  #bindArgs(locals, args) {
    if (this.#hasKeywords) {
      FunctionExec.#bindKeywords(locals,
        /** @type {ReadonlyMap<string, BaseFabricValue>} */ (args.pop()),
        this.#keywords, this.#keywordRestSlot);
    }

    const requiredCount = this.#requiredCount;
    const requiredSlots = this.#requiredSlots;
    const optCount      = this.#optCount;

    if (requiredSlots === null) {
      for (let i = 0; i < requiredCount; i++) {
        locals[i] = args[i];
      }

      for (let i = 0; i < optCount; i++) {
        const at = requiredCount + i;

        locals[at] = (at < args.length) ? args[at] : null;
      }
    } else {
      const optSlots = /** @type {ReadonlyArray<number>} */ (this.#optSlots);

      for (let i = 0; i < requiredCount; i++) {
        const slot = requiredSlots[i];

        if (slot >= 0) {
          locals[slot] = args[i];
        }
      }

      for (let i = 0; i < optCount; i++) {
        const slot = optSlots[i];

        if (slot >= 0) {
          const at = requiredCount + i;

          locals[slot] = (at < args.length) ? args[at] : null;
        }
      }
    }

    if (this.#restSlot >= 0) {
      locals[this.#restSlot] =
        new FabricArray(args.slice(requiredCount + optCount));
    }
  }

  /**
   * Checks each annotated parameter's bound value against its type predicate,
   * in parameter order, skipping omitted optional parameters (`null`). Runs
   * before this function's activation frame is pushed so a failing check is
   * located at the call site, like an argument-count or keyword error.
   *
   * @param {ExecFrame} callFrame The activation frame with bound parameters.
   */
  #checkParams(callFrame) {
    const checks = /** @type {ReadonlyArray<ParamTypeCheck>} */ (
      this.#paramChecks);
    const locals = callFrame.locals;

    for (let i = 0; i < checks.length; i++) {
      const check = checks[i];
      const value = locals[check.slot];

      if (value === null) {
        // An omitted optional parameter is not checked.
        continue;
      }

      const predicate = check.type.evaluateElseNull(callFrame);

      if (predicate === null) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.voidFor(FunctionExec.#PREDICATE_USE),
          check.type.span);
      }

      // Fast path for a class (built-in or user-defined): `Class.assertAccepts`
      // cannot be overridden, so `isInstance` agrees with `assertAccepts`.
      if (predicate instanceof FabricClass) {
        if (!predicate.isInstance(value)) {
          throw FlanRuntimeError.notAccepted(
            predicate.classNameString, value.className, check.name);
        }
        continue;
      }

      try {
        const method = FunctionExec.#ASSERT_ACCEPTS.methodFor(predicate, 1);

        method.call(predicate, value);
      } catch (e) {
        throw FunctionExec.#paramErrorOf(e, check.name);
      }
    }
  }

  //
  // Static members
  //

  /** @type {MethodCaller} Caller for a type predicate's `assertAccepts`. */
  static #ASSERT_ACCEPTS = new MethodCaller('assertAccepts');

  /** @type {string} The pickle tag of `NotAccepted`. */
  static #NOT_ACCEPTED_TAG = ProblemCatalog.tagOf('NotAccepted');

  /**
   * @type {string} What a type predicate expression is for, in the error for
   * one which produces `void`.
   */
  static #PREDICATE_USE = 'the receiver of a method call';

  /**
   * @type {string} What a function's result is for, in the error for one
   * which produces `void` where it may not.
   */
  static #RESULT_USE = 'the result of this function';

  /**
   * Enriches an unparameterized `NotAccepted` error thrown by a type
   * predicate's `assertAccepts()` with the failing parameter's name, leaving
   * any other error (or one that already names an inner parameter) unchanged.
   *
   * @param {*} error The thrown error.
   * @param {string} paramName The parameter's name.
   * @returns {*} The error to throw on.
   */
  static #paramErrorOf(error, paramName) {
    if (!(error instanceof FlanRuntimeError)) {
      return error;
    }

    if ((error.problem !== null) && (error.problem.name === 'NotAccepted')
        && (error.problem.facts.parameter === undefined)) {
      return FlanRuntimeError.notAccepted(
        error.problem.facts.predicate, error.problem.facts.className,
        paramName);
    }

    const errValue = error.value;

    if (errValue instanceof FabricError) {
      const problem = errValue.problem;

      if ((problem.tag.string === FunctionExec.#NOT_ACCEPTED_TAG)
          && (problem.payload instanceof FabricRecord)) {
        const payload   = problem.payload;
        const predicate = payload.getElseNull('predicate');
        const className = payload.getElseNull('className');
        const parameter = payload.getElseNull('parameter');

        if ((predicate instanceof FabricSymbol)
            && (className instanceof FabricSymbol)
            && (parameter === null) && (payload.size === 2)) {
          return FlanRuntimeError.notAccepted(
            predicate.string, className.string, paramName);
        }
      }
    }

    return error;
  }

  /**
   * Stores a call's keyword arguments into `locals`: each named keyword
   * parameter to the keyword argument of its keyword (or `null` for an omitted
   * optional one), and the keyword rest parameter, if named, to a record of the
   * keyword arguments no keyword parameter takes.
   *
   * @param {Array<*>} locals The activation's local slots.
   * @param {ReadonlyMap<string, BaseFabricValue>} given The keyword
   *   arguments, which the function has checked.
   * @param {ReadonlyArray<KeywordParamSpec>} keywords The keyword parameters
   *   (with `slot: -1` for placeholders).
   * @param {number} keywordRestSlot The keyword rest parameter's local slot,
   *   or `-1` for none or a placeholder.
   */
  static #bindKeywords(locals, given, keywords, keywordRestSlot) {
    for (let i = 0; i < keywords.length; i++) {
      const k = keywords[i];

      if (k.slot >= 0) {
        const value = given.get(k.key);

        locals[k.slot] = (value === undefined) ? null : value;
      }
    }

    if (keywordRestSlot >= 0) {
      // The keyword arguments no keyword parameter takes, as a record.
      const others = [];

      for (const [key, value] of given) {
        if (!keywords.some((k) => (k.key === key))) {
          others.push([key, value]);
        }
      }

      locals[keywordRestSlot] = new FabricRecord(others);
    }
  }

  static {
    Object.freeze(this);
  }
}
