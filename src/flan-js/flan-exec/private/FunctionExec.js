import { FabricArray, FabricFunction, FabricRecord } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { ErrorValues } from '#p/ErrorValues';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').CaptureSpec} CaptureSpec */
/**
 * @typedef {{ key: string, slot: number, opt: boolean }} KeywordParamSpec
 * A keyword parameter: its keyword, the local slot index it writes into, and
 * whether a call may omit it.
 */

/**
 * The executable form of a `Function`: what evaluating an `fn` does, which is
 * to make a new `FabricFunction` (with the next `iota` of the frame's vat,
 * named after the function if it has a name) with a flat capture array holding
 * only the free bindings its body (and nested closures) actually refer to. A
 * call allocates one flat local array of length `frameSize` (or reuses a
 * pre-allocated `ExecFrame` when `frameSize` is zero), stores the arguments
 * into their parameter slots, and evaluates the body. One of the internal
 * objects that `Translator` makes from a parsed expression.
 */
export class FunctionExec {
  /** @type {?string} The function's name, or `null` for none. */
  #name;

  /**
   * @type {number} Number of required positional parameters (slots `0..n-1`).
   */
  #requiredCount;

  /** @type {number} Number of optional positional parameters. */
  #optCount;

  /** @type {number} Local slot index for the rest parameter, or `-1`. */
  #restSlot;

  /** @type {ReadonlyArray<KeywordParamSpec>} The keyword parameters. */
  #keywords;

  /**
   * @type {?ReadonlyArray<{ key: string, opt: boolean }>} Precomputed keyword
   * descriptors passed to `FabricFunction`, or `null` when there are none.
   */
  #keywordSpecs;

  /**
   * @type {number} Local slot index for the keyword rest parameter, or `-1`.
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
   * Constructs an instance.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {{
   *   requiredCount: number,
   *   optCount: number,
   *   restSlot: number,
   *   keywords: ReadonlyArray<KeywordParamSpec>,
   *   keywordRestSlot: number
   * }} paramLayout Parameter counts and local slot indices.
   * @param {number} frameSize Number of local slots an activation needs.
   * @param {ReadonlyArray<CaptureSpec>} captureSpecs Flat capture descriptors.
   * @param {ExpressionExec} expr The expression a call evaluates, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {number} [selfCaptureSlot] Capture slot index for the function's
   *   own name, or `-1` (the default) for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (the
   *   node's `resultOpt`); `true` (the default) for one which may.
   */
  constructor(name, paramLayout, frameSize, captureSpecs, expr, span,
      selfCaptureSlot = -1, resultOpt = true) {
    this.#name            = name;
    this.#requiredCount   = paramLayout.requiredCount;
    this.#optCount        = paramLayout.optCount;
    this.#restSlot        = paramLayout.restSlot;
    this.#keywords        = Object.freeze(
      paramLayout.keywords.map((k) => Object.freeze({ ...k })));
    this.#keywordSpecs    = (this.#keywords.length === 0)
      ? null
      : Object.freeze(
        this.#keywords.map(({ key, opt }) => Object.freeze({ key, opt })));
    this.#keywordRestSlot = paramLayout.keywordRestSlot;
    this.#hasKeywords     = (this.#keywords.length !== 0)
      || (this.#keywordRestSlot >= 0);
    this.#frameSize       = frameSize;
    this.#captureSpecs    = captureSpecs;
    this.#selfCaptureSlot = selfCaptureSlot;
    this.#expr            = expr;
    this.#span            = span;
    this.#unlocated       = (span === null);
    this.#resultOpt       = resultOpt;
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
      throw FlanArgError.mustBe('env', 'an environment of a vat');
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
    } else {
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

        for (let i = 0; i < requiredCount; i++) {
          locals[i] = args[i];
        }

        const optCount = this.#optCount;

        for (let i = 0; i < optCount; i++) {
          const at = requiredCount + i;

          locals[at] = (at < args.length) ? args[at] : null;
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
    }

    const self = new FabricFunction(iotaFactory.makeIota(this.#name),
      this.#requiredCount, body, this.#restSlot >= 0, this.#optCount,
      this.#keywordSpecs, this.#keywordRestSlot >= 0);

    if (this.#selfCaptureSlot >= 0) {
      captures[this.#selfCaptureSlot] = self;
    }

    return self;
  }

  //
  // Static members
  //

  /**
   * @type {string} What a function's result is for, in the error for one
   * which produces `void` where it may not.
   */
  static #RESULT_USE = 'the result of this function';

  /**
   * Stores a call's keyword arguments into `locals`: each keyword parameter
   * to the keyword argument of its keyword (or `null` for an omitted optional
   * one), and the keyword rest parameter, if any, to a record of the keyword
   * arguments no keyword parameter takes.
   *
   * @param {Array<*>} locals The activation's local slots.
   * @param {ReadonlyMap<string, BaseFabricValue>} given The keyword
   *   arguments, which the function has checked.
   * @param {ReadonlyArray<KeywordParamSpec>} keywords The keyword parameters.
   * @param {number} keywordRestSlot The keyword rest parameter's local slot,
   *   or `-1` for none.
   */
  static #bindKeywords(locals, given, keywords, keywordRestSlot) {
    for (let i = 0; i < keywords.length; i++) {
      const k     = keywords[i];
      const value = given.get(k.key);

      locals[k.slot] = (value === undefined) ? null : value;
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
