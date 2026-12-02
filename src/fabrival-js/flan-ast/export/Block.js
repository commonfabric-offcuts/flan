import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A block, per the manual's Flan page: an expression made of statements,
 * each an expression or a `const` declaration, evaluated in order in a scope
 * of its own, and optionally a result, the expression of a final `=>`
 * statement. The block produces its result's value, or no value if it has no
 * result (or its result produces none); the statements' own values are not
 * used. Make one directly with {@link Block.of}.
 *
 * A block is one scope, as a statement sequence is: a name it declares is in
 * scope from the statement after the declaration to the end of the block,
 * the result included, and hides a binding of the same name outside the
 * block. A block declares a name at most once.
 *
 * As a value, it is the instance
 * `core.flan.ast.Block@1 { statements, result }`, `result` only if there is
 * one (see the manual's page on Flan AST types).
 */
export class Block extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {ReadonlyArray<FlanExpression|VarDef>} The statements, in order.
   */
  #statements;

  /** @type {?FlanExpression} The result, or `null` for none. */
  #result;

  /**
   * Constructs an instance. Use {@link Block.of} (or `FlanParser`) rather
   * than calling this directly.
   *
   * @param {Array<FlanExpression|VarDef>} statements The statements, in
   *   order, possibly none, no two of them declarations of one name.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(statements, result = null, span = null) {
    if (!Array.isArray(statements)) {
      throw FabrivalArgumentError.mustBe('statements', Block.#STATEMENTS);
    }

    const declared = new Set();

    for (const statement of statements) {
      if (statement?.kind === 'varDef') {
        if (declared.has(statement.name)) {
          throw FabrivalArgumentError.mustBe(
            'statements', 'without two declarations of one name');
        }
        declared.add(statement.name);
      } else if (!AstPayload.isExpression(statement)) {
        throw FabrivalArgumentError.mustBe('statements', Block.#STATEMENTS);
      }
    }

    if ((result !== null) && !AstPayload.isExpression(result)) {
      throw FabrivalArgumentError.mustBe('result', Block.#RESULT);
    }

    const theStatements = Object.freeze([...statements]);
    const theSpan       = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [['statements', AstPayload.array(theStatements)]];

    if (result !== null) {
      fields.push(['result', result]);
    }

    super(Block.TAG, AstPayload.payload(fields, theSpan));

    this.#statements = theStatements;
    this.#result     = result;
    this.#span       = theSpan;
  }

  //
  // Instance members
  //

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
   * @returns {ReadonlyArray<FlanExpression|VarDef>} The statements, in
   * order.
   */
  get statements() {
    return this.#statements;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Block');

  /** @type {string} What the result must be, for argument errors. */
  static #RESULT =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Escape|Loop'
    + '|Function';

  /** @type {string} What the statements must be, for argument errors. */
  static #STATEMENTS = 'Array<Literal|VarRef|Call|Apply|VoidWrangler'
    + '|Intrinsics|Block|If|Escape|Loop|Function|VarDef>';

  /**
   * Makes an instance.
   *
   * @param {Array<FlanExpression|VarDef>} statements The statements, in
   *   order, possibly none, no two of them declarations of one name.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Block} The instance.
   */
  static of(statements, result = null, span = null) {
    return new Block(statements, result, span);
  }

  static {
    Object.freeze(this);
  }
}
