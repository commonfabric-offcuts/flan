import * as nodeFs from 'node:fs';
import process from 'node:process';
import * as nodeTty from 'node:tty';

import { TerminalReply } from '@this/cli-common';

/**
 * @typedef {object} QueryResult What {@link TerminalQuery.queryBackground}
 *   learns.
 * @property {?{ r: number, g: number, b: number }} color The background color,
 *   or `null` if there was no usable answer.
 * @property {Uint8Array} input The user's input which the exchange read
 *   besides the replies, for whatever reads the terminal next
 *   ({@link TerminalQuery.readsTerminal}) to deliver before anything else.
 */

/**
 * @typedef {object} ExchangeResult What an exchange of
 *   {@link TerminalQuery.queryBackground} comes to.
 * @property {boolean} complete Whether the terminal has answered all of it.
 * @property {?{ r: number, g: number, b: number }} color The background color,
 *   as in {@link QueryResult}.
 * @property {Uint8Array} input The user's input, as in {@link QueryResult}.
 * @property {Array<string>} signals The names of the signals whose keys the
 *   user typed, in order.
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
 * restore it after, reply or no reply, to the settings it had: Node's
 * `setRawMode(false)` puts back those which the stream found when it was
 * first put in raw mode, so a terminal already in raw mode, as an
 * interactive session's is when it asks, stays so. Once they are back, we
 * read the terminal once more, without waiting. A terminal put back in line
 * mode on macOS marks the input it holds as still to be processed as lines
 * (the `PENDIN` flag), whether or not it holds any, until something reads
 * it; that read does, so the settings are left exactly as they were found.
 * What it reads, if anything, is the user's input, as below. Nothing here
 * ever reports a problem: a terminal that cannot be opened, does not answer
 * in time, or answers unintelligibly is simply no answer.
 *
 * An interactive session whose output is a terminal asks its own question
 * otherwise, through the input it reads its entries from
 * ({@link TerminalQuery.queryThrough}), and restores the terminal itself, also
 * for a signal. The rest of this is about the exchange anywhere else
 * ({@link TerminalQuery.queryBackground}).
 *
 * Where nothing listens for `SIGINT`, `SIGTERM`, or `SIGHUP`, which is
 * everywhere but in such a session, one which arrives during the exchange ends
 * the process before the exchange can restore the terminal. On `SIGINT` or
 * `SIGTERM`, Node's own handler puts the terminal back in line mode but leaves
 * `PENDIN` set, and the process dies by the signal (status 130 or 143); on
 * `SIGHUP`, for which Node has no such handler, the terminal stays in raw mode
 * (status 129). This is so even where the process was started with the signal
 * ignored, since Node gives it its default action as it starts. Nothing here
 * can act on such a signal. The exchange is synchronous, since it is asked for
 * in the middle of a run (as styles are resolved, or by a program), and Node
 * runs a JavaScript listener for a signal only from its event loop, which turns
 * only once the code which asked has returned to it; a worker thread sees no
 * signals, and Node can neither block signals nor set a terminal's flags
 * itself. Closing this would take doing the exchange in native code.
 *
 * ## The keys which send a signal
 *
 * In raw mode, `Ctrl-C`, `Ctrl-\`, and `Ctrl-Z` send no signal, but arrive as
 * bytes, and Node has no other mode to offer in which they would. So we do for
 * each what the terminal does in line mode. It ends the exchange; we restore
 * the terminal, and then send the signal ourselves, to all of our process group
 * (the terminal's foreground group, since we could not set the terminal's mode
 * otherwise). The process ends, or an interactive session interrupts the entry
 * which asked, or the process stops and, once it is started again, asks anew.
 * The keys are told by their usual bytes: Node cannot say whether the terminal
 * was set (with `stty`) to have others, or none.
 *
 * `Ctrl-Z` stops the process in the middle of synchronous code, where a
 * session's listeners for `SIGTERM` and `SIGHUP` cannot run. So from then until
 * we set the terminal's mode again, which stops the process anew if it is in
 * the background, those signals have their default action, and end the process
 * as they do any other stopped job. The terminal is as we found it meanwhile.
 * We leave the listeners alone at any other time, since taking one off drops a
 * signal which has arrived and which it has yet to hear of.
 *
 * One thing is Node's, and not to be mended here: it notes the settings of a
 * terminal among its standard streams as it starts, and puts them back as it
 * exits. For a job started in the background, those can be the ones with which
 * the shell edits its own command line.
 *
 * A session's own question is asked with its prompt to come, where these keys
 * are the line editor's, so there they are input like any other.
 *
 * ## The terminal's input during the exchange
 *
 * The replies arrive on the terminal's input queue, which also holds any
 * input the user has typed or pasted that no program has read yet. Reading
 * the replies reads that input too. It cannot be put back (there is no
 * portable way to push bytes into a terminal's input queue), so it is given
 * back with the answer, for whatever reads the terminal next
 * ({@link TerminalQuery.readsTerminal}). If nothing does, it is lost, just
 * as it would be if the user typed it into a program that read and
 * discarded it.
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

  /**
   * @type {number} How long to wait for a signal that we send ourselves to take
   * effect, in milliseconds: it can arrive after the call which sends it has
   * returned, and must not find us at the next thing. This passes in full only
   * where the signal does nothing, as `SIGTSTP` does in a process group which
   * no shell could start again.
   */
  static #SIGNAL_WAIT_MSEC = 100;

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
   * Asks the controlling terminal for its background color, handing over any of
   * the user's input that the exchange read, and sending the signal of any key
   * the user typed which is for one (see the class comment).
   *
   * The input is handed over before a signal is sent, since the signal may be
   * the end of the code which asked.
   *
   * @param {(input: Uint8Array) => void} keepInput Takes the user's input, if
   *   there is any.
   * @returns {?{ r: number, g: number, b: number }} The color, or `null` if
   *   there was no usable answer.
   */
  static queryBackground(keepInput) {
    let wasStopped = false;

    for (;;) {
      const { complete, color, input, signals } =
        TerminalQuery.#exchange(wasStopped);

      if (input.length !== 0) {
        keepInput(input);
      }

      wasStopped = signals.includes('SIGTSTP');
      TerminalQuery.#withListeners(!wasStopped, () => {
        for (const signal of signals) {
          process.kill(0, signal);
          Atomics.wait(
            TerminalQuery.#waitCell, 0, 0, TerminalQuery.#SIGNAL_WAIT_MSEC);
        }
      });

      if (complete || !wasStopped) {
        return color;
      }
    }
  }

  /**
   * Asks a terminal for its background color, as {@link #queryBackground}
   * does, but asynchronously and through streams of the caller's, so that the
   * caller's listeners for signals run in the meantime. The caller has put the
   * terminal in raw mode, and restores it.
   *
   * The input comes back whole. Where the time is up before the terminal has
   * answered all of it, that includes any part of a reply, so that a reader
   * which knows replies can tell what comes later as the rest of it.
   *
   * @param {import('node:stream').Readable} input Stream which reads the
   *   terminal. It is paused, after.
   * @param {import('node:stream').Writable} output Stream which writes to it.
   * @returns {Promise<QueryResult>} The color, and the user's input.
   */
  static queryThrough(input, output) {
    return new Promise((resolve) => {
      let bytes = TerminalQuery.#EMPTY;

      const finish = () => {
        const scanned = TerminalReply.scan(bytes);

        clearTimeout(timer);
        input.off('data', onData);
        input.off('end', finish);
        input.pause();
        resolve({
          color: scanned.color,
          input: scanned.complete ? scanned.input : bytes
        });
      };

      const onData = (/** @type {Uint8Array} */ chunk) => {
        bytes = TerminalQuery.#concat([bytes, chunk]);

        if (TerminalReply.scan(bytes).complete) {
          finish();
        }
      };

      const timer = setTimeout(finish, TerminalQuery.TIMEOUT_MSEC);

      input.on('data', onData);
      input.on('end', finish);
      output.write(TerminalReply.QUERY);
    });
  }

  /**
   * Reads the controlling terminal once, without waiting, and drops what it
   * reads: for a terminal just put back in line mode, by a process which is
   * about to end, so that its settings are left as they were found (see the
   * `PENDIN` flag, above).
   */
  static settle() {
    const fd = TerminalQuery.#openElseNull();

    if (fd !== null) {
      TerminalQuery.#readNow(fd);
      nodeFs.closeSync(fd);
    }
  }

  /**
   * Tells whether a descriptor reads the terminal that
   * {@link TerminalQuery.DEVICE} reaches, so that the user's input which
   * {@link #queryBackground} read from that terminal belongs to it: whether it
   * is open on that device itself, which is the controlling terminal; or it
   * is stdin, or the same device as stdin, stdin being a terminal.
   *
   * A descriptor open on `/dev/tty` describes (to `fstat()`) the `/dev/tty`
   * node itself, an indirection to "this process's controlling terminal,"
   * not the device behind it, so it is told by that node's own device number,
   * which `stat()` of the path gives. Nothing portable that Node offers names
   * the device behind it, though, so a stdin which is a terminal cannot be
   * compared with it, and is taken to be the controlling terminal, as it is
   * for a program run from a shell. Only a stdin which is some other terminal
   * than the controlling one fools this, which is exotic enough to ignore:
   * what was typed at the controlling terminal is then read as if from stdin.
   *
   * @param {number} fd The descriptor.
   * @returns {boolean} Whether it reads the controlling terminal.
   */
  static readsTerminal(fd) {
    try {
      if (!nodeTty.isatty(fd)) {
        return false;
      }

      const { rdev } = nodeFs.fstatSync(fd);

      return (nodeTty.isatty(0) && (rdev === nodeFs.fstatSync(0).rdev))
        || (rdev === nodeFs.statSync(TerminalQuery.DEVICE).rdev);
    } catch {
      return false;
    }
  }

  /**
   * Does one exchange with the controlling terminal, up to its end, or a key
   * which sends a signal, or the end of the time for it.
   *
   * @param {boolean} wasStopped Whether the process has just been stopped, so
   *   that it may be in the background.
   * @returns {ExchangeResult} What it came to.
   */
  static #exchange(wasStopped) {
    const fd = TerminalQuery.#openElseNull();

    if (fd === null) {
      return {
        complete: false,
        color:    null,
        input:    TerminalQuery.#EMPTY,
        signals:  []
      };
    }

    let stream = null;
    let bytes  = TerminalQuery.#EMPTY;

    try {
      const opened = new nodeTty.ReadStream(fd);

      stream = opened;
      TerminalQuery.#withListeners(
        !wasStopped, () => opened.setRawMode(true));
      nodeFs.writeSync(fd, TerminalReply.QUERY);
      bytes = TerminalQuery.#readReplies(fd);
    } catch {
      // We still sort whatever was read before the failure, below.
    } finally {
      if (stream !== null) {
        try {
          stream.setRawMode(false);
          bytes = TerminalQuery.#concat([bytes, TerminalQuery.#readNow(fd)]);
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

    const { signals, rest } = TerminalReply.takeSignalKeys(bytes);

    return { ...TerminalReply.scan(rest), signals };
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
   * Reads the terminal once, without waiting.
   *
   * @param {number} fd The terminal's descriptor, non-blocking.
   * @returns {Uint8Array} The bytes read, possibly none.
   */
  static #readNow(fd) {
    const buffer = new Uint8Array(256);

    try {
      const count = nodeFs.readSync(fd, buffer, 0, buffer.length, null);

      return buffer.slice(0, count);
    } catch {
      // `EAGAIN`, when there is nothing to read, or a failure: nothing read.
      return TerminalQuery.#EMPTY;
    }
  }

  /**
   * Reads the terminal until the exchange is complete (per
   * {@link TerminalReply.scan}), a key which sends a signal has been typed, or
   * the time is up, returning everything read.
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
        const { signals, rest } =
          TerminalReply.takeSignalKeys(TerminalQuery.#concat(chunks));

        if ((signals.length !== 0) || TerminalReply.scan(rest).complete) {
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
   * Runs a function with the process's listeners for `SIGTERM` and `SIGHUP`
   * as they are, or else with those signals having their default action
   * meanwhile (see the class comment).
   *
   * @param {boolean} keep Whether to keep the listeners.
   * @param {() => void} fn The function.
   */
  static #withListeners(keep, fn) {
    const names     = keep ? [] : ['SIGTERM', 'SIGHUP'];
    const listeners = names.flatMap((name) =>
      process.listeners(name).map((listener) => ({ name, listener })));

    for (const { name, listener } of listeners) {
      process.off(name, listener);
    }

    try {
      fn();
    } finally {
      for (const { name, listener } of listeners) {
        process.on(name, listener);
      }
    }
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

  static {
    Object.freeze(this);
  }
}
