import { FlanArgError } from '@this/error';

import { ColorMode } from '#x/ColorMode';

/**
 * @typedef {object} ScanResult What {@link TerminalReply.scan} finds in the
 *   bytes read from the terminal.
 * @property {boolean} complete Whether the DA1 reply has been read, which
 *   ends the exchange.
 * @property {?{ r: number, g: number, b: number }} color The background color,
 *   or `null` if there is no well-formed OSC 11 reply (as when the terminal
 *   does not support the query).
 * @property {Uint8Array} input The bytes that are not part of a reply: the
 *   user's input, in the order read.
 */

/**
 * @typedef {object} SignalKeysResult What {@link TerminalReply.takeSignalKeys}
 *   finds in the bytes read from the terminal.
 * @property {Array<string>} signals The names of the signals whose keys were
 *   typed, in order.
 * @property {Uint8Array} rest The bytes other than those keys, in the order
 *   read.
 */

/**
 * The pure part of the command-line tools' conversation with the
 * controlling terminal (the I/O is `@this/cli-node`'s `TerminalQuery`): the
 * bytes sent, and the sorting of the bytes read back into the terminal's
 * replies and everything else.
 *
 * ## What is sent
 *
 * Two queries, back to back ({@link TerminalReply.QUERY}): xterm's OSC 11
 * background-color query ({@link ColorMode.QUERY}), and then the Primary
 * Device Attributes query, DA1 (`ESC [ c`). A terminal answers queries in
 * the order it receives them, so its DA1 reply comes after its OSC 11 reply,
 * if it makes one. DA1 is the sentinel: it dates from the VT100 and every
 * terminal in use answers it, including the many that ignore OSC 11, so its
 * reply arriving means that the exchange is over, with or without a color.
 * Without the sentinel, the only way to tell "no OSC 11 support" from "a slow
 * reply" is a timeout. A short one would misjudge a slow link (and leave the
 * late reply in the terminal's input, where the shell or the tool's own
 * stdin reads it as typed text). A long one would delay every run on a terminal
 * without OSC 11 support by its full length. With the sentinel, the timeout
 * matters only for a terminal that answers nothing at all, which is rare, so
 * it can be long. This design, the OSC 11 query followed by a DA1 sentinel,
 * is inspired by terminal-colorsaurus's `doc/feature-detection.md` (Apache-2.0
 * or MIT; see this package's `README.md`).
 *
 * ## What is read back, and why it is not all reply
 *
 * The replies come back on the terminal's input queue, the same queue that
 * keystrokes (and pastes) go to. That queue is the terminal device's, not any
 * one file descriptor's, so it is the same one that stdin reads when stdin is
 * the terminal. Reading the replies therefore also reads whatever input was
 * already queued or arrives during the exchange. Because the terminal
 * answers in order, the split is well-defined: bytes before the OSC 11 reply
 * were queued before the terminal saw the query, and bytes between or after
 * the replies arrived while the tool was waiting. All of those are the user's
 * input, not part of any reply, and {@link TerminalReply.scan} hands them back
 * intact rather than dropping them.
 *
 * This relies on two assumptions:
 *
 * * The user's input holds nothing that looks like a reply: `ESC ] 11 ;`
 *   through a terminator, or `ESC [ ?` followed by digits and semicolons and
 *   then `c`. A keyboard does send escape sequences (arrow and function keys
 *   send `ESC [ A`, `ESC O P`, and the like), but none of those has either
 *   shape.
 * * A terminal writes each reply in one piece, so that no keystroke lands in
 *   the middle of one. Keystrokes can land between two replies, which is
 *   handled.
 */
export class TerminalReply {
  //
  // Static members
  //

  /** @type {string} The escape character. */
  static #ESC = '\x1b';

  /**
   * @type {string} The Primary Device Attributes (DA1) query, `ESC [ c`, per
   * xterm's `ctlseqs` document (and the VT100 before it).
   */
  static DA1_QUERY = `${TerminalReply.#ESC}[c`;

  /**
   * @type {RegExp} Matches a reply to {@link TerminalReply.DA1_QUERY}: `ESC [
   * ?`, then parameters (digits and semicolons), then `c`.
   */
  static DA1_REPLY_REGEX = new RegExp(`${TerminalReply.#ESC}\\[\\?[0-9;]*c`);

  /**
   * @type {string} Everything sent to the terminal, in order: the background
   * color query, then the DA1 query as the sentinel that ends the exchange.
   */
  static QUERY = `${ColorMode.QUERY}${TerminalReply.DA1_QUERY}`;

