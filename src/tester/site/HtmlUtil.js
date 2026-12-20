/** Functions on HTML text. Runtime-neutral. */
export class HtmlUtil {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, string>} What each character is written as. */
  static #REFERENCES = new Map([
    ['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;']
  ]);

  /**
   * Writes text as HTML, for an element's content or for an attribute's value
   * in double quotes.
   *
   * @param {string} text The text.
   * @returns {string} The HTML.
   */
  static escape(text) {
    return text.replace(/[&<>"]/g,
      (char) => /** @type {string} */ (HtmlUtil.#REFERENCES.get(char)));
  }

  /**
   * Reads HTML's character references: the numeric ones, and the named ones
   * which {@link HtmlUtil.escape} writes.
   *
   * @param {string} html The HTML, with no tags.
   * @returns {string} The text.
   * @throws {Error} Thrown if it has any other.
   */
  static unescape(html) {
    return html.replace(/&(?:#(\d+)|#x([0-9a-f]+)|\w+);/gi,
      (reference, decimal, hex) => {
        if (decimal ?? hex) {
          return String.fromCodePoint(
            decimal ? parseInt(decimal) : parseInt(hex, 16));
        }

        for (const [char, written] of HtmlUtil.#REFERENCES) {
          if (written === reference) {
            return char;
          }
        }

        throw new Error(`Unknown character reference: ${reference}`);
      });
  }

  static {
    Object.freeze(this);
  }
}
