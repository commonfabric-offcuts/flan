/**
 * The paths by which an in-process run opens the files which it holds in
 * memory: as the system would find them, had they been in the current
 * directory.
 */
export class PlainPath {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Gets a relative path with no `.`, `..`, or empty name in it, by its text
   * alone, as the files' own names have none.
   *
   * @param {string} path The path.
   * @returns {string} The path. One which leads out of the current directory,
   * or
   *   is absolute, stays as it is, since it is no file's.
   */
  static of(path) {
    /** @type {Array<string>} */
    const parts = [];

    for (const part of path.split('/')) {
      if ((part === '..') && (parts.length === 0)) {
        return path;
      } else if (part === '..') {
        parts.pop();
      } else if ((part !== '') && (part !== '.')) {
        parts.push(part);
      }
    }

    return path.startsWith('/') ? path : parts.join('/');
  }

  static {
    Object.freeze(this);
  }
}
