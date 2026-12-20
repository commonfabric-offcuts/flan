import { MarkdownDoc } from '../lint/MarkdownDoc.js';

/**
 * The anchors of a page's headings, as GitHub makes them. An anchor depends on
 * the headings before its own, and so a page's headings are added in order.
 */
export class PageAnchors {
  /** @type {Map<string, number>} How many headings have each slug. */
  #counts = new Map();

  // @defaultConstructor

  /**
   * Adds the page's next heading.
   *
   * @param {string} heading The heading's text, as Markdown.
   * @returns {string} Its anchor.
   */
  add(heading) {
    const slug  = MarkdownDoc.slugOf(heading);
    const count = this.#counts.get(slug) ?? 0;

    this.#counts.set(slug, count + 1);

    return (count === 0) ? slug : `${slug}-${count}`;
  }

  static {
    Object.freeze(this);
  }
}
