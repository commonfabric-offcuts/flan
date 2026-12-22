import { FlanRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/ApplyExec').ApplyExec} ApplyExec */
/** @typedef {import('#p/CallExec').CallExec} CallExec */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/SendExec').SendExec} SendExec */

/**
 * @typedef {CallExec|ApplyExec|SendExec} ChainLink
 * A call of a chain of calls but its last, translated with no target of its
 * own: given its target's value, which the call before it produced.
 */

/**
 * The executable form of a chain of calls, each the target of the next (see
 * `Call.chainOf()` in `@this/flan-ast`), but for its last call, whose target
 * this is: the innermost target is evaluated, and then each call, from the
 * innermost out, on what the one before it produced, with a loop rather than
 * by recursion, so that however long the chain is (a method chain, or the
 * chain of calls an array or a record literal is), evaluating it takes none
 * of the engine's stack. The chain's last call is translated as any call is,
 * with this as its target, so that a call made last takes no engine stack
 * frame beyond its own. A runtime error carries the span it would have if
 * each call evaluated its target itself: each call after the one which
 * failed, from the innermost out, gives it its span in turn, as a call does
 * to an error of its target (see `FlanRuntimeError.withSpan()`). One of the
 * internal objects that `Translator` makes from a parsed program or
 * expression.
 */
export class ChainExec {
  /** @type {ExpressionExec} The innermost target, translated. */
  #root;

  /** @type {ReadonlyArray<ChainLink>} The calls, innermost first. */
  #links;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} root The innermost target, translated.
   * @param {Array<ChainLink>} links The calls but the chain's last, each
   *   translated with no target of its own, innermost first; at least one.
   */
  constructor(root, links) {
    this.#root  = root;
    this.#links = Object.freeze([...links]);
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about the chain carries: its
   * outermost call's, or `null` if that has none.
   */
  get span() {
    return /** @type {ChainLink} */ (this.#links.at(-1)).span;
  }

  /**
   * Evaluates the chain in the given frame.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} What the outermost call produced, or `null`
   *   if it produces `void`.
   * @throws {FlanRuntimeError} Thrown if the innermost target or a call
   *   fails.
   */
  evaluateElseNull(frame) {
    const links = this.#links;
    // The first call which has not yet seen an error as its own.
    let   next  = 0;

    try {
      let value = this.#root.evaluateElseNull(frame);

      while (next < links.length) {
        const link = links[next];

        next++;
        value = link.evaluateElseNull(frame, value);
      }

      return value;
    } catch (e) {
      let error = e;

      for (let i = next; i < links.length; i++) {
        error = FlanRuntimeError.withSpan(error,
          links[i].spanForTargetError(error));
      }

      throw error;
    }
  }

  static {
    Object.freeze(this);
  }
}
