import { CutLimits, IntfObjectWalk } from '@this/codec-fval1';
import { FabricRecord } from '@this/data-model';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('@this/data-model').FabricMessage} FabricMessage */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */

/**
 * The walk made of a value which is being written in the `debug` form, before
 * the first `iota` or object in it is written: it finds which of them the text
 * reaches more than once, which are the ones it labels, and, for a text which
 * shows the state of objects, the state of each. An instance is what one walk
 * found.
 *
 * The state is read only here, and the writer is given what was read. So the
 * text shows every object as it was at one time, before any object was written,
 * even if a sink which passes its text on leads to a change of an object while
 * the value is being written.
 *
 * The walk goes in the order in which the text is written, and within the
 * limits past which the text is cut short, so that what it finds is what is
 * written, and nothing which is cut. The order matters since the state of an
 * object is written only the first time the object is, at the depth it is at
 * there.
 *
 * What is still to be visited is kept in memory, not on the engine's call
 * stack, so the walk goes to any depth. It opens an object's state once. It
 * opens an array, record, pickle, or message again only while it has not opened
 * it twice at that depth or less: what is in one at some depth is all there
 * too at any lesser depth, so it has by then found all which comes up more than
 * once in it. So the time it takes is in proportion to the size of the value,
 * times at most a little more than the depth limit, and not to the length of
 * its text, which can be far longer, and too long to write. It runs no program
 * code.
 *
 * @implements {IntfObjectWalk}
 */
export class ObjectWalk {
  /**
   * @type {Map<BaseFabricValue, number>} The least depth at which each array,
   * record, pickle, and message has been opened.
   */
  #leastDepths = new Map();

  /**
   * @type {Map<BaseFabricValue, number>} The next least depth at which each
   * array, record, pickle, and message opened more than once has been.
   */
  #nextDepths = new Map();

  /** @type {CutLimits} The limits past which the text is cut short. */
  #limits;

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
   * @type {Array<BaseFabricValue>} The values still to be visited, as a stack:
   * the one which the text reaches next is at the end.
   */
  #pending = [];

  /**
   * @type {Array<number>} The depth of each member of {@link #pending}: how
   * many levels of nesting are open around it.
   */
  #pendingDepths = [];

  /**
   * Constructs an instance, making the walk.
   *
   * @param {BaseFabricValue} value The value to walk.
   * @param {boolean} showsState Whether the text shows the state of objects.
   * @param {CutLimits} limits The limits past which the text is cut short.
   */
  constructor(value, showsState, limits) {
    this.#showsState = showsState;
    this.#limits     = limits;
    this.#pend([value], 0);

    while (this.#pending.length !== 0) {
      this.#visit(
        /** @type {BaseFabricValue} */ (this.#pending.pop()),
        /** @type {number} */ (this.#pendingDepths.pop()));
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlySet<BaseFabricValue>} The `iota`s and objects which the
   * text reaches more than once.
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
   * Determines whether an array, record, pickle, or message is to be opened,
   * given that the text opens it, and takes note that it is.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} depth The depth it is at.
   * @returns {boolean} Whether it is.
   */
  #noteOpened(value, depth) {
    // With no limit on depth, the same is written at every depth.
    const at    = (this.#limits.maxDepth === Infinity) ? 0 : depth;
    const least = this.#leastDepths.get(value);

    if (least === undefined) {
      this.#leastDepths.set(value, at);
      return true;
    } else if (at >= (this.#nextDepths.get(value) ?? Infinity)) {
      return false;
    }

    this.#leastDepths.set(value, Math.min(least, at));
    this.#nextDepths.set(value, Math.max(least, at));

    return true;
  }

  /**
   * Opens an array, record, pickle, or message: takes its parts, those which
   * the text has, as the next to be visited.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} depth The depth it is at.
   */
  #open(value, depth) {
    const { maxDepth, maxItems } = this.#limits;

    // A message is two levels, itself and its arguments.
    const inner = depth + ((value.typeName === 'message') ? 2 : 1);

    if ((inner > maxDepth) || !this.#noteOpened(value, depth)) {
      return;
    }

    const parts = [];
    let   count = 0;

    switch (value.typeName) {
      case 'array': {
        const items = /** @type {FabricArray} */ (value).items();

        while ((count < maxItems) && items.next()) {
          count++;
          if (items.holeCount === 0) {
            parts.push(/** @type {BaseFabricValue} */ (items.element));
          }
        }
        break;
      }

      case 'message': {
        const { args, keywords } = /** @type {FabricMessage} */ (value);
        const items              = args.items();

        while ((count < maxItems) && items.next()) {
          count++;
          parts.push(/** @type {BaseFabricValue} */ (items.element));
        }

        ObjectWalk.#addEntries(parts, keywords, maxItems - count);
        break;
      }

      case 'pickle': {
        parts.push(/** @type {FabricPickle} */ (value).payload);
        break;
      }

      case 'record': {
        ObjectWalk.#addEntries(
          parts, /** @type {FabricRecord} */ (value), maxItems);
        break;
      }
    }

    this.#pend(parts, inner);
  }

  /**
   * Takes values as the next to be visited, but for those in which there is
   * nothing to find.
   *
   * @param {Array<BaseFabricValue>} values The values, in the order the text
   *   has them.
   * @param {number} depth The depth they are at.
   */
  #pend(values, depth) {
    for (let i = values.length - 1; i >= 0; i--) {
      const value = values[i];

      switch (value.typeName) {
        case 'array':
        case 'iota':
        case 'message':
        case 'object':
        case 'pickle':
        case 'record': {
          this.#pending.push(value);
          this.#pendingDepths.push(depth);
          break;
        }
      }
    }
  }

  /**
   * Visits a value which the text reaches.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} depth The depth it is at.
   */
  #visit(value, depth) {
    switch (value.typeName) {
      case 'iota':
      case 'object': {
        if (this.#seen.has(value)) {
          this.#repeated.add(value);
        } else {
          this.#seen.add(value);

          if (this.#showsState) {
            this.#visitState(value, depth);
          }
        }
        break;
      }

      default: {
        this.#open(value, depth);
        break;
      }
    }
  }

  /**
   * Reads and opens the state of an `iota` or object, if it has one to show,
   * which an object of a class a program defines has, as does such a class with
   * static variables.
   *
   * @param {*} value The value.
   * @param {number} depth The depth it is at.
   */
  #visitState(value, depth) {
    const entries = /** @type {Array<[string, ?BaseFabricValue]>|undefined} */ (
      value.stateEntries);

    if (entries !== undefined) {
      const state = new FabricRecord(
        /** @type {Array<[string, BaseFabricValue]>} */ (
          entries.filter(([, v]) => (v !== null))));

      this.#states.set(value, state);
      this.#open(state, depth);
    }
  }

  //
  // Static members
  //

  /**
   * Adds the first values of a record to an array.
   *
   * @param {Array<BaseFabricValue>} parts The array to add to.
   * @param {FabricRecord} record The record.
   * @param {number} limit The most values to add.
   */
  static #addEntries(parts, record, limit) {
    let count = 0;

    for (const key of record.keys()) {
      if (count++ === limit) {
        break;
      }

      parts.push(/** @type {BaseFabricValue} */ (record.getElseNull(key)));
    }
  }

  static {
    Object.freeze(this);
  }
}
