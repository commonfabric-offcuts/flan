/**
 * The needs which a command of a conformance case may have of its host, as
 * `conformance/README.md` ("What a command needs of its host") specifies them.
 * A need is of what the implementation runs on, and not of the implementation.
 */
export class HostNeeds {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The name of every need, in alphabetical
   * order.
   */
  static NAMES = Object.freeze(['nonUtf8Args', 'readOnlyStdoutErrors']);

  /**
   * Gets what is wrong with a list of needs, if anything is: that it is empty,
   * that one of them is unknown, or that one is there twice.
   *
   * @param {ReadonlyArray<string>} names The needs, as given.
   * @returns {?string} A message, or `null` if nothing is.
   */
  static problemOf(names) {
    const known = HostNeeds.NAMES.map((n) => `\`${n}\``).join(' and ');

    if (names.length === 0) {
      return `Expected the name of a need: ${known} are the ones there are.`;
    }

    for (const [i, name] of names.entries()) {
      if (!HostNeeds.NAMES.includes(name)) {
        return `Unknown need: \`${name}\`. There are ${known}.`;
      } else if (names.indexOf(name) !== i) {
        return `Duplicate need: \`${name}\`.`;
      }
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
