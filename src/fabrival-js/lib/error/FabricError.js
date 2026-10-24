/**
 * Base class for the errors this library reports on purpose: problems with
 * the text being parsed, and problems evaluating an expression against a
 * value. Anything else thrown from the library is a bug.
 */
export class FabricError extends Error {
  /**
   * Constructs an instance.
   *
   * @param {string} message The message.
   */
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
