/**
 * When a part of an immutable typed array, taken for a slice of a value, shares
 * the array's storage, and when it is a copy. It is for the pieces of a `blob`,
 * and for a string which is held as an array of its code points.
 *
 * A program which goes through a string or a `blob` by taking the rest of it
 * again and again (`x = x[1..]`) should not copy all the rest each time. So a
 * part which is at least half of a storage shares it, and has a start and a
 * length of its own; any other is a copy, and so is any small one, which costs
 * less to copy than to share. ("Slices" in
 * `docs/development/implementation-notes.md` says which types go by this, and
 * when.) Then:
 *
 * * A slice keeps at most twice as many items in memory as it shows, however
 *   many there were in the value it came from.
 * * Going through a whole value copies little more than its length in all:
 *   first half of it, once that half is left, and then half of that, and so on.
 *
 * The half is of the _storage_, and not of what the part is taken from. That
 * may be a part itself, and parts of parts would otherwise keep more and more
 * which none of them shows.
 */
export class SliceSharing {
  //
  // Static members
  //

  /** @type {number} The most items in a slice which is always a copy. */
  static SMALL = 16;

  /**
   * Indicates whether a slice is to share the storage of what it is a slice of.
   *
   * @param {number} shown The slice's length.
   * @param {number} stored The storage's length.
   * @returns {boolean} `true` if it is, `false` if it is to be a copy.
   */
  static isShared(shown, stored) {
    return (shown > SliceSharing.SMALL) && ((shown * 2) >= stored);
  }

  static {
    Object.freeze(this);
  }
}
