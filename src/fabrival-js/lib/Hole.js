/**
 * The sentinel which represents an array hole. There is exactly one instance,
 * {@link Hole.INSTANCE}. A hole is not a `FabricValue`; it can only appear as
 * an element of an array, and reading it through an accessor is an error.
 */
export class Hole {
  // @defaultConstructor

  /** @returns {string} A description, for debugging. */
  toString() {
    return 'void';
  }

  //
  // Static members
  //

  /** @type {Hole} The one and only instance. */
  static INSTANCE = Object.freeze(new Hole());
}
