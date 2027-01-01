/**
 * The anchors of a page's headings, as `github-slugger` makes them, which does
 * as GitHub does (see this tooling's `README.md`). An anchor depends on the
 * headings before its own, and so a page's headings are added in order.
 * Runtime-neutral.
 */
export class HeadingAnchors {
  /**
   * @type {Map<string, number>} Each anchor which a heading has, with the last
   * number that was put after it to make an anchor for another heading.
   */
  #lastNumbers = new Map();

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Adds the page's next heading. If an earlier heading has the anchor that
   * this one would have, this one's has a number after it: the next which makes
   * an anchor that no heading has yet. Based on `BananaSlug.slug()` of
   * `github-slugger` (ISC).
   *
   * @param {string} text The heading's text, with nothing of how it is marked.
   * @returns {string} Its anchor.
   */
  add(text) {
    const slug   = HeadingAnchors.slugOf(text);
    let   number = this.#lastNumbers.get(slug) ?? 0;
    let   anchor = slug;

    while (this.#lastNumbers.has(anchor)) {
      number++;
      anchor = `${slug}-${number}`;
    }

    this.#lastNumbers.set(slug, number);
    this.#lastNumbers.set(anchor, 0);

    return anchor;
  }

  //
  // Static members
  //

  /**
   * Makes the anchor (GitHub's "slug") for a heading, before any
   * de-duplicating suffix. Based on `slug()` of `github-slugger` (ISC), and
   * removing what its `script/generate-regex.js` removes: everything but
   * letters, marks, decimal and letter numbers, connector punctuation,
   * surrogates, the space, `-`, and anything alphabetic (such as a circled
   * letter, a symbol). Its tables are Unicode 13's, and the regular expression
   * here uses the engine's, so this keeps some characters assigned since, which
   * that removes.
   *
   * @param {string} text The heading's text, with nothing of how it is marked,
   *   and with no whitespace at its ends, as a Markdown heading has none.
   * @returns {string} The anchor.
   */
  static slugOf(text) {
    return text
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc}\p{Cs}\p{Alphabetic} -]/gu, '')
      .replace(/ /g, '-');
  }

  static {
    Object.freeze(this);
  }
}
