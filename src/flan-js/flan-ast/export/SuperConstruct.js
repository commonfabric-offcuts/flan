import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `SuperConstruct`, per the manual's page on Flan AST types: the call of a
 * superclass's construction, `super(<args>)`, in a class's constructor: it
 * runs the superclass's constructor on the object being made (rather than
 * making a new object, as `new` does), with the arguments {@link #args}
 * evaluates to (an `array`) and, if it has {@link #keywords}, the keyword
 * arguments that evaluates to (a `record`), as a call whose message is made
 * as it runs passes its own.
 * It stands only as a statement of a constructor's body (which
 * `ClassChecks` checks). Make one with {@link SuperConstruct.of}.
 *
 * As a value, it is the pickle `core.flan.ast.SuperConstruct@1 { args,
 * keywords? }` (see the manual's page on Flan AST types).
 */
export class SuperConstruct extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The arguments, an expression. */
  #args;

  /**
   * @type {?FlanExpression} The keyword arguments, an expression, or `null`
   * for none.
   */
  #keywords;

  /**
   * Constructs an instance. Use {@link SuperConstruct.of} rather than
   * calling this directly.
   *
   * @param {FlanExpression} args The arguments, an expression which
   *   evaluates to an `array`.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?FlanExpression} [keywords] The keyword arguments, an expression
   *   which evaluates to a `record`, or `null` (the default) for none.
   */
  constructor(args, span = null, keywords = null) {
    if (!AstPayload.isExpression(args)) {
      throw FlanArgError.mustBe('args', AstPayload.EXPRESSION_TYPES);
    } else if ((keywords !== null) && !AstPayload.isExpression(keywords)) {
      throw FlanArgError.mustBe('keywords',
        `${AstPayload.EXPRESSION_TYPES}|null`);
    }

    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, *]>} */
    const fields  = [['args', args]];

    if (keywords !== null) {
      fields.push(['keywords', keywords]);
    }

    super(SuperConstruct.TAG, AstPayload.payload(fields, theSpan));

    this.#args     = args;
    this.#keywords = keywords;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The arguments, an expression. */
  get args() {
    return this.#args;
  }

  /** @returns {'superConstruct'} The kind of node this is. */
  get kind() {
    return 'superConstruct';
  }

  /**
   * @returns {?FlanExpression} The keyword arguments, an expression, or
   * `null` for none.
   */
  get keywords() {
    return this.#keywords;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('SuperConstruct');

  /**
   * Makes a pickle.
   *
   * @param {FlanExpression} args The arguments, an expression which
   *   evaluates to an `array`.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?FlanExpression} [keywords] The keyword arguments, an expression
   *   which evaluates to a `record`, or `null` (the default) for none.
   * @returns {SuperConstruct} The instance.
   */
  static of(args, span = null, keywords = null) {
    return new SuperConstruct(args, span, keywords);
  }

  static {
    Object.freeze(this);
  }
}
