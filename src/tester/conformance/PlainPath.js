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
   * Finds out what is at a path, as a tool's I/O environment has it (see
   * `FlanCmd.run()`).
   *
   * @param {string} path The path.
   * @param {Iterable<string>} names The files' own names. Each directory in one
   *   is there too, as is the current directory.
   * @returns {?('directory'|'other')} What it is, or `null` for nothing.
   */
  static kindOf(path, names) {
    const plain = PlainPath.of(path);

    if ((plain === '') && (path !== '')) {
      return 'directory';
    }

    for (const name of names) {
      if (name === plain) {
        // A path with a `/` after it is only ever a directory's.
        return path.endsWith('/') ? null : 'other';
      } else if (name.startsWith(`${plain}/`) && (plain !== '')) {
        return 'directory';
      }
    }

    return null;
  }

  /**
   * Gets a relative path with no `.`, `..`, or empty name in it, by its text
   * alone, as the files' own names have none.
   *
   * @param {string} path The path.
   * @returns {string} The path. One which leads out of the current directory,
   * or
   *   is absolute, stays as it is, since it is not a file's.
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
