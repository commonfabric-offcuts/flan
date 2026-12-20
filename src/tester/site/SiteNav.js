import { HtmlRenderer } from './HtmlRenderer.js';
import { HtmlUtil } from './HtmlUtil.js';
import { NavNode } from './NavNode.js';

/** @typedef {import('./SiteDoc.js').SiteDoc} SiteDoc */

/**
 * The site's navigation, made from where the documents' sources are, and from
 * the contents which they list. Runtime-neutral.
 *
 * The page of a directory's `README.md` has the directory's other pages under
 * it, and so does the page <code><i>name</i>.md</code> beside a directory
 * <code><i>name</i>/</code>. Pages are in the order in which the nearest
 * `README.md` above them lists them, and then come any it does not list.
 */
export class SiteNav {
  /** @type {ReadonlyMap<string, SiteDoc>} The documents, by path. */
  #docs;

  /** @type {ReadonlyArray<NavNode>} The places at the top, in order. */
  #roots;

  /**
   * Constructs an instance.
   *
   * @param {Array<SiteDoc>} docs The documents.
   * @param {Array<string>} rootDirs The directories to have at the top, in
   *   order. Each has a `README.md`.
   */
  constructor(docs, rootDirs) {
    this.#docs  = new Map(docs.map((doc) => [doc.path, doc]));
    this.#roots = Object.freeze(rootDirs.map((dir) =>
      this.#nodeOf(`${dir}/README.md`, dir, [])));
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
   * @param {(path: string) => string} hrefOf Function which gets the link from
   *   the page to the one of a source.
   * @returns {string} The HTML.
   */
  htmlFor(doc, hrefOf) {
    const trail = new Set(this.trailTo(doc.path));

    const listOf = (nodes, depth) => {
      const items = nodes.map((node) => {
        const isCurrent = (node.doc === doc);
        const isOpen    =
          (depth === 0) || (node.doc === null) || trail.has(node);

        return `<li>${node.doc
          ? `<a href="${HtmlUtil.escape(hrefOf(node.doc.path))}"${isCurrent ? ' aria-current="page"' : ''}>${node.label}</a>`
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
   * @param {string} path The path of the page's source.
   * @returns {Array<NavNode>} The places from one at the top to the page's,
   *   both included; empty if the page is not in the navigation.
   */
  trailTo(path) {
    return this.#roots.flatMap((root) => root.trailTo(path));
  }

  /**
   * Makes the places in a directory, but for the page of its `README.md`.
   *
   * @param {string} dir The directory.
   * @param {ReadonlyArray<string>} contents The paths which the nearest
   *   `README.md` lists, in order.
   * @returns {Array<NavNode>} The places, in order.
   */
  #nodesIn(dir, contents) {
    // The name of each page and of each directory, the same for a page and the
    // directory beside it, with the earliest place in the contents of anything
    // which has it.
    const names = new Map();

    for (const path of this.#docs.keys()) {
      if (path.startsWith(`${dir}/`) && (path !== `${dir}/README.md`)) {
        const [name] = path.slice(dir.length + 1).split('/');
        const base   = name.replace(/\.md$/, '');
        const at     = contents.findIndex((listed) =>
          (listed === path) || (path === `${listed}/README.md`));

        names.set(base, Math.min(
          names.get(base) ?? Infinity, (at < 0) ? Infinity : at));
      }
    }

    return [...names]
      .sort(([nameA, a], [nameB, b]) =>
        ((a < b) || ((a === b) && (nameA < nameB))) ? -1 : 1)
      .map(([name]) => {
        const full = `${dir}/${name}`;
        const page = this.#docs.has(`${full}.md`)
          ? `${full}.md`
          : `${full}/README.md`;

        return this.#nodeOf(page, full, contents);
      });
  }

  /**
   * Makes one place.
   *
   * @param {string} path The path of its page's source, which need not exist.
   * @param {string} dir The directory of those under it, which need not exist.
   * @param {ReadonlyArray<string>} contents The paths which the nearest
   *   `README.md` above it lists, in order.
   * @returns {NavNode} The place.
   */
  #nodeOf(path, dir, contents) {
    const doc = this.#docs.get(path);

    return doc
      ? new NavNode(doc, HtmlRenderer.labelOf(doc.title.children),
        this.#nodesIn(dir, path.endsWith('/README.md') ? doc.contents : contents))
      : new NavNode(null, SiteNav.#groupLabelOf(dir),
        this.#nodesIn(dir, contents));
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, string>} The label of each directory which has
   * no page.
   */
  static #GROUP_LABELS = new Map([
    ['docs/manual/formats',  'Formats'],
    ['docs/reference/core',  '<code>core:</code>'],
    ['docs/reference/sys',   '<code>sys:</code>']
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
      throw new Error(`${dir}: Expected a \`README.md\`, or a label for it in \`SiteNav\`.`);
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
