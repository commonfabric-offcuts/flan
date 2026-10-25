/**
 * Base class for the errors this library reports on purpose: problems with
 * the text being parsed, and problems evaluating an expression against a
 * value. Anything else thrown from the library is a bug.
 *
 * The message text for every such error is composed by a `static` factory
 * method on the concrete error class, one per distinct situation, so that the
 * prose lives in one place and the code that detects a problem only passes
 * along the facts.
 */
export class FabrivalError extends Error {
  /**
   * Constructs an instance.
   *
   * @param {string} message The message.
   * @param {object} [options] Standard `Error` options, e.g. `{ cause }`.
   */
  constructor(message, options = undefined) {
    super(message, options);
    this.name = new.target.name;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
