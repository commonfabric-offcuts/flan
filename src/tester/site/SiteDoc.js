import { DocNode } from './DocNode.js';

/**
 * A document which the site has a page for. Runtime-neutral.
 *
 * Where its page is on the site is one thing, and what it is made from is
 * another: a page may be made from a file anywhere, or from several.
 */
export class SiteDoc {
  /** @type {string} The path of its page on the site (see the constructor). */
  #page;

  /** @type {ReadonlyArray<string>} What it is made from (likewise). */
  #sources;

  /** @type {ReadonlyArray<DocNode>} The blocks, in order. */
  #blocks;

  /** @type {DocNode} The heading which is its title. */
  #title;

  /**
   * Constructs an instance.
   *
   * @param {string} page The path of its page, relative to the site's top, with
   *   `/` as the separator, such as `manual/index.html`.
   * @param {Array<string>} sources The paths of the files, or the directories,
   *   which it is made from, relative to the project directory; at least one.
   * @param {ReadonlyArray<DocNode>} blocks The blocks, the first of which is
   *   its title, a `heading` of level 1.
   */
  constructor(page, sources, blocks) {
    const title = blocks[0];

    if ((title?.type !== 'heading') || (title.get('level') !== 1)) {
      throw new Error(`${sources.join(', ')}: Expected a title, at the start.`);
    }

    this.#page    = page;
    this.#sources = Object.freeze([...sources]);
    this.#blocks  = Object.freeze([...blocks]);
    this.#title   = title;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<DocNode>} The blocks, in order. */
  get blocks() {
    return this.#blocks;
  }

  /**
   * @returns {Array<string>} The path of the page which each entry of its
   * lists links to, in order. An entry is an item which begins with a link to a
   * page, as each does in a page's contents.
   */
  get contents() {
    return this.nodesOf('item')
      .map((item) => item.children[0]?.children[0])
      .filter((node) => (node?.type === 'link') && node.has('page'))
      .map((node) => node.get('page'));
  }

  /** @returns {string} The path of its page on the site. */
  get page() {
    return this.#page;
  }

  /** @returns {Array<DocNode>} The headings of its outermost sections. */
  get sections() {
    return this.#blocks.slice(1).filter(
      (node) => (node.type === 'heading') && (node.get('level') <= 2));
  }

  /**
   * @returns {ReadonlyArray<string>} The paths of the files, or the
   * directories, which it is made from.
   */
  get sources() {
    return this.#sources;
  }

  /** @returns {DocNode} The heading which is its title. */
  get title() {
    return this.#title;
  }

  /**
   * Finds its nodes of a type, at any depth.
   *
   * @param {import('./DocNode.js').TypeNodeType} type The type.
   * @returns {Array<DocNode>} The nodes, in order.
   */
  nodesOf(type) {
    return this.#blocks
      .flatMap((block) => block.flatten())
      .filter((node) => node.type === type);
  }

  static {
    Object.freeze(this);
  }
}
