import { LateReply } from '#p/LateReply';

/** @typedef {import('#x/KeyReader').KeyEvent} KeyEvent */

/**
 * Reads the input of a terminal in line mode, which echoes and edits each line
 * itself before sending it, as the few keys which that leaves: `text`, `enter`
 * at each line break, and `newLine` for `Opt-Enter`. All of the text is as the
 * terminal sent it, but that a late reply of the terminal's to the background
 * query is dropped (see `LateReply`).
 *
 * It is used as a `KeyReader` is, and like one, it is stateful, holding the
 * start of a sequence.
 */
export class LineReader {
  /** @type {string} The start of an escape sequence, or empty. */
  #held = '';

  /** @type {boolean} Whether the last character read was a carriage return. */
  #sawReturn = false;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether what is held is surely the start of a reply of
   *   the terminal's, whose rest may yet be a while in coming.
   */
  get isReplying() {
    return LateReply.isSureStart(this.#held);
  }

  /**
   * @returns {boolean} Whether to call {@link #flush} if nothing more is read
   *   soon.
   */
  get isWaiting() {
    return this.#held !== '';
  }

  /**
   * Takes what is held of an escape sequence as typed.
   *
   * @returns {Array<KeyEvent>} The keys it stands for.
   */
  flush() {
    const held = this.#held;

    this.#held = '';
    return (held === '') ? [] : [LineReader.#eventOf('text', held)];
  }

  /**
   * Reads some input.
   *
   * @param {string} text The input.
   * @returns {Array<KeyEvent>} The keys it stands for, in order.
   */
  read(text) {
    const all    = this.#held + text;
    const events = [];

    this.#held = '';

    for (let at = 0; at < all.length; /*at*/) {
      const rest  = all.slice(at);
      const reply = LateReply.lengthAt(rest);

      if (reply !== 0) {
        at += reply;
        continue;
      } else if (LateReply.isStart(rest)) {
        this.#held = rest;
        break;
      }

      const [run, newLine] = /** @type {Array<string>} */ (
        LineReader.#RUN_REGEX.exec(rest));

      if (newLine !== undefined) {
        events.push(LineReader.#eventOf('newLine'));
      } else if ((run !== '\r') && (run !== '\n')) {
        events.push(LineReader.#eventOf('text', run));
      } else if ((run === '\r') || !this.#sawReturn) {
        events.push(LineReader.#eventOf('enter'));
      }

      this.#sawReturn = (run === '\r');
      at += run.length;
    }

    return events;
  }

  //
  // Static members
  //

  /** @type {string} The escape character. */
  static #ESC = '\x1b';

  /**
   * @type {RegExp} Matches, at the start of a text, what `Opt-Enter` sends
   * (captured), a line break's character, or other text up to the next of those
   * or an Escape.
   */
  static #RUN_REGEX = new RegExp(
    `^(?:(${LineReader.#ESC}[\\r\\n])|[\\r\\n]|[^][^\\r\\n${LineReader.#ESC}]*)`);

  /**
   * Makes an event.
   *
   * @param {string} key The key.
   * @param {string} [text] Its text.
   * @returns {KeyEvent} The event.
   */
  static #eventOf(key, text = '') {
    return Object.freeze({ key, text });
  }

  static {
    Object.freeze(this);
  }
}
