import { DocNode } from './DocNode.js';

/**
 * A document which the site has a page for. Runtime-neutral.
 */
export class SiteDoc {
  /** @type {string} The path of its source (see the constructor). */
  #path;

  /** @type {ReadonlyArray<DocNode>} The blocks, in order. */
  #blocks;

  /** @type {DocNode} The heading which is its title. */
  #title;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path of its source, relative to the project
   *   directory.
   * @param {Array<DocNode>} blocks The blocks, the first of which is its
   *   title, a `heading` of level 1.
   */
  constructor(path, blocks) {
    const title = blocks[0];

    if ((title?.type !== 'heading') || (title.get('level') !== 1)) {
      throw new Error(`${path}: Expected a title, at the start.`);
    }

    this.#path   = path;
    this.#blocks = Object.freeze([...blocks]);
    this.#title  = title;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<DocNode>} The blocks, in order. */
  get blocks() {
    return this.#blocks;
  }

  /**
   * @returns {Array<string>} The path of the file which each entry of its
   * lists links to, in order. An entry is an item which begins with a link to a
   * file, as each does in a page's contents.
   */
  get contents() {
    return this.nodesOf('item')
      .map((item) => item.children[0]?.children[0])
      .filter((node) => (node?.type === 'link') && node.has('path'))
      .map((node) => node.get('path'));
  }

  /** @returns {string} The path of its source. */
  get path() {
    return this.#path;
  }

  /** @returns {Array<DocNode>} The headings of its outermost sections. */
  get sections() {
    return this.#blocks.slice(1).filter(
      (node) => (node.type === 'heading') && (node.get('level') <= 2));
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
