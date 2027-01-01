/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/std-core').FabricError} FabricError */
/** @typedef {import('#p/IdentityWalk').IdentityMap} IdentityMap */

/**
 * An `Error` which a walk of a value (`IdentityWalk`) is within, to make it
 * again of what replaces its parts: its problem, its cause if it has one, and
 * its stack, which are walked in that order. It has the members of a
 * `WalkFrame` which the walk uses.
 */
export class ErrorFrame {
  /** @type {FabricError} The error. */
  #error;

  /** @type {IdentityMap} The function which replaces a value in it. */
  #map;

  /**
   * @type {(problem: FabricPickle, cause: ?FabricError, stack: FabricArray) =>
   *   BaseFabricValue} Function which makes the error again, of its parts.
   */
  #make;

  /** @type {Array<?BaseFabricValue>} The parts, each replaced as it is done. */
  #parts;

  /** @type {number} The index of the current part; `-1` before the first. */
  #position = -1;

  /**
   * Constructs an instance, before the error's first part.
   *
   * @param {FabricError} error The error.
   * @param {IdentityMap} map The function which replaces a value in it.
   * @param {(problem: FabricPickle, cause: ?FabricError, stack: FabricArray) =>
   *   BaseFabricValue} make Function which makes the error again, of its parts.
   */
  constructor(error, map, make) {
    this.#error = error;
    this.#map   = map;
    this.#make  = make;
    this.#parts = [error.problem, error.cause, error.stack];
  }

  /** @returns {FabricError} The error. */
  get container() {
    return this.#error;
  }

  /** @returns {IdentityMap} The function which replaces a value in it. */
  get map() {
    return this.#map;
  }

  /**
   * Moves on to the error's next part, if it has one.
   *
   * @returns {?BaseFabricValue} The part, or `null` if they are used up.
   */
  nextPartElseNull() {
    const parts = this.#parts;

    do {
      this.#position++;
    } while (parts[this.#position] === null);

    return parts[this.#position] ?? null;
  }

  /**
   * Notes what replaces the current part.
   *
   * @param {BaseFabricValue} value What replaces it.
   */
  replace(value) {
    this.#parts[this.#position] = value;
  }

  /**
   * Makes the error again, once the walk is done with its parts.
   *
   * @returns {BaseFabricValue} What replaces it.
   */
  result() {
    const [problem, cause, stack] = this.#parts;

    return this.#make(/** @type {FabricPickle} */ (problem),
      /** @type {?FabricError} */ (cause), /** @type {FabricArray} */ (stack));
  }

  static {
    Object.freeze(this);
  }
}
