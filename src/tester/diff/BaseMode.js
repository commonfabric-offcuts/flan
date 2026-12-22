/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./Invocation.js').Invocation} Invocation */

/**
 * Base class for one of the ways the diff tool runs each corpus item: through
 * `fvi` (`Mode`), or through `flan` (`FlanMode`).
 */
export class BaseMode {
  /** @type {string} The name. */
  #name;

  /** @type {string} What it does, for `--help`. */
  #description;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {string} description What it does.
   */
  constructor(name, description) {
    this.#name        = name;
    this.#description = description;
  }

  //
  // Subclass contract
  //

  /**
   * Makes the invocation which runs one item.
   *
   * @abstract
   * @param {CorpusItem} input_unused The item.
   * @returns {Invocation} The invocation.
   */
  _impl_invocationOf(input_unused) {
    throw new Error('Abstract method.');
  }

  /**
   * Indicates whether this mode runs an item. The default is `true`.
   *
   * @param {CorpusItem} input_unused The item.
   * @returns {boolean} `true` iff it does.
   */
  _impl_takes(input_unused) {
    return true;
  }

  //
  // Instance members
  //

  /** @returns {string} What it does. */
  get description() {
    return this.#description;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * Makes the invocation which runs one item in this mode.
   *
   * @param {CorpusItem} input The item, which this mode takes.
   * @returns {Invocation} The invocation.
   */
  invocationOf(input) {
    return this._impl_invocationOf(input);
  }

  /**
   * Indicates whether this mode runs an item.
   *
   * @param {CorpusItem} input The item.
   * @returns {boolean} `true` iff it does.
   */
  takes(input) {
    return this._impl_takes(input);
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
