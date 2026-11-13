import { FabricArray, FabricInstance, FabricRecord } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError, PrimitivePayloadProblem
} from '@this/error';
import { PrimitiveFormUtil } from '@this/parser';

import { Part } from '#p/Part';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricInteger} FabricInteger */
/** @typedef {import('@this/data-model').FabricString} FabricString */
/** @typedef {import('@this/data-model').FabricSymbol} FabricSymbol */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * A construction, as the base of an expression (or within another construction,
 * or as a method argument), per the manual's Flan page: a compound literal (an
 * array, a record, an instance, or a primitive form) with parenthesized
 * expressions ({@link Part}s) at some of its value positions, directly or
 * within a nested compound literal, which is then a construction itself. A
 * record literal with a `void` entry, `{ <key>: void }`, at any depth, is a
 * construction too. Evaluating it evaluates its parts left to right, each once,
 * in the environment, and builds the value. Its other parts are values, made
 * once when it was parsed. A record built this way may name a key more than
 * once (whether by a literal key or a part), and its entries apply in order, so
 * the last entry for a key wins: a value sets the property, and `void`
 * ({@link Construction.VOID}) removes it, if it is there. (A record literal
 * with neither parts nor `void` entries may not repeat a key; a repeat there is
 * a syntax error.)
 *
 * The parts, by type, are as `@this/parser`'s `BaseValueParser` hands them
 * over (see its `_impl_construct()`): for `array`, the elements, each a value,
 * a run of holes (its count), a part, or a construction, where a `holeCount`
 * part is a run of holes; for `record`, the `[key, value]` entries, a value
 * being {@link Construction.VOID} for a `void` entry; for
 * `instance`, `[tag, payload]`; and for `primitive` (a primitive form),
 * `[typeName, payload]`, whose evaluated payload must fit the type, as
 * `PrimitiveFormUtil` checks it (else a runtime error with the text a literal
 * primitive form's syntax error has).
 */
export class Construction {
  /** @type {string} The type, one of {@link Construction.TYPES}. */
  #type;

  /** @type {ReadonlyArray<*>} The parts, frozen. */
  #parts;

  /**
   * Constructs an instance.
   *
   * @param {string} type The type, one of {@link Construction.TYPES}.
   * @param {Array<*>} parts The parts, as described in the class header.
   */
  constructor(type, parts) {
    if (!Construction.TYPES.includes(type)) {
      throw FabrivalArgumentError.mustBeOneOf('type', Construction.TYPES);
    } else if (!Array.isArray(parts)) {
      throw FabrivalArgumentError.mustBe('parts', 'Array');
    }

    this.#type  = type;
    this.#parts = Object.freeze((type === 'record')
      ? parts.map((entry) => Object.freeze([...entry]))
      : [...parts]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} The names of the variables this
   * construction's parts refer to, at any depth, each once, in order of
   * first appearance; frozen.
   */
  get freeVariables() {
    const items = (this.#type === 'record') ? this.#parts.flat() : this.#parts;
    const names = new Set();

    for (const item of items) {
      if ((item instanceof Part) || (item instanceof Construction)) {
        for (const name of item.freeVariables) {
          names.add(name);
        }
      }
    }

    return Object.freeze([...names]);
  }

  /** @returns {string} The type, one of {@link Construction.TYPES}. */
  get type() {
    return this.#type;
  }

  /**
   * Evaluates this construction in the given environment: its parts, left
   * to right, each once, then the value they make.
   *
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} [options] Evaluation
   *   options, as `Expression.evaluate()` takes them.
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabrivalRuntimeError`) if a part fails,
   *   or its result is not of a type its position takes, or an array would
   *   be longer than `FabricArray.MAX_LENGTH`.
   */
  evaluate(env, options = null) {
    const parts = this.#parts;

    switch (this.#type) {
      case 'array': {
        const builder = new FabricArray.Builder();

        for (const item of parts) {
          if (typeof item === 'number') {
            Construction.#checkRoomFor(item, builder);
            builder.addHoles(item);
          } else if ((item instanceof Part)
              && (item.position === 'holeCount')) {
            const count =
              /** @type {FabricInteger} */ (item.evaluate(env, options));

            Construction.#checkRoomFor(count.value, builder);
            builder.addHoles(Number(count.value));
          } else {
            Construction.#checkRoomFor(1, builder);
            builder.addElement(Construction.#valueOf(item, env, options));
          }
        }

        return builder.build();
      }

      case 'record': {
        /** @type {Map<string, BaseFabricValue>} */
        const properties = new Map();

        for (const [key, value] of parts) {
          const keyString = (key instanceof Part)
            ? /** @type {FabricString} */ (key.evaluate(env, options)).value
            : key;

          if (value === Construction.VOID) {
            properties.delete(keyString);
          } else {
            properties.set(keyString,
              Construction.#valueOf(value, env, options));
          }
        }

        return new FabricRecord([...properties]);
      }

      case 'instance': {
        const tag     = Construction.#valueOf(parts[0], env, options);
        const payload = Construction.#valueOf(parts[1], env, options);

        return new FabricInstance(/** @type {FabricSymbol} */ (tag), payload);
      }

      case 'primitive': {
        const payload = Construction.#valueOf(parts[1], env, options);
        const result  = PrimitiveFormUtil.valueFrom(parts[0], payload);

        if (result instanceof PrimitivePayloadProblem) {
          throw FabrivalRuntimeError.badPrimitivePayload(result);
        }

        return result;
      }
    }

    throw FabrivalArgumentError.mustBeOneOf('type', Construction.TYPES);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The types. */
  static TYPES =
    Object.freeze(['array', 'record', 'instance', 'primitive']);

  /**
   * @type {object} What stands for `void` as the value of a record entry,
   * `{ <key>: void }`, which removes the property with that key; frozen.
   */
  static VOID = Object.freeze({});

  /**
   * Checks that an array being built has room for more elements or holes.
   *
   * @param {number|bigint} count How many more, a positive integer of any
   *   size.
   * @param {InstanceType<typeof FabricArray.Builder>} builder The builder.
   * @throws {FabrivalRuntimeError} Thrown if the array would be longer than
   *   `FabricArray.MAX_LENGTH`.
   */
  static #checkRoomFor(count, builder) {
    // Compared as `bigint`s when the count is one, since it may be of any
    // size; the room is a safe integer either way.
    const room = FabricArray.MAX_LENGTH - builder.length;

    if ((typeof count === 'bigint') ? (count > BigInt(room)) : (count > room)) {
      throw FabrivalRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }
  }

  /**
   * Gets the value of one part: a part or a construction evaluated, or
   * anything else (a value or a tag symbol) as is.
   *
   * @param {*} item The part.
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} options Evaluation options.
   * @returns {*} The value.
   */
  static #valueOf(item, env, options) {
    return ((item instanceof Part) || (item instanceof Construction))
      ? item.evaluate(env, options)
      : item;
  }

  static {
    Object.freeze(this);
  }
}
