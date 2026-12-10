/**
 * What the parser reads for `delete` as the value of a record literal's
 * entry, `{ <key>: delete }`, and for `hole` as the value of an array
 * literal's indexed entry, `[<index>: hole]`: the record without that key, or
 * the array with a hole there, which the literal desugars to an argument of a
 * `without` call. Not a node, and not a value, so that `@this/fval-syntax`'s
 * `BaseValueParser` does not take it for one. There is one,
 * {@link WithoutItem.INSTANCE}.
 */
export class WithoutItem {
  //
  // Static members
  //

  /** @type {WithoutItem} The one instance. */
  static INSTANCE = Object.freeze(new WithoutItem());

  static {
    Object.freeze(this);
  }
}
