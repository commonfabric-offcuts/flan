import { MarkdownDoc } from '../lint/MarkdownDoc.js';

/**
 * The links of the docs' text, from one place to another. A relative link in a
 * doc comment is relative to the file the doc comment is in, and so has to be
 * written anew for a page in another directory. One to a module's file which
 * has a page becomes a link to the page. All paths are relative to the project
 * directory, with `/` as the separator. Runtime-neutral.
 */
export class PageLinks {
  /** @type {ReadonlyMap<string, string>} Each module's page, by its file. */
  #pages;

  /**
   * Constructs an instance.
   *
   * @param {Map<string, string>} pages The path of each module's page, by the
   *   path of its file.
   */
  constructor(pages) {
    this.#pages = new Map(pages);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Rewrites the links in a doc comment's text for a page. A link with a URL
   * scheme stays as it is. So does one which is just an anchor, on the page
   * of the module itself; on another page, it becomes a link to that one.
   *
   * @param {string} text The text.
   * @param {string} sourcePath The path of the file it is from.
   * @param {string} pagePath The path of the page it is for.
   * @returns {string} The text, with its links rewritten.
   */
  rewrite(text, sourcePath, pagePath) {
    return new MarkdownDoc('', text).textWithLinks((destination) => {
      if ((destination === '') || PageLinks.#ABSOLUTE_REGEX.test(destination)) {
        return destination;
      }

      const [path]  = destination.split('#');
      const anchor  = destination.slice(path.length);
      const target  = (path === '')
        ? sourcePath
        : PageLinks.#resolve(sourcePath, path);
      const page    = this.#pages.get(target) ?? target;

      return ((page === pagePath) && (anchor !== ''))
        ? anchor
        : `${PageLinks.relative(pagePath, page)}${anchor}`;
    });
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matcher for a destination which is not relative: one with
   * a URL scheme, or which begins with a `/`.
   */
  static #ABSOLUTE_REGEX = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/)/;

  /**
   * Gets the relative link from one file to another.
   *
   * @param {string} from The path of the linking file.
   * @param {string} to The path it links to.
   * @returns {string} The link, which begins with `./` or `../`.
   */
  static relative(from, to) {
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
   * Gets the path a relative path in a file names.
   *
   * @param {string} from The path of the file.
   * @param {string} path The relative path.
   * @returns {string} The path.
   */
  static #resolve(from, path) {
    const result = from.split('/').slice(0, -1);

    for (const part of path.split('/')) {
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