  /**
   * @type {RegExp} Matches the start of a reply that is still arriving, at
   * the very end of what has been read: an `ESC` alone, `ESC ]` through an
   * unterminated `ESC ] 11 ; ...`, or `ESC [` through `ESC [ ? <params>`
   * without the final `c`. Only consulted when the time is up without the
   * sentinel's reply having arrived.
   */
  static #PARTIAL_REPLY_REGEX = new RegExp(
    `${TerminalReply.#ESC}(?:`
    + '\\](?:1(?:1(?:;[^\\x07]*)?)?)?'
    + '|\\[(?:\\?[0-9;]*)?'
    + ')?$');

  /**
   * @type {Map<number, string>} The bytes of the keys for which a terminal in
   * line mode sends a signal rather than input, each with the signal: `Ctrl-C`,
   * `Ctrl-Z`, and `Ctrl-\`, as terminals have them unless told otherwise.
   */
  static #SIGNAL_KEYS = new Map([
    [0x03, 'SIGINT'],
    [0x1a, 'SIGTSTP'],
    [0x1c, 'SIGQUIT']
  ]);

  /**
   * @type {number} How many bytes at a time to turn into code units when
   * making a string of bytes, to stay well within the engine's limit on
   * spread and `apply()` arguments.
   */
  static #CHUNK_SIZE = 8192;

  /**
   * Sorts the bytes read from the terminal so far into its replies and the
   * user's input.
   *
   * The exchange is _complete_ once the DA1 reply has been read. The OSC 11
   * reply, if there is one, precedes it, and we look for it only before it.
   * Neither reply is part of `input`. Everything else is, in the order read.
   *
   * When the exchange is not complete (the caller is still reading, or has
   * given up), an OSC 11 reply anywhere is still taken as the color, and a
   * reply that has started arriving but has not finished, at the very end of
   * the bytes, is left out of `input`, since it is surely not the user's.
   * The rest of such a reply arrives after the exchange is over, and goes
   * wherever the terminal's input goes next. That cannot be helped, short of
   * waiting longer; the sentinel is what makes waiting longer affordable.
   *
   * @param {Uint8Array} bytes Everything read from the terminal so far, in
   *   order.
   * @returns {ScanResult} What was found, `input` being a new array.
   */
  static scan(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw FlanArgError.mustBe('bytes', 'Uint8Array');
    }

    // One code unit per byte, so that string indexes are byte indexes.
    const text  = TerminalReply.#textOf(bytes);
    const da1   = TerminalReply.DA1_REPLY_REGEX.exec(text);
    const spans = [];
    let   color = null;

    // The OSC 11 reply comes before the DA1 reply, so we look for it only
    // there: anything after the DA1 reply arrived after the exchange was
    // over.
    const oscText = (da1 === null) ? text : text.slice(0, da1.index);
    const osc     = ColorMode.REPLY_REGEX.exec(oscText);

    if (osc !== null) {
      color = ColorMode.parseOscReply(osc[0]);
      spans.push([osc.index, osc.index + osc[0].length]);
    }

    if (da1 !== null) {
      spans.push([da1.index, da1.index + da1[0].length]);
    } else {
      // Look for a partial reply only after any complete OSC 11 reply: one
      // terminated by `ESC \` would otherwise look like a partial one that
      // runs to the end, and take the user's later input with it.
      const tailStart = (osc === null) ? 0 : (osc.index + osc[0].length);
      const partial   =
        TerminalReply.#PARTIAL_REPLY_REGEX.exec(text.slice(tailStart));

      if (partial !== null) {
        spans.push([tailStart + partial.index, text.length]);
      }
    }

    return {
      complete: (da1 !== null),
      color,
      input:    TerminalReply.#without(bytes, spans)
    };
  }

  /**
   * Gets the signal which a terminal in line mode sends for a key.
   *
   * @param {number} byte The key's byte, as the terminal gives it in raw mode.
   * @returns {?string} The signal's name, or `null` if the key does not send
   *   one.
   */
  static signalOfKey(byte) {
    return TerminalReply.#SIGNAL_KEYS.get(byte) ?? null;
  }

  /**
   * Takes the keys which send a signal out of the bytes read from the terminal.
   * In raw mode, as during the exchange, the terminal gives each of them as a
   * byte, and it is for the reader to do what the terminal does in line mode.
   * None of these bytes is ever in a reply, so one which comes after the start
   * of a reply which was cut off is a key too.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {SignalKeysResult} What was found, `rest` being a new array.
   */
  static takeSignalKeys(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw FlanArgError.mustBe('bytes', 'Uint8Array');
    }

    const signals = [];

    const rest = bytes.filter((byte) => {
      const signal = TerminalReply.signalOfKey(byte);

      if (signal !== null) {
        signals.push(signal);
      }

      return signal === null;
    });

    return { signals, rest };
  }

  /**
   * Makes a string of bytes, one code unit per byte.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The string.
   */
  static #textOf(bytes) {
    const chunkSize = TerminalReply.#CHUNK_SIZE;
    let   text      = '';

    for (let at = 0; at < bytes.length; at += chunkSize) {
      text += String.fromCharCode(...bytes.subarray(at, at + chunkSize));
    }

    return text;
  }

  /**
   * Copies bytes, leaving out some spans of them.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {Array<Array<number>>} spans The spans to leave out, each `[start,
   *   end]` (end exclusive), in increasing order and not overlapping.
   * @returns {Uint8Array} The bytes outside the spans, a new array.
   */
  static #without(bytes, spans) {
    const kept = [];
    let   at   = 0;

    for (const [start, end] of spans) {
      kept.push(bytes.subarray(at, start));
      at = end;
    }

    kept.push(bytes.subarray(at));

    const result = new Uint8Array(
      kept.reduce((sum, part) => sum + part.length, 0));
    let   offset = 0;

    for (const part of kept) {
      result.set(part, offset);
      offset += part.length;
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
