import { HtmlRenderer } from './HtmlRenderer.js';
import { HtmlUtil } from './HtmlUtil.js';
import { NavNode } from './NavNode.js';

/** @typedef {import('./DocNode.js').DocNode} DocNode */
/** @typedef {import('./SiteDoc.js').SiteDoc} SiteDoc */

/**
 * The site's navigation, and the order of its pages, made from the one list of
 * them, `docs/README.md`. Runtime-neutral.
 *
 * Each item of the list is a place, with those of the lists in it under it. It
 * is a link, and nothing else, for a page, whose label is the link's text; or
 * it is text with no link, for a group of pages which has no page of its own.
 * Anything else in the list is a problem, and so is a page with no place, or
 * with two.
 */
export class SiteNav {
  /** @type {ReadonlyMap<string, SiteDoc>} The documents, by page. */
  #docs;

  /** @type {ReadonlyArray<NavNode>} The places at the top, in order. */
  #roots;

  /** @type {ReadonlyArray<SiteDoc>} The documents, in the pages' order. */
  #order;

  /** @type {Array<string>} The problems found in the list. */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {Array<SiteDoc>} docs The documents.
   * @param {ReadonlyArray<DocNode>} contents The blocks of the file which has
   *   the list, in which only its outermost lists matter here.
   */
  constructor(docs, contents) {
    this.#docs  = new Map(docs.map((doc) => [doc.page, doc]));
    this.#roots = Object.freeze(this.#nodesIn(contents));
    this.#order = Object.freeze(
      this.#roots.flatMap((root) => root.docsInOrder));

    for (const doc of docs) {
      const count = this.#order.filter((each) => each === doc).length;

      if (count !== 1) {
        this.#noteProblem(`\`${doc.sources[0]}\``,
          `Expected one entry for its page, \`${doc.page}\`; got ${count}.`);
      }
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Array<string>} The problems found in the list, each with the
   * file's path.
   */
  get problems() {
    return [...this.#problems];
  }

  /** @returns {ReadonlyArray<NavNode>} The places at the top, in order. */
  get roots() {
    return this.#roots;
  }

  /**
   * Renders the navigation for a page. It has the places at the top, those on
   * the way to the page, with the ones beside them, and those under it; what is
   * in each group which is shown, since a group has no page to find that on;
   * and the page's sections.
   *
   * @param {SiteDoc} doc The document of the page.
   * @param {(page: string) => string} hrefOf Function which gets the link from
   *   the page to another.
   * @returns {string} The HTML.
   */
  htmlFor(doc, hrefOf) {
    const trail = new Set(this.trailTo(doc.page));

    const listOf = (nodes) => {
      const items = nodes.map((node) => {
        const isCurrent = (node.doc === doc);
        const isOpen    = (node.doc === null) || trail.has(node);

        return `<li>${node.doc
          ? `<a href="${HtmlUtil.escape(hrefOf(node.doc.page))}"${isCurrent ? ' aria-current="page"' : ''}>${node.label}</a>`
          : `<span>${node.label}</span>`
        }${isCurrent ? SiteNav.#sectionsOf(doc) : ''
        }${(isOpen && (node.children.length !== 0))
          ? `\n${listOf(node.children)}`
          : ''}</li>\n`;
      });

      return `<ul>\n${items.join('')}</ul>\n`;
    };

    return listOf(this.#roots);
  }

  /**
   * Finds the pages before and after a page.
   *
   * @param {string} page The path of the page.
   * @returns {{ previous: ?SiteDoc, next: ?SiteDoc }} The document of each, or
   *   `null` if there is none.
   */
  neighborsOf(page) {
    const at = this.#order.findIndex((doc) => doc.page === page);

    return (at < 0)
      ? { previous: null, next: null }
      : {
        previous: this.#order[at - 1] ?? null,
        next:     this.#order[at + 1] ?? null
      };
  }

  /**
   * Finds the way to a page.
   *
   * @param {string} page The path of the page.
   * @returns {Array<NavNode>} The places from one at the top to the page's,
   *   both included; empty if the page is not in the navigation.
   */
  trailTo(page) {
    return this.#roots.flatMap((root) => root.trailTo(page));
  }

  /**
   * Makes the place of one item of the list. If there is a problem with the
   * item, this notes it, and makes a group, so that what is under it has its
   * place all the same.
   *
   * @param {DocNode} item The item.
   * @returns {NavNode} The place.
   */
  #nodeOf(item) {
    const [first, ...rest] = item.children;
    const inlines          = first?.children ?? [];
    const under            = this.#nodesIn(rest);

    if (!inlines.some((node) => node.type === 'link')) {
      return new NavNode(null, HtmlRenderer.labelOf(inlines), under);
    }

    const [link] = inlines;
    const doc    = ((inlines.length === 1) && link.has('page')
        && (link.get('anchor') === null))
      ? (this.#docs.get(link.get('page')) ?? null)
      : null;

    if (doc === null) {
      this.#noteProblem(`\`${first.plainText}\``,
        'Expected a link to a page of the site, and nothing else, or text with no link.');
    }

    return new NavNode(doc, HtmlRenderer.labelOf(inlines), under);
  }

  /**
   * Makes the places which the lists among some blocks have.
   *
   * @param {ReadonlyArray<DocNode>} blocks The blocks.
   * @returns {Array<NavNode>} The places, in order.
   */
  #nodesIn(blocks) {
    return blocks
      .filter((block) => block.type === 'list')
      .flatMap((list) => list.children)
      .map((item) => this.#nodeOf(item));
  }

  /**
   * Notes a problem with the list.
   *
   * @param {string} what What it is about.
   * @param {string} problem The problem.
   */
  #noteProblem(what, problem) {
    this.#problems.push(`${SiteNav.CONTENTS_PATH}: ${what}: ${problem}`);
  }

  //
  // Static members
  //

  /** @type {string} The path of the file which has the list. */
  static CONTENTS_PATH = 'docs/README.md';

  /**
   * Renders the list of a page's sections.
   *
   * @param {SiteDoc} doc The document.
   * @returns {string} The HTML, empty if it has none.
   */
  static #sectionsOf(doc) {
    const items = doc.sections.map((node) =>
      `<li><a href="#${encodeURIComponent(node.get('anchor'))}">${HtmlRenderer.labelOf(node.children)}</a></li>\n`);

    return (items.length === 0)
      ? ''
      : `\n<ul class="sections">\n${items.join('')}</ul>`;
  }

  static {
    Object.freeze(this);
  }
}
