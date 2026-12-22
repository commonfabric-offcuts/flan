import { TextWidth } from '@this/text-width';

/**
 * @typedef {{ text: string, shown: string, width: number }} EntryCell One unit
 *   of a line which is being edited, which the cursor moves over whole: its
 *   text, and what is drawn for it, with its width in columns.
 */

/**
 * Division of a line which is being edited into the units which the cursor
 * moves over and which are drawn: its grapheme clusters, by `TextWidth`; and
 * each control character, which is drawn as `^` and a character, as a terminal
 * echoes one, since the terminal would obey it if it were written as it is.
 */
export class EntryCells {
  //
  // Static members
  //

  /** @type {number} The number of columns between tab stops. */
  static #TAB_WIDTH = 8;

  /** @type {RegExp} Matches a control character, or a run of anything else. */
  static #RUN_REGEX = /\p{Cc}|\P{Cc}+/gu;

  /** @type {RegExp} Matches a control character, as the whole text. */
  static #CONTROL_REGEX = /^\p{Cc}$/u;

  /**
   * Gets the cells of a line.
   *
   * @param {string} line The line, with no line break.
   * @returns {Array<EntryCell>} The cells, in order. A tab's is as wide as one
   *   at a tab stop is.
   */
  static of(line) {
    const result = [];

    for (const [run] of line.matchAll(EntryCells.#RUN_REGEX)) {
      if (EntryCells.#CONTROL_REGEX.test(run)) {
        result.push(EntryCells.#ofControl(run));
      } else {
        for (const { text, width } of TextWidth.cells(run)) {
          result.push({ text, shown: text, width });
        }
      }
    }

    return result;
  }

  /**
   * Gets a tab's cell as it is at a column.
   *
   * @param {number} column The column.
   * @param {number} columns The number of columns there are, more than
   *   `column`, since a tab does not go on to the next row.
   * @returns {EntryCell} The cell.
   */
  static tabAt(column, columns) {
    const width = Math.min(
      EntryCells.#TAB_WIDTH - (column % EntryCells.#TAB_WIDTH),
      columns - column);

    return { text: '\t', shown: ' '.repeat(width), width };
  }

  /**
   * Gets a control character's cell.
   *
   * @param {string} text The character.
   * @returns {EntryCell} The cell.
   */
  static #ofControl(text) {
    if (text === '\t') {
      return EntryCells.tabAt(0, EntryCells.#TAB_WIDTH);
    }

    // `^@` through `^_`, `^?` for DEL, and the same for a C1 control as for
    // the C0 control with its low bits.
    const code  = text.charCodeAt(0) & 0x7f;
    const shown = `^${String.fromCharCode(code ^ 0x40)}`;

    return { text, shown, width: shown.length };
  }

  static {
    Object.freeze(this);
  }
}
