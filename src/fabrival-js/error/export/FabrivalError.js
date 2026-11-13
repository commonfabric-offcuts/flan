/**
 * Base class for the errors this library reports on purpose: problems with
 * the text being parsed, problems evaluating an expression against a value,
 * a caller's misuse of the library's API (`FabrivalArgumentError`), and a
 * violation of the library's own invariants (`FabrivalInternalError`, which
 * is a bug). Anything else thrown from the library is a bug.
 *
 * A `static` factory method on the concrete error class, one per distinct
 * situation, composes the message text for every such error, so that the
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
    this.name = new.target.NAME;
  }

  //
  // Static members
  //

  /**
   * @type {string} The name of this class, as reported by `.name` on its
   * instances. Each subclass defines its own. This is a literal rather than
   * the class binding's own name, so that it survives bundling and
   * minification unchanged.
   */
  static NAME = 'FabrivalError';

  static {
    Object.freeze(this);
  }
}
