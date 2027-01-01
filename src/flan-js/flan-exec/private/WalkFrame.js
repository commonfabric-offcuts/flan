import {
  FabricArray, FabricMessage, FabricPickle, FabricRecord
} from '@this/data-model';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/IdentityWalk').IdentityMap} IdentityMap */
/**
 * @typedef {FabricArray|FabricMessage|FabricPickle|FabricRecord} Container
 * A value with parts: an array, whose parts are its elements; a record, its
 * properties' values; a pickle, its payload; and a message, its positional
 * arguments and its keyword arguments, as an array and a record.
 */

/**
 * One container which a walk of a value (`IdentityWalk`) is within: where
 * the walk is in its parts, and what replaces each part replaced so far, of
 * which it makes the container again once the walk is done with it.
 */
export class WalkFrame {
  /** @type {Container} The container. */
  #container;

  /**
   * @type {*} What goes through the container's parts (see
   * {@link WalkFrame.cursorElseNull}).
   */
  #cursor;

  /** @type {IdentityMap} The function which replaces a value in it. */
  #map;

  /**
   * @type {number} Where the current part is: an array's index of it, and
   * anything else's count of the parts before it; `-1` before the first.
   */
  #position = -1;

  /**
   * @type {?Map<number, BaseFabricValue>} What replaces each part replaced
   * so far, by position; or `null` for none so far.
   */
  #changes = null;

  /**
   * Constructs an instance, before the container's first part.
   *
   * @param {Container} container The container.
   * @param {*} cursor What goes through its parts, as
   *   {@link WalkFrame.cursorElseNull} gives it.
   * @param {IdentityMap} map The function which replaces a value in it.
   */
  constructor(container, cursor, map) {
    this.#container = container;
    this.#cursor    = cursor;
    this.#map       = map;
  }

  //
  // Instance members
  //

  /** @returns {Container} The container. */
  get container() {
    return this.#container;
  }

  /** @returns {IdentityMap} The function which replaces a value in it. */
  get map() {
    return this.#map;
  }

  /**
   * Moves on to the container's next part, if it has one.
   *
   * @returns {?BaseFabricValue} The part, or `null` if they are used up.
   */
  nextPartElseNull() {
    const cursor = this.#cursor;
    const part   = WalkFrame.partAfterElseNull(cursor);

    if (part !== null) {
      this.#position = (cursor instanceof FabricArray.ItemCursor)
        ? cursor.index
        : (this.#position + 1);
    }

    return part;
  }

  /**
   * Notes what replaces the current part.
   *
   * @param {BaseFabricValue} value What replaces it.
   */
  replace(value) {
    (this.#changes ??= new Map()).set(this.#position, value);
  }

  /**
   * Gets what the walk makes of the container, once it is done with its
   * parts: the container itself, if none of them was replaced; and else the
   * container made again, with what replaces each part replaced.
   *
   * @returns {BaseFabricValue} The container, or what replaces it.
   */
  result() {
    const container = this.#container;
    const changes   = this.#changes;

    if (changes === null) {
      return container;
    } else if (container instanceof FabricArray) {
      const builder = new FabricArray.Builder();
      const items   = container.items();

      while (items.next()) {
        const element = items.element;

        if (element === null) {
          builder.addHoles(items.holeCount);
        } else {
          builder.addElement(changes.get(items.index) ?? element);
        }
      }

      return builder.build();
    } else if (container instanceof FabricRecord) {
      return new FabricRecord([...container.entries()].map(([k, v], i) =>
        [k, changes.get(i) ?? v]));
    } else if (container instanceof FabricPickle) {
      return new FabricPickle(container.tag,
        /** @type {BaseFabricValue} */ (changes.get(0)));
    }

    return new FabricMessage(container.name,
      /** @type {FabricArray} */ (changes.get(0) ?? container.args),
      /** @type {FabricRecord} */ (changes.get(1) ?? container.keywords));
  }

  //
  // Static members
  //

  /**
   * Gets what goes through a value's parts, if it is a container: a
   * `FabricArray.ItemCursor` over an array's items, or an iterator over the
   * parts of anything else.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {*} What goes through its parts, or `null` if it is not a
   *   container.
   */
  static cursorElseNull(value) {
    if (value instanceof FabricArray) {
      return value.items();
    } else if (value instanceof FabricRecord) {
      return value.values();
    } else if (value instanceof FabricPickle) {
      return [value.payload].values();
    } else if (value instanceof FabricMessage) {
      return [value.args, value.keywords].values();
    }

    return null;
  }

  /**
   * Moves what goes through a container's parts on to the next, if there is
   * one: an array's next element, past any holes, or the next part of
   * anything else.
   *
   * @param {*} cursor What goes through the parts, as
   *   {@link WalkFrame.cursorElseNull} gives it.
   * @returns {?BaseFabricValue} The part, or `null` if they are used up.
   */
  static partAfterElseNull(cursor) {
    if (cursor instanceof FabricArray.ItemCursor) {
      while (cursor.next()) {
        const element = cursor.element;

        if (element !== null) {
          return element;
        }
      }

      return null;
    }

    const { done, value } = cursor.next();

    return done ? null : value;
  }

  static {
    Object.freeze(this);
  }
}
