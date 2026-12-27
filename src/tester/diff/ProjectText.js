/**
 * The text of a corpus item which is a whole project: the files of a Flan
 * program and of its modules, one after another, each after a line `===
 * <path>`. The first is the program, and the arguments of `flan` are its path.
 */
export class ProjectText {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {RegExp} Matcher for the line before a file. */
  static #HEADER_REGEX = /^=== (.+)\n/mu;

  /**
   * Makes the text of a project.
   *
   * @param {ReadonlyMap<string, string>} files The files' texts, by path. Each
   *   path is relative, with no `.` or `..` in it.
   * @returns {string} The text.
   */
  static of(files) {
    return [...files].map(([path, text]) =>
      `=== ${path}\n${text.endsWith('\n') ? text : `${text}\n`}`).join('');
  }

  /**
   * Gets the files of a project.
   *
   * @param {string} text The text, as {@link #of} makes it.
   * @returns {Map<string, string>} The files' texts, by path, or an empty map
   * if
   *   the text is not one of a project.
   */
  static filesOf(text) {
    const [before, ...parts] = text.split(ProjectText.#HEADER_REGEX);
    const result             = new Map();

    if (before === '') {
      for (let i = 0; i < parts.length; i += 2) {
        result.set(parts[i], parts[i + 1]);
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
