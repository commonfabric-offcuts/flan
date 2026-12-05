import { FabrivalRuntimeError } from '@this/error';

/** Utilities for plain JS strings. */
export class StringUtil {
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
   * @type {RegExp} Matcher for each character that {@link #escapeContent}
   * might escape: a quote, a backslash, a control character, or an unpaired
   * surrogate (which, under the `u` flag, is a character of its own and
   * category `Cs`; a paired one is part of its code point). Category `Cc`
   * also covers the C1 controls, `U+0080` through `U+009F`, which are
   * written as themselves.
   */
  static #NEEDS_ESCAPE = /["\\\p{Cc}\p{Cs}]/u;

  /**
   * @type {RegExp} Matcher for what {@link #escapeContent} replaces, global:
   * each run of the characters of {@link #NEEDS_ESCAPE}, so that a run of
   * those written as `\u{...}` is within one match. (One class, which the
   * engine scans for as fast as for a single character of it; an alternation
   * of a single character and a run scans at half the speed.)
   */
  static #NEEDS_ESCAPE_ALL = /["\\\p{Cc}\p{Cs}]+/gu;

  /**
   * @type {RegExp} Matcher for each character that {@link #escapeLine} might
   * escape: those of {@link #NEEDS_ESCAPE}, less the quote.
   */
  static #LINE_NEEDS_ESCAPE = /[\\\p{Cc}\p{Cs}]/u;

  /**
   * @type {RegExp} Matcher for what {@link #escapeLine} replaces: those of
   * {@link #NEEDS_ESCAPE_ALL}, less the quote.
   */
  static #LINE_NEEDS_ESCAPE_ALL = /[\\\p{Cc}\p{Cs}]+/gu;

  /**
   * @type {(slice: string) => string} The escaper of a string or a slice of
   * one for {@link #escapeContent}, compact.
   */
  static #CONTENT_ESCAPER =
    StringUtil.#escaperOf(StringUtil.#NEEDS_ESCAPE_ALL, ',');

  /**
   * @type {(slice: string) => string} The escaper of a string or a slice of
   * one for {@link #escapeContent}, spaced.
   */
  static #CONTENT_ESCAPER_SPACED =
    StringUtil.#escaperOf(StringUtil.#NEEDS_ESCAPE_ALL, ', ');

  /**
   * @type {(slice: string) => string} The escaper of a line or a slice of one
   * for {@link #escapeLine}, compact.
   */
  static #LINE_ESCAPER =
    StringUtil.#escaperOf(StringUtil.#LINE_NEEDS_ESCAPE_ALL, ',');

  /**
   * @type {(slice: string) => string} The escaper of a line or a slice of one
   * for {@link #escapeLine}, spaced.
   */
  static #LINE_ESCAPER_SPACED =
    StringUtil.#escaperOf(StringUtil.#LINE_NEEDS_ESCAPE_ALL, ', ');

  /**
   * @type {number} The value of {@link #MAX_LENGTH}, which a unit test may
   * lower (see {@link #_testing_withMaxLength}).
   */
  static #maxLength = 2 ** 29 - 24;

  /**
   * @type {number} The length of the slices a long string is escaped in by
   * {@link #escapeSlices}.
   */
  static #SLICE_LENGTH = 2 ** 20;

  /**
   * @returns {number} The most UTF-16 code units a string can hold in this
   * implementation: 2^29 - 24 (536,870,888), the bound of V8 (its
   * `String::kMaxLength` on a 64-bit host), the engine of Node and of
   * Chromium, which is lower than those of the other major engines:
   * SpiderMonkey's `JSString::MAX_LENGTH` is 2^30 - 2, and JavaScriptCore's
   * `JSString::MaxLength` is 2^31 - 1 (see this package's `README.md`).
   * Not a rule of the data model. Whatever makes a string from input or for
   * output checks against this first, and throws an error of its own for a
   * string that would be longer, before making it. (A getter only so that a
   * unit test can lower the limit in effect, as no test can make strings this
   * long.)
   */
  static get MAX_LENGTH() {
    return StringUtil.#maxLength;
  }

  /**
   * Compares two strings by Unicode code point, which is (for example) the
   * order record keys are written in. (JS's default comparison is by UTF-16
   * code unit, which differs for astral characters.)
   *
   * @param {string} a The first string.
   * @param {string} b The second string.
   * @returns {number} Negative, zero, or positive, in the usual way.
   */
  static compareStrings(a, b) {
    let i = 0;
    let j = 0;

    while ((i < a.length) && (j < b.length)) {
      const ca = a.codePointAt(i);
      const cb = b.codePointAt(j);

      if (ca !== cb) {
        return ca - cb;
      }

      i += (ca > 0xffff) ? 2 : 1;
      j += (cb > 0xffff) ? 2 : 1;
    }

    return (a.length - i) - (b.length - j);
  }

  /**
   * Escapes a string's content the way Flan's string syntax writes
   * it, without the surrounding quotes: `\"`, `\\`, `\n`, `\r`, `\t`, and
   * `\e` use those forms; every other ASCII control character (`U+0000`
   * through `U+001F`, and `U+007F`) and every unpaired surrogate is written
   * in a `\u{...}` escape, with minimal lower case hex, one escape for each
   * run of them, its code points separated by `,` (compact) or `, `
   * (spaced); everything else is literal.
   *
   * @param {string} string The string.
   * @param {boolean} [spaced] Whether to separate the code points of an
   *   escape with `, ` rather than `,`, as indented output does.
   *   Default `false`.
   * @returns {string} The escaped content.
   */
  static escapeContent(string, spaced = false) {
    // Most strings have nothing to escape, and checking first is the
    // cheaper way to find that out.
    if (!StringUtil.#NEEDS_ESCAPE.test(string)) {
      return string;
    }

    const escaper = spaced
      ? StringUtil.#CONTENT_ESCAPER_SPACED
      : StringUtil.#CONTENT_ESCAPER;

    return StringUtil.escapeSlices(string, escaper);
  }

  /**
   * Escapes the content of one line of a multi-line string, the way Flan's
   * string syntax writes it: as {@link #escapeContent} does, except that a
   * quote is literal.
   *
   * @param {string} line The line's content, with no newline in it.
   * @param {boolean} [spaced] As for {@link #escapeContent}. Default `false`.
   * @returns {string} The escaped content.
   */
  static escapeLine(line, spaced = false) {
    if (!StringUtil.#LINE_NEEDS_ESCAPE.test(line)) {
      return line;
    }

    return StringUtil.escapeSlices(line,
      spaced ? StringUtil.#LINE_ESCAPER_SPACED : StringUtil.#LINE_ESCAPER);
  }

  /**
   * Escapes a string with an escaper that works character by character, a slice
   * at a time if the string is long: the engine's `replace()` gathers every
   * match of one call before it builds the result, and past about 2^27 matches
   * it fails fatally, in a way nothing can catch. A slice never ends between
   * the two halves of a surrogate pair, nor inside a run of characters that
   * one `\u{...}` escape covers, unless the run began before the slice did.
   * We check the escaped text against
   * {@link #MAX_LENGTH} as we make it, and throw a runtime error for it as a
   * value that cannot be written.
   *
   * @param {string} string The string.
   * @param {(slice: string) => string} escape The escaper.
   * @returns {string} The escaped text.
   * @throws {FabrivalRuntimeError} Thrown if the escaped text would be longer
   *   than {@link #MAX_LENGTH}.
   */
  static escapeSlices(string, escape) {
    const sliceLength = StringUtil.#SLICE_LENGTH;
    const maxLength   = StringUtil.#maxLength;

    if (string.length <= sliceLength) {
      const result = escape(string);

      if (result.length > maxLength) {
        throw FabrivalRuntimeError.cannotWriteTooLong(maxLength);
      }

      return result;
    }

    return StringUtil.#escapeInSlices(string, escape);
  }

  /**
   * Puts double quotes around a string's escaped content, for a writer.
   *
   * @param {string} content The escaped content.
   * @returns {string} The quoted text.
   * @throws {FabrivalRuntimeError} Thrown if the quoted text would be longer
   *   than {@link #MAX_LENGTH}.
   */
  static quoted(content) {
    if (content.length > (StringUtil.#maxLength - 2)) {
      throw FabrivalRuntimeError.cannotWriteTooLong(StringUtil.#maxLength);
    }

    return `"${content}"`;
  }

  /**
   * Runs a function with {@link #MAX_LENGTH} lowered, for a unit test of a
   * check against the limit, which cannot make strings of the real length.
   * Restores the limit when the function returns or throws.
   *
   * @param {number} maxLength The limit in effect while the function runs.
   * @param {() => *} fn The function.
   * @returns {*} What the function returns.
   */
  static _testing_withMaxLength(maxLength, fn) {
    const saved = StringUtil.#maxLength;

    StringUtil.#maxLength = maxLength;

    try {
      return fn();
    } finally {
      StringUtil.#maxLength = saved;
    }
  }

  /**
   * Makes an escaper for {@link #escapeSlices}, which replaces each match of
   * the given regex (see {@link #escapedRunOf}).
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
      return StringUtil.#ESCAPES.get(match)
        ?? StringUtil.#escapedRunOf(match, separator);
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
      const named = StringUtil.#ESCAPES.get(ch);
      const unit  = ch.charCodeAt(0);

      if ((named === undefined) && ((unit < 0x80) || (unit > 0x9f))) {
        i++;
        continue;
      }

      if (start < i) {
        pieces.push(
          StringUtil.#unicodeEscapeOf(run.slice(start, i), separator));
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
      pieces.push(StringUtil.#unicodeEscapeOf(run.slice(start), separator));
    }

    return (pieces.length === 1) ? pieces[0] : pieces.join('');
  }

  /**
   * {@link #escapeSlices} for a string longer than a slice.
   *
   * @param {string} string The string.
   * @param {(slice: string) => string} escape The escaper.
   * @returns {string} The escaped text.
   */
  static #escapeInSlices(string, escape) {
    const sliceLength = StringUtil.#SLICE_LENGTH;
    const maxLength   = StringUtil.#maxLength;
    const slices      = [];
    let   length      = 0;

    for (let at = 0; at < string.length;) {
      let end = Math.min(at + sliceLength, string.length);

      if ((end < string.length)
          && StringUtil.#isHighSurrogate(string.charCodeAt(end - 1))) {
        end--;
      }

      if ((end < string.length)
          && StringUtil.#isUnicodeEscaped(string.charCodeAt(end - 1))
          && StringUtil.#isUnicodeEscaped(string.charCodeAt(end))) {
        // End the slice before the run that the end would cut, if the run
        // begins in the slice.
        let runStart = end - 1;

        while ((runStart > at)
            && StringUtil.#isUnicodeEscaped(string.charCodeAt(runStart - 1))) {
          runStart--;
        }

        if (runStart > at) {
          end = runStart;
        }
      }

      const slice = escape(string.slice(at, end));

      length += slice.length;

      if (length > maxLength) {
        throw FabrivalRuntimeError.cannotWriteTooLong(maxLength);
      }

      slices.push(slice);
      at = end;
    }

    return slices.join('');
  }

  /**
   * Indicates whether a UTF-16 code unit is a high (leading) surrogate.
   *
   * @param {number} unit The code unit.
   * @returns {boolean} `true` iff so.
   */
  static #isHighSurrogate(unit) {
    return (unit >= 0xd800) && (unit <= 0xdbff);
  }

  /**
   * Indicates whether a UTF-16 code unit is one which {@link #escapeContent}
   * writes in a `\u{...}` escape, or a surrogate (which it writes so only if
   * unpaired): an ASCII control character other than those of
   * {@link #ESCAPES}, or `U+D800` through `U+DFFF`.
   *
   * @param {number} unit The code unit.
   * @returns {boolean} `true` iff so.
   */
  static #isUnicodeEscaped(unit) {
    if (unit < 0x20) {
      return (unit !== 0x09) && (unit !== 0x0a) && (unit !== 0x0d)
        && (unit !== 0x1b);
    }

    return (unit === 0x7f) || ((unit >= 0xd800) && (unit <= 0xdfff));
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
