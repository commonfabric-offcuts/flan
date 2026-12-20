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
   * image: relative, if it is on the site, whether the node names its source or
   * has its URL there.
   *
   * @param {string} from The path of the page's source.
   * @param {DocNode} node The node.
   * @returns {string} The `href`, not yet escaped as HTML.
   * @throws {Error} Thrown if it names nothing which is there.
   */
  hrefOf(from, node) {
    if (node.has('url')) {
      return SitePaths.#hrefOfUrl(from, node.get('url'));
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

    return `${SitePaths.REPOSITORY_URL}/${(kind === 'dir') ? 'tree' : 'blob'}/main/${encodeURI(path)}${anchor}`;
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

  /** @type {string} The URL of the project's repository. */
  static REPOSITORY_URL = 'https://github.com/commonfabric-offcuts/flan';

  /** @type {string} The URL of the site, with which its pages' begin. */
  static SITE_URL = 'https://commonfabric-offcuts.github.io/flan/';

  /**
   * Gets the URL of a source on GitHub.
   *
   * @param {string} source The path of the source.
   * @returns {string} The URL.
   */
  static githubUrlOf(source) {
    return `${SitePaths.REPOSITORY_URL}/blob/main/${encodeURI(source)}`;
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

  /**
   * Gets the `href` for a link from a page to a URL: relative, if it is one of
   * the site's. Whether the site has such a page is for `SiteChecker` to find.
   *
   * @param {string} from The path of the page's source.
   * @param {string} url The URL.
   * @returns {string} The `href`.
   */
  static #hrefOfUrl(from, url) {
    if (!url.startsWith(SitePaths.SITE_URL)) {
      return url;
    }

    const [path, anchor] = url.slice(SitePaths.SITE_URL.length).split('#');
    const fromPath       = SitePaths.sitePathOf(from);

    // A URL which ends with a `/` is that of a directory's page.
    const toPath = path.replace(/(^|\/)$/, '$1index.html');

    if (anchor === undefined) {
      return PageLinks.relative(fromPath, toPath);
    }

    return (toPath === fromPath)
      ? `#${anchor}`
      : `${PageLinks.relative(fromPath, toPath)}#${anchor}`;
  }

  static {
    Object.freeze(this);
  }
}
