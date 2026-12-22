import { NodeUtil } from './NodeUtil.js';

/** @typedef {import('./DocNode.js').DocNode} DocNode */
/**
 * @typedef {{ heading: DocNode, blocks: Array<DocNode> }} TypeDocSection A
 *   section of a doc: its heading, and what is under it.
 */

/**
 * The doc of a page of the reference, that of a namespace or of a class, in the
 * parts which the page puts in different places: its introduction, which is
 * what comes before its first heading; and its sections, each of which begins
 * with a heading of level 2, and holds what comes before the next such heading.
 * The section "References" is apart from the others, since it ends the page, as
 * it ends every page of the manual. Runtime-neutral.
 */
export class DocSections {
  /** @type {ReadonlyArray<DocNode>} The blocks of the introduction. */
  #intro;

  /** @type {ReadonlyArray<TypeDocSection>} The sections but for the last. */
  #inBody;

  /** @type {ReadonlyArray<TypeDocSection>} The references, if there are any. */
  #atEnd;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<DocNode>} blocks The doc's blocks.
   */
  constructor(blocks) {
    /** @type {Array<DocNode>} */
    const intro    = [];
    /** @type {Array<TypeDocSection>} */
    const sections = [];

    for (const block of blocks) {
      if ((block.type === 'heading') && (block.get('level') === 2)) {
        sections.push({ heading: block, blocks: [] });
      } else if (sections.length === 0) {
        intro.push(block);
      } else {
        sections.at(-1)?.blocks.push(block);
      }
    }

    const isAtEnd = ({ heading }) =>
      (heading.plainText === DocSections.#END_SECTION);

    this.#intro  = Object.freeze(intro);
    this.#inBody = Object.freeze(sections.filter((each) => !isAtEnd(each)));
    this.#atEnd  = Object.freeze(sections.filter(isAtEnd));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Array<DocNode>} The blocks which end the page. */
  get atEnd() {
    return DocSections.#blocksOf(this.#atEnd);
  }

  /**
   * @returns {Array<DocNode>} The blocks of the sections which come after the
   * introduction.
   */
  get inBody() {
    return DocSections.#blocksOf(this.#inBody);
  }

  /** @returns {ReadonlyArray<DocNode>} The blocks of the introduction. */
  get intro() {
    return this.#intro;
  }

  /**
   * Makes the paragraph which lists the page's sections, each a link to it, in
   * the page's order.
   *
   * @param {string} page The path of the page.
   * @param {Array<{ name: string, anchor: string }>} own The page's own
   *   sections, which are between the doc's.
   * @returns {Array<DocNode>} The paragraph; none, if the doc has no sections,
   *   since a page has the list only for the sake of those.
   */
  contents(page, own) {
    if ((this.#inBody.length + this.#atEnd.length) === 0) {
      return [];
    }

    const docLink = ({ heading }) =>
      NodeUtil.linkToPage(page, heading.get('anchor'), ...heading.children);

    return [NodeUtil.paragraph(NodeUtil.strong('On this page:'), ' ',
      ...NodeUtil.joined([
        ...this.#inBody.map(docLink),
        ...own.map(({ name, anchor }) =>
          NodeUtil.linkToPage(page, anchor, name)),
        ...this.#atEnd.map(docLink)
      ]))];
  }

  //
  // Static members
  //

  /** @type {string} The heading of the section which ends the page. */
  static #END_SECTION = 'References';

  /**
   * Gets the blocks of some sections.
   *
   * @param {ReadonlyArray<TypeDocSection>} sections The sections.
   * @returns {Array<DocNode>} The blocks, the headings among them.
   */
  static #blocksOf(sections) {
    return sections.flatMap(({ heading, blocks }) => [heading, ...blocks]);
  }

  static {
    Object.freeze(this);
  }
}
