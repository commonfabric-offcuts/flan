import * as fs from 'node:fs';
import process from 'node:process';
import * as tty from 'node:tty';

import { FlanRuntimeError } from '@this/error';

import { SyncIoUtil } from '#p/SyncIoUtil';
import { TerminalQuery } from '#x/TerminalQuery';

/**
 * @typedef {object} OpenInput An input a tool reads, as its `openSource`
 *   gives one.
 * @property {(buffer: Uint8Array) => number} read Reads some bytes into the
 *   buffer, giving how many; `0` at the end. A read which fails throws an
 *   `Error` whose message is the host's error code (such as `EIO`), so the
 *   tools report it in the same words wherever they run.
 * @property {() => void} close Closes the input.
 */

/**
 * @typedef {object} OpenOutput A file a tool writes, as its `openOutput`
 *   gives one.
 * @property {(text: string) => void} write Writes text.
 * @property {(bytes: Uint8Array) => void} writeBytes Writes bytes as they
 *   are.
 * @property {() => void} close Closes the file.
 * @property {boolean} isTTY Whether the file is a terminal.
 * @property {?number} columns The terminal's width, or `null`.
 * @property {() => ?{ r: number, g: number, b: number }} queryBackground Asks
 *   the terminal for its background color.
 */

/**
 * The Node side of a command-line tool: what a tool's `bin/` entry hands its
 * `run()` (the real stdout and stderr, files, terminal facts, and version),
 * read and written directly and synchronously.
 *
 * Node only, as is all of `@this/cli-node`; only a `bin/` entry makes an
 * instance. The tools' `run()`s take their I/O as arguments and never need
 * one, which is how they run anywhere, including in a browser's tests.
 *
 * Output goes out synchronously and whole, pausing while a non-blocking pipe
 * is full; a reader that has gone away (`EPIPE`) ends the process quietly.
 * Input is read the same way. When the terminal background query reads the
 * user's typing on stdin's behalf (stdin being the terminal), stdin delivers
 * that first.
 */
export class NodeIo {
  /** @type {Int32Array} A cell to wait on, for {@link #pause}. */
  #waitCell = new Int32Array(new SharedArrayBuffer(4));

  /** @type {TextEncoder} The encoder for {@link #write}. */
  #encoder = new TextEncoder();

  /**
   * @type {Uint8Array} Where {@link #write} encodes text: three bytes per
   * UTF-16 code unit of a whole batch, at most, and reused.
   */
  #writeBuffer;

  /**
   * @type {Uint8Array} Input the terminal query read on stdin's behalf, not
   * yet delivered.
   */
  #stdinPending = new Uint8Array(0);

