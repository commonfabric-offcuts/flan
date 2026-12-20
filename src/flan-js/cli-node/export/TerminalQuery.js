import * as nodeFs from 'node:fs';
import * as nodeTty from 'node:tty';

import { TerminalReply } from '@this/cli-common';

/**
 * @typedef {object} QueryResult What {@link TerminalQuery.queryBackground}
 *   learns.
 * @property {?{ r: number, g: number, b: number }} color The background color,
 *   or `null` if there was no usable answer.
 * @property {Uint8Array} stdinInput Input that the exchange read on stdin's
 *   behalf, for stdin to deliver before anything else; empty unless stdin is
 *   the terminal.
 */

/**
 * The one conversation `fvi` and `flan` have with the controlling terminal,
 * for themselves and for a program's terminal object: asking it for its
 * background color. We send the query to `/dev/tty` and read the replies
 * back from it, so neither stdin nor the output need be the terminal. What is
 * sent, and how the bytes read back are sorted into replies and other input, is
 * {@link TerminalReply}; this class is the I/O around it.
 *
 * We put the terminal in raw mode for the exchange (a reply has no newline,
 * so would never be delivered in line mode, and must not be echoed) and
 * restore it after, reply or no reply. Nothing here ever reports a problem: a
 * terminal that cannot be opened, does not answer in time, or answers
 * unintelligibly is simply no answer.
 *
 * ## The terminal's input during the exchange
 *
 * The replies arrive on the terminal's input queue, which also holds any
 * input the user has typed or pasted that no program has read yet. Reading
 * the replies reads that input too. It cannot be put back (there is no
 * portable way to push bytes into a terminal's input queue), so it goes to
 * whoever reads stdin, if that is the same terminal (see
 * {@link #stdinIsTerminal}). Otherwise it is lost, just as it would be if
 * the user typed it into a program that read and discarded it.
 *
 * Input that the user typed before the exchange has already been through the
 * terminal's line discipline: it was echoed, and backspaces and the like
 * have done their work on any complete line. (Switching to raw mode does not
 * discard it: Node's `setRawMode()` uses `TCSADRAIN`, which waits for output
 * to drain but leaves input alone.) Input that arrives _during_ the exchange
 * gets none of that: it is not echoed, and its editing keys and end-of-file
 * character arrive as ordinary bytes. The exchange is short when the
 * terminal answers (a round trip), so this matters little in practice. A
 * partial line typed before the exchange is delivered as typed so far, and
 * the user cannot edit it from then on.
 */
export class TerminalQuery {
  //
  // Static members
  //

  /** @type {string} The terminal device. */
  static DEVICE = '/dev/tty';

  /**
   * @type {number} How long to wait for the exchange to end, in
   * milliseconds. Since the DA1 sentinel ends the exchange as soon as the
   * terminal has answered everything it is going to answer (see
   * {@link TerminalReply}), this is spent in full only on a terminal that
   * answers nothing at all, and otherwise bounds a slow round trip. So it is
   * long enough for a slow remote connection, and short enough that a run
   * on a silent terminal is merely sluggish. (On such a terminal,
   * a `colorMode` of `@light` or `@dark` skips the exchange entirely.)
   */
  static TIMEOUT_MSEC = 1000;

  /**
   * @type {number} The first pause between empty reads, in milliseconds;
   * each further one doubles it, up to {@link TerminalQuery.MAX_WAIT_MSEC}.
   */
  static INITIAL_WAIT_MSEC = 1;

  /** @type {number} The longest pause between empty reads, in milliseconds. */
  static MAX_WAIT_MSEC = 10;

  /** @type {Uint8Array} An empty array of bytes. */
  static #EMPTY = new Uint8Array(0);

  /** @type {Int32Array} A cell to wait on, for the pauses. */
  static #waitCell = new Int32Array(new SharedArrayBuffer(4));

  /**
   * Indicates whether the process has a controlling terminal: whether
   * {@link TerminalQuery.DEVICE} can be opened as {@link #queryBackground}
   * opens it, which is the exchange's own first step. (A process with no
   * controlling terminal, such as one started by a daemon, or with
   * `setsid`, gets `ENXIO` here.) The device is closed again at once.
   *
   * @returns {boolean} The answer.
   */
  static isPresent() {
    const fd = TerminalQuery.#openElseNull();

    if (fd === null) {
      return false;
    }

    try {
      nodeFs.closeSync(fd);
    } catch {
      // Nothing to be done about it.
    }

    return true;
  }

