/**
 * The escapes of Flan's string syntax, as plain functions of text: the
 * per-slice escapers that `@this/util`'s `StringUtil` runs (a slice at a
 * time, with its checks against the longest string), and the tests of
 * whether a text needs escaping at all. `\"`, `\\`, `\n`, `\r`, `\t`, and
 * `\e` use those forms; every other ASCII control character (`U+0000`
 * through `U+001F`, and `U+007F`) and every unpaired surrogate is written in
 * a `\u{...}` escape, with minimal lower case hex, one escape for each run of
 * them, its code points separated by `,` (compact) or `, ` (spaced);
 * everything else is literal. Here, below the error classes, so that the
 * errors catalog can write a name as Flan does (see `IdentifierUtil`'s
 * `nameTextOf()`).
 */
export class StringEscapes {
  //
  // Static members
  //

  /**
   * @type {Map<string, string>} The escapes with forms of their own, by the
   * character they stand for.
   */
  static #ESCAPES = new Map([
    ['"', '\\"'], ['\\', '\\\\'], ['\n', '\\n'], ['\r', '\\r'],
    ['\t', '\\t'], ['\x1b', '\\e']
  ]);

  /**
   * @type {RegExp} Matcher for each character that the content escapers
   * might escape: a quote, a backslash, a control character, or an unpaired
   * surrogate (which, under the `u` flag, is a character of its own and
   * category `Cs`; a paired one is part of its code point). Category `Cc`
   * also covers the C1 controls, `U+0080` through `U+009F`, which are
   * written as themselves.
   */
  static #NEEDS_ESCAPE = /["\\\p{Cc}\p{Cs}]/u;

  /**
   * @type {RegExp} Matcher for what the content escapers replace, global:
   * each run of the characters of {@link #NEEDS_ESCAPE}, so that a run of
   * those written as `\u{...}` is within one match. (One class, which the
   * engine scans for as fast as for a single character of it; an alternation
   * of a single character and a run scans at half the speed.)
   */
  static #NEEDS_ESCAPE_ALL = /["\\\p{Cc}\p{Cs}]+/gu;

  /**
   * @type {RegExp} Matcher for each character that the line escapers might
   * escape: those of {@link #NEEDS_ESCAPE}, less the quote.
   */
  static #LINE_NEEDS_ESCAPE = /[\\\p{Cc}\p{Cs}]/u;

  /**
   * @type {RegExp} Matcher for what the line escapers replace: those of
   * {@link #NEEDS_ESCAPE_ALL}, less the quote.
   */
  static #LINE_NEEDS_ESCAPE_ALL = /[\\\p{Cc}\p{Cs}]+/gu;

  /**
   * @type {(slice: string) => string} The escaper of a single-line string's
   * content (or a slice of it), compact.
   */
  static CONTENT_ESCAPER =
    StringEscapes.#escaperOf(StringEscapes.#NEEDS_ESCAPE_ALL, ',');

  /**
   * @type {(slice: string) => string} The escaper of a single-line string's
   * content (or a slice of it), spaced.
   */
  static CONTENT_ESCAPER_SPACED =
    StringEscapes.#escaperOf(StringEscapes.#NEEDS_ESCAPE_ALL, ', ');

  /**
   * @type {(slice: string) => string} The escaper of one line of a
   * multi-line string (or a slice of it), compact: as the content escaper,
   * except that a quote is literal.
   */
  static LINE_ESCAPER =
    StringEscapes.#escaperOf(StringEscapes.#LINE_NEEDS_ESCAPE_ALL, ',');

  /**
   * @type {(slice: string) => string} The escaper of one line of a
   * multi-line string (or a slice of it), spaced.
   */
  static LINE_ESCAPER_SPACED =
    StringEscapes.#escaperOf(StringEscapes.#LINE_NEEDS_ESCAPE_ALL, ', ');

  /**
   * Indicates whether a UTF-16 code unit is one which the escapers write in
   * a `\u{...}` escape, or a surrogate (which they write so only if
   * unpaired): an ASCII control character other than those with escapes of
   * their own, or `U+D800` through `U+DFFF`.
   *
   * @param {number} unit The code unit.
   * @returns {boolean} `true` iff so.
   */
  static isUnicodeEscaped(unit) {
    if (unit < 0x20) {
      return (unit !== 0x09) && (unit !== 0x0a) && (unit !== 0x0d)
        && (unit !== 0x1b);
    }

    return (unit === 0x7f) || ((unit >= 0xd800) && (unit <= 0xdfff));
  }

  /**
   * Indicates whether a string's content has anything for the content
   * escapers to escape. (Most strings have nothing, and checking first is
   * the cheaper way to find that out.)
   *
   * @param {string} string The string.
   * @returns {boolean} `true` iff so.
   */
  static needsContentEscape(string) {
    return StringEscapes.#NEEDS_ESCAPE.test(string);
  }

  /**
   * Indicates whether a line has anything for the line escapers to escape.
   *
   * @param {string} line The line.
   * @returns {boolean} `true` iff so.
   */
  static needsLineEscape(line) {
    return StringEscapes.#LINE_NEEDS_ESCAPE.test(line);
  }

  /**
   * Makes an escaper, which replaces each match of the given regex (see
   * {@link #escapedRunOf}).
   *
   * @param {RegExp} regex The regex, global, which matches a run of
   *   characters to escape: quotes (for a single-line string), backslashes,
   *   control characters, and unpaired surrogates.
   * @param {string} separator What goes between the code points of a
   *   `\u{...}` escape: `,` or `, `.
   * @returns {(slice: string) => string} The escaper.
   */
  static #escaperOf(regex, separator) {
    const escapeOf = (/** @type {string} */ match) => {
      return StringEscapes.#ESCAPES.get(match)
        ?? StringEscapes.#escapedRunOf(match, separator);
    };

    return (slice) => slice.replace(regex, escapeOf);
  }

  /**
   * Escapes a run of characters to escape, each a single code unit (a
   * quote, a backslash, a control character, or an unpaired surrogate): a
   * character of {@link #ESCAPES} as its escape, a C1 control as itself, and
   * each run of the others in one `\u{...}` escape.
   *
   * @param {string} run The run.
   * @param {string} separator What goes between the code points of a
   *   `\u{...}` escape: `,` or `, `.
   * @returns {string} The escaped text.
   */
  static #escapedRunOf(run, separator) {
    // The pieces are gathered and joined once, and a stretch of one
    // character with a form of its own (a long run of newlines, say) is one
    // piece: adding to the result a character at a time would hold every
    // addition until the text is flattened, many times the text's size.
    const pieces = [];
    let   start  = 0;

    for (let i = 0; i < run.length;) {
      const ch    = run[i];
      const named = StringEscapes.#ESCAPES.get(ch);
      const unit  = ch.charCodeAt(0);

      if ((named === undefined) && ((unit < 0x80) || (unit > 0x9f))) {
        i++;
        continue;
      }

      if (start < i) {
        pieces.push(
          StringEscapes.#unicodeEscapeOf(run.slice(start, i), separator));
      }

      let end = i + 1;

      while ((end < run.length) && (run[end] === ch)) {
        end++;
      }

      const escaped = named ?? ch;

      pieces.push(((end - i) === 1) ? escaped : escaped.repeat(end - i));
      i     = end;
      start = end;
    }

    if (start < run.length) {
      pieces.push(
        StringEscapes.#unicodeEscapeOf(run.slice(start), separator));
    }

    return (pieces.length === 1) ? pieces[0] : pieces.join('');
  }

  /**
   * Makes the `\u{...}` escape of a run of characters, each a single code
   * unit (a control character or an unpaired surrogate), in minimal lower
   * case hex.
   *
   * @param {string} run The run.
   * @param {string} separator What goes between the code points: `,` or
   *   `, `.
   * @returns {string} The escape.
   */
  static #unicodeEscapeOf(run, separator) {
    // Gathered and joined once, for the reason given in `#escapedRunOf`.
    const codes = [];

    for (let i = 0; i < run.length; i++) {
      codes.push(run.charCodeAt(i).toString(16));
    }

    return `\\u{${codes.join(separator)}}`;
  }

  static {
    Object.freeze(this);
  }
}
