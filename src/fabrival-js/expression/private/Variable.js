import { FabrivalArgumentError } from '@this/error';
import { IdentifierUtil } from '@this/util';

/**
 * A variable reference, as an expression or what one begins with: an
 * identifier which names a binding in the environment the expression is
 * evaluated in.
 */
export class Variable {
  /** @type {string} The name. */
  #name;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name, an identifier.
   */
  constructor(name) {
    if (!IdentifierUtil.isIdentifier(name)) {
      throw FabrivalArgumentError.mustBe('name', 'identifier');
    }

    this.#name = name;
    Object.freeze(this);
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  static {
    Object.freeze(this);
  }
}
