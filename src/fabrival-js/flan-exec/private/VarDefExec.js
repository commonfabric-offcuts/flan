import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('#x/Environment').Environment} Environment */
/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * The executable form of a `VarDef`: what evaluating a `const`
 * declaration does, which is to evaluate its expression, which must produce a
 * value, for the value its name is to be bound to. Binding the name is the
 * work of whatever runs the statements (`ProgramExec`), since the binding is
 * for the statements which follow this one and not for this one. One of the
 * internal objects that `Translator` makes from a parsed program.
 */
export class VarDefExec {
  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /**
   * @type {?FlanSpan} The span of the node's expression, or `null` if it has
   * none.
   */
  #expressionSpan;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {VarDef} declaration The declaration.
   * @param {ExpressionExec} expression The declaration's expression,
   *   translated.
   * @param {?FlanSpan} [span] The span to report errors with: the node's
   *   own by default, which translation gives in its place with any path it
   *   inherits filled in.
   * @param {?FlanSpan} [expressionSpan] The span of the declaration's
   *   expression, likewise.
   */
  constructor(declaration, expression, span = declaration.span,
      expressionSpan = declaration.expression.span) {
    this.#name           = declaration.name;
    this.#span           = span;
    this.#expressionSpan = expressionSpan;
    this.#expression     = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * Evaluates the expression in the given environment, for the value the name
   * is to be bound to. An expression which produces no value is an error
   * located at the expression. A runtime error carries the declaration's
   * span, if it does not have one already.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or produces
   *   no value.
   */
  evaluate(env) {
    try {
      const value = this.#expression.evaluateElseNull(env);

      if (value === null) {
        throw FabrivalRuntimeError.withSpan(
          FabrivalRuntimeError.noValueFor(VarDefExec.#VALUE_USE),
          this.#expressionSpan);
      }

      return value;
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /**
   * @type {string} What a declaration's value is for, with its article, in
   * the error for an expression which produces none.
   */
  static #VALUE_USE = 'the value of a `const`';

  static {
    Object.freeze(this);
  }
}
