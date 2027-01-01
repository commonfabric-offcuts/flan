import { UnicodeProperties } from '@this/unicode';

import { FlanText } from '#x/FlanText';
import { StringEscapes } from '#x/StringEscapes';
import { TextBuilder } from '#x/TextBuilder';

/**
 * How a message shows the text it quotes, as the manual's errors page states
 * it ("Quoting in messages"), so that no message carries a character which is
 * not graphic as itself, and every message can be printed. A character is not
 * graphic if its Unicode general category is one of the other characters (`C`:
 * a control, format, surrogate, private-use, or unassigned code point), a line
 * or paragraph separator (`Zl`, `Zp`), or a space separator (`Zs`) other than
 * the space, `U+0020`; such a character is shown in a `\u{...}` escape, in
 * minimal lower case hex, with one escape for each run of them, its code points
 * separated by `,`.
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
    return MessageText.#textOf(string, true);
  }

  /**
   * Gets the subject of a sentence which says what is wrong with an `int`: the
   * number in backticks, or `it` for one which does not fit in 64 bits. Such a
   * number can have more than 100,000 digits, and no reader needs all of them.
   *
   * @param {bigint} value The `int`.
   * @returns {string} The subject.
   */
  static intOrIt(value) {
    const magnitude = (value < 0n) ? -value : value;

    return (BigInt.asUintN(64, magnitude) === magnitude)
      ? `\`${value}\``
      : 'it';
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
    return MessageText.listOfShown(
      strings.map((s) => MessageText.contentOf(s)), last);
  }

  /**
   * Gets the text a message shows for a list, as {@link #listOf} does, of
   * texts which are each as the message shows it already.
   *
   * @param {ReadonlyArray<string>} texts The texts, at least one.
   * @param {string} last The word before the last one, such as `and`.
   * @returns {string} The text.
   */
  static listOfShown(texts, last) {
    const quoted = texts.map((text) => `\`${text}\``);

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
    return MessageText.#textOf(text, false);
  }

  /**
   * Finds the end of a run of characters which are all escaped, or all not.
   *
   * @param {string} text The text.
   * @param {number} start The index of the start of the run.
   * @param {boolean} named Whether the characters with escapes of their own
   *   are escaped whether or not they are graphic (as {@link #contentOf} does).
   * @param {boolean} escaped Which of the two the run is of.
   * @returns {number} The index just past the run, `start` for an empty one.
   */
  static #endOfRun(text, start, named, escaped) {
    let at = start;

    while (at < text.length) {
      const codePoint = /** @type {number} */ (text.codePointAt(at));
      const char      = String.fromCodePoint(codePoint);
      const isEscaped = !MessageText.#isGraphic(codePoint)
        || (named && (StringEscapes.namedEscapeOf(char) !== null));

      if (isEscaped !== escaped) {
        break;
      }

      at += char.length;
    }

    return at;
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

  /**
   * Indicates whether a character is graphic, and so may appear in a message as
   * itself.
   *
   * @param {number} codePoint The character's code point.
   * @returns {boolean} `true` iff it is.
   */
  static #isGraphic(codePoint) {
    if (codePoint === 0x20) {
      return true;
    }

    // The other characters are `Cc`, `Cf`, `Cs`, `Co`, and `Cn`, and the
    // separators `Zs`, `Zl`, and `Zp`.
    return !/^[CZ]/.test(UnicodeProperties.of(codePoint).generalCategory);
  }

  /**
   * Gets the text a message shows for a text: each run of characters which are
   * escaped, escaped, and the rest as it is.
   *
   * @param {string} text The text.
   * @param {boolean} named As for {@link #endOfRun}.
   * @returns {string} The text to show.
   */
  static #textOf(text, named) {
    if (FlanText.hasMark(text)) {
      const builder = new TextBuilder();

      StringEscapes.escapeByPoint(text, ',',
        (char) => (named ? StringEscapes.namedEscapeOf(char) : null),
        (codePoint) => !MessageText.#isGraphic(codePoint),
        (piece) => builder.add(piece));

      return builder.text;
    }

    let result = '';
    let at     = 0;

    while (at < text.length) {
      const start = MessageText.#endOfRun(text, at, named, false);
      const end   = MessageText.#endOfRun(text, start, named, true);

      result += text.slice(at, start)
        + MessageText.#escapedRunOf(text.slice(start, end), named);
      at = end;
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
