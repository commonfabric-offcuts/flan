import { FlanText } from '#x/FlanText';
import { TextBuilder } from '#x/TextBuilder';

/**
 * The escapes of Flan's string syntax, as plain functions of text: the
 * per-slice escapers that `@this/util`'s `StringUtil` runs (a slice at a
 * time, with its checks against the longest string), and the tests of
 * whether a text needs escaping at all. `\"`, `\\`, `\n`, `\r`, `\t`, and
 * `\e` use those forms; every other ASCII control character (`U+0000`
 * through `U+001F`, and `U+007F`) and every unpaired surrogate is written in
 * a `\u{...}` escape, with minimal lower case hex, one escape for each run of
 * them, its code points separated by `,` (compact) or `, ` (spaced);
 * everything else is literal. Here, below the error classes, so that their
 * messages can show a string as Flan writes it (see `MessageText`).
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
   * @type {Map<string, string>} The characters the escapes with forms of
   * their own stand for, by the character after the backslash.
   */
  static #UNESCAPES = new Map([
    ['\\', '\\'], ['"', '"'], ['n', '\n'], ['t', '\t'], ['r', '\r'],
    ['e', '\x1b']
  ]);

  /**
   * @type {RegExp} Matcher, sticky, for the rest of a `\u{...}` escape after
   * its `{`: one or more runs of hex digits, separated by commas with any
   * spaces around them, and the `}` right after the last; the runs are its
   * first group.
   */
  static #UNICODE_BODY = /([0-9a-fA-F]+(?: *, *[0-9a-fA-F]+)*)\}/y;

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
   * Cooks text by the backslash escapes of a string's syntax, as the
   * standard interpolator cooks a template's text between its holes: each
   * of `\\`, `\"`, `\n`, `\t`, `\r`, and `\e` is the character it stands
   * for; `\u{...}` is the code point it holds (any from `0` through
   * `10ffff`, unpaired surrogates included), or the code points, separated
   * by commas with any spaces around them; and a backslash before a line
   * break (`\n`) is dropped, and the line break with it, as at the end of a
   * multi-line string's line. Anything else after a backslash, and a
   * backslash which ends the text, are errors. Text with no backslash is
   * itself.
   *
   * @param {string} text The text.
   * @returns {{ text: string } | { error: { at: number,
   *   kind: 'escape'|'brace'|'unicode'|'range'|'end', char?: string,
   *   hex?: string } }} The cooked text; or the first error, by its kind:
   *   another character after a backslash (`char`); no `{` after `\u`; a
   *   `\u{...}` escape which is not well-formed; a code point out of range
   *   (`hex`); or a backslash which ends the text. `at` is the index of its
   *   backslash.
   */
  static cook(text) {
    if (!text.includes('\\')) {
      return { text };
    }

    const builder = new TextBuilder();
    let   start   = 0;
    let   at      = text.indexOf('\\');

    while (at !== -1) {
      builder.add(text.slice(start, at));

      const escape = StringEscapes.#cookEscape(text, at);

      if ('error' in escape) {
        return escape;
      }

      builder.add(escape.text);
      start = escape.end;
      at    = text.indexOf('\\', start);
    }

    builder.add(text.slice(start));

    return { text: builder.text };
  }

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
   * Escapes text with a mark in it (see `FlanText`), code point by code point,
   * as the escapers do any other: a character with an escape of its own as
   * that, each run of the others to escape in one `\u{...}` escape, and the
   * rest as it is.
   *
   * @param {string} text The text.
   * @param {string} separator What goes between the code points of a
   *   `\u{...}` escape: `,` or `, `.
   * @param {(char: string) => ?string} namedOf Function which gets the escape
   *   of its own which a character has, or `null`.
   * @param {(codePoint: number) => boolean} isEscaped Function which indicates
   *   whether to escape a code point which has no escape of its own.
   * @param {(piece: string) => void} add Function which takes each piece of the
   *   escaped text, in order.
   */
  static escapeByPoint(text, separator, namedOf, isEscaped, add) {
    /** @type {Array<string>} */
    let codes = [];

    const endRun = () => {
      if (codes.length !== 0) {
        add(`\\u{${codes.join(separator)}}`);
        codes = [];
      }
    };

    for (const char of FlanText.codePointsOf(text)) {
      const codePoint = /** @type {number} */ (char.codePointAt(0));
      const named     = namedOf(char);

      if ((named === null) && isEscaped(codePoint)) {
        codes.push(codePoint.toString(16));
      } else {
        endRun();
        add(named ?? char);
      }
    }

    endRun();
  }

  /**
   * Gets the escape of its own which a character has in a single-line
   * string's content, if it has one: `\"`, `\\`, `\n`, `\r`, `\t`, or `\e`.
   *
   * @param {string} char The character.
   * @returns {?string} The escape, or `null` if it has none.
   */
  static namedEscapeOf(char) {
    return StringEscapes.#ESCAPES.get(char) ?? null;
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
   * Cooks one escape, at a backslash (see {@link #cook}).
   *
   * @param {string} text The text.
   * @param {number} at The index of the backslash.
   * @returns {{ text: string, end: number } | { error: { at: number,
   *   kind: 'escape'|'brace'|'unicode'|'range'|'end', char?: string,
   *   hex?: string } }} What the escape stands for, and the index just past
   *   it; or its error.
   */
  static #cookEscape(text, at) {
    const c = text[at + 1];

    if (c === undefined) {
      return { error: { at, kind: 'end' } };
    } else if (c === '\n') {
      return { text: '', end: at + 2 };
    } else if (c === 'u') {
      return StringEscapes.#cookUnicode(text, at);
    }

    const simple = StringEscapes.#UNESCAPES.get(c);

    if (simple === undefined) {
      const char = String.fromCodePoint(/** @type {number} */
        (text.codePointAt(at + 1)));

      return { error: { at, kind: 'escape', char } };
    }

    return { text: simple, end: at + 2 };
  }

  /**
   * Cooks a `\u{...}` escape, at its backslash (see {@link #cook}): the
   * syntax of the whole escape is checked before the range of any of its
   * code points, as a string's is.
   *
   * @param {string} text The text.
   * @param {number} at The index of the backslash.
   * @returns {{ text: string, end: number } | { error: { at: number,
   *   kind: 'brace'|'unicode'|'range', hex?: string } }} What the escape
   *   stands for, and the index just past it; or its error.
   */
  static #cookUnicode(text, at) {
    if (text[at + 2] !== '{') {
      return { error: { at, kind: 'brace' } };
    }

    const regex = StringEscapes.#UNICODE_BODY;

    regex.lastIndex = at + 3;

    const match = regex.exec(text);

    if (match === null) {
      return { error: { at, kind: 'unicode' } };
    }

    const hexes   = match[1].split(/ *, */);
    const builder = new TextBuilder();

    for (const hex of hexes) {
      const codePoint = parseInt(hex, 16);

      if (codePoint > 0x10ffff) {
        return { error: { at, kind: 'range', hex } };
      }

      builder.add(String.fromCodePoint(codePoint));
    }

    return { text: builder.text, end: regex.lastIndex };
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
