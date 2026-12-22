import { StringEscapes } from '#x/StringEscapes';

/**
 * How a message shows the text it quotes, as the manual's errors page states
 * it ("Quoting in messages"), so that no message carries a character which is
 * not graphic as itself, and every message can be printed. A character is not
 * graphic if its Unicode general category, by the host's regular expressions,
 * is one of the other characters (`C`: a control, format, surrogate,
 * private-use, or unassigned code point), a line or paragraph separator (`Zl`,
 * `Zp`), or a space separator (`Zs`) other than the space, `U+0020`; such a
 * character is shown in a `\u{...}` escape, in minimal lower case hex, with
 * one escape for each run of them, its code points separated by `,`.
 *
 * Two forms use that one test: {@link MessageText.contentOf} for a string a
 * message quotes as itself (a key, a keyword, a tag, a name standing alone),
 * and {@link MessageText.visibleOf} for text which is already written in a
 * syntax (a token as written, a character of the text, a name as a program
 * writes it, a phrase). Making the text is work for an error only, done when
 * the message is made.
 */
export class MessageText {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {string} Pattern source for one character which is not graphic,
   * for the regexes below to be built from (under the `u` flag, in which an
   * unpaired surrogate is a character of its own, of category `Cs`).
   */
  static #NOT_GRAPHIC = '[\\p{C}\\p{Zl}\\p{Zp}]|(?! )\\p{Zs}';

  /**
   * @type {RegExp} Matcher, global, for each run of what {@link #contentOf}
   * escapes: a quote, a backslash, or a character which is not graphic.
   */
  static #CONTENT_REGEX =
    new RegExp(`(?:["\\\\]|${MessageText.#NOT_GRAPHIC})+`, 'gu');

  /**
   * @type {RegExp} Matcher, global, for each run of what {@link #visibleOf}
   * escapes: characters which are not graphic.
   */
  static #VISIBLE_REGEX =
    new RegExp(`(?:${MessageText.#NOT_GRAPHIC})+`, 'gu');

  /**
   * Gets the text a message shows for a string it quotes as itself: the
   * string's content as a single-line string literal writes it, without the
   * quotes and compactly (`\"`, `\\`, `\n`, `\r`, `\t`, and `\e`, see
   * `StringEscapes`), except that every character which is not graphic, and
   * not one of those, is in a `\u{...}` escape: so a C1 control, `U+00A0`,
   * `U+2028`, and `U+FEFF` too, as well as the ASCII controls and unpaired
   * surrogates which the string syntax escapes.
   *
   * @param {string} string The string.
   * @returns {string} The text.
   */
  static contentOf(string) {
    return string.replace(MessageText.#CONTENT_REGEX,
      (run) => MessageText.#escapedRunOf(run, true));
  }

  /**
   * Gets the text a message shows for a list of strings, each of which it
   * quotes as itself: each string's text (see {@link #contentOf}) between
   * backticks, the texts joined as a sentence lists them, with the given
   * word before the last one: `` `a` `` for one, `` `a` and `b` `` for two,
   * and `` `a`, `b`, and `c` `` for more.
   *
   * @param {ReadonlyArray<string>} strings The strings, at least one.
   * @param {string} last The word before the last one, such as `and`.
   * @returns {string} The text.
   */
  static listOf(strings, last) {
    const quoted = strings.map((s) => `\`${MessageText.contentOf(s)}\``);

    return (quoted.length <= 2)
      ? quoted.join(` ${last} `)
      : `${quoted.slice(0, -1).join(', ')}, ${last} ${quoted.at(-1)}`;
  }

  /**
   * Gets the text a message shows for text which is written in a syntax
   * already (a token, a character, or a name as a program writes it, or a
   * phrase of a message): the text itself, with each run of characters which
   * are not graphic in a `\u{...}` escape. A text with no such character is
   * itself.
   *
   * @param {string} text The text.
   * @returns {string} The text, made visible.
   */
  static visibleOf(text) {
    return text.replace(MessageText.#VISIBLE_REGEX,
      (run) => MessageText.#escapedRunOf(run, false));
  }

  /**
   * Escapes a run of characters for a message: each character with an escape
   * of its own as that escape, if `named`, and each run of the others in one
   * `\u{...}` escape, by code point.
   *
   * @param {string} run The run.
   * @param {boolean} named Whether the escapes of their own are used (for
   *   {@link #contentOf}).
   * @returns {string} The escaped text.
   */
  static #escapedRunOf(run, named) {
    let result = '';
    let codes  = [];

    for (const char of run) {
      const escape = named ? StringEscapes.namedEscapeOf(char) : null;

      if (escape === null) {
        codes.push(/** @type {number} */ (char.codePointAt(0)).toString(16));
        continue;
      }

      if (codes.length !== 0) {
        result += `\\u{${codes.join(',')}}`;
        codes   = [];
      }

      result += escape;
    }

    return (codes.length === 0) ? result : `${result}\\u{${codes.join(',')}}`;
  }

  static {
    Object.freeze(this);
  }
}
