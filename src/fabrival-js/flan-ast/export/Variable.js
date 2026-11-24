import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { BaseValueParser } from '@this/fval-syntax';
import { IdentifierUtil, StringUtil } from '@this/util';

import { AstPayload } from '#p/AstPayload';
import { Declaration } from '#x/Declaration';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * A variable reference, as an expression or what one begins with: the name
 * of a binding in the environment the expression is evaluated in. The name
 * is any string. A program writes a reference as the name itself where the
 * name is an identifier which is not a reserved word, and as
 * `#ident("<name>")` for any name; the two mean the same. Make one with
 * {@link Variable.of}.
 *
 * As a value, it is the instance `core.flan.ast.Variable@1 { name }` (see the
 * manual's page on Flan AST types).
 */
export class Variable extends FabricInstance {
  /** @type {string} The name. */
  #name;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link Variable.of} rather than calling this
   * directly.
   *
   * @param {string} name The name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(name, span = null) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    }

    const theSpan = AstPayload.spanOf(span);

    super(Variable.TAG,
      AstPayload.payload([['name', AstPayload.string(name)]], theSpan));

    this.#name = name;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'variable'} The kind of node this is. */
  get kind() {
    return 'variable';
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word which, right after a `#`, begins the form of a
   * reference which takes any name: `#ident("<name>")`.
   */
  static FORM_WORD = 'ident';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Variable');

  /**
   * Makes an instance.
   *
   * @param {string} name The name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Variable} The instance.
   */
  static of(name, span = null) {
    return new Variable(name, span);
  }

  /**
   * Gets the text of a reference to the variable of the given name, as a
   * program writes it: the name itself where that is a reference to it (an
   * identifier which is not a reserved word), and otherwise the
   * `#ident("<name>")` form.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static referenceTextOf(name) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    }

    const isBare = IdentifierUtil.isIdentifier(name)
      && (name !== Declaration.KEYWORD)
      && !BaseValueParser.RESERVED_WORDS.includes(name);

    return isBare
      ? name
      : `#${Variable.FORM_WORD}(${
        StringUtil.quoted(StringUtil.escapeContent(name))})`;
  }

  static {
    Object.freeze(this);
  }
}
