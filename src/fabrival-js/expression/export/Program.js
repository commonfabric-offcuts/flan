import { FabrivalArgumentError } from '@this/error';

import { Declaration } from '#p/Declaration';
import { Environment } from '#x/Environment';
import { Expression } from '#x/Expression';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * A parsed statement list, per the manual's Flan page: one or more
 * statements, each an expression or a `const` declaration, to be evaluated in
 * order in one environment. {@link Program.parse} makes one from text, and
 * {@link #results} evaluates it.
 *
 * Flan's scoping is lexical: a name refers to the binding in scope where the
 * name is written, which in a list is the nearest declaration of it before
 * the statement it is in, or else the environment's binding. A list is one
 * scope, whose statements are evaluated once each in order, so that the
 * environment as it stands when a statement is evaluated has exactly the
 * bindings in scope at that statement; {@link #results} relies on that, and
 * {@link #freeVariables} is the same rule applied to the text alone.
 */
export class Program {
  /**
   * @type {ReadonlyArray<Expression|Declaration>} The statements, in order.
   */
  #statements;

  /**
   * Constructs an instance. Use {@link Program.parse} rather than calling
   * this directly.
   *
   * @param {Array<Expression|Declaration>} statements The statements, in
   *   order, at least one, no two of them declarations of one name.
   */
  constructor(statements) {
    if (!Array.isArray(statements) || (statements.length === 0)) {
      throw FabrivalArgumentError.mustBe(
        'statements', 'non-empty Array<Expression|Declaration>');
    }

    const declared = new Set();

    for (const statement of statements) {
      if (statement instanceof Declaration) {
        if (declared.has(statement.name)) {
          throw FabrivalArgumentError.mustBe(
            'statements', 'without two declarations of one name');
        }
        declared.add(statement.name);
      } else if (!(statement instanceof Expression)) {
        throw FabrivalArgumentError.mustBe(
          'statements', 'non-empty Array<Expression|Declaration>');
      }
    }

    this.#statements = Object.freeze([...statements]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} The names the environment must bind for
   * this program to be evaluated: each name which a statement refers to with
   * no declaration of it in a statement before that one, each once, in order
   * of first appearance; frozen. (A declaration's own expression is before
   * its binding, so a name it refers to is one of these unless an earlier
   * statement declares it.)
   */
  get freeVariables() {
    const declared = new Set();
    const names    = new Set();

    for (const statement of this.#statements) {
      for (const name of statement.freeVariables) {
        if (!declared.has(name)) {
          names.add(name);
        }
      }

      if (statement instanceof Declaration) {
        declared.add(statement.name);
      }
    }

    return Object.freeze([...names]);
  }

  /**
   * @returns {ReadonlyArray<Expression|Declaration>} The statements, in
   * order: each an expression, or a declaration, which has a `name` and the
   * `expression` whose value the name is bound to.
   */
  get statements() {
    return this.#statements;
  }

  /**
   * Evaluates the statements in order, starting in the given environment,
   * and yields the result of each expression as it is produced: its value,
   * or `null` if it produces none. A declaration yields nothing: its
   * expression is evaluated, and the statements after it are evaluated in an
   * environment with its name bound to the value. A statement is evaluated
   * when its turn comes and not before, so what a statement does (printing,
   * say) happens between the results on either side of it.
   * A statement which fails throws its runtime error from the iteration,
   * and the statements after it are not evaluated.
   *
   * @param {Environment} env The environment, which must bind every name in
   *   {@link #freeVariables}.
   * @yields {?BaseFabricValue} Each expression's result, or `null` for one
   *   which produces no value.
   */
  *results(env) {
    if (!(env instanceof Environment)) {
      throw FabrivalArgumentError.mustBe('env', 'Environment');
    }

    let current = env;

    for (const statement of this.#statements) {
      if (statement instanceof Declaration) {
        current = current.with(statement.name, statement.evaluate(current));
      } else {
        yield statement.evaluateElseNull(current);
      }
    }
  }

  //
  // Static members
  //

  /**
   * Parses statement-list text, per the manual's Flan page: one or more
   * statements, each an expression or a `const` declaration, each ended by a
   * `;` or by a line break outside every delimiter and comment, with a single
   * `;` allowed at the end. Line breaks between statements are whitespace. An
   * empty list, an empty element, and a second declaration of a name are
   * syntax errors.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {Program} The parsed program.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid statement list.
   */
  static parse(source, path = null) {
    return new Program(Expression.parseStatements(source, path));
  }

  static {
    Object.freeze(this);
  }
}
