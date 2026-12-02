import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/Call').FlanStatement} FlanStatement */

/**
 * A block, per the manual's Flan page: an expression made of statements,
 * each an expression, a `const` declaration, or a run of function
 * definitions, evaluated in order in a scope of its own, and optionally a
 * result, the expression of a final `=>` statement. The block produces its
 * result's value, or no value if it has no result (or its result produces
 * none); the statements' own values are not used. Make one directly with
 * {@link Block.of}.
 *
 * A block is one scope, as a statement sequence is: a name it declares is in
 * scope from the statement after the declaration to the end of the block,
 * the result included (and, for a name a run of function definitions binds,
 * in the run's functions too), and hides a binding of the same name outside
 * the block. A block declares a name at most once.
 *
 * A block may also have a breaker: then evaluating it makes a new breaker
 * (an object whose method `break` ends the block's evaluation early), bound
 * under the block's `breaker` name for its statements and result, and the
 * block produces at once whatever a call of the breaker's `break` gives it,
 * if one is made while the block is being evaluated. The syntax `block
 * <name> { ... }` makes such a block, binding the breaker under the name
 * `break <name>` (which the forms `break <name> => ...` and `breaker <name>`
 * refer to); the node itself binds whatever name it holds.
 *
 * As a value, it is the instance
 * `core.flan.ast.Block@1 { breaker, statements, result }`, `breaker` and
 * `result` only if there are such (see the manual's page on Flan AST types);
 * `breaker` is a `symbol`, which the getter {@link #breaker} gives as a
 * string.
 */
export class Block extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The name the breaker is bound to, or `null` for none. */
  #breaker;

  /**
   * @type {ReadonlyArray<FlanStatement>} The statements, in order.
   */
  #statements;

  /** @type {?FlanExpression} The result, or `null` for none. */
  #result;

  /**
   * Constructs an instance. Use {@link Block.of} (or `FlanParser`) rather
   * than calling this directly.
   *
   * @param {Array<FlanStatement>} statements The statements, in
   *   order, possibly none, no two of them declarations of one name.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [breaker] The name the block's breaker is bound to, or
   *   `null` (the default) for a block with no breaker.
   */
  constructor(statements, result = null, span = null, breaker = null) {
    if (!Array.isArray(statements)) {
      throw FabrivalArgumentError.mustBe('statements', Block.#STATEMENTS);
    }

    const declared = new Set();

    for (const statement of statements) {
      const names = AstPayload.declaredNamesOf(statement);

      if (names !== null) {
        for (const name of names) {
          if (declared.has(name)) {
            throw FabrivalArgumentError.mustBe(
              'statements', 'without two declarations of one name');
          }
          declared.add(name);
        }
      } else if (!AstPayload.isExpression(statement)) {
        throw FabrivalArgumentError.mustBe('statements', Block.#STATEMENTS);
      }
    }

    if ((result !== null) && !AstPayload.isExpression(result)) {
      throw FabrivalArgumentError.mustBe('result', Block.#RESULT);
    } else if ((breaker !== null) && (typeof breaker !== 'string')) {
      throw FabrivalArgumentError.mustBe('breaker', 'string|null');
    }

    const theStatements = Object.freeze([...statements]);
    const theSpan       = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [['statements', AstPayload.array(theStatements)]];

    if (breaker !== null) {
      fields.unshift(['breaker', AstPayload.symbol(breaker)]);
    }

    if (result !== null) {
      fields.push(['result', result]);
    }

    super(Block.TAG, AstPayload.payload(fields, theSpan));

    this.#statements = theStatements;
    this.#result     = result;
    this.#span       = theSpan;
    this.#breaker    = breaker;
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name the breaker is bound to, or `null` for a
   * block with no breaker.
   */
  get breaker() {
    return this.#breaker;
  }

  /** @returns {'block'} The kind of node this is. */
  get kind() {
    return 'block';
  }

  /** @returns {?FlanExpression} The result, or `null` for none. */
  get result() {
    return this.#result;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * @returns {ReadonlyArray<FlanStatement>} The statements, in
   * order.
   */
  get statements() {
    return this.#statements;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word which begins a block with a breaker: `block
   * <name> {...}`.
   */
  static KEYWORD = 'block';

  /**
   * @type {string} The word which begins the names the syntax binds breakers
   * to (see {@link #breakerNameOf}), as it begins the forms which use them.
   */
  static BREAK_KEYWORD = 'break';

  /** @type {string} The name of a breaker's one method. */
  static BREAK_METHOD = 'break';

  /** @type {string} The word which begins `breaker <name>`. */
  static BREAKER_KEYWORD = 'breaker';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Block');

  /** @type {string} What the result must be, for argument errors. */
  static #RESULT =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop'
    + '|Function|IsVoid';

  /** @type {string} What the statements must be, for argument errors. */
  static #STATEMENTS = 'Array<Literal|VarRef|Call|Apply|VoidWrangler'
    + '|Intrinsics|Block|If|Loop|Function|IsVoid|VarDef|FunctionDefs>';

  /**
   * Gets the name the syntax binds a breaker to, for the name written after
   * `block` (or `break`, or `breaker`): `break <name>`, which is no
   * identifier, so the plain name is not bound. The loop and function forms
   * bind theirs the same way: `break break`, `break continue`, and `break
   * return`.
   *
   * @param {string} name The name as written.
   * @returns {string} The bound name.
   */
  static breakerNameOf(name) {
    return `${Block.BREAK_KEYWORD} ${name}`;
  }

  /**
   * Makes an instance.
   *
   * @param {Array<FlanStatement>} statements The statements, in
   *   order, possibly none, no two of them declarations of one name.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [breaker] The name the block's breaker is bound to, or
   *   `null` (the default) for a block with no breaker.
   * @returns {Block} The instance.
   */
  static of(statements, result = null, span = null, breaker = null) {
    return new Block(statements, result, span, breaker);
  }

  static {
    Object.freeze(this);
  }
}
