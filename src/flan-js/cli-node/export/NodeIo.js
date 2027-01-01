import * as fs from 'node:fs';
import process from 'node:process';
import * as tty from 'node:tty';

import { LimitedFiles } from '@this/cli-common';
import { FlanRuntimeError } from '@this/error';

import { HostErrorCode } from '#p/HostErrorCode';
import { RealFiles } from '#p/RealFiles';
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
 * @property {(text: string) => void} write Writes text. A write which fails
 *   throws an `Error` whose message is the host's error code (such as
 *   `ENOSPC`), as a failed read does.
 * @property {(bytes: Uint8Array) => void} writeBytes Writes bytes as they
 *   are, failing as `write` does.
 * @property {() => void} close Closes the file.
 * @property {boolean} isTTY Whether the file is a terminal.
 * @property {?number} columns The terminal's width, or `null`.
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
 * is full, and input is read the same way. A read or a write which fails
 * throws an `Error` whose message is the host's error code, such as `EIO`, or
 * `EPIPE` for a write to a pipe whose reader has gone away: what a failure
 * means is the tool's to say. The user's typing which the terminal
 * background query reads is for whatever reads the controlling terminal
 * next: an input which reads that terminal (`TerminalQuery.readsTerminal()`)
 * delivers it first.
 */
export class NodeIo {
  /** @type {Int32Array} A cell to wait on, for {@link #pause}. */
  #waitCell = new Int32Array(new SharedArrayBuffer(4));

  /** @type {TextEncoder} The encoder for {@link #write}. */
  #encoder = new TextEncoder();

  /**
   * @type {Uint8Array} Where {@link #write} encodes text, reused. It is longer
   * than a batch, since the text which brings a batch to its size may go well
   * past it, and is written with the rest.
   */
  #writeBuffer;

  /**
   * @type {Uint8Array} Input the terminal query read from the controlling
   * terminal, not yet delivered.
   */
  #terminalPending = new Uint8Array(0);

