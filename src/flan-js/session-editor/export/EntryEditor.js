import { EntryBuffer } from '#p/EntryBuffer';
import { EntryView } from '#p/EntryView';
import { EntryHistory } from '#x/EntryHistory';

/** @typedef {import('#x/KeyReader').KeyEvent} KeyEvent */

/**
 * The editor of an interactive session's entries, on a terminal in raw mode:
 * the entry being edited, the entries before it, and what the terminal shows
 * of them. The manual's `flan` page ("Keys and editing") specifies it.
 *
 * It does no I/O of its own. Its owner reads the terminal, with a `KeyReader`,
 * and gives it each key ({@link #apply}); has it draw the entry once it has
 * been given all the keys which came together ({@link #draw}); and acts itself
 * on a key which is the session's rather than an edit.
 */
export class EntryEditor {
  /** @type {EntryBuffer} The entry being edited. */
  #buffer = new EntryBuffer();

  /** @type {EntryHistory} The entries before it. */
  #history = new EntryHistory();

  /**
   * @type {number} The index in the history, the latest first, of the entry
   * gone back to, or `-1` for the new one.
   */
  #historyIndex = -1;

  /** @type {string} The new entry's text, while another is gone back to. */
  #newText = '';

  /** @type {EntryView} What the terminal shows. */
  #view;

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} write Function that writes to the terminal.
   * @param {() => { columns: number, rows: number }} sizeOf Function that gets
   *   the screen's size.
   */
  constructor(write, sizeOf) {
    this.#view = new EntryView(write, sizeOf);
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether there is nothing in the entry. */
  get isEmpty() {
    return this.#buffer.text === '';
  }

  /**
   * Applies a key to the entry.
   *
   * @param {KeyEvent} event The key.
   * @returns {?string} What the key asks of the session, if it is not an edit:
   *   `enter`, `interrupt`, `end`, or `suspend`; or else `null`.
   */
  apply({ key, text }) {
    const buffer = this.#buffer;
    const edit   = EntryEditor.#EDITS.get(key);

    if (edit !== undefined) {
      edit(buffer, text);
      return null;
    }

    switch (key) {
      case 'clearScreen': {
        this.#view.clearScreen();
        return null;
      }

      case 'deleteOrEnd': {
        if (this.isEmpty) {
          return 'end';
        }

        buffer.deleteAfter();
        return null;
      }

      case 'down': {
        if (!buffer.moveDown()) {
          this.#goToHistory(this.#historyIndex - 1);
        }

        return null;
      }

      case 'up': {
        if (!buffer.moveUp()) {
          this.#goToHistory(this.#historyIndex + 1);
        }

        return null;
      }

      default: {
        return key;
      }
    }
  }

  /**
   * Draws the entry as it is.
   */
  draw() {
    this.#view.draw(this.#buffer.text, this.#buffer.cursor);
  }

  /**
   * Leaves the entry on the screen, with the terminal's cursor below it. The
   * next {@link #draw} is from there.
   */
  leave() {
    this.draw();
    this.#view.finish();
  }

  /**
   * Leaves the entry on the screen, as {@link #leave} does, and starts a new
   * one.
   *
   * @param {boolean} isSent Whether the entry was sent, so that it is one to go
   *   back to, or else given up.
   * @returns {string} The entry's text.
   */
  next(isSent) {
    const { text } = this.#buffer;

    this.leave();

    if (isSent) {
      this.#history.add(text);
    }

    this.#buffer       = new EntryBuffer();
    this.#historyIndex = -1;
    this.#newText      = '';

    return text;
  }

  /**
   * Goes to an entry of the history, or to the new entry, if there is one at an
   * index.
   *
   * @param {number} index The index, as for {@link #historyIndex}.
   */
  #goToHistory(index) {
    const { entries } = this.#history;

    if ((index < -1) || (index >= entries.length)) {
      return;
    } else if (this.#historyIndex === -1) {
      this.#newText = this.#buffer.text;
    }

    this.#historyIndex = index;
    this.#buffer.text  = (index === -1) ? this.#newText : entries[index];
  }

  //
  // Static members
  //

  /**
   * @type {Map<string, (buffer: EntryBuffer, text: string) => void>} Functions
   *   that apply the keys which are just edits or moves.
   */
  static #EDITS = new Map([
    ['backspace',         (buffer) => buffer.deleteBefore()],
    ['delete',            (buffer) => buffer.deleteAfter()],
    ['deleteToLineEnd',   (buffer) => buffer.deleteToLineEnd()],
    ['deleteToLineStart', (buffer) => buffer.deleteToLineStart()],
    ['deleteWordBefore',  (buffer) => buffer.deleteWordBefore()],
    ['left',              (buffer) => buffer.moveLeft()],
    ['lineEnd',           (buffer) => buffer.moveToLineEnd()],
    ['lineStart',         (buffer) => buffer.moveToLineStart()],
    ['newLine',           (buffer) => buffer.insert('\n')],
    ['paste',             (buffer, text) => buffer.insert(text)],
    ['right',             (buffer) => buffer.moveRight()],
    ['text',              (buffer, text) => buffer.insert(text)],
    ['wordEnd',           (buffer) => buffer.moveToWordEnd()],
    ['wordStart',         (buffer) => buffer.moveToWordStart()]
  ]);

  static {
    Object.freeze(this);
  }
}
