import { PageLinks } from '../reference/PageLinks.js';

/** @typedef {import('./DocNode.js').DocNode} DocNode */

/**
 * Where each file of the project is for a reader of the site: on the site, or
 * else on GitHub. Paths of sources are relative to the project directory, and
 * those of the site's files to the site's top, with `/` as the separator.
 * Runtime-neutral.
 */
export class SitePaths {
  /** @type {Set<string>} The paths of the sources on the site. */
  #sources;

  /**
   * @type {(path: string) => ?('file' | 'dir')} Function which gets the kind of
   * thing at a path in the project, or `null` if nothing is there.
   */
  #kindOf;

  /**
   * Constructs an instance.
   *
   * @param {Iterable<string>} sources The paths of the sources on the site,
   *   the images included.
   * @param {(path: string) => ?('file' | 'dir')} kindOf Function which gets the
   *   kind of thing at a path in the project, or `null`.
   */
  constructor(sources, kindOf) {
    this.#sources = new Set(sources);
    this.#kindOf  = kindOf;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the `href` for a link from a page to what a node names, a link or an
   * image: relative, if it is on the site.
   *
   * @param {string} from The path of the page's source.
   * @param {DocNode} node The node.
   * @returns {string} The `href`, not yet escaped as HTML.
   * @throws {Error} Thrown if it names nothing which is there.
   */
  hrefOf(from, node) {
    if (node.has('url')) {
      return node.get('url');
    }

    const path   = node.get('path');
    const anchor = (node.has('anchor') && (node.get('anchor') !== null))
      ? `#${encodeURIComponent(node.get('anchor'))}`
      : '';
    const kind   = this.#kindOf(path);
    const source = (kind === 'dir') ? `${path}/README.md` : path;

    if (this.#sources.has(source)) {
      return ((source === from) && (anchor !== ''))
        ? anchor
        : `${encodeURI(this.hrefOfSource(from, source))}${anchor}`;
    } else if (kind === null) {
      throw new Error(`${from}: Link to \`${path}\`, which is not there.`);
    }

    return `${SitePaths.#GITHUB}/${(kind === 'dir') ? 'tree' : 'blob'}/main/${encodeURI(path)}${anchor}`;
  }

  /**
   * Gets the relative link from one page to another, or to an image.
   *
   * @param {string} from The path of the page's source.
   * @param {string} to The path of the other's source.
   * @returns {string} The link.
   */
  hrefOfSource(from, to) {
    return PageLinks.relative(
      SitePaths.sitePathOf(from), SitePaths.sitePathOf(to));
  }

  //
  // Static members
  //

  /** @type {string} The project's repository. */
  static #GITHUB = 'https://github.com/commonfabric-offcuts/flan';

  /**
   * Gets the URL of a source on GitHub.
   *
   * @param {string} source The path of the source.
   * @returns {string} The URL.
   */
  static githubUrlOf(source) {
    return `${SitePaths.#GITHUB}/blob/main/${encodeURI(source)}`;
  }

  /**
   * Gets the path on the site for a source. The site has what is in `docs/` at
   * its top, and the page of each `README.md` is its directory's.
   *
   * @param {string} source The path of the source.
   * @returns {string} The path on the site.
   */
  static sitePathOf(source) {
    return source
      .replace(/^docs\//, '')
      .replace(/(^|\/)README\.md$/, '$1index.html')
      .replace(/\.md$/, '.html');
  }

  static {
    Object.freeze(this);
  }
}
