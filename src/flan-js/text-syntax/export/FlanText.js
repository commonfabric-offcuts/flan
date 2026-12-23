/**
 * How the text of Flan strings and names is joined. A Flan string is a
 * sequence of code points, of which an unpaired surrogate may be one, so what
 * two texts make side by side is a matter of the data model, and is decided
 * here and nowhere else: a lead surrogate at the end of one text and a trail
 * surrogate at the start of the next are one code point, as they are in UTF-16.
 *
 * So whatever makes text of a program's texts (a literal's runs and escapes, an
 * array's elements, a template's pieces and holes) joins them with this class,
 * and not with `+`, `join('')`, or a JS template literal. Three things need
 * not: text which is only for a person to read, such as a message; a format's
 * output, in which each unpaired surrogate is an escape; and slices of one
 * text, put back in the order they had in it.
 */
export class FlanText {
  //
  // Static members
  //

  /**
   * Joins two texts.
   *
   * @param {string} first The first text.
   * @param {string} second The text after it.
   * @returns {string} The two, joined.
   */
  static join(first, second) {
    return first + second;
  }

  /**
   * Joins any number of texts, in order: what {@link #join} would make of them
   * one after another, in time and memory in proportion to the result.
   *
   * @param {Array<string>} texts The texts.
   * @returns {string} The texts, joined; `''` if there are none.
   */
  static joinAll(texts) {
    return texts.join('');
  }

  static {
    Object.freeze(this);
  }
}
