import { BaseFabricValue } from '@this/data-model';

/**
 * A literal value in a parsed expression, per the manual's Flan page: a value
 * written as itself (FVAL1's syntax, with Flan's broad tag forms), with no
 * expression inside it. It holds the value, which was made once, when the
 * literal was parsed. Wherever a value stands in a parsed expression (as an
 * expression's `primary`, an argument, or a part of a construction), it is
 * held in one of these, so that a node is never a bare value. Make one with
 * {@link Literal.of}.
 */
export class Literal {
  /** @type {BaseFabricValue} The value. */
  #value;

  /**
   * Constructs an instance. Use {@link Literal.of} rather than calling this
   * directly.
   *
   * @param {BaseFabricValue} value The value.
   */
  constructor(value) {
    BaseFabricValue.mustBeValue(value);

    this.#value = value;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {'literal'} The kind of node this is. */
  get kind() {
    return 'literal';
  }

  /** @returns {BaseFabricValue} The value. */
  get value() {
    return this.#value;
  }

  //
  // Static members
  //

  /**
   * Makes an instance.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Literal} The instance.
   */
  static of(value) {
    return new Literal(value);
  }

  static {
    Object.freeze(this);
  }
}
