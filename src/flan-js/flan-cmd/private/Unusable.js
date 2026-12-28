/**
 * Thrown inside `ProjectFiles` for what a path leads to and the project
 * cannot use, with why. Not a `FlanError`: it is control flow, caught by the
 * methods which others call.
 */
export class Unusable {
  /** @type {string} The host's message, or `''` if it is no failure of it. */
  #message;

  /** @type {string} Why. */
  #why;

  /**
   * Constructs an instance.
   *
   * @param {string} why Why, as the end of a sentence, with its period.
   * @param {string} [message] The message of the host's failure, without the
   *   path; `''` (the default) if it is no failure of the host.
   */
  constructor(why, message = '') {
    this.#why     = why;
    this.#message = message;
    Object.freeze(this);
  }

  /**
   * @returns {string} The host's message, or `''` if it is no failure of the
   * host.
   */
  get message() {
    return this.#message;
  }

  /** @returns {string} Why, as the end of a sentence, with its period. */
  get why() {
    return this.#why;
  }

  static {
    Object.freeze(this);
  }
}
