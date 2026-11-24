import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Declaration').Declaration} Declaration */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Declaration`: what evaluating a `const`
 * declaration does, which is to evaluate its expression, which must produce a
 * value, for the value its name is to be bound to. Binding the name is the
 * work of whatever runs the statements (`ProgramExec`), since the binding is
 * for the statements which follow this one and not for this one. One of the
 * internal objects that `Translator` makes from a parsed program.
 */
export class DeclarationExec {
  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {string} The source text of the expression. */
  #text;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {Declaration} declaration The declaration.
   * @param {ExpressionExec} expression The declaration's expression,
   *   translated.
   */
  constructor(declaration, expression) {
    this.#name       = declaration.name;
    this.#text       = declaration.text;
    this.#expression = expression;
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
   * is to be bound to. Wraps a runtime error, from the expression or from its
   * producing no value, in one that names the declaration's value.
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
        throw FabrivalRuntimeError.noValueFor(DeclarationExec.#VALUE_USE);
      }

      return value;
    } catch (e) {
      if (e instanceof FabrivalRuntimeError) {
        throw FabrivalRuntimeError.inPart(
          DeclarationExec.VALUE_NAME, this.#text, e);
      }
      throw e;
    }
  }

  //
  // Static members
  //

  /**
   * @type {string} What a declaration's value is called in an error which
   * names one.
   */
  static VALUE_NAME = '`const` value';

  /**
   * @type {string} What a declaration's value is for, with its article, in
   * the error for an expression which produces none.
   */
  static #VALUE_USE = 'the value of a `const`';

  static {
    Object.freeze(this);
  }
}
