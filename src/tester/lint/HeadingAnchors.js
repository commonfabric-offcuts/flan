/**
 * The anchors of a page's headings, as GitHub makes them. An anchor depends on
 * the headings before its own, and so a page's headings are added in order.
 * Runtime-neutral.
 */
export class HeadingAnchors {
  /** @type {Map<string, number>} How many headings have each slug. */
  #counts = new Map();

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Adds the page's next heading. The numbering of a repeat is based on
   * `github-slugger`'s `BananaSlug.slug()` (see this tooling's `README.md`).
   *
   * @param {string} text The heading's text, with nothing of how it is marked.
   * @returns {string} Its anchor.
   */
  add(text) {
    const slug  = HeadingAnchors.slugOf(text);
    const count = this.#counts.get(slug) ?? 0;

    this.#counts.set(slug, count + 1);

    return (count === 0) ? slug : `${slug}-${count}`;
  }

  //
  // Static members
  //

  /**
   * Makes the anchor (GitHub's "slug") for a heading, before any
   * de-duplicating suffix. Based on `github-slugger`'s `slug()` (see this
   * tooling's `README.md`), and removing what its `script/generate-regex.js`
   * removes: everything but letters, marks, decimal and letter numbers,
   * connector punctuation, surrogates, the space, `-`, and anything
   * alphabetic (such as a circled letter, a symbol). Its tables are Unicode
   * 13's, and the regular expression here uses the engine's, so the two can
   * differ only for characters assigned since.
   *
   * @param {string} text The heading's text, with nothing of how it is marked.
   * @returns {string} The anchor.
   */
  static slugOf(text) {
    return text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc}\p{Cs}\p{Alphabetic} -]/gu, '')
      .replace(/ /g, '-');
  }

  static {
    Object.freeze(this);
  }
}
