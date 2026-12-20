/**
 * The relative links from one file to another. A path is relative to the
 * project directory, or to the site's top, with `/` as the separator.
 * Runtime-neutral.
 */
export class RelativeLink {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Gets the relative link from one file to another.
   *
   * @param {string} from The path of the linking file.
   * @param {string} to The path it links to.
   * @returns {string} The link, which begins with `./` or `../`.
   */
  static between(from, to) {
    const fromParts = from.split('/').slice(0, -1);
    const toParts   = to.split('/');
    let   shared    = 0;

    while ((shared < fromParts.length) && (shared < toParts.length - 1)
        && (fromParts[shared] === toParts[shared])) {
      shared++;
    }

    const up = '../'.repeat(fromParts.length - shared);

    return `${(up === '') ? './' : up}${toParts.slice(shared).join('/')}`;
  }

  /**
   * Gets the path which a relative link in a file names.
   *
   * @param {string} from The path of the file.
   * @param {string} link The link, with no anchor.
   * @returns {string} The path.
   */
  static resolve(from, link) {
    const result = from.split('/').slice(0, -1);

    for (const part of link.split('/')) {
      if (part === '..') {
        result.pop();
      } else if (part !== '.') {
        result.push(part);
      }
    }

    return result.join('/');
  }

  static {
    Object.freeze(this);
  }
}
