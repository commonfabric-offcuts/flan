/** The order in which the reference has names. Runtime-neutral. */
export class NameOrder {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Compares two names for sorting. Case is ignored, so that `Zebra` is after
   * `apple`, except between names which differ in nothing else, of which the
   * one with the first upper-case letter is first. It goes by the characters'
   * codes, and not by any locale's rules, so the result is the same wherever
   * this runs.
   *
   * @param {string} a One name.
   * @param {string} b The other.
   * @returns {number} Negative, positive, or zero, as `sort()` takes it.
   */
  static compare(a, b) {
    const [lowerA, lowerB] = [a.toLowerCase(), b.toLowerCase()];
    const [keyA, keyB]     = (lowerA === lowerB) ? [a, b] : [lowerA, lowerB];

    if (keyA === keyB) {
      return 0;
    }

    return (keyA < keyB) ? -1 : 1;
  }

  /**
   * Sorts things by their names.
   *
   * @template {{ name: string }} T
   * @param {ReadonlyArray<T>} items The things.
   * @returns {Array<T>} The same, sorted.
   */
  static sorted(items) {
    return items.toSorted((a, b) => NameOrder.compare(a.name, b.name));
  }

  static {
    Object.freeze(this);
  }
}
