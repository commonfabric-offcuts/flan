/**
 * Thrown inside `Fvi.run()` to end the run with a status, after any
 * message for it has been written. Not a `FabrivalError`: it is control
 * flow, caught by `run()` itself.
 */
export class Exit {
  /** @type {number} The status. */
  #status;

  /**
   * Constructs an instance.
   *
   * @param {number} status The status.
   */
  constructor(status) {
    this.#status = status;
    Object.freeze(this);
  }

  /** @returns {number} The status. */
  get status() {
    return this.#status;
  }

  static {
    Object.freeze(this);
  }
}
