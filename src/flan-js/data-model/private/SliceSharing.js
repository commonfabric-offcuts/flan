/**
 * When a slice of an immutable value shares the storage of what it is a slice
 * of, and when it is a copy.
 *
 * A program which goes through a string, an array, or a `blob` by taking the
 * rest of it again and again (`x = x[1..]`) should not copy all the rest each
 * time. So a slice of at least half of a storage shares it, and has a start and
 * a length of its own; any other is a copy, and so is any small one. ("Slices"
 * in `docs/development/implementation-notes.md` says which types go by this,
 * and when.) Then:
 *
 * * A slice keeps at most twice as many items in memory as it shows, however
 *   many there were in the value it came from.
 * * Going through a whole value copies little more than its length in all:
 *   first half of it, once that half is left, and then half of that, and so on.
 *
 * The half is of the _storage_, and not of the value which is sliced. That
 * value may be a slice itself, and slices of slices would otherwise keep more
 * and more which none of them shows.
 *
 * The bound is on the number of items, and not on their size: an element of an
 * array which a slice hides may be large, and may itself be an array which
 * hides others. That is why a small slice is always a copy. A program may well
 * keep the end of each of many short arrays, the start of each being large (a
 * state, say, before some results), or build a new array out of the last one's
 * end at each step, which would keep every one there had been.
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
