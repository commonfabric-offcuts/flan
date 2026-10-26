import { FabrivalArgumentError } from '@this/error';


/**
 * The sentinel which represents an array hole. There is exactly one instance,
 * {@link Hole.INSTANCE}. A hole is not a `FabricValue`; it can only appear as
 * an element of an array, and reading it through an accessor is an error.
 */
export class Hole {
  /**
   * Constructs the one instance. Throws if called again, since
   * {@link Hole.INSTANCE} is the only one allowed to exist.
   */
  constructor() {
    if (Hole.INSTANCE !== undefined) {
      throw FabrivalArgumentError.limitedInstances('Hole', 'Hole.INSTANCE', 1);
    }

    Object.freeze(this);
  }

  /** @returns {string} A description, for debugging. */
  toString() {
    return 'void';
  }

  //
  // Static members
  //

  /** @type {Hole} The one and only instance. */
  static INSTANCE = new Hole();

  static {
    Object.freeze(this);
  }
}
