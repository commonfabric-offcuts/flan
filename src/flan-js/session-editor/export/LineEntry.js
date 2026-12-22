/** @typedef {import('#x/KeyReader').KeyEvent} KeyEvent */

/**
 * An interactive session's entry where a terminal in line mode does the
 * editing, so that all there is to do is to write the prompts and to put
 * together what is sent. It is used as an `EntryEditor` is, with a `LineReader`
 * for the keys.
 */
export class LineEntry {
  /** @type {(text: string) => void} Writes to the terminal. */
  #write;

  /** @type {boolean} Whether an entry may be of more than one line. */
  #canAddLine;

  /** @type {string} The entry's text. */
  #text = '';

  /** @type {boolean} Whether the entry's prompt has been written. */
  #isDrawn = false;

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} write Function that writes to the terminal.
   * @param {boolean} canAddLine Whether `Opt-Enter` adds a line to the entry,
   *   or else is the same as `Enter`.
   */
  constructor(write, canAddLine) {
    this.#write      = write;
    this.#canAddLine = canAddLine;
  }

  /** @returns {boolean} Whether there is nothing in the entry. */
  get isEmpty() {
    return this.#text === '';
  }

  /**
   * Applies a key to the entry.
   *
   * @param {KeyEvent} event The key.
   * @returns {?string} `enter` for a key which sends the entry, or else `null`.
   */
  apply({ key, text }) {
    if (key === 'text') {
      this.#text += text;
      return null;
    } else if ((key === 'newLine') && this.#canAddLine) {
      this.#text += '\n';
      this.#write('| ');
      return null;
    }

    return 'enter';
  }

  /**
   * Writes the entry's prompt, if it has not been written.
   */
  draw() {
    if (!this.#isDrawn) {
      this.#isDrawn = true;
      this.#write('> ');
    }
  }

  /**
   * Starts a new entry.
   *
   * @param {boolean} isSent Whether the entry was sent, so that the terminal
   *   has gone to the next row, or else given up.
   * @returns {string} The entry's text.
   */
  next(isSent) {
    const text = this.#text;

    this.draw();

    if (!isSent) {
      this.#write('\n');
    }

    this.#text    = '';
    this.#isDrawn = false;

    return text;
  }

  static {
    Object.freeze(this);
  }
}
