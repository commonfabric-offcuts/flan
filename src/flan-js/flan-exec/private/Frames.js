/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @typedef {{
 *   name:     ?string,
 *   callSite: ?FlanSpan,
 *   caller:   ?Frame
 * }} Frame
 * The activation of a call of a Flan function, as far as a stack trace goes:
 * the function's `name`, or `null` if it has none; the `callSite`, the span
 * of the call which made it (in its caller), or `null` if the host made it;
 * and the `caller`'s activation, or `null` at the top of the program.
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
 * the callee to find. Constructing an error captures the chain at that
 * point ({@link #capture}).
 */
export class Frames {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {{ top: ?Frame, callSite: ?FlanSpan }} The state: the innermost
   * activation, or `null` at the top of the program; and the span of the
   * call being made, which the callee takes as its call site.
   */
  static state = Object.seal({ top: null, callSite: null });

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
   * Calls a function with the state cleared, as at the top of a program, and
   * restores it after: the host's entry into an evaluation.
   *
   * @template T
   * @param {() => T} func The function.
   * @returns {T} What it returns.
   */
  static fromTop(func) {
    const state    = Frames.state;
    const top      = state.top;
    const callSite = state.callSite;

    state.top      = null;
    state.callSite = null;

    try {
      return func();
    } finally {
      state.top      = top;
      state.callSite = callSite;
    }
  }

  static {
    Object.freeze(this);
  }
}
