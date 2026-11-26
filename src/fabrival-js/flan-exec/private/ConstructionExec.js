import {
  FabricArray, FabricInstance, FabricRecord
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Construction } from '@this/flan-ast';

import { Evaluation } from '#p/Evaluation';
import { HolesExec } from '#p/HolesExec';
import { SpreadExec } from '#p/SpreadExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricSymbol} FabricSymbol */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * The executable form of a `Construction`: what evaluating a construction
 * does, which is to evaluate its parts, left to right, each once, and build
 * the value. Where a part stands says what its value is for, which an error
 * names, and what types it may be: a record key a `symbol` or a `string`, an
 * instance tag a `symbol`, and a run of holes' count a positive `int`. One of
 * the internal objects that `Translator` makes from a parsed program or
 * expression.
 *
 * The parts are a `Construction`'s, each translated, with a `VoidEntry` as
 * `null`: for `array`, the elements, each an expression, a spread, or a run
 * of holes; for `record`, the entries, each a spread or a `[key, value]`
 * pair, the key a plain string (the key's name) or an expression, and the
 * value an expression or `null` for `void`; and for `instance`,
 * `[tag, payload]`.
 */
export class ConstructionExec {
  /** @type {string} The type, one of `Construction.TYPES`. */
  #type;

  /** @type {ReadonlyArray<*>} The parts, as described in the class header. */
  #parts;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {string} type The type, one of `Construction.TYPES`.
   * @param {Array<*>} parts The parts, as described in the class header.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(type, parts, span) {
    this.#type  = type;
    this.#parts = Object.freeze([...parts]);
    this.#span  = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this construction carries,
   * or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the parts in the given environment, left to right, and builds
   * the value. A construction always produces a value. A runtime error
   * carries the span of the innermost node which has one: the part's, if a
   * part failed, and otherwise this construction's.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value built.
   * @throws {FabrivalRuntimeError} Thrown if a part fails, produces no
   *   value, or produces a value of a type its place does not take, or if
   *   the array built would be too long.
   */
  evaluateElseNull(env) {
    try {
      switch (this.#type) {
        case 'array': {
          return this.#buildArray(env);
        }

        case 'record': {
          return this.#buildRecord(env);
        }

        case 'instance': {
          const [tagExec, payloadExec] = this.#parts;
          const tag     = Evaluation.typedValueOf(
            tagExec, env, 'instance tag', ConstructionExec.#TAG_TYPES);
          const payload =
            Evaluation.valueOf(payloadExec, env, 'an instance payload');

          return new FabricInstance(/** @type {FabricSymbol} */ (tag), payload);
        }
      }

      throw FabrivalArgumentError.mustBeOneOf('type', Construction.TYPES);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Builds an array from the parts.
   *
   * @param {Environment} env The environment.
   * @returns {FabricArray} The array.
   */
  #buildArray(env) {
    const builder = new FabricArray.Builder();

    for (const item of this.#parts) {
      if (item instanceof HolesExec) {
        const count = item.countIn(env);

        ConstructionExec.#checkRoomFor(count, builder);
        builder.addHoles(Number(count));
      } else if (item instanceof SpreadExec) {
        const array = /** @type {FabricArray} */ (item.evaluate(env));

        ConstructionExec.#checkRoomFor(array.length, builder);
        builder.addArray(array);
      } else {
        ConstructionExec.#checkRoomFor(1, builder);
        builder.addElement(Evaluation.valueOf(item, env, 'an array element'));
      }
    }

    return builder.build();
  }

  /**
   * Builds a record from the parts.
   *
   * @param {Environment} env The environment.
   * @returns {FabricRecord} The record.
   */
  #buildRecord(env) {
    const properties = new Map();

    for (const entry of this.#parts) {
      if (entry instanceof SpreadExec) {
        const record = /** @type {FabricRecord} */ (entry.evaluate(env));

        for (const [key, value] of record.entries()) {
          properties.set(key, value);
        }
        continue;
      }

      // A computed key takes only a `symbol` or a `string`, so it always
      // names a key.
      const [key, value] = entry;
      const keyName      = (typeof key === 'string')
        ? key
        : /** @type {string} */ (FabricRecord.keyNameElseNull(
          Evaluation.typedValueOf(
            key, env, 'record key', ConstructionExec.#KEY_TYPES)));

      if (value === null) {
        properties.delete(keyName);
      } else {
        properties.set(keyName, Evaluation.valueOf(value, env, 'a record value'));
      }
    }

    return new FabricRecord([...properties]);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The types a computed record key may be. */
  static #KEY_TYPES = Object.freeze(['symbol', 'string']);

  /** @type {ReadonlyArray<string>} The types an instance tag may be. */
  static #TAG_TYPES = Object.freeze(['symbol']);

  /**
   * Checks that an array being built has room for more items.
   *
   * @param {number|bigint} count How many more.
   * @param {InstanceType<typeof FabricArray.Builder>} builder The array so
   *   far.
   * @throws {FabrivalRuntimeError} Thrown if it has not.
   */
  static #checkRoomFor(count, builder) {
    // Compared as `bigint`s when the count is one, since it may be of any
    // size; the room is a safe integer either way.
    const room = FabricArray.MAX_LENGTH - builder.length;

    if ((typeof count === 'bigint') ? (count > BigInt(room)) : (count > room)) {
      throw FabrivalRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }
  }

  static {
    Object.freeze(this);
  }
}
