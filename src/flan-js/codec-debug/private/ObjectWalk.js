import { IntfObjectWalk } from '@this/codec-fval1';
import { FabricRecord } from '@this/data-model';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('@this/data-model').FabricMessage} FabricMessage */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */

/**
 * The walk made of a value which is being written in the `debug` form, before
 * the first `iota` or object in it is written: it finds which of them the text
 * comes to more than once, which are the ones it labels, and, for a text which
 * shows the state of objects, the state of each. An instance is what one walk
 * found.
 *
 * The state is read here alone, and the writer is given what was read. So the
 * text shows every object as it was at one time, before any object was written,
 * even if a sink which passes its text on leads to a change of an object while
 * the value is being written.
 *
 * What is still to be visited is kept in memory, not on the engine's call
 * stack, so the walk goes to any depth. It opens an object's state once, and
 * each array, record, pickle, and message at most twice, however many times it
 * comes to one: the second time finds that what is in it comes up again, and
 * another would find nothing more. So the time it takes is in proportion to the
 * size of the value, and not to that of its text, which can be far longer, and
 * too long to write. It runs no program code.
 *
 * @implements {IntfObjectWalk}
 */
export class ObjectWalk {
  /**
   * @type {Set<BaseFabricValue>} The arrays, records, pickles, and messages
   * encountered.
   */
  #opened = new Set();

  /**
   * @type {Set<BaseFabricValue>} The arrays, records, pickles, and messages
   * encountered more than once.
   */
  #reopened = new Set();

  /**
   * @type {Set<BaseFabricValue>} The `iota`s and objects encountered more
   * than once.
   */
  #repeated = new Set();

  /** @type {Set<BaseFabricValue>} The `iota`s and objects encountered. */
  #seen = new Set();

  /** @type {boolean} Whether the text shows the state of objects. */
  #showsState;

  /**
   * @type {Map<BaseFabricValue, FabricRecord>} The state of each object which
   * has one to show, as a record of its instance variables (those holding
   * `void` left out).
   */
  #states = new Map();

  /**
   * @type {Array<BaseFabricValue>} The arrays, records, pickles, and messages
   * whose parts are still to be visited, as a stack.
   */
  #pending = [];

  /**
   * Constructs an instance, making the walk.
   *
   * @param {BaseFabricValue} value The value to walk.
   * @param {boolean} showsState Whether the text shows the state of objects.
   */
  constructor(value, showsState) {
    this.#showsState = showsState;
    this.#encounter(value);

    while (this.#pending.length !== 0) {
      this.#visitParts(
        /** @type {BaseFabricValue} */ (this.#pending.pop()));
    }

    Object.freeze(this);
  }

  /**
   * @returns {ReadonlySet<BaseFabricValue>} The `iota`s and objects which the
   * text comes to more than once.
   */
  get repeated() {
    return this.#repeated;
  }

  /**
   * @returns {ReadonlyMap<BaseFabricValue, FabricRecord>} The state of each
   * object which has one to show, or nothing if the text shows none.
   */
  get states() {
    return this.#states;
  }

  /**
   * Takes note of a value as encountered, and of its parts as still to be
   * visited, if it has any and they have not been visited twice.
   *
   * @param {BaseFabricValue} value The value.
   */
  #encounter(value) {
    switch (value.typeName) {
      case 'array':
      case 'message':
      case 'pickle':
      case 'record': {
        if (!this.#opened.has(value)) {
          this.#opened.add(value);
          this.#pending.push(value);
        } else if (!this.#reopened.has(value)) {
          this.#reopened.add(value);
          this.#pending.push(value);
        }
        break;
      }

      case 'iota':
      case 'object': {
        if (this.#seen.has(value)) {
          this.#repeated.add(value);
        } else {
          this.#seen.add(value);

          if (this.#showsState) {
            this.#readState(value);
          }
        }
        break;
      }
    }
  }

  /**
   * Reads the state of an `iota` or object, if it has one to show, which an
   * object of a class a program defines has, as does such a class with static
   * variables.
   *
   * @param {*} value The value.
   */
  #readState(value) {
    const entries = /** @type {Array<[string, ?BaseFabricValue]>|undefined} */ (
      value.stateEntries);

    if (entries !== undefined) {
      const state = new FabricRecord(
        /** @type {Array<[string, BaseFabricValue]>} */ (
          entries.filter(([, v]) => (v !== null))));

      this.#states.set(value, state);
      this.#pending.push(state);
    }
  }

  /**
   * Encounters each part of an array, record, pickle, or message.
   *
   * @param {BaseFabricValue} value The value.
   */
  #visitParts(value) {
    switch (value.typeName) {
      case 'array': {
        const items = /** @type {FabricArray} */ (value).items();

        while (items.next()) {
          if (items.holeCount === 0) {
            this.#encounter(
              /** @type {BaseFabricValue} */ (items.element));
          }
        }
        break;
      }

      case 'message': {
        const { args, keywords } = /** @type {FabricMessage} */ (value);

        this.#encounter(args);
        this.#encounter(keywords);
        break;
      }

      case 'pickle': {
        this.#encounter(/** @type {FabricPickle} */ (value).payload);
        break;
      }

      case 'record': {
        const record = /** @type {FabricRecord} */ (value);

        for (const key of record.keys()) {
          this.#encounter(
            /** @type {BaseFabricValue} */ (record.getElseNull(key)));
        }
        break;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
