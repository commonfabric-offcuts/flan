import { FabricIota, FabricObject } from '@this/data-model';

import { ErrorFrame } from '#p/ErrorFrame';
import { WalkFrame } from '#p/WalkFrame';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {(value: FabricObject|FabricIota) => (BaseFabricValue|ErrorFrame)}
 *   IdentityMap
 * Function which gives what an identity-bearing value is to be replaced by; or,
 * for an `Error` which is to be made again, a frame with which the walk goes
 * through its parts first, and which then makes it.
 */

/**
 * One walk of a value which replaces each identity-bearing value in it (an
 * object or an `iota`: the value itself, or one it holds, as an element, a
 * property, a pickle's payload, or a message's argument, at any depth) by
 * what a function gives for it, for crossing a value between vats (see
 * `VatSides`). The result is the value itself where nothing in it is
 * replaced (where it holds nothing identity-bearing, or the function gives
 * each such value back as it is); otherwise each container on the way to a
 * value replaced is made again, holding what replaces it, and every other
 * part is as it was. The function is called for each identity-bearing value
 * in the order of a depth-first walk: an array's elements and a record's
 * properties in order, a message's positional arguments before its keyword
 * arguments.
 *
 * Most values which cross are data, so we first look for an identity-bearing
 * value, which ends at the first one found, and give data as it is from
 * that; only a value which holds one is walked to replace them. Each goes
 * through the value once, keeping the containers it is within (and for the
 * second, the `Error`s which the function gave a frame for) on a stack of its
 * own, not the engine's, so that a value of any depth is walked, bounded by
 * memory alone. An instance is the state of one walk.
 */
export class IdentityWalk {
  /**
   * @type {Array<WalkFrame|ErrorFrame>} The containers and `Error`s which the
   * walk is within, innermost last.
   */
  #frames = [];

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Starts walking a part: replaces it, if it is identity-bearing; enters
   * it, pushing it onto the stack, if it is a container, or an `Error` which
   * the function gives a frame for; and otherwise keeps it as it is.
   *
   * @param {BaseFabricValue} part The part.
   * @param {IdentityMap} map The function which replaces a value.
   * @returns {?BaseFabricValue} What replaces the part, or `null` if it is
   *   now entered, and its parts are walked next.
   */
  #enter(part, map) {
    if ((part instanceof FabricObject) || (part instanceof FabricIota)) {
      const mapped = map(part);

      if (mapped instanceof ErrorFrame) {
        this.#frames.push(mapped);
        return null;
      }

      return mapped;
    }

    const cursor = WalkFrame.cursorElseNull(part);

    if (cursor === null) {
      return part;
    }

    this.#frames.push(
      new WalkFrame(/** @type {*} */ (part), cursor, map));

    return null;
  }

  /**
   * Walks a value.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IdentityMap} map The function which replaces a value.
   * @returns {BaseFabricValue} The value, with each identity-bearing value
   *   in it replaced.
   */
  #walk(value, map) {
    const frames = this.#frames;

    /**
     * @type {?BaseFabricValue} What replaces the part just walked, or `null`
     * if that was just entered.
     */
    let done = this.#enter(value, map);
    /** @type {BaseFabricValue} The part just walked. */
    let part = value;

    for (;;) {
      const depth = frames.length;

      if (done !== null) {
        if (depth === 0) {
          return done;
        } else if (done !== part) {
          frames[depth - 1].replace(done);
        }
      }

      const frame = frames[depth - 1];
      const next  = frame.nextPartElseNull();

      if (next === null) {
        // The innermost one's parts are used up.
        frames.pop();
        part = frame.container;
        done = frame.result();
      } else {
        part = next;
        done = this.#enter(next, frame.map);
      }
    }
  }

  //
  // Static members
  //

  /**
   * Gives a value with each identity-bearing value in it replaced by what a
   * function gives for it (see the class comment).
   *
   * @param {BaseFabricValue} value The value.
   * @param {IdentityMap} map The function which replaces a value.
   * @returns {BaseFabricValue} The value, with each identity-bearing value
   *   in it replaced.
   */
  static mapped(value, map) {
    return IdentityWalk.#holdsIdentity(value)
      ? new IdentityWalk().#walk(value, map)
      : value;
  }

  /**
   * Tells whether a value holds an identity-bearing value, or is one.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {boolean} `true` iff it does.
   */
  static #holdsIdentity(value) {
    /** @type {Array<*>} What goes through the containers we are within. */
    const cursors = [];
    /** @type {?BaseFabricValue} The part to look at next, if known. */
    let part = value;

    for (;;) {
      if (part !== null) {
        if ((part instanceof FabricObject) || (part instanceof FabricIota)) {
          return true;
        }

        const cursor = WalkFrame.cursorElseNull(part);

        if (cursor !== null) {
          cursors.push(cursor);
        }
      }

      const depth = cursors.length;

      if (depth === 0) {
        return false;
      }

      part = WalkFrame.partAfterElseNull(cursors[depth - 1]);

      if (part === null) {
        cursors.pop();
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
