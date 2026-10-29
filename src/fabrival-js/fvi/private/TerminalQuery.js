import { closeSync, constants, openSync, readSync, writeSync } from 'node:fs';
import { ReadStream } from 'node:tty';

import { ColorMode } from '#p/ColorMode';

/**
 * The one conversation `fvi` has with the controlling terminal: asking it
 * for its background color. The query goes to `/dev/tty` and the reply is
 * read back from it, so neither stdin nor stdout need be the terminal. The
 * terminal is put in raw mode for the exchange (a reply has no newline, and
 * must not echo) and restored after, reply or no reply. Nothing here ever
 * reports a problem: a terminal that cannot be opened, does not answer in
 * time, or answers unintelligibly is simply no answer.
 */
export class TerminalQuery {
  //
  // Static members
  //

  /** @type {string} The terminal device. */
  static DEVICE = '/dev/tty';

  /** @type {number} How long to wait for a reply, in milliseconds. */
  static TIMEOUT_MSEC = 100;

  /**
   * @type {number} The first pause between empty reads, in milliseconds;
   * each further one doubles it, up to {@link TerminalQuery.MAX_WAIT_MSEC}.
   */
  static INITIAL_WAIT_MSEC = 1;

  /** @type {number} The longest pause between empty reads, in milliseconds. */
  static MAX_WAIT_MSEC = 10;

  /** @type {Int32Array} A cell to wait on, for the pauses. */
  static #WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

  /**
   * Asks the controlling terminal for its background color.
   *
   * @returns {?{ r: number, g: number, b: number }} The color, or `null` if
   *   there was no usable answer.
   */
  static queryBackground() {
    let fd;

    try {
      fd = openSync(TerminalQuery.DEVICE,
        constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOCTTY);
    } catch {
      return null;
    }

    let stream = null;

    try {
      stream = new ReadStream(fd);
      stream.setRawMode(true);
      writeSync(fd, ColorMode.QUERY);

      return ColorMode.parseOscReply(TerminalQuery.#readReply(fd));
    } catch {
      return null;
    } finally {
      if (stream !== null) {
        try {
          stream.setRawMode(false);
        } catch {
          // Nothing to be done about it.
        }
        stream.destroy();
      }
      try {
        closeSync(fd);
      } catch {
        // The stream may have owned the descriptor.
      }
    }
  }

  /**
   * Reads the terminal until a reply is complete (terminated by BEL or by
   * `ESC \`) or the time is up, returning whatever was read.
   *
   * @param {number} fd The terminal's descriptor, non-blocking.
   * @returns {string} The bytes read, each as one code unit.
   */
  static #readReply(fd) {
    const deadline = Date.now() + TerminalQuery.TIMEOUT_MSEC;
    const buffer   = new Uint8Array(256);
    let   waitMsec = TerminalQuery.INITIAL_WAIT_MSEC;
    let   text     = '';

    while (Date.now() < deadline) {
      let count = 0;

      try {
        count = readSync(fd, buffer, 0, buffer.length, null);
      } catch (e) {
        if (e.code !== 'EAGAIN') {
          break;
        }
      }

      if (count > 0) {
        text += String.fromCharCode(...buffer.subarray(0, count));
        if (ColorMode.REPLY_REGEX.test(text)) {
          break;
        }
        continue;
      }

      Atomics.wait(TerminalQuery.#WAIT_CELL, 0, 0, waitMsec);
      waitMsec = Math.min(waitMsec * 2, TerminalQuery.MAX_WAIT_MSEC);
    }

    return text;
  }

  static {
    Object.freeze(this);
  }
}