  /**
   * Constructs an instance.
   *
   * @param {number} batchSize The largest batch of text the tool writes at
   *   once, in UTF-16 code units (the tool's `OUTPUT_BUFFER_SIZE`).
   */
  constructor(batchSize) {
    this.#writeBuffer = new Uint8Array(batchSize * 3);
    this.write        = this.write.bind(this);
    this.writeBytes   = this.writeBytes.bind(this);
    this.openSource   = this.openSource.bind(this);
    this.openOutput   = this.openOutput.bind(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {{ argv: Array<string>, env: object, isTTY: boolean,
   *   columns: ?number, stderrIsTTY: boolean, stderrColumns: ?number,
   *   stdinIsTTY: boolean }} What the tool's `run()` takes about its
   *   invocation and its standard streams. `argv` starts at the program
   *   (the script, or the standalone binary).
   */
  get facts() {
    const isTTY       = tty.isatty(1);
    const stderrIsTTY = tty.isatty(2);

    return {
      argv:          process.argv.slice(1),
      env:           process.env,
      isTTY,
      columns:       isTTY ? (process.stdout.columns ?? null) : null,
      stderrIsTTY,
      stderrColumns: stderrIsTTY ? (process.stderr.columns ?? null) : null,
      stdinIsTTY:    tty.isatty(0)
    };
  }

  /**
   * @returns {Array<string>} The tool's arguments: those after the program.
   */
  get args() {
    return process.argv.slice(2);
  }

  /**
   * @returns {{ isPresent: () => boolean, queryBackground: () => ?{ r:
   *   number, g: number, b: number } }} The controlling terminal, as a
   *   program's terminal object reaches it (see `@this/std-core`'s
   *   `FabricTerminal`): `isPresent()`, whether there is one (whether
   *   `/dev/tty` can be opened); and `queryBackground()`, which asks it for
   *   its background color on behalf of no output in particular, keeping
   *   input the exchange read for stdin if stdin is a terminal.
   */
  get terminal() {
    return Object.freeze({
      isPresent:       () => TerminalQuery.isPresent(),
      queryBackground: () => this.queryBackground(0)
    });
  }

  /**
   * Exits the process.
   *
   * @param {number} status The exit status.
   */
  exit(status) {
    process.exit(status);
  }

  /**
   * Opens a file to read, or stdin for `-`.
   *
   * @param {string} path The path.
   * @returns {OpenInput} The open input.
   * @throws {FlanRuntimeError} Thrown if it cannot be opened, saying so
   *   with the host's error code (`Cannot open file: ENOENT.`).
   */
  openSource(path) {
    let fd;

    try {
      fd = (path === '-') ? 0 : fs.openSync(path, 'r');
    } catch (e) {
      throw NodeIo.#openFailureOf(e);
    }

    const asStdin = (fd === 0) || this.#isStdinTerminal(fd);

    return {
      read: (buffer) => {
        try {
          return asStdin
            ? this.#readStdin(fd, buffer)
            : this.#readSome(fd, buffer);
        } catch (e) {
          throw NodeIo.#readFailureOf(e);
        }
      },
      close: () => {
        if (fd !== 0) {
          fs.closeSync(fd);
        }
      }
    };
  }

  /**
   * Opens a file to write.
   *
   * @param {string} path The path.
   * @param {boolean} append Whether to append rather than truncate.
   * @returns {OpenOutput} The open output.
   * @throws {FlanRuntimeError} Thrown if it cannot be opened, saying so
   *   with the host's error code (`Cannot open file: ENOENT.`).
   */
  openOutput(path, append) {
    let fd;

    try {
      fd = fs.openSync(path, append ? 'a' : 'w');
    } catch (e) {
      throw NodeIo.#openFailureOf(e);
    }

    const stream = tty.isatty(fd) ? new tty.WriteStream(fd) : null;

    return {
      write:           (text) => this.write(fd, text),
      writeBytes:      (bytes) => this.writeBytes(fd, bytes),
      close:           () => fs.closeSync(fd),
      isTTY:           stream !== null,
      columns:         stream?.columns ?? null,
      queryBackground: () => this.queryBackground(fd)
    };
  }

  /**
   * Asks the controlling terminal for its background color, for an output
   * on the given descriptor. Input the exchange read on stdin's behalf is
   * kept for stdin to deliver first.
   *
   * @param {number} outputFd The output's descriptor, or stdin's (`0`) for
   *   a query on behalf of no output (see `TerminalQuery`).
   * @returns {?{ r: number, g: number, b: number }} The color, or `null`.
   */
  queryBackground(outputFd) {
    const { color, stdinInput } = TerminalQuery.queryBackground(outputFd);

    if (stdinInput.length !== 0) {
      const pending = this.#stdinPending;
      const joined  = new Uint8Array(pending.length + stdinInput.length);

      joined.set(pending, 0);
      joined.set(stdinInput, pending.length);
      this.#stdinPending = joined;
    }

    return color;
  }

  /**
   * Gets a tool's version: the one a standalone build defined, or else its
   * package manifest's.
   *
   * @param {*} defined The version the standalone build defines (the
   *   tool's `*_VERSION`), or anything else if none.
   * @param {object} manifestUrl The tool's `package.json`, as a `URL`.
   * @returns {string} The version.
   */
  versionOf(defined, manifestUrl) {
    if (typeof defined === 'string') {
      return defined;
    }

    return JSON.parse(fs.readFileSync(manifestUrl, 'utf-8')).version;
  }

  /**
   * Writes text to a descriptor, synchronously and all of it. If the reader
   * has gone away (`EPIPE`), exits quietly.
   *
   * @param {number} fd The descriptor.
   * @param {string} text The text.
   */
  write(fd, text) {
    const writeOnce = (bytes, offset, length) =>
      fs.writeSync(fd, bytes, offset, length);
    const pause = (msec) => this.#pause(msec);

    try {
      // `encodeInto()` encodes as much as fits, never half of a surrogate
      // pair, and returns how much of the text that was.
      for (let rest = text; rest !== '';) {
        const { read, written } =
          this.#encoder.encodeInto(rest, this.#writeBuffer);

        SyncIoUtil.writeAll(
          this.#writeBuffer.subarray(0, written), writeOnce, pause);
        rest = rest.slice(read);
      }
    } catch (e) {
      if (/** @type {*} */ (e).code === 'EPIPE') {
        process.exit(0);
      }
      throw e;
    }
  }

  /**
   * Writes bytes to a descriptor, as they are, synchronously and all of
   * them. If the reader has gone away (`EPIPE`), exits quietly.
   *
   * @param {number} fd The descriptor.
   * @param {Uint8Array} bytes The bytes.
   */
  writeBytes(fd, bytes) {
    const writeOnce = (b, offset, length) =>
      fs.writeSync(fd, b, offset, length);
    const pause = (msec) => this.#pause(msec);

    try {
      SyncIoUtil.writeAll(bytes, writeOnce, pause);
    } catch (e) {
      if (/** @type {*} */ (e).code === 'EPIPE') {
        process.exit(0);
      }
      throw e;
    }
  }

  /**
   * Tells whether a descriptor is the same terminal as stdin, for an input
   * named by path that is the terminal stdin reads.
   *
   * @param {number} fd The descriptor.
   * @returns {boolean} Whether it is.
   */
  #isStdinTerminal(fd) {
    try {
      if (!tty.isatty(0) || !tty.isatty(fd)) {
        return false;
      }

      const stdinStat = fs.fstatSync(0);
      const fdStat    = fs.fstatSync(fd);

      return stdinStat.isCharacterDevice() && (stdinStat.rdev === fdStat.rdev);
    } catch {
      return false;
    }
  }

  /**
   * Pauses, for {@link SyncIoUtil}'s retries.
   *
   * @param {number} msec How long, in milliseconds.
   */
  #pause(msec) {
    Atomics.wait(this.#waitCell, 0, 0, msec);
  }

  /**
   * Reads stdin, delivering first what the terminal query kept.
   *
   * @param {number} fd The descriptor.
   * @param {Uint8Array} buffer Where to read to.
   * @returns {number} How many bytes.
   */
  #readStdin(fd, buffer) {
    const pending = this.#stdinPending;

    if ((pending.length === 0) || (buffer.length === 0)) {
      return this.#readSome(fd, buffer);
    }

    const count = Math.min(buffer.length, pending.length);

    buffer.set(pending.subarray(0, count));
    this.#stdinPending = pending.subarray(count);

    return count;
  }

  /**
   * Reads some bytes, pausing while a non-blocking input has none yet.
   *
   * @param {number} fd The descriptor.
   * @param {Uint8Array} buffer Where to read to.
   * @returns {number} How many bytes.
   */
  #readSome(fd, buffer) {
    return SyncIoUtil.readSome(
      () => fs.readSync(fd, buffer, 0, buffer.length, null),
      (msec) => this.#pause(msec));
  }

  //
  // Static members
  //

  /**
   * Gets the error a failed read is reported as: for a host error with a
   * code (Node's system errors have one, a POSIX name such as `EIO`, or
   * `UNKNOWN`), an `Error` whose message is that code alone, rather than
   * Node's wording; anything else, which is not a failure of the input
   * itself, as it is.
   *
   * @param {*} error What the read threw.
   * @returns {*} What to throw instead.
   */
  static #readFailureOf(error) {
    const code = error?.code;

    return (typeof code === 'string') ? new Error(code) : error;
  }

  /**
   * Gives the error to report for a file which could not be opened: the
   * tools' message with the host's error code (such as `ENOENT`), if it gave
   * one, and without it otherwise. A failure of the engine is given as it is.
   *
   * @param {*} error The error opening threw.
   * @returns {*} The error to throw.
   */
  static #openFailureOf(error) {
    if (FlanRuntimeError.isEngineError(error)) {
      return error;
    }

    const code = error?.code;

    return FlanRuntimeError.cannotOpenFile(
      (typeof code === 'string') ? code : null);
  }

  static {
    Object.freeze(this);
  }
}
