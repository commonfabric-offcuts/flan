import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/Call').FlanStatement} FlanStatement */

/**
 * A parsed statement list, per the manual's Flan page: one or more
 * statements, each an expression, a `const` declaration, or a run of function
 * definitions, to be evaluated in order in one environment.
 * `FlanParser.parseStatementSequence()` makes one from text, and
 * `FlanRuntime.prepareStatementSequence()` prepares one for evaluation. Make
 * one directly with {@link StatementSequence.of}.
 *
 * Flan's scoping is lexical: a name refers to the binding in scope where the
 * name is written, which in a list is the nearest declaration of it before
 * the statement it is in (or the run of function definitions it is in), or
 * else the environment's binding. A list is one
 * scope, whose statements are evaluated once each in order, so that the
 * environment as it stands when a statement is evaluated has exactly the
 * bindings in scope at that statement; evaluation relies on that, and
 * `FreeVariables.of()` is the same rule applied to the text alone.
 *
 * As a value, it is the instance
 * `core.flan.ast.StatementSequence@1 { statements }` (see the manual's page on
 * Flan AST types).
 */
export class StatementSequence extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {ReadonlyArray<FlanStatement>} The statements, in order.
   */
  #statements;

  /**
   * Constructs an instance. Use {@link StatementSequence.of} (or
   * `FlanParser.parseStatementSequence()`) rather than calling this directly.
   *
   * @param {Array<FlanStatement>} statements The statements, in
   *   order, at least one, no two of them declarations of one name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(statements, span = null) {
    if (!Array.isArray(statements) || (statements.length === 0)) {
      throw FabrivalArgumentError.mustBe('statements', StatementSequence.#STATEMENTS);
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
        throw FabrivalArgumentError.mustBe('statements', StatementSequence.#STATEMENTS);
      }
    }

    const theStatements = Object.freeze([...statements]);
    const theSpan       = AstPayload.spanOf(span);

    super(StatementSequence.TAG, AstPayload.payload(
      [['statements', AstPayload.array(theStatements)]], theSpan));

    this.#statements = theStatements;
    this.#span       = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'statementSequence'} The kind of node this is. */
  get kind() {
    return 'statementSequence';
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

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('StatementSequence');

  /** @type {string} What the statements must be, for argument errors. */
  static #STATEMENTS = 'non-empty Array<Literal|VarRef|Call|Apply'
    + '|VoidWrangler|Intrinsics|Block|If|Loop|Function|IsVoid|VarDef'
    + '|FunctionDefs>';

  /**
   * Makes an instance.
   *
   * @param {Array<FlanStatement>} statements The statements, in
   *   order, at least one, no two of them declarations of one name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {StatementSequence} The instance.
   */
  static of(statements, span = null) {
    return new StatementSequence(statements, span);
  }

  static {
    Object.freeze(this);
  }
}
