import { DocText } from './DocText.js';
import { LayoutUtil } from './LayoutUtil.js';
import { MarkdownFiller } from './MarkdownFiller.js';
import { MethodLayout } from './MethodLayout.js';
import { PageAnchors } from './PageAnchors.js';

/** @typedef {import('./MethodName.js').MethodName} MethodName */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */
/** @typedef {import('./ReferenceKind.js').ReferenceKind} ReferenceKind */
/**
 * @typedef {{ name: MethodName, item: ReferenceFunction, heading: string,
 *   anchor: string }} TypeKindMethod
 * A method, as the page has it: its name, what documents it, and its entry's
 * heading and anchor.
 */

/**
 * The rendering of one kind of value on its namespace's page (see
 * `ReferenceKind`), whose parts are in three places there: the list of its
 * methods in the entry of each of its constants, its part of the summary, and
 * its section, which has an entry for each method. The page names a kind by its
 * constants, in headings too, since it has no name which a program can use. So
 * a method's heading is like no other on the page, whatever the methods of the
 * other kinds are called. Runtime-neutral.
 */
export class KindRenderer {
  /** @type {ReferenceKind} The kind. */
  #kind;

  /** @type {string} Its constants, as a list in a sentence. */
  #constants;

  /** @type {(text: string) => string} Function which rewrites doc links. */
  #linked;

  /**
   * @type {ReadonlyArray<TypeKindMethod>} Its methods, in the order of their
   * names.
   */
  #methods;

  /**
   * Constructs an instance.
   *
   * @param {ReferenceKind} kind The kind.
   * @param {(text: string) => string} linked Function which rewrites its docs'
   *   links for the page.
   */
  constructor(kind, linked) {
    // No other heading of the page has an `of` in it, so the anchors of the
    // methods' are the same whatever is before them.
    const anchors = new PageAnchors();

    this.#kind      = kind;
    this.#constants = LayoutUtil.listOf(
      kind.constantNames.toSorted(LayoutUtil.compareNames));
    this.#linked    = linked;
    this.#methods   = Object.freeze(kind.methods
      .map((item) => ({ name: MethodLayout.nameOf(item), item }))
      .sort((a, b) => LayoutUtil.compareNames(a.name.sortKey, b.name.sortKey))
      .map(({ name, item }) => {
        const heading = `${name.heading} of ${this.#constants}`;

        return { name, item, heading, anchor: anchors.add(heading) };
      }));
    Object.freeze(this);
  }

  /** @returns {string} The heading of its section. */
  get heading() {
    return `Methods of ${this.#constants}`;
  }

  /**
   * Renders the list of its methods, for the entry of one of its constants.
   *
   * @returns {Array<string>} The lines.
   */
  methodList() {
    const links = this.#methods.flatMap(({ name, anchor }) =>
      name.uses.map((use) => `[${LayoutUtil.codeSpan(use)}](#${anchor})`));

    return ['', ...MarkdownFiller.fill(`**Methods:** ${links.join(', ')}`)];
  }

  /**
   * Renders its section: its doc, and then the entry of each method.
   *
   * @returns {Array<string>} The lines.
   */
  section() {
    return [
      '', `## ${this.heading}`,
      '', ...MarkdownFiller.fill(this.#linked(this.#kind.doc)),
      ...this.#methods.flatMap(({ name, item, heading }) => [
        '', `### ${heading}`,
        ...MethodLayout.entryOf(name, item, this.#linked)
      ])
    ];
  }

  /**
   * Renders its part of the summary: each method, with the first sentence of
   * its doc.
   *
   * @returns {Array<string>} The lines.
   */
  summary() {
    return [
      '', ...MarkdownFiller.fill(`**${this.heading}:**`), '',
      ...this.#methods.flatMap(({ name, item, anchor }) => {
        const sentence = new DocText(this.#linked(item.doc)).firstSentence;

        return MarkdownFiller.fill(
          `* [${MethodLayout.briefOf(name, item)}](#${anchor}): ${sentence}`);
      })
    ];
  }

  static {
    Object.freeze(this);
  }
}
