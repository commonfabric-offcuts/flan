import { FlanArgError } from '@this/error';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of an `Iota`: what evaluating `iota()` does, which is
 * to make a new `iota`, with the next sequence number of the vat the
 * environment is of, as making an object there takes one. One of the
 * internal objects that `Translator` makes from a parsed program or
 * expression.
 */
export class IotaExec {
  /** @type {?FlanSpan} The span to report errors about it with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {?FlanSpan} span The node's span, with any path it inherits
   *   filled in, or `null` if it has none.
   */
  constructor(span) {
    this.#span = span;
    Object.freeze(this);
  }

  /** @returns {?FlanSpan} The span, or `null` if it has none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the form: a new `iota` of the environment's vat.
   *
   * @param {Environment} env The environment.
   * @returns {FabricIota} The new `iota`.
   */
  evaluateElseNull(env) {
    const iotaFactory = env.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('env', 'an environment of a vat');
    }

    return iotaFactory.makeIota();
  }

  static {
    Object.freeze(this);
  }
}
