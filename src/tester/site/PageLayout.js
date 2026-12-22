import { HtmlRenderer } from './HtmlRenderer.js';
import { HtmlUtil } from './HtmlUtil.js';
import { SitePaths } from './SitePaths.js';

/** @typedef {import('./CodePart.js').TypeSegment} TypeSegment */
/** @typedef {import('./HighlightedCode.js').HighlightedCode} HighlightedCode */
/** @typedef {import('./SiteDoc.js').SiteDoc} SiteDoc */
/** @typedef {import('./SiteNav.js').SiteNav} SiteNav */

/**
 * The layout which every page of the site has: a header, with a link to the
 * project's repository, the navigation, the document, links to the pages before
 * and after it, and a link to what it is made from. Runtime-neutral.
 *
 * There is no script. Where the window is too narrow for the navigation to
 * stand beside the document, it is a popover, which the header's button opens,
 * both being HTML's own; `style.css` has the rest. An `id` here has a `:` in
 * it, which no heading's anchor can.
 */
export class PageLayout {
  /** @type {SitePaths} Where everything is. */
  #paths;

  /** @type {SiteNav} The navigation. */
  #nav;

  /**
   * @type {(segment: TypeSegment) => ?HighlightedCode} Function which gets a
   * segment of code as highlighted, or `null` if it has no highlighting.
   */
  #highlight;

  /**
   * Constructs an instance.
   *
   * @param {SitePaths} paths Where everything is.
   * @param {SiteNav} nav The navigation.
   * @param {(segment: TypeSegment) => ?HighlightedCode} highlight Function
   *   which gets a segment of code as highlighted, or `null` if it has no
   *   highlighting.
   */
  constructor(paths, nav, highlight) {
    this.#paths     = paths;
    this.#nav       = nav;
    this.#highlight = highlight;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Renders a page.
   *
   * @param {SiteDoc} doc The document.
   * @returns {string} The HTML.
   */
  render(doc) {
    const hrefOf   = (page) => SitePaths.hrefOfPage(doc.page, page);
    const renderer = new HtmlRenderer(
      (node) => this.#paths.hrefOf(doc.page, node), this.#highlight);
    const above    = this.#nav.trailTo(doc.page).slice(0, -1);
    const titles   = [
      doc.title.plainText,
      ...above.flatMap(({ doc: each }) => each?.title.plainText ?? [])
    ];

    if (titles.at(-1) !== PageLayout.#SITE_NAME) {
      titles.push(PageLayout.#SITE_NAME);
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${HtmlUtil.escape(titles.join(' - '))}</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="${hrefOf(PageLayout.STYLE_PLACE)}">
</head>
<body>
<a class="skip" href="#site:main">Skip to the page</a>
<header>
<a class="home" href="${hrefOf(PageLayout.#HOME_PAGE)}">${PageLayout.#SITE_NAME}</a>
<a href="${SitePaths.REPOSITORY_URL}">GitHub</a>
<button type="button" popovertarget="site:nav">Contents</button>
</header>
<nav id="site:nav" popover aria-label="Contents">
${this.#nav.htmlFor(doc, hrefOf)}</nav>
<main id="site:main" tabindex="-1">
${this.#trailOf(above, hrefOf)}${renderer.render(doc.blocks)
}${this.#neighborsOf(doc, hrefOf)}</main>
<footer>
${this.#sourcesOf(doc)}
</footer>
</body>
</html>
`;
  }

  /**
   * Renders the links to the pages before and after a page. Each has the page's
   * title, since the navigation's label for it can rely on what it is under.
   *
   * @param {SiteDoc} doc The document.
   * @param {(page: string) => string} hrefOf Function which gets the link to
   *   another page.
   * @returns {string} The HTML, empty if there are none.
   */
  #neighborsOf(doc, hrefOf) {
    const { previous, next } = this.#nav.neighborsOf(doc.page);
    const linkTo = (other, rel, name) => other
      ? `<a rel="${rel}" href="${HtmlUtil.escape(hrefOf(other.page))}"><span>${name}</span> ${HtmlRenderer.labelOf(other.title.children)}</a>\n`
      : '';
    const links  =
      `${linkTo(previous, 'prev', 'Previous')}${linkTo(next, 'next', 'Next')}`;

    return (links === '')
      ? ''
      : `<nav class="neighbors" aria-label="Previous and next pages">\n${links}</nav>\n`;
  }

  /**
   * Renders the links to what a page is made from.
   *
   * @param {SiteDoc} doc The document.
   * @returns {string} The HTML.
   */
  #sourcesOf({ sources }) {
    const linkTo = (path, label) =>
      `<a href="${HtmlUtil.escape(this.#paths.urlOfSource(path))}">${label}</a>`;

    return (sources.length === 1)
      ? linkTo(sources[0], 'Source of this page')
      : `Sources of this page: ${sources.map((path) =>
        linkTo(path, `<code>${HtmlUtil.escape(path)}</code>`)).join(', ')}`;
  }

  /**
   * Renders the way to a page, for a reader who cannot see the navigation.
   *
   * @param {Array<import('./NavNode.js').NavNode>} above The places above it.
   * @param {(page: string) => string} hrefOf Function which gets the link to
   *   another page.
   * @returns {string} The HTML, empty if there are none.
   */
  #trailOf(above, hrefOf) {
    const items = above.map(({ doc, label }) => doc
      ? `<li><a href="${HtmlUtil.escape(hrefOf(doc.page))}">${label}</a></li>\n`
      : `<li>${label}</li>\n`);

    return (items.length === 0)
      ? ''
      : `<nav class="trail" aria-label="Above this page">\n<ol>\n${items.join('')}</ol>\n</nav>\n`;
  }

  //
  // Static members
  //

  /** @type {string} The path of the style sheet on the site. */
  static STYLE_PLACE = 'style.css';

  /** @type {string} The path of the front page. */
  static #HOME_PAGE = 'index.html';

  /** @type {string} The name of the site. */
  static #SITE_NAME = 'Flan';

  static {
    Object.freeze(this);
  }
}
