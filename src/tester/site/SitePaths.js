import { PageLinks } from '../reference/PageLinks.js';

/** @typedef {import('./DocNode.js').DocNode} DocNode */
/**
 * @typedef {(path: string) => ?string} TypePageOf Function which gets the path
 *   of the page which stands for a file or a directory of the project, given
 *   its path, or `null` if none does.
 */

/**
 * Where each thing is for a reader of the site: a page, on the site, and a file
 * of the project, on GitHub. A page's path is relative to the site's top, and a
 * file's to the project directory, with `/` as the separator in both.
 * Runtime-neutral.
 */
export class SitePaths {
  /**
   * @type {ReadonlyMap<string, string>} The path of the page which stands for
   * each file or directory of the project which has one, by its path.
   */
  #pages;

  /**
   * @type {(path: string) => ?('file' | 'dir')} Function which gets the kind of
   * thing at a path in the project, or `null` if nothing is there.
   */
  #kindOf;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyMap<string, string>} pages The path of the page which
   *   stands for each file or directory of the project which has one, by its
   *   path. One for a `README.md` stands for its directory too, unless another
   *   does.
   * @param {(path: string) => ?('file' | 'dir')} kindOf Function which gets the
   *   kind of thing at a path in the project, or `null`.
   */
  constructor(pages, kindOf) {
    this.#pages  = new Map(pages);
    this.#kindOf = kindOf;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the `href` for a link from a page to what a node names, a link or an
   * image: relative, if that is on the site. Whether the site has such a page
   * is for `SiteChecker` to find.
   *
   * @param {string} from The path of the page.
   * @param {DocNode} node The node.
   * @returns {string} The `href`, not yet escaped as HTML.
   * @throws {Error} Thrown if it names a file which is not there.
   */
  hrefOf(from, node) {
    if (node.type === 'image') {
      return encodeURI(
        SitePaths.hrefOfPage(from, SitePaths.placeOf(node.get('path'))));
    } else if (node.has('url')) {
      return SitePaths.#hrefOfUrl(from, node.get('url'));
    }

    const anchor = (node.get('anchor') === null)
      ? ''
      : `#${encodeURIComponent(node.get('anchor'))}`;

    if (!node.has('page')) {
      return `${this.urlOfSource(node.get('path'))}${anchor}`;
    }

    const page = node.get('page');

    return ((page === from) && (anchor !== ''))
      ? anchor
      : `${encodeURI(SitePaths.hrefOfPage(from, page))}${anchor}`;
  }

  /**
   * Gets the page which stands for a file or a directory: its own, or that of
   * the `README.md` of a directory.
   *
   * @param {string} path The path of the file or the directory, which need not
   *   be there.
   * @returns {?string} The path of the page, or `null` if there is none.
   */
  pageOf(path) {
    return this.#pages.get(path) ?? this.#pages.get(`${path}/README.md`)
      ?? null;
  }

  /**
   * Gets the URL of a file or a directory of the project, on GitHub.
   *
   * @param {string} path Its path.
   * @returns {string} The URL.
   * @throws {Error} Thrown if it is not there.
   */
  urlOfSource(path) {
    const kind = this.#kindOf(path);

    if (kind === null) {
      throw new Error(`Link to \`${path}\`, which is not there.`);
    }

    return `${SitePaths.REPOSITORY_URL}/${(kind === 'dir') ? 'tree' : 'blob'}/main/${encodeURI(path)}`;
  }

  //
  // Static members
  //

  /** @type {string} The URL of the project's repository. */
  static REPOSITORY_URL = 'https://github.com/commonfabric-offcuts/flan';

  /** @type {string} The URL of the site, with which its pages' begin. */
  static SITE_URL = 'https://commonfabric-offcuts.github.io/flan/';

  /**
   * Gets the relative link from one page to another, or to any other file of
   * the site.
   *
   * @param {string} from The path of the page.
   * @param {string} to The path of the other.
   * @returns {string} The link.
   */
  static hrefOfPage(from, to) {
    return PageLinks.relative(from, to);
  }

  /**
   * Gets the place on the site for what is made from a file. The site has what
   * is in `docs/` at its top, and the page of each `README.md` is its
   * directory's.
   *
   * @param {string} path The path of the file.
   * @returns {string} The path on the site.
   */
  static placeOf(path) {
    return path
      .replace(/^docs\//, '')
      .replace(/(^|\/)README\.md$/, '$1index.html')
      .replace(/\.md$/, '.html');
  }

  /**
   * Gets the `href` for a link from a page to a URL: relative, if it is one of
   * the site's.
   *
   * @param {string} from The path of the page.
   * @param {string} url The URL.
   * @returns {string} The `href`.
   */
  static #hrefOfUrl(from, url) {
    if (!url.startsWith(SitePaths.SITE_URL)) {
      return url;
    }

    const [path, anchor] = url.slice(SitePaths.SITE_URL.length).split('#');

    // A URL which ends with a `/` is that of a directory's page.
    const to = path.replace(/(^|\/)$/, '$1index.html');

    if (anchor === undefined) {
      return SitePaths.hrefOfPage(from, to);
    }

    return (to === from)
      ? `#${anchor}`
      : `${SitePaths.hrefOfPage(from, to)}#${anchor}`;
  }

  static {
    Object.freeze(this);
  }
}
