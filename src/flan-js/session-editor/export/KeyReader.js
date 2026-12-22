import { ColorMode, TerminalReply } from '@this/cli-common';

/**
 * @typedef {{ key: string, text: string }} KeyEvent One thing done at the
 *   keyboard: a key, by the name of what it does ({@link KeyReader} lists
 *   them), and its text, which is empty but for `text` and `paste`.
 */

/**
 * Reads a terminal's input, in raw mode, as the keys which an interactive
 * session's editor knows. The manual's `flan` page ("Keys and editing") states
 * which key does what.
 *
 * * `text` is typed text, as much of it as comes together, and `paste` is all
 *   or part of a bracketed paste, with each line break in it a newline.
 * * Every other key has the name of what it does (the values of the maps
 *   below).
 *
 * A key which has no meaning here is dropped, and so is a late reply of the
 * terminal's to the background query (see `TerminalReply`), outside a paste
 * and of at most {@link KeyReader.#REPLY_MAX_LENGTH} characters.
 *
 * Input can end partway into an escape sequence, which is then held until the
 * rest of it is read. The start of a reply, or an Escape by itself, may have no
 * rest, though, so the owner is to call {@link #flush} when nothing more has
 * come for a short while, where {@link #isWaiting} says so. What was held is
 * then taken as typed.
 *
 * An instance is stateful, holding that text, and whether a paste is going on.
 */
export class KeyReader {
  /** @type {string} The start of an escape sequence, or empty. */
  #held = '';

  /** @type {boolean} Whether what is held may be all there is of it. */
  #isWaiting = false;

  /** @type {boolean} Whether a bracketed paste is going on. */
  #inPaste = false;

  /**
   * @type {boolean} Whether the last character read was a carriage return, so
   * that a line feed right after it is the rest of the same line break.
   */
  #sawReturn = false;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether to call {@link #flush} if nothing more is read
   *   soon.
   */
  get isWaiting() {
    return this.#isWaiting;
  }

  /**
   * Takes what is held of an escape sequence as typed.
   *
   * @returns {Array<KeyEvent>} The keys it comes to.
   */
  flush() {
    const held = this.#held;

    this.#held      = '';
    this.#isWaiting = false;

    // The Escape itself has no meaning.
    return this.#read(held.slice(1));
  }

  /**
   * Reads some input.
   *
   * @param {string} text The input.
   * @returns {Array<KeyEvent>} The keys it comes to, in order.
   */
  read(text) {
    const all = this.#held + text;

    this.#held      = '';
    this.#isWaiting = false;

    return this.#read(all);
  }

