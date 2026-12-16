import {
  FabricArray, FabricClass, FabricFunction, FabricRecord
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { ErrorValues } from '#p/ErrorValues';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').CaptureSpec} CaptureSpec */
/**
 * @typedef {{ key: string, slot: number, opt: boolean }} KeywordArgSpec
 * A declared keyword argument: its keyword, the local slot index it writes
 * into (`-1` for a placeholder), and whether a call may omit it.
 */
/**
 * @typedef {{ slot: number, type: ExpressionExec }} ArgTypeCheck
 * An argument's type annotation check: its local slot index in the activation
 * frame and the translated type predicate reference (resolved in the scope
 * around the function).
 */
/**
 * @typedef {{
 *   requiredCount: number,
 *   requiredSlots: ?ReadonlyArray<number>,
 *   optCount: number,
 *   optSlots: ?ReadonlyArray<number>,
 *   hasRest: boolean,
 *   restSlot: number,
 *   keywords: ReadonlyArray<KeywordArgSpec>,
 *   hasKeywordRest: boolean,
 *   keywordRestSlot: number
 * }} ArgLayout
 * Argument counts and local slot indices for a `FunctionExec`. When
 * `requiredSlots` is `null`, required positional arguments map directly to
 * slots `0..requiredCount-1` and optional positional arguments map directly to
 * `requiredCount..requiredCount+optCount-1`; otherwise `requiredSlots` and
 * `optSlots` give each positional argument declaration's slot index (`-1` for
 * a placeholder).
 */

/**
 * The executable form of a `Function`: what evaluating an `fn` does, which is
 * to make a new `FabricFunction` (with the next `iota` of the frame's vat,
 * named after the function if it has a name) with a flat capture array holding
 * only the free bindings its body (and nested closures) actually refer to. A
 * call allocates one flat local array of length `frameSize` (or reuses a
 * pre-allocated `ExecFrame` when `frameSize` is zero), stores each named
 * argument's value into its local slot (a placeholder argument takes what a
 * named one of its kind takes and binds nothing), and evaluates the body. One
 * of the internal objects that `Translator` makes from a parsed expression.
 */
export class FunctionExec {
  /** @type {?string} The function's name, or `null` for none. */
  #name;

  /** @type {number} Number of required positional arguments. */
  #requiredCount;

  /**
   * @type {?ReadonlyArray<number>} Local slot index for each required
   * positional argument (`-1` for a placeholder), or `null` when all required
   * and optional positional arguments are named and occupy contiguous slots
   * starting at `0`.
   */
  #requiredSlots;

  /** @type {number} Number of optional positional arguments. */
  #optCount;

  /**
   * @type {?ReadonlyArray<number>} Local slot index for each optional
   * positional argument (`-1` for a placeholder), or `null` when
   * {@link #requiredSlots} is `null`.
   */
  #optSlots;

  /** @type {boolean} Whether there is a rest argument (placeholder or not). */
  #hasRest;

  /**
   * @type {number} Local slot index for the rest argument, or `-1` for none
   * or a placeholder.
   */
  #restSlot;

  /** @type {ReadonlyArray<KeywordArgSpec>} The declared keyword arguments. */
  #keywords;

  /**
   * @type {?ReadonlyArray<{ key: string, opt: boolean }>} Precomputed keyword
   * descriptors passed to `FabricFunction`, or `null` when there are none.
   */
  #keywordSpecs;

  /**
   * @type {boolean} Whether there is a keyword rest argument (placeholder or
   * not).
   */
  #hasKeywordRest;

  /**
   * @type {number} Local slot index for the keyword rest argument, or `-1` for
   * none or a placeholder.
   */
  #keywordRestSlot;

  /** @type {boolean} Whether the function takes any keyword arguments. */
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
   * @type {?ReadonlyArray<ArgTypeCheck>} The argument type checks, in
   * declaration order, or `null` when no argument has a type annotation.
   */
  #argChecks;

  /**
   * @type {?ExpressionExec} The translated result type predicate reference
   * (resolved in the scope around the function), or `null` when the function
   * has no result type annotation.
   */
  #resultType;

  /**
   * Constructs an instance.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ArgLayout} argLayout Argument counts and local slot indices.
   * @param {number} frameSize Number of local slots an activation needs.
   * @param {ReadonlyArray<CaptureSpec>} captureSpecs Flat capture descriptors.
   * @param {ExpressionExec} expr The expression a call evaluates, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {number} [selfCaptureSlot] Capture slot index for the function's
   *   own name, or `-1` (the default) for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (the
   *   node's `resultOpt`); `true` (the default) for one which may.
   * @param {?ReadonlyArray<ArgTypeCheck>} [argChecks] Argument type checks in
   *   declaration order, or `null` (the default) when no argument has a type
   *   annotation.
   * @param {?ExpressionExec} [resultType] Translated result type predicate
   *   reference, or `null` (the default) when the function has none.
   */
  constructor(name, argLayout, frameSize, captureSpecs, expr, span,
      selfCaptureSlot = -1, resultOpt = true, argChecks = null,
      resultType = null) {
    this.#name            = name;
    this.#requiredCount   = argLayout.requiredCount;
    this.#requiredSlots   = (argLayout.requiredSlots === null)
      ? null
      : Object.freeze([...argLayout.requiredSlots]);
    this.#optCount        = argLayout.optCount;
    this.#optSlots        = (argLayout.optSlots === null)
      ? null
      : Object.freeze([...argLayout.optSlots]);
    this.#hasRest         = argLayout.hasRest;
    this.#restSlot        = argLayout.restSlot;
    this.#keywords        = Object.freeze(
      argLayout.keywords.map((k) => Object.freeze({ ...k })));
    this.#keywordSpecs    = (this.#keywords.length === 0)
      ? null
      : Object.freeze(
        this.#keywords.map(({ key, opt }) => Object.freeze({ key, opt })));
    this.#hasKeywordRest  = argLayout.hasKeywordRest;
    this.#keywordRestSlot = argLayout.keywordRestSlot;
    this.#hasKeywords     = (this.#keywords.length !== 0)
      || this.#hasKeywordRest;
    this.#frameSize       = frameSize;
    this.#captureSpecs    = captureSpecs;
    this.#selfCaptureSlot = selfCaptureSlot;
    this.#expr            = expr;
    this.#span            = span;
    this.#unlocated       = (span === null);
    this.#resultOpt       = resultOpt;
    this.#argChecks       = (argChecks === null)
      ? null
      : Object.freeze(argChecks.map((c) => Object.freeze({ ...c })));
    this.#resultType      = resultType;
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

    if ((this.#frameSize === 0) && (this.#resultType === null)) {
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
    } else if ((this.#argChecks === null) && (this.#resultType === null)) {
      body = (/** @type {Array<*>} */ ...args) => {
        const locals = new Array(this.#frameSize);

        // Keep this inline argument binding in sync with `#bindArgs` below;
        // it is inlined here to avoid an extra call frame on unannotated
        // functions.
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
    } else if (this.#frameSize === 0) {
      // Zero-local function with a result type (`#argChecks` is always `null`
      // when `#frameSize === 0`).
      const callFrame = new ExecFrame(
        /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY)),
        captures, iotaFactory);

      body = () => {
        const state    = Frames.state;
        const caller   = state.top;
        const callSite = state.callSite;

        state.top = { name: this.#name, callSite, caller, iotaFactory };

        try {
          return this.#checkResult(callFrame,
            this.#expr.evaluateElseNull(callFrame));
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

        if (this.#argChecks !== null) {
          this.#checkArgs(callFrame);
        }

        const state    = Frames.state;
        const caller   = state.top;
        const callSite = state.callSite;

        state.top = { name: this.#name, callSite, caller, iotaFactory };

        try {
          const result = this.#expr.evaluateElseNull(callFrame);

          if (this.#resultType !== null) {
            return this.#checkResult(callFrame, result);
          }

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
   * Used by the closure for functions with argument type checks. Keep in sync
   * with the inlined binding in `makeFunction`'s unannotated closure above.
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
   * Checks each annotated argument's bound value against its type predicate,
   * in declaration order, skipping omitted optional arguments (`null`). Runs
   * before this function's activation frame is pushed so a failing check is
   * located at the call site, like an argument-count or keyword error.
   *
   * @param {ExecFrame} callFrame The activation frame with bound arguments.
   */
  #checkArgs(callFrame) {
    const checks = /** @type {ReadonlyArray<ArgTypeCheck>} */ (
      this.#argChecks);
    const locals = callFrame.locals;

    for (let i = 0; i < checks.length; i++) {
      const check = checks[i];
      const value = locals[check.slot];

      if (value === null) {
        // An omitted optional argument is not checked.
        continue;
      }

      const predicate = check.type.evaluateElseNull(callFrame);

      if (predicate === null) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.voidFor(FunctionExec.#PREDICATE_USE),
          check.type.span);
      }

      // Fast path for a class (built-in or user-defined): `Class.assertAccepts`
      // cannot be overridden, so `isInstance` agrees with `assertAccepts` and
      // throws the same `NotAccepted` error directly.
      if (predicate instanceof FabricClass) {
        if (!predicate.isInstance(value)) {
          throw FlanRuntimeError.notAccepted(
            predicate.classNameString, value.className);
        }
        continue;
      }

      const method = FunctionExec.#ASSERT_ACCEPTS.methodFor(predicate, 1);

      method.call(predicate, value);
    }
  }

  /**
   * Checks a call's result against the function's result type predicate, and
   * returns the result. Runs inside this function's activation frame so a
   * failing check is located at the result type annotation inside this
   * function.
   *
   * @param {ExecFrame} callFrame The activation frame.
   * @param {?BaseFabricValue} result The value the body produced, or `null`
   *   for `void`.
   * @returns {BaseFabricValue} The accepted result.
   */
  #checkResult(callFrame, result) {
    const type     = /** @type {ExpressionExec} */ (this.#resultType);
    const typeSpan = type.span;

    if (result === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(FunctionExec.#RESULT_USE),
        typeSpan ?? this.#expr.span);
    }

    const predicate = type.evaluateElseNull(callFrame);

    if (predicate === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(FunctionExec.#PREDICATE_USE),
        typeSpan);
    }

    // Fast path for a class (built-in or user-defined): `Class.assertAccepts`
    // cannot be overridden, so `isInstance` agrees with `assertAccepts` and
    // throws the same `NotAccepted` error directly.
    if (predicate instanceof FabricClass) {
      if (!predicate.isInstance(result)) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.notAccepted(
            predicate.classNameString, result.className),
          typeSpan);
      }

      return result;
    }

    try {
      const method = FunctionExec.#ASSERT_ACCEPTS.methodFor(predicate, 1);

      Frames.state.callSite = typeSpan;
      method.call(predicate, result);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, typeSpan);
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {MethodCaller} Caller for a type predicate's `assertAccepts`. */
  static #ASSERT_ACCEPTS = new MethodCaller('assertAccepts');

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
   * Stores a call's keyword arguments into `locals`: each named keyword
   * argument declaration to the value passed under its keyword (or `null` for
   * an omitted optional one), and the keyword rest argument, if named, to a
   * record of the keyword arguments passed whose keywords the function does
   * not declare.
   *
   * @param {Array<*>} locals The activation's local slots.
   * @param {ReadonlyMap<string, BaseFabricValue>} given The keyword
   *   arguments passed, which the function has checked.
   * @param {ReadonlyArray<KeywordArgSpec>} keywords The declared keyword
   *   arguments (with `slot: -1` for placeholders).
   * @param {number} keywordRestSlot The keyword rest argument's local slot,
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
      // The keyword arguments not declared individually, as a record.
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
