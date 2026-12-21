import { StandardStreams } from '@this/cli-common';

/**
 * Where a run of `fvi` writes its results: stdout, or the file named by
 * `--write-to` or `--append-to`, opened through the I/O environment; with the
 * facts about it that decide how results are written: whether it is a
 * terminal, and the terminal's width. A write to it which fails is as
 * `StandardStreams` has it: for stdout, the end of the run if the reader is
 * gone, and otherwise, for stdout and for a file alike, the runtime error
 * `StreamWriteFailed`, named for it (`stdout`, or the file's path).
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
   * Constructs an instance. Use {@link Destination.open}, which makes one.
   *
   * @param {object} parts The parts, as named by the fields: `write`,
   *   `writeBytes` (optional), `close`, `isTTY`, and `columns`.
   */
  constructor(parts) {
    const { write, writeBytes = null, close, isTTY, columns } = parts;

    this.#write      = write;
    this.#writeBytes = writeBytes;
    this.#close      = close;
    this.#isTTY      = isTTY;
    this.#columns    = columns;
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
   * @param {StandardStreams} streams The run's writes to stdout and stderr,
   *   over the I/O environment, which has the facts about stdout and opens
   *   the file (`streams.io`).
   * @param {string} path The path, or `-` for stdout.
   * @param {boolean} append Whether to append to the file, rather than empty
   *   it first.
   * @returns {Destination} The destination.
   * @throws {Error} Thrown (by `openOutput()`) if the file cannot be opened,
   *   with a message stating why.
   */
  static open(streams, path, append) {
    const io = streams.io;

    if (path === '-') {
      const isTTY = Boolean(io.isTTY);

      // The output which the run holds back, written to stdout as it is.
      return new Destination({
        write:      (text) => streams.write(1, text),
        writeBytes: (typeof io.writeBytes === 'function')
          ? (bytes) => streams.writeBytes(1, bytes)
          : null,
        close:      () => null,
        isTTY,
        columns:    isTTY ? (io.columns ?? null) : null
      });
    }

    const opened = io.openOutput(path, append);
    const isTTY  = Boolean(opened.isTTY);

    return new Destination({
      write: (text) => {
        try {
          opened.write(text);
        } catch (e) {
          throw StandardStreams.writeFailureOf(path, e);
        }
      },
      writeBytes: (typeof opened.writeBytes === 'function')
        ? (bytes) => {
          try {
            opened.writeBytes(bytes);
          } catch (e) {
            throw StandardStreams.writeFailureOf(path, e);
          }
        }
        : null,
      close:      () => opened.close(),
      isTTY,
      columns:    isTTY ? (opened.columns ?? null) : null
    });
  }

  static {
    Object.freeze(this);
  }
}
