import { EntryCells } from '#p/EntryCells';

/**
 * The text of an entry which is being edited, of one line or more, and the
 * cursor in it. The cursor moves over a line's cells (see `EntryCells`), and
 * over a line break, as units.
 *
 * An instance is mutable: each method which is a key's changes it.
 */
export class EntryBuffer {
  /** @type {string} The text. */
  #text = '';

  /** @type {number} The index in the text which the cursor is before. */
  #cursor = 0;

  // @defaultConstructor

  //
  // Instance members
  //

  /** @returns {number} The index in the text which the cursor is before. */
  get cursor() {
    return this.#cursor;
  }

  /** @returns {string} The text. */
  get text() {
    return this.#text;
  }

  /**
   * Sets the text, with the cursor at its end.
   *
   * @param {string} text The text.
   */
  set text(text) {
    this.#text   = text;
    this.#cursor = text.length;
  }

  /**
   * Deletes the unit after the cursor, if there is one.
   */
  deleteAfter() {
    this.#deleteTo(this.#unitAfter());
  }

  /**
   * Deletes the unit before the cursor, if there is one.
   */
  deleteBefore() {
    this.#deleteTo(this.#unitBefore());
  }

  /**
   * Deletes the line from the cursor to its end.
   */
  deleteToLineEnd() {
    this.#deleteTo(this.#lineEnd());
  }

  /**
   * Deletes the line from its start to the cursor.
   */
  deleteToLineStart() {
    this.#deleteTo(this.#lineStart());
  }

  /**
   * Deletes from the start of the word before the cursor to the cursor.
   */
  deleteWordBefore() {
    this.#deleteTo(this.#wordStart());
  }

  /**
   * Inserts text before the cursor.
   *
   * @param {string} text The text.
   */
  insert(text) {
    this.#text = this.#text.slice(0, this.#cursor) + text
      + this.#text.slice(this.#cursor);
    this.#cursor += text.length;
  }

  /**
   * Moves the cursor to the next line, at the same column or as near it as the
   * line has, if there is a next line.
   *
   * @returns {boolean} Whether there is.
   */
  moveDown() {
    const end = this.#lineEnd();

    if (end === this.#text.length) {
      return false;
    }

    this.#moveToColumn(end + 1);
    return true;
  }

  /**
   * Moves the cursor over the unit before it, if there is one.
   */
  moveLeft() {
    this.#cursor = this.#unitBefore();
  }

  /**
   * Moves the cursor over the unit after it, if there is one.
   */
  moveRight() {
    this.#cursor = this.#unitAfter();
  }

  /**
   * Moves the cursor to the end of its line.
   */
  moveToLineEnd() {
    this.#cursor = this.#lineEnd();
  }

  /**
   * Moves the cursor to the start of its line.
   */
  moveToLineStart() {
    this.#cursor = this.#lineStart();
  }

  /**
   * Moves the cursor to the end of the word it is in or before.
   */
  moveToWordEnd() {
    const [rest] = /** @type {Array<string>} */ (
      EntryBuffer.#THROUGH_WORD_REGEX.exec(this.#text.slice(this.#cursor)));

    this.#cursor += rest.length;
  }

  /**
   * Moves the cursor to the start of the word it is in or after.
   */
  moveToWordStart() {
    this.#cursor = this.#wordStart();
  }

  /**
   * Moves the cursor to the line before, at the same column or as near it as
   * the line has, if there is a line before.
   *
   * @returns {boolean} Whether there is.
   */
  moveUp() {
    const start = this.#lineStart();

    if (start === 0) {
      return false;
    }

    // Not `lastIndexOf()` from `start - 2`, as for `#lineStart()`: where the
    // line above is the first, and empty, that would find its own end.
    const above = this.#text.slice(0, start - 1);

    this.#moveToColumn(above.lastIndexOf('\n') + 1);
    return true;
  }

  /**
   * Deletes from the cursor to a place on either side of it, where it is then.
   *
   * @param {number} index The index of the place.
   */
  #deleteTo(index) {
    const start = Math.min(index, this.#cursor);
    const end   = Math.max(index, this.#cursor);

    this.#text   = this.#text.slice(0, start) + this.#text.slice(end);
    this.#cursor = start;
  }

  /**
   * Gets the index of the end of the cursor's line.
   *
   * @returns {number} The index.
   */
  #lineEnd() {
    const at = this.#text.indexOf('\n', this.#cursor);

    return (at < 0) ? this.#text.length : at;
  }

  /**
   * Gets the index of the start of the cursor's line.
   *
   * @returns {number} The index.
   */
  #lineStart() {
    // Not `lastIndexOf()` from `cursor - 1`, which at the start of the text
    // would look at the first character.
    return this.#text.slice(0, this.#cursor).lastIndexOf('\n') + 1;
  }

