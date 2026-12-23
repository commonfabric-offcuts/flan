import { FlanArgError } from '#x/FlanArgError';

/**
 * The names which the system gives to sources of text which have none of their
 * own, for locations and spans to name them by, as they name a file by its
 * path (see the manual's errors page).
 */
export class SourceName {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The program which a command line gives the text of. */
  static PROGRAM = 'program';

  /**
   * @type {string} The standard input. (The stream, as an object, has a name
   * of its own, `stdin`.)
   */
  static STDIN = 'stdin';

  /** @type {string} The text given to a `parse` with no `path`. */
  static TEXT = 'text';

  /**
   * Gets the name of an entry of an interactive session.
   *
   * @param {number} number Which entry it is, counting from 1.
   * @returns {string} The name.
   */
  static ofEntry(number) {
    if (!Number.isSafeInteger(number) || (number < 1)) {
      throw FlanArgError.mustBe('number', 'positive integer');
    }

    return `entry${number}`;
  }

  static {
    Object.freeze(this);
  }
}
