import { FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { ClassExec } from '#p/ClassExec';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricClass} FabricClass */

/** @typedef {import('#p/Environment').Environment} Environment */

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @type {{ top: *, callSite: * }} The state of the chain of activations (see
 * `Frames`).
 */
const FRAMES = Frames.state;

/**
 * The executable form of `super(<args>)` with positional arguments only (a
 * `Call` of `op new` on a `VarRef` of `super`, with no keyword arguments),
 * as the constructor of every class makes: what evaluating it does, which
 * is what the same call made through `super` as a receiver does (see
 * `SuperTargetExec` and `MethodCaller`), the superclass's construction on
 * the object being made (see {@link ClassExec.superConstruct}), without
 * making a receiver or a method for it. Whatever the superclass is (the
 * value `super` is bound to) is what it runs.
 */
export class SuperConstructExec {
  /** @type {ReadonlyArray<ExpressionExec>} The arguments. */
  #args;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<ExpressionExec>} args The arguments.
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(args, span) {
    this.#args = Object.freeze([...args]);
    this.#span = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this.
   *
   * @param {Environment} env The environment.
   * @returns {null} Nothing: `void`.
   */
  evaluateElseNull(env) {
    try {
      // The arguments' values, evaluated left to right, as `CallExec` does.
      const argExecs = this.#args;
      /** @type {Array<BaseFabricValue>} */
      const values   = [];

      for (let i = 0; i < argExecs.length; i++) {
        const arg   = argExecs[i];
        const value = arg.evaluateElseNull(env);

        if (value === null) {
          throw FlanRuntimeError.withSpan(
            FlanRuntimeError.voidFor(
              MethodCaller.argUseOf(Class.SUPER_CONSTRUCT_METHOD)),
            arg.span);
        }

        values.push(value);
      }

      FRAMES.callSite = this.#span;

      return ClassExec.superConstruct(
        /** @type {*} */ (env.lookup(Class.THIS_NAME)),
        /** @type {FabricClass} */ (env.lookup(Class.SUPER_NAME)),
        values, SuperConstructExec.#NO_KEYWORDS);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  static {
    Object.freeze(this);
  }
}
