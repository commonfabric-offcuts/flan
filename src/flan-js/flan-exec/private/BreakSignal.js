/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * A breaking value: what a call of a block's breaker evaluates to where it
 * can end the block without an escape (see `BreakPaths` in
 * `@this/flan-ast`), handed back up through the expressions between the call
 * and the block (each of which, where it may be given one, checks for one and
 * hands it on at once) to the block's `BreakerExec`, which takes the value as
 * what the block produces. It names its block by a target, an object made for
 * the block's translation, so that an inner block hands on a breaking value
 * meant for an outer one. A breaking value never leaves the evaluation of its
 * block, and is never a Flan value.
 */
export class BreakSignal {
  /** @type {object} The target: which block the value ends. */
  #target;

  /** @type {?BaseFabricValue} The value, or `null` for `void`. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {object} target The target: which block the value ends.
   * @param {?BaseFabricValue} value The value the block produces, or `null`
   *   for `void`.
   */
  constructor(target, value) {
    this.#target = target;
    this.#value  = value;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {object} The target: which block the value ends. */
  get target() {
    return this.#target;
  }

  /** @returns {?BaseFabricValue} The value, or `null` for `void`. */
  get value() {
    return this.#value;
  }

  //
  // Static members
  //

  /**
   * Makes a new target, naming one block's breaking values.
   *
   * @param {import('@this/flan-ast').VarId} breakerId The breaker's id, for
   *   debugging.
   * @returns {object} The target.
   */
  static newTarget(breakerId) {
    return Object.freeze({ breakerId });
  }

  static {
    Object.freeze(this);
  }
}
