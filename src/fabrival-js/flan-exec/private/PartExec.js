import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricInt} FabricInt */
/** @typedef {import('#p/ExpressionExec').ExpressionExec} ExpressionExec */
/** @typedef {import('@this/flan-ast').Part} Part */
/** @typedef {import('#x/Environment').Environment} Environment */
/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */

/**
 * The executable form of a `Part`: what evaluating an expression at a
 * position of a construction, or as an argument, does, which is to evaluate
 * the expression and check that the result is of a type the position takes.
 * One of the internal objects that `Translator` makes from a parsed
 * expression.
 */
export class PartExec {
  /** @type {string} The position, one of `Part.POSITIONS`. */
  #position;

  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /** @type {ExpressionExec} The expression. */
  #expression;

  /**
   * Constructs an instance.
   *
   * @param {Part} part The part.
   * @param {ExpressionExec} expression The part's expression, translated.
   * @param {?FlanSpan} [span] The span to report errors with: the node's
   *   own by default, which translation gives in its place with any path it
   *   inherits filled in.
   */
  constructor(part, expression, span = part.span) {
    this.#position   = part.position;
    this.#span       = span;
    this.#expression = expression;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The position, one of `Part.POSITIONS`. */
  get position() {
    return this.#position;
  }

  /**
   * Evaluates the expression in the given environment and checks the result's
   * type against the position. A runtime error from either carries the
   * part's span, if it does not have one already.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if the expression fails or its
   *   result is not of a type the position takes.
   */
  evaluate(env) {
    const position = this.#position;

    try {
      // An expression may produce no value.
      const value = this.#expression.evaluateElseNull(env);

      if (value === null) {
        throw FabrivalRuntimeError.noValueFor(
          PartExec.#withArticle(PartExec.#nameOf(position)));
      }

      PartExec.#check(position, value);

      return value;
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /** @type {Map<string, string>} Each position's name, in words. */
  static #NAMES = new Map([
    ['element',         'array element'],
    ['holeCount',       'hole count'],
    ['recordKey',       'record key'],
    ['recordValue',     'record value'],
    ['instanceTag',     'instance tag'],
    ['instancePayload', 'instance payload'],
    ['methodArgument',  'method argument'],
    ['bracketKey',      'bracket key'],
    ['callArgument',    'call argument']
  ]);

  /**
   * @type {Map<string, ReadonlyArray<string>>} The types each position which
   * restricts its value's type takes; a position not here takes any value. A
   * record key may be a `string`, naming the same key as the `symbol` of
   * that name.
   */
  static #TYPES = new Map([
    ['holeCount',   Object.freeze(['int'])],
    ['recordKey',   Object.freeze(['symbol', 'string'])],
    ['instanceTag', Object.freeze(['symbol'])]
  ]);

  /**
   * Checks a part's value against what its position takes.
   *
   * @param {string} position The position.
   * @param {BaseFabricValue} value The value.
   * @throws {FabrivalRuntimeError} Thrown if the position does not take it.
   */
  static #check(position, value) {
    const types = PartExec.#TYPES.get(position);

    if (types === undefined) {
      return;
    } else if (!types.includes(value.typeName)) {
      throw FabrivalRuntimeError.partWrongType(
        PartExec.#nameOf(position), types, value.typeName);
    }

    if ((position === 'holeCount')
        && (/** @type {FabricInt} */ (value).value < 1n)) {
      throw FabrivalRuntimeError.holeCountNotPositive();
    }
  }

  /**
   * Gets a position's name, in words.
   *
   * @param {string} position The position, one of `Part.POSITIONS`.
   * @returns {string} The name.
   */
  static #nameOf(position) {
    return /** @type {string} */ (PartExec.#NAMES.get(position));
  }

  /**
   * Puts the indefinite article before a position's name.
   *
   * @param {string} name The name, in words.
   * @returns {string} The name with `a` or `an` before it.
   */
  static #withArticle(name) {
    return /^[aeiou]/.test(name) ? `an ${name}` : `a ${name}`;
  }

  static {
    Object.freeze(this);
  }
}