  /**
   * Holds the start of an escape sequence, which ends the input.
   *
   * @param {string} text The start of it.
   * @param {boolean} isWaiting Whether it may be all there is of it.
   */
  #hold(text, isWaiting) {
    this.#held      = text;
    this.#isWaiting = isWaiting;
  }

  /**
   * Reads input which has nothing held before it.
   *
   * @param {string} text The input.
   * @returns {Array<KeyEvent>} The keys it comes to.
   */
  #read(text) {
    const events = [];

    for (let at = 0; at < text.length; /*at*/) {
      const rest = text.slice(at);

      if (this.#inPaste) {
        at += this.#readPaste(rest, events);
      } else if (rest[0] === KeyReader.#ESC) {
        at += this.#readEscape(rest, events);
      } else if (rest[0] === '\n' && this.#sawReturn) {
        this.#sawReturn = false;
        at++;
      } else {
        const [run] = /** @type {Array<string>} */ (
          KeyReader.#RUN_REGEX.exec(rest));
        const key   = KeyReader.#CONTROL_KEYS.get(run);

        this.#sawReturn = (run === '\r');

        if (key !== undefined) {
          events.push(KeyReader.#eventOf(key));
        } else if (!KeyReader.#CONTROL_REGEX.test(run)) {
          events.push(KeyReader.#eventOf('text', run));
        }

        at += run.length;
      }
    }

    return events;
  }

  /**
   * Reads an escape sequence outside a paste, or holds the start of one.
   *
   * @param {string} rest The input from the Escape on.
   * @param {Array<KeyEvent>} events Where to add the key, if it is one.
   * @returns {number} How much of the input was used.
   */
  #readEscape(rest, events) {
    this.#sawReturn = false;

    const reply = KeyReader.#REPLY_REGEX.exec(
      rest.slice(0, KeyReader.#REPLY_MAX_LENGTH));

    if (reply !== null) {
      return reply[0].length;
    } else if ((rest.length < KeyReader.#REPLY_MAX_LENGTH)
        && KeyReader.#HELD_REGEX.test(rest)) {
      this.#hold(rest, true);
      return rest.length;
    }

    const sequence = KeyReader.#SEQUENCE_REGEX.exec(rest);

    if (sequence !== null) {
      const key = KeyReader.#SEQUENCE_KEYS.get(sequence[0].slice(1));

      if (key === KeyReader.#PASTE_KEY) {
        this.#inPaste = true;
      } else if (key !== undefined) {
        events.push(KeyReader.#eventOf(key));
      }

      return sequence[0].length;
    } else if (KeyReader.#SEQUENCE_START_REGEX.test(rest)) {
      this.#hold(rest, false);
      return rest.length;
    }

    // An Escape by itself, before something else.
    return 1;
  }

  /**
   * Reads pasted text through the end of the paste, or as far as the input
   * goes.
   *
   * @param {string} rest The input.
   * @param {Array<KeyEvent>} events Where to add the text, if there is any.
   * @returns {number} How much of the input was used.
   */
  #readPaste(rest, events) {
    const end  = rest.indexOf(KeyReader.#PASTE_END);
    let   text = rest;
    let   used = rest.length;

    if (end >= 0) {
      this.#inPaste = false;
      text          = rest.slice(0, end);
      used          = end + KeyReader.#PASTE_END.length;
    } else {
      const start = KeyReader.#PASTE_END_START_REGEX.exec(rest);

      if (start !== null) {
        text = rest.slice(0, start.index);
        this.#hold(start[0], false);
      }
    }

    if (text !== '') {
      const skip = (this.#sawReturn && (text[0] === '\n')) ? 1 : 0;

      this.#sawReturn = text.endsWith('\r');
      text            = text.slice(skip).replace(/\r\n?/g, '\n');

      if (text !== '') {
        events.push(KeyReader.#eventOf('paste', text));
      }
    }

    if (end >= 0) {
      this.#sawReturn = false;
    }

    return used;
  }

  //
  // Static members
  //

  /** @type {string} The escape character. */
  static #ESC = '\x1b';

  /** @type {string} What ends a bracketed paste. */
  static #PASTE_END = `${KeyReader.#ESC}[201~`;

  /**
   * @type {RegExp} Matches the start of {@link #PASTE_END}, short of all of it,
   * at the end of a text.
   */
  static #PASTE_END_START_REGEX =
    new RegExp(`${KeyReader.#ESC}(?:\\[(?:2(?:01?)?)?)?$`);

  /** @type {string} The name here of what starts a bracketed paste. */
  static #PASTE_KEY = 'startPaste';

  /** @type {RegExp} Matches a control character, as the whole text. */
  static #CONTROL_REGEX = /^\p{Cc}$/u;

  /** @type {RegExp} Matches a control character, or a run of anything else. */
  static #RUN_REGEX = /^(?:\p{Cc}|\P{Cc}+)/u;

  /** @type {Map<string, string>} What each control character does. */
  static #CONTROL_KEYS = new Map([
    ['\x01', 'lineStart'],
    ['\x02', 'left'],
    ['\x03', 'interrupt'],
    ['\x04', 'deleteOrEnd'],
    ['\x05', 'lineEnd'],
    ['\x06', 'right'],
    ['\x08', 'backspace'],
    ['\n',   'enter'],
    ['\x0b', 'deleteToLineEnd'],
    ['\x0c', 'clearScreen'],
    ['\r',   'enter'],
    ['\x0e', 'down'],
    ['\x10', 'up'],
    ['\x15', 'deleteToLineStart'],
    ['\x17', 'deleteWordBefore'],
    ['\x1a', 'suspend'],
    ['\x7f', 'backspace']
  ]);

  /**
   * @type {Map<string, string>} What each escape sequence does, by what
   * follows the Escape: a key which has a sequence of its own, or one pressed
   * with `Opt`. (`Opt-Enter` and `Shift-Enter` have the forms of CSI u and of
   * xterm's `modifyOtherKeys` too.)
   */
  static #SEQUENCE_KEYS = new Map([
    ['[A',        'up'],
    ['[B',        'down'],
    ['[C',        'right'],
    ['[D',        'left'],
    ['[F',        'lineEnd'],
    ['[H',        'lineStart'],
    ['OA',        'up'],
    ['OB',        'down'],
    ['OC',        'right'],
    ['OD',        'left'],
    ['OF',        'lineEnd'],
    ['OH',        'lineStart'],
    ['[1~',       'lineStart'],
    ['[3~',       'delete'],
    ['[4~',       'lineEnd'],
    ['[7~',       'lineStart'],
    ['[8~',       'lineEnd'],
    ['[1;3C',     'wordEnd'],
    ['[1;3D',     'wordStart'],
    ['[1;5C',     'wordEnd'],
    ['[1;5D',     'wordStart'],
    ['b',         'wordStart'],
    ['f',         'wordEnd'],
    ['\b',        'deleteWordBefore'],
    ['\x7f',      'deleteWordBefore'],
    ['\r',        'newLine'],
    ['\n',        'newLine'],
    ['[13;2u',    'newLine'],
    ['[13;3u',    'newLine'],
    ['[27;2;13~', 'newLine'],
    ['[27;3;13~', 'newLine'],
    ['[200~',     KeyReader.#PASTE_KEY]
  ]);

  /**
   * @type {RegExp} Matches a whole escape sequence of a key: a control
   * sequence (but for one with a `?`, which is no key's), an `ESC O` and a
   * character, or an Escape and one other character: a control character which
   * is a key pressed with `Opt`, or any that starts nothing longer.
   */
  static #SEQUENCE_REGEX = new RegExp(
    `^${KeyReader.#ESC}(?:`
    + '\\[(?!\\?)[0-?]*[ -/]*[@-~]'
    + '|O\\P{Cc}'
    + '|[\\x08\\x7f\\r\\n]'
    + '|[^\\p{Cc}\\[\\]O]'
    + ')', 'u');

  /**
   * @type {RegExp} Matches the start of a control sequence of a key, as the
   * whole text, which has gone far enough that the rest is sure to come.
   */
  static #SEQUENCE_START_REGEX = new RegExp(
    `^${KeyReader.#ESC}\\[(?!\\?)[0-?]{1,32}[ -/]{0,8}$`);

  /**
   * @type {number} The longest terminal reply which is dropped, in characters.
   * A terminal's replies are about 30 long, and the bound keeps what is held
   * small.
   */
  static #REPLY_MAX_LENGTH = 64;

  /**
   * @type {RegExp} Matches a terminal reply at the start of a text: the OSC 11
   * reply or the DA1 reply, as the exchange itself recognizes them.
   */
  static #REPLY_REGEX = new RegExp(
    `^(?:${ColorMode.REPLY_REGEX.source}`
    + `|${TerminalReply.DA1_REPLY_REGEX.source})`);

  /**
   * @type {RegExp} Matches, as the whole text, the start of a sequence which
   * may be all there is of it: that of a reply, short of all of it, which may
   * also be an Escape by itself, or `Opt` and a bracket; or `Opt-O`.
   */
  static #HELD_REGEX = new RegExp(
    `^${KeyReader.#ESC}(?:`
    + `\\](?:1(?:1(?:;[^\x07${KeyReader.#ESC}]*${KeyReader.#ESC}?)?)?)?`
    + '|\\[(?:\\?[0-9;]*)?'
    + '|O'
    + ')?$');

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
