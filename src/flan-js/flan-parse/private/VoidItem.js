/**
 * What the parser reads for `void` as the value of a record literal's entry,
 * `{ <key>: void }`: the record without that key, which the literal desugars
 * to an argument of a `without` call. Not a node, and not a value, so that
 * `@this/fval-syntax`'s `BaseValueParser` does not take it for one. There is
 * one, {@link VoidItem.INSTANCE}.
 */
export class VoidItem {
  //
  // Static members
  //

  /** @type {VoidItem} The one instance. */
  static INSTANCE = Object.freeze(new VoidItem());

  static {
    Object.freeze(this);
  }
}
