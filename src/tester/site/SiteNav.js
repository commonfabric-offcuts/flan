import { HtmlRenderer } from './HtmlRenderer.js';
import { HtmlUtil } from './HtmlUtil.js';
import { NavNode } from './NavNode.js';

/** @typedef {import('./SiteDoc.js').SiteDoc} SiteDoc */

/**
 * The site's navigation, made from where the pages are, and from the contents
 * which they list. Runtime-neutral.
 *
 * A directory's `index.html` has the directory's other pages under it, and so
 * does the page <code><i>name</i>.html</code> beside a directory
 * <code><i>name</i>/</code>. Pages are in the order in which the nearest
 * `index.html` above them lists them, and then come any it does not list.
 *
 * An `index.html` also has under it each page of another place at the top which
 * it lists, as a whole page, as the data model's lists the classes' pages of
 * the types which they are the pages of. Such a place is a link to the page,
 * labeled with the link's text, and the page's own place is where it is.
 */
export class SiteNav {
  /** @type {ReadonlyMap<string, SiteDoc>} The documents, by page. */
  #docs;

  /** @type {ReadonlyArray<NavNode>} The places at the top, in order. */
  #roots;

  /**
   * Constructs an instance.
   *
   * @param {Array<SiteDoc>} docs The documents.
   * @param {Array<string>} rootDirs The directories to have at the top, in
   *   order. Each has an `index.html`.
   */
  constructor(docs, rootDirs) {
    this.#docs  = new Map(docs.map((doc) => [doc.page, doc]));
    this.#roots = Object.freeze(rootDirs.map((dir) =>
      this.#nodeOf(`${dir}/index.html`, dir, [])));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<NavNode>} The places at the top, in order. */
  get roots() {
    return this.#roots;
  }

  /**
   * Renders the navigation for a page. It has the places at the top and those
   * under them, those on the way to the page and those under it, and the
   * page's sections.
   *
   * @param {SiteDoc} doc The document of the page.
   * @param {(page: string) => string} hrefOf Function which gets the link from
   *   the page to another.
   * @returns {string} The HTML.
   */
  htmlFor(doc, hrefOf) {
    const trail = new Set(this.trailTo(doc.page));

    const listOf = (nodes, depth) => {
      const items = nodes.map((node) => {
        const isCurrent = (node.doc === doc) && !node.isElsewhere;
        const isOpen    =
          (depth === 0) || (node.doc === null) || trail.has(node);

        return `<li>${node.doc
          ? `<a href="${HtmlUtil.escape(hrefOf(node.doc.page))}"${isCurrent ? ' aria-current="page"' : ''}>${node.label}</a>`
          : `<span>${node.label}</span>`
        }${isCurrent ? SiteNav.#sectionsOf(doc) : ''
        }${(isOpen && (node.children.length !== 0))
          ? `\n${listOf(node.children, depth + 1)}`
          : ''}</li>\n`;
      });

      return `<ul>\n${items.join('')}</ul>\n`;
    };

    return listOf(this.#roots, 0);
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
   * Makes the places in a directory, but for its `index.html`.
   *
   * @param {string} dir The directory.
   * @param {ReadonlyArray<string>} contents The pages which the nearest
   *   `index.html` lists, in order.
   * @param {Array<{ page: string, label: string }>} [elsewhere] The pages
   *   elsewhere which that `index.html` lists, if it is the directory's, each
   *   with its label.
   * @returns {Array<NavNode>} The places, in order.
   */
  #nodesIn(dir, contents, elsewhere = []) {
    // The name of each page and of each directory, the same for a page and the
    // directory beside it, with the earliest place in the contents of anything
    // which has it.
    const names = new Map();

    for (const page of this.#docs.keys()) {
      if (page.startsWith(`${dir}/`) && (page !== `${dir}/index.html`)) {
        const [name] = page.slice(dir.length + 1).split('/');
        const base   = name.replace(/\.html$/, '');
        const at     = contents.indexOf(page);

        names.set(base, Math.min(
          names.get(base) ?? Infinity, (at < 0) ? Infinity : at));
      }
    }

    const places = [
      ...[...names].map(([name, at]) => ({
        name, at,
        make: () => {
          const full = `${dir}/${name}`;
          const page = this.#docs.has(`${full}.html`)
            ? `${full}.html`
            : `${full}/index.html`;

          return this.#nodeOf(page, full, contents);
        }
      })),
      ...elsewhere.map(({ page, label }) => ({
        name: page,
        at:   contents.indexOf(page),
        make: () => new NavNode(this.#docs.get(page) ?? null, label, [], true)
      }))
    ];

    return places
      .sort(({ name: nameA, at: a }, { name: nameB, at: b }) =>
        ((a < b) || ((a === b) && (nameA < nameB))) ? -1 : 1)
      .map(({ make }) => make());
  }

  /**
   * Finds the pages of other places at the top which an `index.html` lists as
   * whole pages, each with the text of its first link there as its label.
   *
   * @param {SiteDoc} index The document of the `index.html`.
   * @param {string} dir Its directory.
   * @returns {Array<{ page: string, label: string }>} The pages, in order.
   */
  #elsewhereOf(index, dir) {
    const top   = `${dir.split('/')[0]}/`;
    const found = new Map();

    for (const item of index.nodesOf('item')) {
      const link = item.children[0]?.children[0];
      const page = ((link?.type === 'link') && link.has('page'))
        ? link.get('page')
        : null;

      if ((typeof page === 'string') && (link?.get('anchor') === null)
          && this.#docs.has(page) && !page.startsWith(top)
          && !found.has(page)) {
        found.set(page, HtmlRenderer.labelOf(link.children));
      }
    }

    return [...found].map(([page, label]) => ({ page, label }));
  }

  /**
   * Makes one place.
   *
   * @param {string} page The path of its page, which need not exist.
   * @param {string} dir The directory of those under it, which need not exist.
   * @param {ReadonlyArray<string>} contents The pages which the nearest
   *   `index.html` above it lists, in order.
   * @returns {NavNode} The place.
   */
  #nodeOf(page, dir, contents) {
    const doc = this.#docs.get(page);

    if (!doc) {
      return new NavNode(null, SiteNav.#groupLabelOf(dir),
        this.#nodesIn(dir, contents));
    }

    const isIndex = page.endsWith('/index.html');

    return new NavNode(doc, HtmlRenderer.labelOf(doc.title.children),
      this.#nodesIn(dir, isIndex ? doc.contents : contents,
        isIndex ? this.#elsewhereOf(doc, dir) : []));
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, string>} The label of each directory which has
   * no page.
   */
  static #GROUP_LABELS = new Map([
    ['manual/formats', 'Formats'],
    ['reference/core', '<code>core:</code>'],
    ['reference/sys',  '<code>sys:</code>']
  ]);

  /**
   * Gets the label of a directory which has no page.
   *
   * @param {string} dir The directory.
   * @returns {string} The label, as HTML.
   */
  static #groupLabelOf(dir) {
    const label = SiteNav.#GROUP_LABELS.get(dir);

    if (label === undefined) {
      throw new Error(`${dir}: Expected an \`index.html\`, or a label for it in \`SiteNav\`.`);
    }

    return label;
  }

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
