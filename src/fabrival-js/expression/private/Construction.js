import {
  BaseFabricValue, FabricArray, FabricHash, FabricInstance, FabricRecord
} from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError, PrimitivePayloadProblem
} from '@this/error';
import { PrimitiveFormUtil } from '@this/parser';

import { Part } from '#p/Part';

/** @typedef {import('@this/data-model').FabricBytes} FabricBytes */
/** @typedef {import('@this/data-model').FabricInteger} FabricInteger */
/** @typedef {import('@this/data-model').FabricString} FabricString */
/** @typedef {import('@this/data-model').FabricSymbol} FabricSymbol */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * A construction, as the base of an expression (or within another
 * construction, or as a method argument), per the manual's Flan page: a
 * compound literal (an array, a record, an instance, a hash, or a
 * primitive form) with
 * parenthesized expressions ({@link Part}s) at some of its value positions,
 * directly or within a nested compound literal, which is then a construction
 * itself. Evaluating it evaluates its parts left to right, each once, in the
 * environment, and builds the value. Its other parts are values, made once
 * when it was parsed. A record built this way may name a key more than once
 * (whether by a literal key or a part); the later property wins. (A record
 * literal with no parts may not; the parser refuses it.)
 *
 * The parts, by type, are as `@this/parser`'s `BaseValueParser` hands them
 * over (see its `_impl_construct()`): for `array`, the elements, each a
 * value, a run of holes (its count), a part, or a construction, where a
 * `holeCount` part is a run of holes; for `record`, the `[key, value]`
 * entries; for `instance` and `hash`, `[tag, payload]`; and for `primitive`
 * (a primitive form), `[typeName, payload]`, whose evaluated payload must fit
 * the type, as `PrimitiveFormUtil` checks it (else a runtime error with the
 * text a literal primitive form's syntax error has).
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

  /**
   * @returns {ReadonlyArray<*>} The parts, as the class header describes
   * them, frozen (each of a record's entries too).
   */
  get parts() {
    return this.#parts;
  }

  /** @returns {string} The type, one of {@link Construction.TYPES}. */
  get type() {
    return this.#type;
  }

  /**
   * Evaluates this construction in the given environment: its parts, left
   * to right, each once, then the value they make, which may not be deeper
   * than `BaseFabricValue.MAX_DEPTH`: a value that would be put inside it
   * may be at most one level less. (A part that holds a value, as an
   * element, a record value, or an instance's payload, is evaluated here
   * rather than through {@link #valueOf}, for as little of the stack per
   * level as can be.)
   *
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} [options] Evaluation
   *   options, as `Expression.evaluate()` takes them.
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabrivalRuntimeError`) if a part fails,
   *   or its result is not of a type its position takes, or an array would
   *   be longer than `FabricArray.MAX_LENGTH`, or the value would be deeper
   *   than `BaseFabricValue.MAX_DEPTH`.
   */
  evaluate(env, options = null) {
    const parts    = this.#parts;
    const maxDepth = BaseFabricValue.MAX_DEPTH;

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

            const element =
              ((item instanceof Part) || (item instanceof Construction))
                ? item.evaluate(env, options)
                : item;

            if (element.depth >= maxDepth) {
              throw FabrivalRuntimeError.nestingTooDeep(maxDepth);
            }

            builder.addElement(element);
          }
        }

        return builder.build();
      }

      case 'record': {
        const entries = [];

        for (const [key, value] of parts) {
          const keyString = (key instanceof Part)
            ? /** @type {FabricString} */ (key.evaluate(env, options)).value
            : key;
          const property =
            ((value instanceof Part) || (value instanceof Construction))
              ? value.evaluate(env, options)
              : value;

          if (property.depth >= maxDepth) {
            throw FabrivalRuntimeError.nestingTooDeep(maxDepth);
          }

          entries.push([keyString, property]);
        }

        return new FabricRecord(entries);
      }

      case 'instance': {
        const tag     = Construction.#valueOf(parts[0], env, options);
        const item    = parts[1];
        const payload =
          ((item instanceof Part) || (item instanceof Construction))
            ? item.evaluate(env, options)
            : item;

        if (payload.depth >= maxDepth) {
          throw FabrivalRuntimeError.nestingTooDeep(maxDepth);
        }

        return new FabricInstance(/** @type {FabricSymbol} */ (tag), payload);
      }

      case 'hash': {
        const tag   = Construction.#valueOf(parts[0], env, options);
        const bytes = Construction.#valueOf(parts[1], env, options);

        return new FabricHash(
          /** @type {FabricSymbol} */ (tag),
          /** @type {FabricBytes} */ (bytes));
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
    Object.freeze(['array', 'record', 'instance', 'hash', 'primitive']);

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
