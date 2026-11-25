import {
  FabricArray, FabricInstance, FabricRecord
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Construction } from '@this/flan-ast';

import { PartExec } from '#p/PartExec';
import { SpreadExec } from '#p/SpreadExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricInt} FabricInt */
/** @typedef {import('@this/data-model').FabricSymbol} FabricSymbol */
/** @typedef {import('#p/LiteralExec').LiteralExec} LiteralExec */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span (see the manual's page on Flan AST types).
 */
/**
 * @typedef {LiteralExec|PartExec|ConstructionExec} ValueExec
 * Something among a construction's parts which evaluates to a value.
 */

/**
 * The executable form of a `Construction`: what evaluating a construction
 * does, which is to evaluate its parts, left to right, each once, and build
 * the value. One of the internal objects that `Translator` makes from a
 * parsed expression.
 *
 * The parts are a `Construction`'s, each translated, with a `VoidEntry` as
 * `null`: for `array`, the elements, each a run of holes (its count, a plain
 * number), a part, a spread, or something else which evaluates to the
 * element, where a `holeCount` part is a run of holes; for `record`, the
 * entries, each a spread or a `[key, value]` pair, the key a plain string
 * (the key's name) or a part, and the value `null` for `void`; and for
 * `instance`, `[tag, payload]`.
 */
export class ConstructionExec {
  /** @type {string} The type, one of `Construction.TYPES`. */
  #type;

  /** @type {ReadonlyArray<*>} The parts, translated; frozen. */
  #parts;

  /** @type {?FlanSpan} The node's span, or `null` if it has none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {Construction} construction The construction.
   * @param {Array<*>} parts Its parts, translated, as the class header
   *   describes them.
   * @param {?FlanSpan} [span] The span to report errors with: the node's
   *   own by default, which translation gives in its place with any path it
   *   inherits filled in.
   */
  constructor(construction, parts, span = construction.span) {
    this.#type  = construction.type;
    this.#parts = Object.freeze([...parts]);
    this.#span  = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates this construction in the given environment: its parts, left
   * to right, each once, then the value they make. A runtime error carries
   * the construction's span, if it does not have one already.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabrivalRuntimeError`) if a part or a
   *   spread fails, or its result is not of a type its position takes, or an
   *   array would be longer than `FabricArray.MAX_LENGTH`.
   */
  evaluate(env) {
    try {
      const parts = this.#parts;

      switch (this.#type) {
        case 'array': {
          const builder = new FabricArray.Builder();

          for (const item of parts) {
            if (typeof item === 'number') {
              ConstructionExec.#checkRoomFor(item, builder);
              builder.addHoles(item);
            } else if ((item instanceof PartExec)
                && (item.position === 'holeCount')) {
              const count =
                /** @type {FabricInt} */ (item.evaluate(env));

              ConstructionExec.#checkRoomFor(count.value, builder);
              builder.addHoles(Number(count.value));
            } else if (item instanceof SpreadExec) {
              const array =
                /** @type {FabricArray} */ (item.evaluate(env));

              ConstructionExec.#checkRoomFor(array.length, builder);
              builder.addArray(array);
            } else {
              ConstructionExec.#checkRoomFor(1, builder);
              builder.addElement(/** @type {ValueExec} */ (item).evaluate(env));
            }
          }

          return builder.build();
        }

        case 'record': {
          /** @type {Map<string, BaseFabricValue>} */
          const properties = new Map();

          for (const entry of parts) {
            if (entry instanceof SpreadExec) {
              const record =
                /** @type {FabricRecord} */ (entry.evaluate(env));

              for (const [key, value] of record.entries()) {
                properties.set(key, value);
              }
              continue;
            }

            // A computed key's part takes only a `symbol` or a `string`, so
            // it always names a key.
            const [key, value] = entry;
            const keyValue =
              (key instanceof PartExec) ? key.evaluate(env) : null;
            const keyName  = (keyValue === null)
              ? key
              : /** @type {string} */ (FabricRecord.keyNameElseNull(keyValue));

            if (value === null) {
              properties.delete(keyName);
            } else {
              properties.set(keyName,
                /** @type {ValueExec} */ (value).evaluate(env));
            }
          }

          return new FabricRecord([...properties]);
        }

        case 'instance': {
          const tag     = /** @type {ValueExec} */ (parts[0]).evaluate(env);
          const payload = /** @type {ValueExec} */ (parts[1]).evaluate(env);

          return new FabricInstance(/** @type {FabricSymbol} */ (tag), payload);
        }
      }

      throw FabrivalArgumentError.mustBeOneOf('type', Construction.TYPES);
    } catch (e) {
      throw FabrivalRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Evaluates this construction, as {@link #evaluate} does: a construction
   * always builds a value, or fails.
   *
   * @param {Environment} env The environment.
   * @returns {BaseFabricValue} The value.
   */
  evaluateElseNull(env) {
    return this.evaluate(env);
  }

  //
  // Static members
  //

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

  static {
    Object.freeze(this);
  }
}