  /**
   * Constructs an instance.
   *
   * @param {number} batchSize How much text the tool holds, in bytes of UTF-8,
   *   before it writes it as a batch (the tool's `OUTPUT_BUFFER_SIZE`).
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
   *   its background color, as {@link #queryBackground} does.
   */
  get terminal() {
    return Object.freeze({
      isPresent:       () => TerminalQuery.isPresent(),
      queryBackground: () => this.queryBackground()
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
   * Finds out what is at a path, opening nothing. A link is what it leads to.
   *
   * @param {string} path The path.
   * @returns {?('file'|'directory'|'other')} What it is: an ordinary file, a
   *   directory, or anything else; or `null` if there is nothing, or a part of
   *   the path before the last is not a directory.
   * @throws {FlanRuntimeError} Thrown if the host can't tell, saying so with
   *   the host's error code (`Cannot get file status: EACCES.`).
   */
  kindOf(path) {
    try {
      const stats = fs.statSync(path, { throwIfNoEntry: false });

      if (stats === undefined) {
        return null;
      }

      if (stats.isDirectory()) {
        return 'directory';
      }

      return stats.isFile() ? 'file' : 'other';
    } catch (e) {
      if (/** @type {*} */ (e).code === 'ENOTDIR') {
        return null;
      }

      throw NodeIo.#reachFailureOf(e, FlanRuntimeError.cannotGetFileStatus);
    }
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

    return this.#inputOver(fd);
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

    return this.#outputOver(fd);
  }

  /**
   * Asks the controlling terminal for its background color. The user's
   * input which the exchange read is kept for whatever reads that terminal
   * next to deliver first. A key typed meanwhile which sends a signal, such as
   * `Ctrl-C`, sends it (see `TerminalQuery`).
   *
   * @returns {?{ r: number, g: number, b: number }} The color, or `null`.
   */
  queryBackground() {
    return TerminalQuery.queryBackground((input) => {
      const pending = this.#terminalPending;
      const joined  = new Uint8Array(pending.length + input.length);

      joined.set(pending, 0);
      joined.set(input, pending.length);
      this.#terminalPending = joined;
    });
  }

  /**
   * Makes files which are limited to a directory, as a file opener's
   * `subDirectory()` does.
   *
   * @param {string} path The directory's path.
   * @param {boolean} followLinks Whether a link in the directory may lead out
   *   of it.
   * @returns {LimitedFiles} The files.
   * @throws {Error} Thrown if there is no directory at the path, with the
   *   host's error code as its `code`.
   */
  subDirectory(path, followLinks) {
    return LimitedFiles.subDirectoryOf({
      currentDirectory: () =>
        HostErrorCode.naming(() => RealFiles.currentDirectory()),
      entryAt:          (at) =>
        HostErrorCode.naming(() => RealFiles.entryAt(at)),
      identityOf:       (at) =>
        HostErrorCode.naming(() => RealFiles.identityOf(at)),
      realPathOf:       (at) =>
        HostErrorCode.naming(() => RealFiles.realPathOf(at)),
      openRealSource:   (at, isAllowed) => this.#inputOver(
        HostErrorCode.naming(() => RealFiles.openToRead(at, isAllowed))),
      openRealOutput:   (at, append, isAllowed) => this.#outputOver(
        HostErrorCode.naming(
          () => RealFiles.openToWrite(at, append, isAllowed)))
    }, path, followLinks);
  }

  /**
   * Takes the input which the terminal query read from the controlling
   * terminal and nothing has delivered yet, for a reader of that terminal
   * which does not read through {@link #openSource}: an interactive
   * session's line editor, which reads `process.stdin`. What it gives is not
   * delivered again.
   *
   * @returns {Uint8Array} The input, possibly empty.
   */
  takeTerminalInput() {
    const pending = this.#terminalPending;

    this.#terminalPending = new Uint8Array(0);

    return pending;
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
   * Writes text to a descriptor, synchronously and all of it.
   *
   * @param {number} fd The descriptor.
   * @param {string} text The text.
   * @throws {Error} Thrown if the write fails, with the host's error code as
   *   its message (see {@link #failureOf}): `EPIPE` if the reader has gone
   *   away.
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
      throw NodeIo.#failureOf(e);
    }
  }

  /**
   * Writes bytes to a descriptor, as they are, synchronously and all of
   * them.
   *
   * @param {number} fd The descriptor.
   * @param {Uint8Array} bytes The bytes.
   * @throws {Error} Thrown if the write fails, as for {@link #write}.
   */
  writeBytes(fd, bytes) {
    const writeOnce = (b, offset, length) =>
      fs.writeSync(fd, b, offset, length);
    const pause = (msec) => this.#pause(msec);

    try {
      SyncIoUtil.writeAll(bytes, writeOnce, pause);
    } catch (e) {
      throw NodeIo.#failureOf(e);
    }
  }

  /**
   * Makes the input over an open descriptor.
   *
   * @param {number} fd The descriptor.
   * @returns {OpenInput} The input. Closing it closes the descriptor, unless it
   *   is stdin's.
   */
  #inputOver(fd) {
    const fromTerminal = TerminalQuery.readsTerminal(fd);

    return {
      read: (buffer) => {
        try {
          return fromTerminal
            ? this.#readTerminal(fd, buffer)
            : this.#readSome(fd, buffer);
        } catch (e) {
          throw NodeIo.#failureOf(e);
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
   * Makes the output over an open descriptor.
   *
   * @param {number} fd The descriptor, which closing the output closes.
   * @returns {OpenOutput} The output.
   */
  #outputOver(fd) {
    const stream = tty.isatty(fd) ? new tty.WriteStream(fd) : null;

    return {
      write:      (text) => this.write(fd, text),
      writeBytes: (bytes) => this.writeBytes(fd, bytes),
      close:      () => fs.closeSync(fd),
      isTTY:      stream !== null,
      columns:    stream?.columns ?? null
    };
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
   * Reads an input which reads the controlling terminal, delivering first
   * what the terminal query kept.
   *
   * @param {number} fd The descriptor.
   * @param {Uint8Array} buffer Where to read to.
   * @returns {number} How many bytes.
   */
  #readTerminal(fd, buffer) {
    const pending = this.#terminalPending;

    if ((pending.length === 0) || (buffer.length === 0)) {
      return this.#readSome(fd, buffer);
    }

    const count = Math.min(buffer.length, pending.length);

    buffer.set(pending.subarray(0, count));
    this.#terminalPending = pending.subarray(count);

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
   * @type {string} Node's own code for a path which has a NUL in it, which it
   * finds without asking the host.
   */
  static #INVALID_ARG_CODE = 'ERR_INVALID_ARG_VALUE';

  /**
   * Gets the error a failed read or write is reported as: for a host error with
   * a code (see `HostErrorCode`), an `Error` whose message is that code alone,
   * rather than Node's wording; anything else, which is not a failure of the
   * input or the output itself, as it is.
   *
   * @param {*} error What the read or write threw.
   * @returns {*} What to throw instead.
   */
  static #failureOf(error) {
    const code = HostErrorCode.ofElseNull(error);

    return (code === null) ? error : new Error(code);
  }

  /**
   * Gives the error to report for a file which could not be opened, as {@link
   * #reachFailureOf} does.
   *
   * @param {*} error The error opening threw.
   * @returns {*} The error to throw.
   */
  static #openFailureOf(error) {
    return NodeIo.#reachFailureOf(error, FlanRuntimeError.cannotOpenFile);
  }

  /**
   * Gives the error to report for a path which could not be used: the tools'
   * message with the host's error code (such as `ENOENT`), if it gave one, and
   * without it otherwise. A failure of the engine is given as it is. A path
   * with a NUL in it is one which Node gives no host, so its own code for that
   * becomes the one which a host gives for an argument it cannot use.
   *
   * @param {*} error The error which Node threw.
   * @param {(code: ?string) => FlanRuntimeError} failureOf Function which makes
   *   the error, given the code, or `null` for none.
   * @returns {*} The error to throw.
   */
  static #reachFailureOf(error, failureOf) {
    if (FlanRuntimeError.isEngineError(error)) {
      return error;
    }

    return failureOf((error?.code === NodeIo.#INVALID_ARG_CODE)
      ? 'EINVAL'
      : HostErrorCode.ofElseNull(error));
  }

  static {
    Object.freeze(this);
  }
}