  /**
   * Asks the controlling terminal for its background color, keeping any of
   * the user's input that the exchange read, for stdin if stdin is the
   * terminal.
   *
   * @returns {QueryResult} The color, and input for stdin.
   */
  static queryBackground() {
    const fd = TerminalQuery.#openElseNull();

    if (fd === null) {
      return { color: null, stdinInput: TerminalQuery.#EMPTY };
    }

    let stream = null;
    let bytes  = TerminalQuery.#EMPTY;

    try {
      stream = new nodeTty.ReadStream(fd);
      stream.setRawMode(true);
      nodeFs.writeSync(fd, TerminalReply.QUERY);
      bytes = TerminalQuery.#readReplies(fd);
    } catch {
      // We still sort whatever was read before the failure, below.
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
        nodeFs.closeSync(fd);
      } catch {
        // The stream may have owned the descriptor.
      }
    }

    const { color, input } = TerminalReply.scan(bytes);
    const forStdin         = TerminalQuery.#stdinIsTerminal();

    return { color, stdinInput: forStdin ? input : TerminalQuery.#EMPTY };
  }

  /**
   * Opens {@link TerminalQuery.DEVICE} for the exchange: to read and write,
   * non-blocking, and without making it the controlling terminal.
   *
   * @returns {?number} The descriptor, or `null` if it cannot be opened.
   */
  static #openElseNull() {
    try {
      return nodeFs.openSync(TerminalQuery.DEVICE,
        nodeFs.constants.O_RDWR | nodeFs.constants.O_NONBLOCK
          | nodeFs.constants.O_NOCTTY);
    } catch {
      return null;
    }
  }

  /**
   * Reads the terminal until the exchange is complete (per
   * {@link TerminalReply.scan}) or the time is up, returning everything
   * read.
   *
   * @param {number} fd The terminal's descriptor, non-blocking.
   * @returns {Uint8Array} The bytes read, in order.
   */
  static #readReplies(fd) {
    const deadline = Date.now() + TerminalQuery.TIMEOUT_MSEC;
    const buffer   = new Uint8Array(256);
    const chunks   = [];
    let   waitMsec = TerminalQuery.INITIAL_WAIT_MSEC;

    while (Date.now() < deadline) {
      let count = 0;

      try {
        count = nodeFs.readSync(fd, buffer, 0, buffer.length, null);
      } catch (e) {
        if (e.code !== 'EAGAIN') {
          break;
        }
      }

      if (count > 0) {
        chunks.push(buffer.slice(0, count));
        // We rescan every chunk together with the earlier ones, since a
        // reply can be split across reads. The total is small.
        if (TerminalReply.scan(TerminalQuery.#concat(chunks)).complete) {
          break;
        }
        continue;
      }

      Atomics.wait(TerminalQuery.#waitCell, 0, 0, waitMsec);
      waitMsec = Math.min(waitMsec * 2, TerminalQuery.MAX_WAIT_MSEC);
    }

    return TerminalQuery.#concat(chunks);
  }

  /**
   * Concatenates arrays of bytes.
   *
   * @param {Array<Uint8Array>} chunks The arrays.
   * @returns {Uint8Array} Their concatenation, a new array.
   */
  static #concat(chunks) {
    const result = new Uint8Array(
      chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let   offset = 0;

    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }

    return result;
  }

  /**
   * Tells whether stdin is the terminal that {@link TerminalQuery.DEVICE}
   * reaches, so that input read from the one belongs to the other.
   *
   * The direct comparison does not work: a descriptor opened on `/dev/tty`
   * describes (to `fstat()`) the `/dev/tty` node itself, an indirection to
   * "this process's controlling terminal," not the device behind it, and
   * nothing portable that Node offers names the device behind it. So stdin
   * is taken to be the controlling terminal whenever it is a terminal, as it
   * is for a program run from a shell. Only a stdin which is some other
   * terminal than the controlling one fools this, which is exotic enough to
   * ignore: what was typed at the controlling terminal is then read as if
   * from stdin.
   *
   * @returns {boolean} Whether stdin is the terminal.
   */
  static #stdinIsTerminal() {
    return nodeTty.isatty(0);
  }

  static {
    Object.freeze(this);
  }
}
