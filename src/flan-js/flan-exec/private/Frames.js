import { FabricDataFormat } from '@this/std-builtins';
import { FabricGuards } from '@this/std-core';

/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/VatSides').VatSide} VatSide */

/**
 * @typedef {{
 *   name:        ?string,
 *   callSite:    ?FlanSpan,
 *   caller:      ?Frame,
 *   iotaFactory: ?IotaFactory
 * }} Frame
 * The activation of a call of a Flan function, as far as a stack trace goes:
 * the function's `name`, or `null` if it has none; the `callSite`, the span
 * of the call which made it (in its caller), or `null` if the host made it;
 * the `caller`'s activation, or `null` at the top of the program; and the
 * factory of the identities of the vat the function belongs to, for what is
 * constructed in it (see {@link Frames.iotaFactoryElseNull}).
 */

/**
 * @typedef {{ side: VatSide, outer: ?VatCall }} VatCall
 * A call into a vat, from another or from the host, which is being evaluated:
 * the called vat's `side`, and the `outer` such call which this one is inside,
 * or `null` for none.
 */

/**
 * @typedef {{ thrown: *, side: VatSide, outer: ?UnsettledThrow }}
 *   UnsettledThrow
 * What a call into a vat threw, the vat's `side`, and the `outer` such throw
 * which is unsettled too, or `null` for none (see `VatSides.settle()`).
 */

/**
 * @typedef {{ span: ?FlanSpan, name: ?string }} RawFrame
 * One frame of a captured stack: the span of the part of the program being
 * evaluated in it, and the name of the function it is an activation of, or
 * `null` for an anonymous function or the top of the program.
 */

/**
 * The chain of activations of Flan functions being evaluated, as a stack
 * trace needs it (see the manual's errors as values). It is dynamic state,
 * as an engine's own stack is: each call of a Flan function pushes a
 * {@link Frame} on entry and pops it on exit (`FunctionExec`), and each call
 * site records itself just before it calls (`CallExec`, `ApplyExec`), for
 * the callee to find. Only the callee may read it, as it is called, since any
 * call made after records its own. Constructing an error captures the chain at
 * that point ({@link #capture}). A host's entry into an evaluation starts from
 * an empty chain and restores the state it found after.
 */
export class Frames {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {{ top: ?Frame, callSite: ?FlanSpan, iotaFactory: ?IotaFactory,
   *   vatCall: ?VatCall, unsettled: ?UnsettledThrow }}
   * The state: the innermost activation, or `null` at the top of the
   * program; the span of the call being made, which the callee takes as its
   * call site; and the factory of the identities of the vat whose program
   * the host is evaluating, set by the host's entry, or `null` outside one;
   * the innermost call into a vat, or `null` outside one; and the last throw
   * out of a call into a vat which is yet to be settled, or `null` for none.
   */
  static state = Object.seal({
    top: null, callSite: null, iotaFactory: null, vatCall: null, unsettled: null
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
   * Captures the stack: the frames from the innermost out, the first with
   * the given span (where the error arose) and each later one with the call
   * site of the frame inside it. A frame whose call site the host made (no
   * span) ends the chain, as the host's own frames are not Flan's.
   *
   * @param {?FlanSpan} span The span of where the error arose, or `null`.
   * @returns {Array<RawFrame>} The frames.
   */
  static capture(span) {
    let   frame  = Frames.state.top;
    const result = [{ span, name: frame?.name ?? null }];

    while ((frame !== null) && (frame.callSite !== null)) {
      const caller = frame.caller;

      result.push({ span: frame.callSite, name: caller?.name ?? null });
      frame = caller;
    }

    return result;
  }

  /**
   * Indicates whether a vat is in the middle of a call: whether one into it is
   * being evaluated.
   *
   * @param {VatSide} side The vat.
   * @returns {boolean} `true` if it is.
   */
  static isInCall(side) {
    for (let call = Frames.state.vatCall; call !== null; call = call.outer) {
      if (call.side === side) {
        return true;
      }
    }

    return false;
  }

  static {
    FabricDataFormat.registerIotaFactory(() => Frames.iotaFactoryElseNull());
    FabricGuards.registerIotaFactory(() => Frames.iotaFactoryElseNull());
    Object.freeze(this);
  }
}
