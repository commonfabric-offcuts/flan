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
 * A block may also have an escaper: then evaluating it makes a new escaper
 * (an object whose method `escape` ends the block's evaluation early), bound
 * under the block's `escaper` name for its statements and result, and the
 * block produces at once whatever a call of the escaper's `escape` gives it,
 * if one is made while the block is being evaluated. The syntax `block
 * <name> { ... }` makes such a block, binding the escaper under the name
 * `escape <name>` (which the forms `escape <name>` and `escaper <name>` refer
 * to); the node itself binds whatever name it holds.
 *
 * As a value, it is the instance
 * `core.flan.ast.Block@1 { escaper, statements, result }`, `escaper` and
 * `result` only if there are such (see the manual's page on Flan AST types);
 * `escaper` is a `symbol`, which the getter {@link #escaper} gives as a
 * string.
 */
export class Block extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The name the escaper is bound to, or `null` for none. */
  #escaper;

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
   * @param {?string} [escaper] The name the block's escaper is bound to, or
   *   `null` (the default) for a block with no escaper.
   */
  constructor(statements, result = null, span = null, escaper = null) {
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
    } else if ((escaper !== null) && (typeof escaper !== 'string')) {
      throw FabrivalArgumentError.mustBe('escaper', 'string|null');
    }

    const theStatements = Object.freeze([...statements]);
    const theSpan       = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [['statements', AstPayload.array(theStatements)]];

    if (escaper !== null) {
      fields.unshift(['escaper', AstPayload.symbol(escaper)]);
    }

    if (result !== null) {
      fields.push(['result', result]);
    }

    super(Block.TAG, AstPayload.payload(fields, theSpan));

    this.#statements = theStatements;
    this.#result     = result;
    this.#span       = theSpan;
    this.#escaper    = escaper;
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name the escaper is bound to, or `null` for a
   * block with no escaper.
   */
  get escaper() {
    return this.#escaper;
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
   * @returns {ReadonlyArray<FlanExpression|VarDef>} The statements, in
   * order.
   */
  get statements() {
    return this.#statements;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word which begins a block with an escaper: `block
   * <name> {...}`.
   */
  static KEYWORD = 'block';

  /**
   * @type {string} The word which begins an escape's invocation `escape
   * <name>`, and the name of an escaper's one method.
   */
  static ESCAPE_KEYWORD = 'escape';

  /** @type {string} The word which begins `escaper <name>`. */
  static ESCAPER_KEYWORD = 'escaper';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Block');

  /** @type {string} What the result must be, for argument errors. */
  static #RESULT =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop'
    + '|Function|IsVoid';

  /** @type {string} What the statements must be, for argument errors. */
  static #STATEMENTS = 'Array<Literal|VarRef|Call|Apply|VoidWrangler'
    + '|Intrinsics|Block|If|Loop|Function|IsVoid|VarDef>';

  /**
   * Gets the name the syntax binds an escaper to, for the name written after
   * `block` (or `escape`): `escape <name>`, which is no identifier, so the
   * plain name is not bound.
   *
   * @param {string} name The name as written.
   * @returns {string} The bound name.
   */
  static escaperNameOf(name) {
    return `${Block.ESCAPE_KEYWORD} ${name}`;
  }

  /**
   * Makes an instance.
   *
   * @param {Array<FlanExpression|VarDef>} statements The statements, in
   *   order, possibly none, no two of them declarations of one name.
   * @param {?FlanExpression} [result] The result, or `null` (the default)
   *   for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [escaper] The name the block's escaper is bound to, or
   *   `null` (the default) for a block with no escaper.
   * @returns {Block} The instance.
   */
  static of(statements, result = null, span = null, escaper = null) {
    return new Block(statements, result, span, escaper);
  }

  static {
    Object.freeze(this);
  }
}