  /**
   * Moves the cursor to another line, at the column it is at in its own, or at
   * the end of a line with fewer.
   *
   * @param {number} start The index of the start of the line to move to.
   */
  #moveToColumn(start) {
    const before = this.#text.slice(this.#lineStart(), this.#cursor);
    const goal   = EntryCells.of(before)
      .reduce((sum, { width }) => sum + width, 0);

    this.#cursor = start;

    const line   = this.#text.slice(start, this.#lineEnd());
    let   column = 0;

    for (const { text, width } of EntryCells.of(line)) {
      column += width;

      if (column > goal) {
        break;
      }

      this.#cursor += text.length;
    }
  }

  /**
   * Gets the index of the end of the unit after the cursor.
   *
   * @returns {number} The index, the cursor's own at the end of the text.
   */
  #unitAfter() {
    const cursor = this.#cursor;
    const end    = this.#lineEnd();

    if (cursor === end) {
      return Math.min(cursor + 1, this.#text.length);
    }

    const start = this.#lineStart();
    let   at    = start;

    for (const { text } of EntryCells.of(this.#text.slice(start, end))) {
      at += text.length;

      if (at > cursor) {
        break;
      }
    }

    return at;
  }

  /**
   * Gets the index of the start of the unit before the cursor.
   *
   * @returns {number} The index, the cursor's own at the start of the text.
   */
  #unitBefore() {
    const cursor = this.#cursor;
    const start  = this.#lineStart();

    if (cursor === start) {
      return Math.max(cursor - 1, 0);
    }

    const line = this.#text.slice(start, this.#lineEnd());
    let   at   = start;

    for (const { text } of EntryCells.of(line)) {
      if ((at + text.length) >= cursor) {
        break;
      }

      at += text.length;
    }

    return at;
  }

  /**
   * Gets the index of the start of the word which the cursor is in or after.
   *
   * @returns {number} The index, or `0` for no word.
   */
  #wordStart() {
    const before = this.#text.slice(0, this.#cursor);

    return before.search(EntryBuffer.#WORD_BEFORE_REGEX);
  }

  //
  // Static members
  //

  /**
   * @type {string} The inside of a character class of what separates words:
   * the ASCII characters but for letters, digits, and `_`, and every control
   * character.
   */
  static #SEPARATORS = '\\p{Cc} -/:-@\\[-\\^`{-~';

  /**
   * @type {RegExp} Matches from the start of a text through the end of its
   * first word, or to the end of the text.
   */
  static #THROUGH_WORD_REGEX = new RegExp(
    `^[${EntryBuffer.#SEPARATORS}]*[^${EntryBuffer.#SEPARATORS}]*`, 'u');

  /**
   * @type {RegExp} Matches the last word of a text and what follows it, or a
   * whole text with no word.
   */
  static #WORD_BEFORE_REGEX = new RegExp(
    `(?:(?<![^${EntryBuffer.#SEPARATORS}])[^${EntryBuffer.#SEPARATORS}]+|^)`
    + `[${EntryBuffer.#SEPARATORS}]*$`, 'u');

  static {
    Object.freeze(this);
  }
}
