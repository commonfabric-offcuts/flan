/**
 * The `void` of a record entry in a parsed construction, `{ <key>: void }`,
 * per the manual's Flan page: what stands in the entry's value position, and
 * which makes the record built without that key. It holds nothing, so every
 * one is the same instance, which {@link VoidEntry.of} returns.
 */
export class VoidEntry {
  // @defaultConstructor

  //
  // Instance members
  //

  /** @returns {'voidEntry'} The kind of node this is. */
  get kind() {
    return 'voidEntry';
  }

  //
  // Static members
  //

  /** @type {VoidEntry} The one instance. */
  static #INSTANCE = Object.freeze(new VoidEntry());

  /**
   * Gets the instance, which is the same every time.
   *
   * @returns {VoidEntry} The instance.
   */
  static of() {
    return VoidEntry.#INSTANCE;
  }

  static {
    Object.freeze(this);
  }
}
