import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * A construction, as an expression or what one begins with (or within
 * another construction, or as an argument), per the manual's Flan page: a
 * compound literal (an array, a record, or an instance) with expressions
 * (`Part`s) at some of its positions, other than literal values, directly or
 * within a nested compound literal, which is then a construction itself. A
 * record literal with a `void` entry, `{ <key>: void }`, at any depth, is a
 * construction too, and so is an array or record literal with a `Spread`
 * entry, `...` and an expression. Its parts are evaluated left to right, each
 * once, to build the value. Its other parts are literal values, made once
 * when it was parsed. A record built this way may name a key more than once
 * (whether by a literal key, a part, or a spread), and its entries apply in
 * order, so the last entry for a key wins: a value sets the property, `void`
 * (a `VoidEntry`) removes it, if it is there, and a spread sets each property
 * of its record. (A record literal with none of these may not repeat a key; a
 * repeat there is a syntax error.) An array's spread places its array's
 * elements and runs of holes, as they are, where it stands. Make one with
 * {@link Construction.of}.
 *
 * The parts, by type, are as `@this/fval-syntax`'s `BaseValueParser` hands them
 * over (see its `_impl_construct()`), with each literal value in a `Literal`:
 * for `array`, the elements, each a literal, a run of holes (its count, a
 * plain number), a part, a spread, or a construction, where a `holeCount`
 * part is a run of holes; for `record`, the entries, each a spread or a
 * `[key, value]` pair, the key a plain string (the key's name) or a part,
 * and the value a literal, a part, a construction, or a `VoidEntry`; and for
 * `instance`, `[tag, payload]`, each a literal or a part.
 *
 * As a value, it is the instance
 * `core.flan.ast.Construction@1 { type, parts }` (see the manual's page on
 * Flan AST types).
 */
export class Construction extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The type, one of {@link Construction.TYPES}. */
  #type;

  /** @type {ReadonlyArray<*>} The parts, frozen. */
  #parts;

  /**
   * Constructs an instance. Use {@link Construction.of} rather than calling
   * this directly.
   *
   * @param {string} type The type, one of {@link Construction.TYPES}.
   * @param {ReadonlyArray<*>} parts The parts, as described in the class
   *   header.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(type, parts, span = null) {
    if (!Construction.TYPES.includes(type)) {
      throw FabrivalArgumentError.mustBeOneOf('type', Construction.TYPES);
    } else if (!Array.isArray(parts)) {
      throw FabrivalArgumentError.mustBe('parts', 'Array');
    }

    const theParts = Object.freeze((type === 'record')
      ? parts.map((entry) =>
        ((entry?.kind === 'spread') ? entry : Object.freeze([...entry])))
      : [...parts]);
    const theSpan  = AstPayload.spanOf(span);

    super(Construction.TAG, AstPayload.payload([
      ['parts', AstPayload.array(theParts.map(Construction.#partValueOf))],
      ['type',  AstPayload.symbol(type)]
    ], theSpan));

    this.#type  = type;
    this.#parts = theParts;
    this.#span  = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'construction'} The kind of node this is. */
  get kind() {
    return 'construction';
  }

  /**
   * @returns {ReadonlyArray<*>} The parts, as described in the class header;
   * frozen, and so is each record entry's `[key, value]` pair.
   */
  get parts() {
    return this.#parts;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {string} The type, one of {@link Construction.TYPES}. */
  get type() {
    return this.#type;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Construction');

  /** @type {ReadonlyArray<string>} The types. */
  static TYPES = Object.freeze(['array', 'record', 'instance']);

  /**
   * Makes an instance.
   *
   * @param {string} type The type, one of {@link Construction.TYPES}.
   * @param {ReadonlyArray<*>} parts The parts, as described in the class
   *   header.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Construction} The instance.
   */
  static of(type, parts, span = null) {
    return new Construction(type, parts, span);
  }

  /**
   * Gets the value which stands for a part in the payload's `parts`: a node
   * as it is, a run of holes as an `int`, and a record entry's
   * `[key, value]` as an `array`, its key a `symbol` if it is a plain one.
   *
   * @param {*} part The part.
   * @returns {BaseFabricValue} The value.
   */
  static #partValueOf(part) {
    if (typeof part === 'number') {
      return AstPayload.int(part);
    } else if (Array.isArray(part)) {
      const [key, value] = part;

      return AstPayload.array([
        (typeof key === 'string') ? AstPayload.symbol(key) : key,
        value
      ]);
    }

    return part;
  }

  static {
    Object.freeze(this);
  }
}
