import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { FabricEscaper } from '@this/std-core';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of the escaper of a `Block` which has one: what
 * evaluating such a block does, which is to make a new escaper, bind its name
 * to it, and evaluate the rest of the block, producing what the block
 * produces unless the escaper's `escape` is called first, in which case it
 * produces what that call gives it. One of the internal objects that
 * `Translator` makes from a parsed expression; a block with no escaper is a
 * plain `BlockExec`, which makes none.
 */
export class EscapeExec {
  /** @type {string} The name the escaper is bound to. */
  #name;

  /** @type {ExpressionExec} The expression. */
  #expr;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name the escaper is bound to.
   * @param {ExpressionExec} expr The expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(name, expr, span) {
    this.#name = name;
    this.#expr = expr;
    this.#span = span;
    Object.freeze(this);
  }

  /**
   * @returns {?FlanSpan} The span an error about this `escape` carries (that
   * it produces no value where one is required), or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Makes a new escaper, with the next `iota` of the environment's vat, and
   * evaluates the expression with the name bound to it. An escape by this
   * escaper, while the expression is being evaluated, ends that evaluation;
   * anything else thrown, an error or an escape by another escaper, goes on
   * out. Once this returns, the escaper is finished.
   *
   * @param {Environment} env The environment, which must be of a vat.
   * @returns {?BaseFabricValue} What the escape gives, if the escaper's
   *   `escape` is called; otherwise what the expression produces; `null` for
   *   no value.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails.
   */
  evaluateElseNull(env) {
    const iotaFactory = env.iotaFactory;

    if (iotaFactory === null) {
      throw FabrivalArgumentError.mustBe('env', 'an environment of a vat');
    }

    const escaper = new FabricEscaper(iotaFactory.makeIota(), this.#name);

    try {
      return this.#expr.evaluateElseNull(env.with(this.#name, escaper));
    } catch (e) {
      const escape = escaper.escapeOf(e);

      if (escape !== null) {
        return escape.value;
      }

      throw FabrivalRuntimeError.withSpan(e, this.#span);
    } finally {
      escaper.finish();
    }
  }

  static {
    Object.freeze(this);
  }
}
