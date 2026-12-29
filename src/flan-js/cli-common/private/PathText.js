/**
 * The text of paths. A path called a plain one begins with `/`, and has no `.`,
 * `..`, or empty name in it.
 */
export class PathText {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Tells whether a path is at or under a directory, by their texts.
   *
   * @param {string} directory The directory's path, a plain one.
   * @param {string} path The path, a plain one.
   * @returns {boolean} Whether it is.
   */
  static isWithin(directory, path) {
    return (path === directory)
      || path.startsWith(PathText.join(directory, ''));
  }

  /**
   * Gets the path of a name in a directory.
   *
   * @param {string} directory The directory's path, a plain one.
   * @param {string} name The name.
   * @returns {string} The path.
   */
  static join(directory, name) {
    return (directory === '/') ? `/${name}` : `${directory}/${name}`;
  }

  /**
   * Gets the names which a path has in it, leaving out each empty one.
   *
   * @param {string} path The path, of any form.
   * @returns {Array<string>} The names, `.` and `..` included.
   */
  static namesOf(path) {
    return path.split('/').filter((name) => name !== '');
  }

  static {
    Object.freeze(this);
  }
}
