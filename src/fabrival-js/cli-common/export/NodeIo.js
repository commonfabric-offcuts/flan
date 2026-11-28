import { SyncIoUtil } from '#x/SyncIoUtil';
import { TerminalQuery } from '#x/TerminalQuery';

/**
 * @typedef {object} OpenInput An input a tool reads, as its `openSource`
 *   gives one.
 * @property {(buffer: Uint8Array) => number} read Reads some bytes into the
 *   buffer, giving how many; `0` at the end.
 * @property {() => void} close Closes the input.
 */

/**
 * @typedef {object} OpenOutput A file a tool writes, as its `openOutput`
 *   gives one.
 * @property {(text: string) => void} write Writes text.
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
 * Under Node only. Its Node modules come from the host through
 * `process.getBuiltinModule()` when an instance is made, not by `import`, so
 * that this package loads anywhere: the tools' in-process paths, which take
 * their I/O as arguments and never make one of these, are tested in a browser
 * too. Only a `bin/` entry makes an instance.
 *
 * Output goes out synchronously and whole, pausing while a non-blocking pipe
 * is full; a reader that has gone away (`EPIPE`) ends the process quietly.
 * Input is read the same way. When the terminal background query reads the
 * user's typing on stdin's behalf (stdin being the terminal), stdin delivers
 * that first.
 */
export class NodeIo {
  /** @type {object} The `node:fs` module. */
  #fs;

  /** @type {object} The `node:tty` module. */
  #tty;

  /** @type {object} The Node `process`. */
  #process;

  /** @type {Int32Array} A cell to wait on, for {@link #pause}. */
  #waitCell = new Int32Array(new SharedArrayBuffer(4));

  /**
   * @type {{ encodeInto: (text: string, target: Uint8Array) =>
   *   { read: number, written: number } }} The encoder for {@link #write},
   * the host's.
   */
  #encoder;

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
    const proc = globalThis.process;

    this.#process     = proc;
    this.#fs          = proc.getBuiltinModule('node:fs');
    this.#tty         = proc.getBuiltinModule('node:tty');
    this.#encoder     = new (proc.getBuiltinModule('node:util').TextEncoder)();
    this.#writeBuffer = new Uint8Array(batchSize * 3);
    this.write        = this.write.bind(this);
    this.openSource   = this.openSource.bind(this);
    this.openOutput   = this.openOutput.bind(this);
  }

  /**
   * @returns {{ argv: Array<string>, env: object, isTTY: boolean,
   *   columns: ?number, stderrIsTTY: boolean, stderrColumns: ?number }} What
   *   the tool's `run()` takes about its invocation and its standard
   *   outputs. `argv` starts at the program (the script, or the standalone
   *   binary).
   */
  get facts() {
    const proc        = this.#process;
    const isTTY       = this.#tty.isatty(1);
    const stderrIsTTY = this.#tty.isatty(2);

    return {
      argv:          proc.argv.slice(1),
      env:           proc.env,
      isTTY,
      columns:       isTTY ? (proc.stdout.columns ?? null) : null,
      stderrIsTTY,
      stderrColumns: stderrIsTTY ? (proc.stderr.columns ?? null) : null
    };
  }

  /**
   * @returns {Array<string>} The tool's arguments: those after the program.
   */
  get args() {
    return this.#process.argv.slice(2);
  }

  /**
   * Exits the process.
   *
   * @param {number} status The exit status.
   */
  exit(status) {
    this.#process.exit(status);
  }

  /**
   * Opens a file to read, or stdin for `-`.
   *
   * @param {string} path The path.
   * @returns {OpenInput} The open input.
   * @throws {Error} Thrown, saying why, if it cannot be opened.
   */
  openSource(path) {
    let fd;

    try {
      fd = (path === '-') ? 0 : this.#fs.openSync(path, 'r');
    } catch {
      throw new Error('Cannot open file.');
    }

    const asStdin = (fd === 0) || this.#isStdinTerminal(fd);

    return {
      read: (buffer) => asStdin
        ? this.#readStdin(fd, buffer)
        : this.#readSome(fd, buffer),
      close: () => {
        if (fd !== 0) {
          this.#fs.closeSync(fd);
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
   * @throws {Error} Thrown, saying why, if it cannot be opened.
   */
  openOutput(path, append) {
    let fd;

    try {
      fd = this.#fs.openSync(path, append ? 'a' : 'w');
    } catch {
      throw new Error('Cannot open file.');
    }

    const stream = this.#tty.isatty(fd) ? new this.#tty.WriteStream(fd) : null;

    return {
      write:           (text) => this.write(fd, text),
      close:           () => this.#fs.closeSync(fd),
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
   * @param {number} outputFd The output's descriptor.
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

    return JSON.parse(this.#fs.readFileSync(manifestUrl, 'utf-8')).version;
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
      this.#fs.writeSync(fd, bytes, offset, length);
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
        this.#process.exit(0);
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
      if (!this.#tty.isatty(0) || !this.#tty.isatty(fd)) {
        return false;
      }

      const stdinStat = this.#fs.fstatSync(0);
      const fdStat    = this.#fs.fstatSync(fd);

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
      () => this.#fs.readSync(fd, buffer, 0, buffer.length, null),
      (msec) => this.#pause(msec));
  }

  static {
    Object.freeze(this);
  }
}
