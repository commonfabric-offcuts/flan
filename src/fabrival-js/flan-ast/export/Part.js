import { FabrivalArgumentError } from '@this/error';

/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * An expression at a position, per the manual's Flan page: one part of a
 * construction, at a position of a compound literal, written as it stands at a
 * value position (an array element, a record value, or a hole count) and in
 * parentheses at a key position (a record key or an instance tag) or as an
 * instance's payload in parentheses; or an argument, written as it stands
 * among a method call's or a call's arguments or as a bracket form's key,
 * where it is anything other than a literal by itself. It holds the
 * expression, the position it is at, and its source text, for errors. The
 * result must be of a type the position takes: any value for an element, a
 * record value, an instance payload, a method or call argument, or a bracket
 * key (whose method checks it); a `string` for a record key; a `symbol` for an
 * instance tag; and a positive `int` for a hole count. Make one with
 * {@link Part.of}.
 */
export class Part {
  /** @type {string} The position, one of {@link Part.POSITIONS}. */
  #position;

  /**
   * @type {?string} The source text, any parentheses included, or `null` if
   * it was not kept.
   */
  #text;

  /** @type {Expression} The expression. */
  #expression;

  /**
   * Constructs an instance. Use {@link Part.of} rather than calling this
   * directly.
   *
   * @param {string} position The position, one of {@link Part.POSITIONS}.
   * @param {?string} text The source text, any parentheses included; or
   *   `null` if it was not kept, in which case an error from the expression
   *   is not wrapped in one which names the part.
   * @param {Expression} expression The expression.
   */
  constructor(position, text, expression) {
    if (!Part.POSITIONS.includes(position)) {
      throw FabrivalArgumentError.mustBeOneOf('position', Part.POSITIONS);
    } else if ((text !== null) && (typeof text !== 'string')) {
      throw FabrivalArgumentError.mustBe('text', 'string or null');
    } else if (expression?.kind !== 'expression') {
      // Not `instanceof`, which would make an import cycle.
      throw FabrivalArgumentError.mustBe('expression', 'Expression');
    }

    this.#position   = position;
    this.#text       = text;
    this.#expression = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Expression} The expression. */
  get expression() {
    return this.#expression;
  }

  /** @returns {'part'} The kind of node this is. */
  get kind() {
    return 'part';
  }

  /** @returns {string} The position, one of {@link Part.POSITIONS}. */
  get position() {
    return this.#position;
  }

  /**
   * @returns {?string} The source text, any parentheses included, or `null`
   * if it was not kept.
   */
  get text() {
    return this.#text;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The positions: those of a compound literal,
   * as `@this/fval-syntax`'s `BaseValueParser` names them, and those of an
   * argument or a key.
   */
  static POSITIONS = Object.freeze([
    'element', 'holeCount', 'recordKey', 'recordValue', 'instanceTag',
    'instancePayload', 'methodArgument', 'bracketKey', 'callArgument'
  ]);

  /**
   * Makes an instance.
   *
   * @param {string} position The position, one of {@link Part.POSITIONS}.
   * @param {?string} text The source text, any parentheses included; or
   *   `null` if it was not kept.
   * @param {Expression} expression The expression.
   * @returns {Part} The instance.
   */
  static of(position, text, expression) {
    return new Part(position, text, expression);
  }

  static {
    Object.freeze(this);
  }
}
