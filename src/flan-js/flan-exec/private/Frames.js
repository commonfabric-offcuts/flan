import { FabricObject } from '@this/data-model';
import {
  FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import { FabricDataFormat } from '@this/std-builtins';
import { FabricGuards } from '@this/std-core';

import { CallSite } from '#p/CallSite';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/VatMessages').VatMessages} VatMessages */
/** @typedef {import('#p/VatSides').VatSide} VatSide */

/**
 * @typedef {{
 *   name:        ?string,
 *   callSite:    ?CallSite,
 *   caller:      ?Frame,
 *   iotaFactory: ?IotaFactory
 * }} Frame
 * The activation of a call of a Flan function, as far as a stack trace goes:
 * the function's `name`, or `null` if it has none; the `callSite`, of the call
 * which made it (in its caller), or `null` if the host made it;
 * the `caller`'s activation, or `null` at the top of the program; and the
 * factory of the identities of the vat the function belongs to, for what is
 * constructed in it (see {@link Frames.iotaFactoryElseNull}).
 */

/**
 * @typedef {{
 *   side:   VatSide,
 *   outer:  ?VatCall,
 *   held:   ?{ flush: () => void },
 *   isDone: boolean
 * }} VatCall
 * A call into a vat, from another or from the host: the called vat's `side`;
 * the `outer` such call which this one is inside, or `null` for none; what
 * holds back output which was printed in it, if anything does, or `null`; and
 * whether it is done. A tool's `OutputBuffer` sets `held`, and
 * `VatSides.writeOut()` has it write out what it holds.
 */

/**
 * @typedef {{ thrown: *, side: VatSide, outer: ?UnsettledThrow }}
 *   UnsettledThrow
 * What a call into a vat threw, the vat's `side`, and the `outer` such throw
 * which is unsettled too, or `null` for none (see `VatSides.settle()`).
 */

/**
 * @typedef {{ span: ?FlanSpan, name: ?string, builtIn: boolean }} RawFrame
 * One frame of a captured stack: the span of the part of the program being
 * evaluated in it; the name of the function it is an activation of, or
 * `null` for an anonymous function or the top of the program; and whether that
 * function is the system's own: one written in Flan, or a built-in method or
 * function, whose span is then the import source which declares it, as a path
 * (see `CallSite.builtInFrame()`).
 */

/**
 * The chain of activations of Flan functions being evaluated, as a stack
 * trace needs it (see the manual's errors as values). It is dynamic state,
 * as an engine's own stack is: each call of a Flan function pushes a
 * {@link Frame} on entry and pops it on exit (`FunctionExec`), and each call
 * site records itself (a `CallSite`) just before it calls (`CallExec`,
 * `ApplyExec`), for the callee to find. Only the callee may read it, as it is
 * called, since any call made after records its own. Constructing an error
 * captures the chain at that point ({@link #capture}). A host's entry into an
 * evaluation starts from an empty chain and restores the state it found after.
 *
 * A call of a built-in method pushes no `Frame`. Its frame in a stack is made
 * from the call site: for a call which the built-in makes, by the site which
 * it records for that ({@link #noteCallback}), and for an error which the
 * built-in finds, as the error leaves the call ({@link #errorOfCall}).
 */
export class Frames {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {{ top: ?Frame, callSite: ?CallSite, iotaFactory: ?IotaFactory,
   *   isCheckingArg: boolean, vatCall: ?VatCall, unsettled: ?UnsettledThrow,
   *   messages: ?VatMessages }}
   * The state: the innermost activation, or `null` at the top of the program;
   * the site of the call being made, which the callee takes as its call site,
   * or `null` while a call's own parts are evaluated, before it is made (until
   * a call in one of them); the factory of the identities of the vat whose
   * program the host is evaluating, set by the host's entry, or `null` outside
   * one; whether a built-in guard (or a forwarder for one of another vat's) is
   * checking an argument of that call, and has called none of a program's code
   * to do so (see {@link #noteCallback}); the innermost call into a vat, or
   * `null` outside one; the last throw out of a call into a vat which is yet to
   * be settled, or `null` for none; and the messages which wait for
   * supervisors, or `null` while there are none.
   */
  static state = Object.seal({
    top: null, callSite: null, iotaFactory: null, isCheckingArg: false,
    vatCall: null, unsettled: null, messages: null
  });

  /**
   * Gets the factory of the identities of the vat being evaluated in: the
   * innermost activation's, or at the top of a program the one the host's
   * entry set. This is what a native method which makes an object (a
   * class's `op new`) makes its identity with.
   *
   * @returns {?IotaFactory} The factory, or `null` if no vat's program is
   *   being evaluated.
   */
  static iotaFactoryElseNull() {
    const state = Frames.state;

    return state.top?.iotaFactory ?? state.iotaFactory;
  }

  /**
   * Captures the stack: the frames from the innermost out. The first are those
   * of the built-ins which the error arose in, if any; then comes the one of
   * the innermost activation, with the given span (where the error arose, or
   * the call of the built-in), and each later one, with the call site of the
   * frame inside it, after the frames of the built-ins which made that call. A
   * call which has no span (as in an AST made without them) has its frame all
   * the same. A frame whose call the host made (no call site), or a program's
   * desugaring did (see `CallSite.isOutermost`), ends the chain, as what is
   * outside it is not the program's.
   *
   * @param {?FlanSpan} span The span of where the error arose, or `null`.
   * @param {?ReadonlyArray<RawFrame>} [builtIns] The frames of the built-ins
   *   which the error arose in, or `null` (the default) for none.
   * @returns {Array<RawFrame>} The frames.
   */
  static capture(span, builtIns = null) {
    let   frame  = Frames.state.top;
    const result = [...(builtIns ?? []), Frames.#rawFrameOf(frame, span)];

    while (frame !== null) {
      const { callSite, caller } = frame;

      if ((callSite === null) || callSite.isOutermost) {
        break;
      }

      result.push(...callSite.builtIns,
        Frames.#rawFrameOf(caller, callSite.span));
      frame = caller;
    }

    return result;
  }

  /**
   * Captures the stack of an error which the built-in being called makes for
   * itself, with its own frame first; or with none, where it is a guard which
   * is checking an argument, since the check is part of the call.
   *
   * @returns {Array<RawFrame>} The frames.
   */
  static captureInBuiltIn() {
    const { callSite, isCheckingArg } = Frames.state;

    return (callSite === null)
      ? Frames.capture(null)
      : Frames.capture(callSite.span,
        (isCheckingArg ? callSite : callSite.calledBack()).builtIns);
  }

  /**
   * Gets the error to throw on, for an error on its way out of a call: with the
   * call's span, if it has none (see `FlanRuntimeError.withSpan()`), and with
   * the frames of the built-ins it arose in. Those are:
   *
   * * None, for an error from before the call was made: of evaluating the
   *   call's parts, or because the receiver has no such method, say. That is so
   *   if the call has not recorded its site, since each call clears the state's
   *   first.
   * * For one about how a call was made (see `ProblemCatalog.isOfCall()`), the
   *   ones which made that call: none, if it is this one, and this call's
   *   method, if it is one which that method made, of a function it was given.
   * * For any other, that of this call's method or function.
   *
   * @param {*} error The error.
   * @param {CallSite} site The call's site.
   * @returns {*} The error to throw on.
   */
  static errorOfCall(error, site) {
    const isRuntime = (error instanceof FlanRuntimeError);

    if (!(isRuntime || (error instanceof FlanSyntaxError))) {
      return error;
    }

    const at = Frames.state.callSite;
    let   builtIns;

    if ((at === null) || !at.isOf(site)) {
      builtIns = CallSite.NONE;
    } else if (isRuntime && (error.problem !== null)
        && ProblemCatalog.isOfCall(error.problem.name)) {
      builtIns = at.builtIns;
    } else {
      builtIns = Frames.#ownFramesOf(at, isRuntime ? error.callee : null);
    }

    return FlanRuntimeError.withSpan(error, site.span, builtIns);
  }

  /**
   * Indicates whether the innermost activation is of a function of the system's
   * own Flan code.
   *
   * @returns {boolean} Whether it is.
   */
  static isInSystem() {
    return Frames.#isSystem(Frames.state.top);
  }

  /**
   * Notes that the built-in method being called is about to call a program's
   * code, so that the frame of what it calls has the built-in's after it. Once
   * is enough for all of the calls that it makes, since each restores the call
   * site which it found. The built-in is the one which was called from the call
   * site, unless it's a guard which is checking an argument of that call.
   */
  static noteCallback() {
    const state    = Frames.state;
    const callSite = state.callSite;

    if (state.isCheckingArg) {
      state.isCheckingArg = false;
      state.callSite      = callSite?.calledBackInCheck() ?? null;
    } else {
      state.callSite = callSite?.calledBack() ?? null;
    }
  }

  /**
   * Gets the frames of the built-ins which an error arose in, where a call's
   * own method or function found it: that of the method, or of the function if
   * the error records that it is a function's. A function which another
   * built-in called (as `map` calls the one it is given) has none, only the
   * other.
   *
   * @param {CallSite} at The site which is recorded.
   * @param {?{ name: string, source: string }} callee The built-in function, or
   *   `null` for a method.
   * @returns {ReadonlyArray<RawFrame>} The frames.
   */
  static #ownFramesOf(at, callee) {
    return ((callee === null) || (at.builtIns.length !== 0))
      ? at.calledBack().builtIns
      : [CallSite.builtInFrame(callee.name, callee.source)];
  }

  /**
   * Indicates whether an activation is of a function of the system's own Flan
   * code.
   *
   * @param {?Frame} frame The activation, or `null` for the top of the program.
   * @returns {boolean} Whether it is.
   */
  static #isSystem(frame) {
    // The functions of the system's modules, and no others, have a maker of
    // `iota`s which is not a vat's.
    return frame?.iotaFactory?.isInternal ?? false;
  }

  /**
   * Makes the captured frame of an activation.
   *
   * @param {?Frame} frame The activation, or `null` for the top of the program.
   * @param {?FlanSpan} span The span of what is being evaluated in it.
   * @returns {RawFrame} The captured frame.
   */
  static #rawFrameOf(frame, span) {
    return {
      span,
      name:    frame?.name ?? null,
      builtIn: Frames.#isSystem(frame)
    };
  }

  static {
    FabricObject.registerCallbackNote(() => Frames.noteCallback());
    FabricDataFormat.registerIotaFactory(() => Frames.iotaFactoryElseNull());
    FabricGuards.registerIotaFactory(() => Frames.iotaFactoryElseNull());
    Object.freeze(this);
  }
}
