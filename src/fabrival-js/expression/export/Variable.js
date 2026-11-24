import { FabrivalArgumentError } from '@this/error';
import { BaseValueParser } from '@this/fval-syntax';
import { IdentifierUtil, StringUtil } from '@this/util';

import { Declaration } from '#p/Declaration';

/**
 * A variable reference, as an expression or what one begins with: the name
 * of a binding in the environment the expression is evaluated in. The name
 * is any string. A program writes a reference as the name itself where the
 * name is an identifier which is not a reserved word, and as
 * `#ident("<name>")` for any name; the two mean the same. Make one with
 * {@link Variable.of}.
 */
export class Variable {
  /** @type {string} The name. */
  #name;

  /**
   * Constructs an instance. Use {@link Variable.of} rather than calling this
   * directly.
   *
   * @param {string} name The name.
   */
  constructor(name) {
    if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    }

    this.#name = name;
    Object.freeze(this);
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

  //
  // Static members
  //

  /**
   * @type {string} The word which, right after a `#`, begins the form of a
   * reference which takes any name: `#ident("<name>")`.
   */
  static FORM_WORD = 'ident';

  /**
   * Makes an instance.
   *
   * @param {string} name The name.
   * @returns {Variable} The instance.
   */
  static of(name) {
    return new Variable(name);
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
