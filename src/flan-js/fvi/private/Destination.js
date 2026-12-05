/**
 * Where a run of `fvi` writes its results: stdout, or the file named by
 * `--write-to` or `--append-to`, opened through the I/O environment; with the
 * facts about it that decide how results are written: whether it is a
 * terminal, the terminal's width, and the terminal's background color.
 */
export class Destination {
  /** @type {(text: string) => void} Function that writes text to it. */
  #write;

  /**
   * @type {?(bytes: Uint8Array) => void} Function that writes bytes to it,
   * as they are, or `null` if there is no way to.
   */
  #writeBytes;

  /** @type {() => void} Function that closes it. */
  #close;

  /** @type {boolean} Whether it is a terminal. */
  #isTTY;

  /**
   * @type {?number} The terminal's column count, or `null` if it is not a
   * terminal or does not report one.
   */
  #columns;

  /**
   * @type {() => ?{ r: number, g: number, b: number }} Function that asks
   * the terminal for its background color, returning `null` for no answer.
   */
  #queryBackground;

  /**
   * Constructs an instance. Use {@link Destination.open}, which makes one.
   *
   * @param {object} parts The parts, as named by the fields: `write`,
   *   `writeBytes` (optional), `close`, `isTTY`, `columns`, and
   *   `queryBackground`.
   */
  constructor(parts) {
    const {
      write, writeBytes = null, close, isTTY, columns, queryBackground
    } = parts;

    this.#write           = write;
    this.#writeBytes      = writeBytes;
    this.#close           = close;
    this.#isTTY           = isTTY;
    this.#columns         = columns;
    this.#queryBackground = queryBackground;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?number} The terminal's column count, or `null` if it is not a
   * terminal or does not report one.
   */
  get columns() {
    return this.#columns;
  }

  /** @returns {boolean} Whether it is a terminal. */
  get isTTY() {
    return this.#isTTY;
  }

  /**
   * Closes it; for stdout, does nothing.
   */
  close() {
    this.#close();
  }

  /**
   * Asks the terminal for its background color. Called only when it is a
   * terminal.
   *
   * @returns {?{ r: number, g: number, b: number }} The color, or `null` if
   *   there was no usable answer.
   */
  queryBackground() {
    return this.#queryBackground();
  }

  /**
   * Writes text to it.
   *
   * @param {string} text The text.
   */
  write(text) {
    this.#write(text);
  }

  /**
   * Writes bytes, as they are, if there is a way to.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {boolean} Whether they were written: `false` if there is no
   *   way to write bytes here, and nothing was written.
   */
  writeBytes(bytes) {
    if (this.#writeBytes === null) {
      return false;
    }

    this.#writeBytes(bytes);
    return true;
  }

  //
  // Static members
  //

  /**
   * Opens a destination: stdout for the path `-`, and otherwise the file at
   * the path, through the I/O environment's `openOutput()`, for writing
   * (created if absent and emptied if present) or for appending (created if
   * absent, its contents kept).
   *
   * @param {object} io The I/O environment.
   * @param {string} path The path, or `-` for stdout.
   * @param {boolean} append Whether to append to the file, rather than empty
   *   it first.
   * @returns {Destination} The destination.
   * @throws {Error} Thrown (by `openOutput()`) if the file cannot be opened,
   *   with a message stating why.
   */
  static open(io, path, append) {
    const noAnswer = () => null;

    if (path === '-') {
      const isTTY = Boolean(io.isTTY);

      return new Destination({
        write:           (text) => io.write(1, text),
        writeBytes:      (typeof io.writeBytes === 'function')
          ? (bytes) => io.writeBytes(1, bytes)
          : null,
        close:           () => null,
        isTTY,
        columns:         isTTY ? (io.columns ?? null) : null,
        queryBackground: () => io.queryBackground?.() ?? null
      });
    }

    const opened = io.openOutput(path, append);
    const isTTY  = Boolean(opened.isTTY);

    return new Destination({
      write:           (text) => opened.write(text),
      writeBytes:      (typeof opened.writeBytes === 'function')
        ? (bytes) => opened.writeBytes(bytes)
        : null,
      close:           () => opened.close(),
      isTTY,
      columns:         isTTY ? (opened.columns ?? null) : null,
      queryBackground: (typeof opened.queryBackground === 'function')
        ? () => opened.queryBackground() ?? null
        : noAnswer
    });
  }

  static {
    Object.freeze(this);
  }
}
