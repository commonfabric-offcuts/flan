import {
  FabricArray, FabricClass, FabricFunction, FabricRecord
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricForwarder, FabricGuard } from '@this/std-core';

import { CallSite } from '#p/CallSite';
import { ErrorValues } from '#p/ErrorValues';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';
import { GuardCheck } from '#p/GuardCheck';
import { LiteralExec } from '#p/LiteralExec';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/data-model').IotaMaker} IotaMaker */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').CaptureSpec} CaptureSpec */
/**
 * @typedef {{ key: string, slot: number, opt: boolean }} KeywordArgSpec
 * A declared keyword argument: its keyword, the local slot index it writes
 * into (`-1` for a placeholder), and whether a call may omit it.
 */
/**
 * @typedef {{ slot: number, guard: ExpressionExec, deferStatic?: boolean }}
 *   ArgGuardCheck
 * An argument's guard check: its local slot index in the activation frame, the
 * translated guard expression (evaluated in the enclosing scope or class scope,
 * or the class's static scope when `deferStatic` is `true`), and whether it
 * names a static member of the enclosing class.
 */
/**
 * @typedef {{
 *   args: ?Array<?BaseFabricValue>,
 *   result: ?BaseFabricValue,
 *   resolve: ?(() => void)
 * }} ResolvedGuards
 * Pre-evaluated guards for a constructed function (or shared across a class's
 * methods/helpers). When `resolve` is non-null, the function belongs to a run
 * whose settlement pass has not yet run (for example, when called early from a
 * sibling class's `extends` expression); calling `resolve()` evaluates the
 * guards on demand and clears `resolve` on success.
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

  /** @type {boolean} Whether a call may produce `void`. */
  #resultOpt;

  /**
   * @type {?ReadonlyArray<ArgGuardCheck>} The argument guard checks, in
   * declaration order, or `null` when no argument has a guard.
   */
  #argChecks;

  /**
   * @type {?ExpressionExec} The translated result guard expression, or `null`
   * when the function has no result guard.
   */
  #resultGuard;

  /**
   * @type {boolean} Whether a call of a function with a result guard may
   * produce `void`, which the guard is not asked about.
   */
  #resultGuardOpt;

  /**
   * @type {boolean} Whether {@link #resultGuard} names a static member of the
   * enclosing class (evaluated at the end of the static declaration phase).
   */
  #resultDeferStatic;

  /**
   * @type {?FlanSpan} The span for locating result-guard errors, or `null`.
   */
  #resultSpan;

  /**
   * @type {boolean} Whether any argument or result guard requires runtime
   * evaluation (non-literal or static-member-scoped).
   */
  #hasDynamicGuards;

  /**
   * @type {boolean} Whether any argument or result guard names a static member
   * of the enclosing class.
   */
  #hasStaticMemberGuards;

  /**
   * @type {?ResolvedGuards} Pre-resolved constant guards when all guards on
   * this function are compile-time constants (`LiteralExec`), or `null`.
   */
  #staticGuards;

  /**
   * @type {?IotaMaker} The maker of the function's `iota`, or `null` for that
   * of the vat it is made in.
   */
  #iotaMaker;

  /**
   * Constructs an instance.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ArgLayout} argLayout Argument counts and local slot indices.
   * @param {number} frameSize Number of local slots an activation needs.
   * @param {ReadonlyArray<CaptureSpec>} captureSpecs Flat capture descriptors.
   * @param {ExpressionExec} expr The expression a call evaluates, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own, or
   *   that of the nearest part around it which has one, with any path it
   *   inherits filled in; or `null` for none.
   * @param {number} [selfCaptureSlot] Capture slot index for the function's
   *   own name, or `-1` (the default) for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (the
   *   node's `resultOpt`); `true` (the default) for one which may.
   * @param {?ReadonlyArray<ArgGuardCheck>} [argChecks] Argument guard checks
   *   in declaration order, or `null` (the default) when no argument has a
   *   guard.
   * @param {?ExpressionExec} [resultGuard] Translated result guard expression,
   *   or `null` (the default) when the function has none.
   * @param {boolean} [resultDeferStatic] Whether `resultGuard` names a static
   *   member of the enclosing class (default `false`).
   * @param {boolean} [resultGuardOpt] Whether a call of a function with a
   *   result guard may produce `void`, as one with an `OptionalGuard` may
   *   (default `false`).
   * @param {?IotaMaker} [iotaMaker] The maker of the function's `iota`, or
   *   `null` (the default) for that of the vat it is made in.
   */
  constructor(name, argLayout, frameSize, captureSpecs, expr, span,
      selfCaptureSlot = -1, resultOpt = true, argChecks = null,
      resultGuard = null, resultDeferStatic = false, resultGuardOpt = false,
      iotaMaker = null) {
    this.#name              = name;
    this.#requiredCount     = argLayout.requiredCount;
    this.#requiredSlots     = (argLayout.requiredSlots === null)
      ? null
      : Object.freeze([...argLayout.requiredSlots]);
    this.#optCount          = argLayout.optCount;
    this.#optSlots          = (argLayout.optSlots === null)
      ? null
      : Object.freeze([...argLayout.optSlots]);
    this.#hasRest           = argLayout.hasRest;
    this.#restSlot          = argLayout.restSlot;
    this.#keywords          = Object.freeze(
      argLayout.keywords.map((k) => Object.freeze({ ...k })));
    this.#keywordSpecs      = (this.#keywords.length === 0)
      ? null
      : Object.freeze(
        this.#keywords.map(({ key, opt }) => Object.freeze({ key, opt })));
    this.#hasKeywordRest    = argLayout.hasKeywordRest;
    this.#keywordRestSlot   = argLayout.keywordRestSlot;
    this.#hasKeywords       = (this.#keywords.length !== 0)
      || this.#hasKeywordRest;
    this.#frameSize         = frameSize;
    this.#captureSpecs      = captureSpecs;
    this.#selfCaptureSlot   = selfCaptureSlot;
    this.#expr              = expr;
    this.#span              = span;
    this.#resultOpt         = resultOpt;
    this.#argChecks         = (argChecks === null)
      ? null
      : Object.freeze(argChecks.map((c) => Object.freeze({ ...c })));
    this.#resultGuard       = resultGuard;
    this.#resultGuardOpt    = resultGuardOpt;
    this.#resultDeferStatic = resultDeferStatic;
    this.#iotaMaker         = iotaMaker;
    this.#resultSpan        = (resultGuard === null)
      ? null
      : (resultGuard.span ?? expr.span);

    const hasStaticMemberArg = (this.#argChecks !== null)
      && this.#argChecks.some((c) => c.deferStatic === true);

    this.#hasStaticMemberGuards = hasStaticMemberArg || resultDeferStatic;

    const hasDynamicArg = (this.#argChecks !== null)
      && this.#argChecks.some((c) =>
        (c.deferStatic === true) || !(c.guard instanceof LiteralExec));
    const hasDynamicRes = (resultGuard !== null)
      && (resultDeferStatic || !(resultGuard instanceof LiteralExec));

    this.#hasDynamicGuards = hasDynamicArg || hasDynamicRes;

    if (!this.#hasDynamicGuards
        && ((this.#argChecks !== null) || (resultGuard !== null))) {
      // Keep the same non-frozen object and array shape as dynamic
      // `ResolvedGuards` so `#checkArgs` and `#checkResult` stay monomorphic.
      this.#staticGuards = {
        args: (this.#argChecks === null)
          ? null
          : this.#argChecks.map((c) =>
            /** @type {LiteralExec} */ (c.guard).value),
        result: (resultGuard === null)
          ? null
          : /** @type {LiteralExec} */ (resultGuard).value,
        resolve: null
      };
    } else {
      this.#staticGuards = null;
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<CaptureSpec>} The flat capture descriptors. */
  get captureSpecs() {
    return this.#captureSpecs;
  }

  /**
   * @returns {boolean} Whether any argument or result guard requires runtime
   * evaluation (non-constant or static-member-scoped).
   */
  get hasDynamicGuards() {
    return this.#hasDynamicGuards;
  }

  /**
   * @returns {boolean} Whether any argument or result guard names a static
   * member of the enclosing class.
   */
  get hasStaticMemberGuards() {
    return this.#hasStaticMemberGuards;
  }

  /**
   * @returns {boolean} Whether this function has any argument or result guard.
   */
  get hasGuards() {
    return (this.#argChecks !== null) || (this.#resultGuard !== null);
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
   * @returns {?ResolvedGuards} The pre-resolved constant guards when all
   * guards on this function are compile-time constants, or `null`.
   */
  get staticGuards() {
    return this.#staticGuards;
  }

  /**
   * Allocates an unresolved {@link ResolvedGuards} holder whose guards will be
   * filled by {@link #fillGuards} (used by `ClassExec` so `makeClass` can
   * share one holder per method/helper before `resolveClassGuards` runs).
   *
   * @returns {ResolvedGuards} The empty holder.
   */
  makeEmptyGuards() {
    return {
      args:    (this.#argChecks === null)
        ? null
        : new Array(this.#argChecks.length).fill(null),
      result:  null,
      resolve: null
    };
  }

  /**
   * Clones a {@link ResolvedGuards} holder (for a static method or static
   * helper that has static-member-scoped guards, so each class/subclass part
   * gets its own copy).
   *
   * @param {ResolvedGuards} base The class-level holder with outer/run guards.
   * @returns {ResolvedGuards} The cloned holder.
   */
  cloneGuards(base) {
    return {
      args:    (base.args === null) ? null : [...base.args],
      result:  base.result,
      resolve: null
    };
  }

  /**
   * Evaluates all non-static-member argument guards (in declaration order) and
   * the non-static-member result guard against `guardFrame`, storing them into
   * `target`.
   *
   * @param {ResolvedGuards} target The holder to populate.
   * @param {ExecFrame} guardFrame The enclosing or class frame.
   */
  fillGuards(target, guardFrame) {
    if (this.#argChecks !== null) {
      const args = target.args ?? new Array(this.#argChecks.length).fill(null);

      for (let i = 0; i < this.#argChecks.length; i++) {
        const check = this.#argChecks[i];

        if (check.deferStatic === true) {
          continue;
        }

        args[i] = FunctionExec.#evalGuard(
          check.guard, guardFrame, this.#span);
      }

      target.args = args;
    }

    if ((this.#resultGuard !== null) && !this.#resultDeferStatic) {
      target.result = FunctionExec.#evalGuard(
        this.#resultGuard, guardFrame, this.#span);
    }
  }

  /**
   * Evaluates all non-static-member guards against `guardFrame` and returns a
   * fresh {@link ResolvedGuards} holder.
   *
   * @param {ExecFrame} guardFrame The enclosing or class frame.
   * @returns {ResolvedGuards} The resolved guards.
   */
  evaluateGuards(guardFrame) {
    const resolved = this.makeEmptyGuards();

    this.fillGuards(resolved, guardFrame);
    return resolved;
  }

  /**
   * Creates a deferred {@link ResolvedGuards} holder for a function in a
   * `FuncsExec` run, evaluating against `guardFrame` once the run settles (or
   * on demand if called early from a sibling class's `extends` expression).
   *
   * @param {ExecFrame} guardFrame The enclosing block frame.
   * @returns {ResolvedGuards} The deferred holder.
   */
  makeDeferredGuards(guardFrame) {
    /** @type {ResolvedGuards} */
    const resolved = this.makeEmptyGuards();

    resolved.resolve = () => {
      if (resolved.resolve === null) {
        return;
      }

      this.fillGuards(resolved, guardFrame);
      resolved.resolve = null;
    };

    return resolved;
  }

  /**
   * Lists the static-member-scoped guard entries on this function in text
   * order (argument guards in declaration order, then result guard), for
   * wiring `MemberGuardExec` at the end of the static declaration phase.
   *
   * @returns {Array<{ guard: ExpressionExec, argIndex: number }>} The entries
   *   (`argIndex >= 0` for an argument slot, `-1` for the result guard).
   */
  staticMemberGuardEntries() {
    /** @type {Array<{ guard: ExpressionExec, argIndex: number }>} */
    const entries = [];

    if (this.#argChecks !== null) {
      for (let i = 0; i < this.#argChecks.length; i++) {
        if (this.#argChecks[i].deferStatic === true) {
          entries.push({ guard: this.#argChecks[i].guard, argIndex: i });
        }
      }
    }

    if ((this.#resultGuard !== null) && this.#resultDeferStatic) {
      entries.push({ guard: this.#resultGuard, argIndex: -1 });
    }

    return entries;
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
   * captured array from `frame` otherwise. When `guardsOverride` is omitted,
   * any dynamic argument/result guards are evaluated right now in `frame`.
   *
   * @param {ExecFrame} frame The enclosing activation frame, which must be of
   *   a vat (which it takes its `iota` from).
   * @param {?Array<*>} [capturesOverride] Pre-allocated capture array to close
   *   over, or `null` (the default) to capture now from `frame`.
   * @param {?ResolvedGuards} [guardsOverride] Pre-resolved or deferred guards
   *   (from `FuncsExec` or `ClassExec`), or `undefined` to resolve now from
   *   `frame`.
   * @returns {FabricFunction} The function.
   */
  makeFunction(frame, capturesOverride = null, guardsOverride = undefined) {
    const iotaFactory = frame.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('frame', 'a frame of a vat');
    }

    /** @type {?ResolvedGuards} */
    let resolved;

    if (guardsOverride !== undefined) {
      resolved = guardsOverride;
    } else if (!this.hasGuards) {
      resolved = null;
    } else if (!this.#hasDynamicGuards) {
      resolved = this.#staticGuards;
    } else {
      resolved = this.evaluateGuards(frame);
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

    if ((this.#frameSize === 0) && (this.#resultGuard === null)) {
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
          throw this.#thrownOf(e, iotaFactory);
        } finally {
          state.top      = caller;
          state.callSite = callSite;
        }
      };
    } else if ((this.#argChecks === null) && (this.#resultGuard === null)) {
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
          throw this.#thrownOf(e, iotaFactory);
        } finally {
          state.top      = caller;
          state.callSite = callSite;
        }
      };
    } else if (this.#frameSize === 0) {
      // Zero-local function with a result guard (`#argChecks` is always `null`
      // when `#frameSize === 0`).
      const callFrame = new ExecFrame(
        /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY)),
        captures, iotaFactory);
      const guards    = /** @type {ResolvedGuards} */ (resolved);

      body = () => {
        const state    = Frames.state;
        const caller   = state.top;
        const callSite = state.callSite;

        if (guards.resolve !== null) {
          guards.resolve();
        }

        state.top = { name: this.#name, callSite, caller, iotaFactory };

        try {
          return this.#checkResult(
            /** @type {BaseFabricValue} */ (guards.result),
            this.#expr.evaluateElseNull(callFrame));
        } catch (e) {
          throw this.#thrownOf(e, iotaFactory);
        } finally {
          state.top      = caller;
          state.callSite = callSite;
        }
      };
    } else {
      const guards    = /** @type {ResolvedGuards} */ (resolved);
      const argGuards = guards.args;

      body = (/** @type {Array<*>} */ ...args) => {
        const state    = Frames.state;
        const caller   = state.top;
        const callSite = state.callSite;

        if (guards.resolve !== null) {
          guards.resolve();
        }

        const locals = new Array(this.#frameSize);

        this.#bindArgs(locals, args);

        if (argGuards !== null) {
          this.#checkArgs(locals, argGuards, callSite);
        }

        const callFrame = new ExecFrame(locals, captures, iotaFactory);

        state.top = { name: this.#name, callSite, caller, iotaFactory };

        try {
          const result = this.#expr.evaluateElseNull(callFrame);

          if (this.#resultGuard !== null) {
            return this.#checkResult(
              /** @type {BaseFabricValue} */ (guards.result), result);
          }

          if ((result === null) && !this.#resultOpt) {
            throw FlanRuntimeError.withSpan(
              FlanRuntimeError.voidFor(FunctionExec.#RESULT_USE),
              this.#expr.span);
          }

          return result;
        } catch (e) {
          throw this.#thrownOf(e, iotaFactory);
        } finally {
          state.top      = caller;
          state.callSite = callSite;
        }
      };
    }

    const self = new FabricFunction(
      (this.#iotaMaker ?? iotaFactory).makeIota(this.#name),
      this.#requiredCount, body, this.#hasRest, this.#optCount,
      this.#keywordSpecs, this.#hasKeywordRest);

    if (this.#selfCaptureSlot >= 0) {
      captures[this.#selfCaptureSlot] = self;
    }

    return self;
  }

  /**
   * Stores a call's positional, rest, and keyword arguments into `locals`.
   * Used by the closure for functions with argument guard checks. Keep in sync
   * with the inlined binding in `makeFunction`'s unguarded closure above.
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
   * Checks each guarded argument's bound value against its pre-evaluated
   * guard, in declaration order, skipping omitted optional arguments (`null`).
   * Runs before this function's activation frame is pushed so a failing check
   * is located at the call site, like an argument-count or keyword error.
   *
   * @param {Array<*>} locals The activation's local slots with bound arguments.
   * @param {ReadonlyArray<?BaseFabricValue>} guards Pre-evaluated guards,
   *   parallel to {@link #argChecks}.
   * @param {?CallSite} callSite The site of the call, which is recorded again
   *   once this is done; or `null` if the host made it.
   */
  #checkArgs(locals, guards, callSite) {
    const checks = /** @type {ReadonlyArray<ArgGuardCheck>} */ (
      this.#argChecks);

    try {
      for (let i = 0; i < checks.length; i++) {
        const value = locals[checks[i].slot];

        if (value !== null) {
          // An omitted optional argument is not checked. The check of the one
          // before may have recorded a site of its own (see
          // `Frames.noteCallback()`).
          Frames.state.callSite = callSite;
          FunctionExec.#checkArg(
            /** @type {BaseFabricValue} */ (guards[i]), value);
        }
      }
    } catch (e) {
      // The check is part of the call, and so is an error of whichever built-in
      // made that, if one did.
      throw FlanRuntimeError.withSpan(
        e, null, callSite?.builtIns ?? CallSite.NONE);
    } finally {
      Frames.state.callSite = callSite;
    }
  }

  /**
   * Gets the error to throw on, for one which leaves the function: located at
   * the function if nothing in it located it, and made an `Error` if it is to
   * be one (see `ErrorValues.carrierOf()`).
   *
   * @param {*} error The error.
   * @param {?IotaFactory} iotaFactory The factory of the vat's identities.
   * @returns {*} The error to throw on.
   */
  #thrownOf(error, iotaFactory) {
    const span = this.#span;

    return ErrorValues.carrierOf(FlanRuntimeError.withSpan(error, span),
      iotaFactory, span === null);
  }

  /**
   * Checks a call's result against the pre-evaluated result guard, and returns
   * the result. Runs inside this function's activation frame so a failing
   * check is located at the result guard inside this function.
   *
   * @param {BaseFabricValue} guard The pre-evaluated result guard.
   * @param {?BaseFabricValue} result The value the body produced, or `null`
   *   for `void`.
   * @returns {?BaseFabricValue} The accepted result, or `null` for `void`,
   *   where the function may produce it.
   */
  #checkResult(guard, result) {
    const span = this.#resultSpan;

    if (result === null) {
      if (this.#resultGuardOpt) {
        return null;
      }

      throw FlanRuntimeError.withSpan(FlanRuntimeError.voidResult(), span);
    }

    // Fast path for a class (built-in or user-defined): `Class.assertAccepts`
    // cannot be overridden, so `isInstance` agrees with `assertAccepts` and
    // throws the same `NotAccepted` error directly.
    if (guard instanceof FabricClass) {
      if (!guard.isInstance(result)) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.notAccepted(
            guard.classNameString, result.className),
          span);
      }

      return result;
    } else if (guard instanceof FabricGuard) {
      // Fast path for a built-in `Guard`: `Guard` is final, so its
      // `assertAccepts` cannot be overridden.
      try {
        Frames.state.callSite = GuardCheck.siteOf(span);
        guard.assertAccepts(result);
      } catch (e) {
        throw FlanRuntimeError.withSpan(e, span);
      }

      return result;
    }

    try {
      const method = FunctionExec.#ASSERT_ACCEPTS.methodFor(guard, 1);

      Frames.state.callSite = GuardCheck.siteOf(span);
      method.call(guard, result);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, span);
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {MethodCaller} Caller for a guard's `assertAccepts`. */
  static #ASSERT_ACCEPTS = new MethodCaller('assertAccepts');

  /**
   * @type {string} What a guard expression is for, in the error for one which
   * produces `void`.
   */
  static #GUARD_USE = 'the receiver of a method call';

  /**
   * @type {string} What a function's result is for, in the error for one
   * which produces `void` where it may not.
   */
  static #RESULT_USE = 'the result of this function';

  /**
   * Checks one argument's value against its guard, as part of a call.
   *
   * @param {BaseFabricValue} guard The guard.
   * @param {BaseFabricValue} value The value.
   */
  static #checkArg(guard, value) {
    if (guard instanceof FabricClass) {
      // Fast path for a class (built-in or user-defined):
      // `Class.assertAccepts` cannot be overridden, so `isInstance` agrees with
      // `assertAccepts` and throws the same `NotAccepted` error directly.
      if (!guard.isInstance(value)) {
        throw FlanRuntimeError.notAccepted(
          guard.classNameString, value.className);
      }
    } else if (guard instanceof FabricGuard) {
      // Fast path for a built-in `Guard`: `Guard` is final, so its
      // `assertAccepts` cannot be overridden.
      const state = Frames.state;

      state.isCheckingArg = true;

      try {
        guard.assertAccepts(value);
      } finally {
        state.isCheckingArg = false;
      }
    } else if (guard instanceof FabricForwarder) {
      // Noted likewise, for an error of the cross-vat call (see `VatSides`).
      const state = Frames.state;

      state.isCheckingArg = true;

      try {
        FunctionExec.#ASSERT_ACCEPTS.methodFor(guard, 1).call(guard, value);
      } finally {
        state.isCheckingArg = false;
      }
    } else {
      FunctionExec.#ASSERT_ACCEPTS.methodFor(guard, 1).call(guard, value);
    }
  }

  /**
   * Evaluates a guard expression against `frame`, throwing a `VoidUsed` error
   * located at the guard's span if it produces `void` and attaching its span
   * to any evaluation error (such as `UnboundVariable` or
   * `DefinitionNotEvaluated`); or the function's span, if the guard has none.
   *
   * @param {ExpressionExec} guardExpr The translated guard expression.
   * @param {ExecFrame} frame The frame in which to evaluate it.
   * @param {?FlanSpan} funcSpan The function's span, or `null` for none.
   * @returns {BaseFabricValue} The evaluated guard value.
   */
  static #evalGuard(guardExpr, frame, funcSpan) {
    if (guardExpr instanceof LiteralExec) {
      return guardExpr.value;
    }

    const span = guardExpr.span ?? funcSpan;

    try {
      const guard = guardExpr.evaluateElseNull(frame);

      if (guard === null) {
        throw FlanRuntimeError.voidFor(FunctionExec.#GUARD_USE);
      }

      return guard;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, span);
    }
  }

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
