import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A call of a method with its arguments given as one array, per the manual's
 * page on Flan AST types: the method named {@link #name} of the value of the
 * expression {@link #target}, with the elements of the value of the
 * expression {@link #args}, which is to be an array with no holes, as its
 * positional arguments, and, if it has {@link #keywords}, the entries of the
 * value of that expression, which is to be a record, as its keyword
 * arguments (each key a keyword, with its value). It is what a call or a
 * method call with a spread, an optional argument, or a keyword argument
 * among its arguments is, as the manual defines it; a {@link Call} is the
 * form with its arguments written one by one, and none of them a keyword
 * argument. Make one with {@link Apply.of}.
 *
 * As a value, it is the instance `core.flan.ast.Apply@1 { target, name, args,
 * keywords? }` (see the manual's page on Flan AST types), whose `name` is a
 * `symbol`; the getter {@link #name} gives it as a plain JS string, as
 * {@link Apply.of} takes it.
 */
export class Apply extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The target, whose method this calls. */
  #target;

  /** @type {string} The name of the method. */
  #name;

  /** @type {FlanExpression} The arguments, as one expression. */
  #args;

  /**
   * @type {?FlanExpression} The keyword arguments, as one expression, or
   * `null` for none.
   */
  #keywords;

  /**
   * Constructs an instance. Use {@link Apply.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} target The target, an expression node.
   * @param {string} name The name of the method.
   * @param {FlanExpression} args The arguments, an expression node.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?FlanExpression} [keywords] The keyword arguments, an expression
   *   node, or `null` (the default) for none.
   */
  constructor(target, name, args, span = null, keywords = null) {
    if (!AstPayload.isExpression(target)) {
      throw FabrivalArgumentError.mustBe('target', Apply.#EXPRESSION_TYPES);
    } else if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (!AstPayload.isExpression(args)) {
      throw FabrivalArgumentError.mustBe('args', Apply.#EXPRESSION_TYPES);
    } else if ((keywords !== null) && !AstPayload.isExpression(keywords)) {
      throw FabrivalArgumentError.mustBe('keywords',
        `${Apply.#EXPRESSION_TYPES} or null`);
    }

    const theSpan = AstPayload.spanOf(span);

    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields = [['args', args]];

    if (keywords !== null) {
      fields.push(['keywords', keywords]);
    }

    fields.push(['name', AstPayload.symbol(name)], ['target', target]);

    super(Apply.TAG, AstPayload.payload(fields, theSpan));

    this.#target   = target;
    this.#name     = name;
    this.#args     = args;
    this.#keywords = keywords;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The arguments, as one expression. */
  get args() {
    return this.#args;
  }

  /**
   * @returns {?FlanExpression} The keyword arguments, as one expression, or
   * `null` for none.
   */
  get keywords() {
    return this.#keywords;
  }

  /** @returns {'apply'} The kind of node this is. */
  get kind() {
    return 'apply';
  }

  /** @returns {string} The name of the method. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {FlanExpression} The target, whose method this calls. */
  get target() {
    return this.#target;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Apply');

  /** @type {string} The expression node types, for argument errors. */
  static #EXPRESSION_TYPES = AstPayload.EXPRESSION_TYPES;

  /**
   * Makes an instance.
   *
   * @param {FlanExpression} target The target.
   * @param {string} name The name of the method.
   * @param {FlanExpression} args The arguments, as one expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?FlanExpression} [keywords] The keyword arguments, as one
   *   expression, or `null` (the default) for none.
   * @returns {Apply} The instance.
   */
  static of(target, name, args, span = null, keywords = null) {
    return new Apply(target, name, args, span, keywords);
  }

  static {
    Object.freeze(this);
  }
}
