import { Class } from '@this/flan-ast';

import { SuperReceiver } from '#p/SuperReceiver';

/** @typedef {import('@this/data-model').FabricClass} FabricClass */

/** @typedef {import('#x/Environment').Environment} Environment */

/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * The executable form of `super` as the target of a call (a `VarRef` of the
 * name `super`, which the code of a class with a superclass writes only so;
 * see `ClassChecks`): what evaluating it does, which is to make the
 * receiver of the call, `this` seen through the superclass (see
 * `SuperReceiver`), from the environment of the class's code, which binds
 * `this` and, under `super`, the class's superclass.
 */
export class SuperTargetExec {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(span) {
    this.#span = span;
    Object.freeze(this);
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this.
   *
   * @param {Environment} env The environment.
   * @returns {*} The receiver of the call.
   */
  evaluateElseNull(env) {
    return new SuperReceiver(env.lookup(Class.THIS_NAME),
      /** @type {FabricClass} */ (env.lookup(Class.SUPER_NAME)));
  }

  static {
    Object.freeze(this);
  }
}
