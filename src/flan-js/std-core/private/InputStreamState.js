import { FabricBlob } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

/**
 * @typedef {{ read: (buffer: Uint8Array) => number, close?: () => void,
 * isTerminal?: boolean, closed?: boolean, path?: string }} ByteSource Where an
 * input stream's bytes come from, which whatever makes the stream supplies:
 * `read()` reads some bytes into the buffer, waiting until there are some, and
 * gives how many, `0` meaning the input has ended; and, optionally, `close()`
 * closes it, when the program closes the stream. (A host's open input, such as
 * a tool's `openSource()` gives, is one.) A `read()` which throws, as a host's
 * does for an I/O error, fails the stream's read with a runtime error which
 * gives the `code` of what it threw, if it has one: the host's error code, such
 * as `EIO`. And optionally, `isTerminal`, the host's fact of whether the bytes
 * come from a terminal (absent meaning not); `path`, the path of the file which
 * they come from, if they come from one which a program opened; and `closed`,
 * whether whatever made the source has closed it, as a tool closes stdin once
 * it has read it itself, which may become `true` (and then stays so) as the
 * program runs: from then on, the stream is closed, and a read of it is an
 * error (absent meaning never).
 */

/**
 * The mutable state of a plain input stream, held apart from
 * `FabricInputStream` so that every stream remade in another vat for the same
 * underlying stream (see `VatSides`) shares one source, one byte buffer, and
 * one closed state.
 *
 * Plain streams read only bytes: rewinding, line and column counting, and
 * format reading live outside this class (in `RewindableState` and
 * `@this/std-builtins`).
 *
 * Invariants:
 *
 * * `0 <= #start <= #end <= #buffer.length`.
 * * `#available` (`#end - #start`) is the count of bytes read from `#source`
 *   and not yet handed out.
 */
export class InputStreamState {
  /** @type {ByteSource} Where the bytes come from. */
  #source;

  /**
   * @type {?string} What the locations of text read from the source name it by,
   * or `null` for the name of the stream which it is read from.
   */
  #sourceName;

  /**
   * @type {Uint8Array} Where bytes read from the source are kept until they
   * are handed out: those from {@link #start} up to {@link #end}. It grows by
   * doubling, so that reading a long input costs time in proportion to it.
   */
  #buffer;

  /** @type {number} Where the bytes not yet handed out start. */
  #start = 0;

  /** @type {number} Where the bytes read so far end. */
  #end = 0;

  /** @type {boolean} Whether the source has reported the end of its input. */
  #ended = false;

  /** @type {boolean} Whether the program has closed the stream. */
  #closed = false;

  /**
   * Constructs an instance.
   *
   * @param {ByteSource} source Where the bytes come from.
   * @param {?string} [sourceName] What the locations of text read from it name
   *   it by, or `null` for the stream's name.
   */
  constructor(source, sourceName = null) {
    if (typeof source?.read !== 'function') {
      throw FlanArgError.mustBe('source', 'ByteSource');
    } else if ((sourceName !== null) && (typeof sourceName !== 'string')) {
      throw FlanArgError.mustBe('sourceName', '?string');
    }

    this.#source     = source;
    this.#sourceName = sourceName;
    this.#buffer     = InputStreamState.#EMPTY_BUFFER;
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the stream is closed: by the program (or the
   * host, at the end of a program), or by whatever made its source, for which
   * the source's `closed` is `true`.
   */
  get closed() {
    return this.#closed || (this.#source.closed === true);
  }

  /**
   * @returns {boolean} Whether the stream's bytes come from a terminal, as
   * the host gives it (`false` if the host does not give it).
   */
  get isTerminal() {
    return this.#source.isTerminal === true;
  }

  /** @returns {ByteSource} Where the stream's bytes come from. */
  get source() {
    return this.#source;
  }

  /**
   * @returns {?string} What the locations of text read from the source name it
   * by, or `null` for the name of the stream which it is read from.
   */
  get sourceName() {
    return this.#sourceName;
  }

  /**
   * Checks that the stream is open.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @throws {FlanRuntimeError} Thrown if it is closed.
   */
  checkOpen(path) {
    if (this.closed) {
      throw FlanRuntimeError.streamClosed(path, true);
    }
  }

  /**
   * Closes the stream: what was read but not handed out is let go of, and the
   * source is closed, if it can be. Closing a closed stream does nothing.
   */
  close() {
    if (!this.closed) {
      this.#closed = true;
      this.#buffer = InputStreamState.#EMPTY_BUFFER;
      this.#start  = 0;
      this.#end    = 0;
      this.#source.close?.();
    }
  }

  /**
   * Reads the rest of the input as a `blob`.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {FabricBlob} The bytes, possibly none.
   * @throws {FlanRuntimeError} Thrown if there are more than a `blob` may have,
   *   as soon as that many are read.
   */
  readAll(path) {
    this.checkOpen(path);
    this.#fill(FabricBlob.MAX_LENGTH + 1, path);

    return this.#take(this.#available);
  }

  /**
   * Reads the next byte.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?number} The byte (`0` through `255`), or `null` at the end of
   *   the input.
   */
  readByte(path) {
    this.checkOpen(path);
    if (!this.#fill(1, path)) {
      return null;
    }

    const byte = this.#buffer[this.#start];

    this.#start++;

    return byte;
  }

  /**
   * Reads up to a positive count of bytes, fewer only at the end of the
   * input. The caller has checked that the stream is open and `limit > 0`.
   *
   * @param {number} limit The positive count of bytes wanted.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?FabricBlob} The bytes, or `null` if the input has already
   *   ended.
   * @throws {FlanRuntimeError} Thrown if there are more than a `blob` may have,
   *   as soon as that many are read.
   */
  readBytes(limit, path) {
    this.#fill(Math.min(limit, FabricBlob.MAX_LENGTH + 1), path);

    if (this.#available === 0) {
      return null;
    }

    return this.#take(Math.min(limit, this.#available));
  }

  /**
   * Reads some bytes into a buffer without waiting for more than one
   * underlying read: takes what is already buffered, or performs at most one
   * read from the source if the buffer is empty.
   *
   * @param {Uint8Array} buffer The buffer to write bytes into.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {number} The number of bytes written (`0` at the end of the
   *   input, or if `buffer` is empty).
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   */
  readSome(buffer, path) {
    this.checkOpen(path);

    if (buffer.length === 0) {
      return 0;
    }

    if ((this.#available === 0)
        && (buffer.length >= InputStreamState.#BLOCK_SIZE)) {
      if (this.#ended) {
        return 0;
      }

      const got = this.#readFromSource(buffer, path);

      if (got === 0) {
        this.#ended = true;
      }

      return got;
    }

    if ((this.#available === 0) && !this.#fill(1, path)) {
      return 0;
    }

    const count = Math.min(this.#available, buffer.length);

    buffer.set(this.#bytesAt(0, count), 0);
    this.#start += count;

    return count;
  }

  /**
   * Reads some bytes as a `blob` without waiting for more than one underlying
   * read: takes what is already buffered (up to `limit`), or performs at most
   * one read from the source if the buffer is empty. The caller has checked
   * that the stream is open and `limit > 0`.
   *
   * @param {number} limit The positive maximum count of bytes wanted.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?FabricBlob} At least one byte and at most `limit` bytes, or
   *   `null` (`void`) at the end of the input.
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
   */
  readSomeBlob(limit, path) {
    if ((this.#available === 0) && !this.#fill(1, path)) {
      return null;
    }

    return this.#take(Math.min(limit, this.#available));
  }

  /**
   * @returns {number} How many bytes are read and not yet handed out.
   */
  get #available() {
    return this.#end - this.#start;
  }

  /**
   * Gets a view of part of the bytes not yet handed out, counting from the
   * first of them.
   *
   * @param {number} from Where it starts.
   * @param {number} to Where it ends.
   * @returns {Uint8Array} The bytes.
   */
  #bytesAt(from, to) {
    return this.#buffer.subarray(this.#start + from, this.#start + to);
  }

  /**
   * Reads from the source until at least a count of bytes are available, or
   * the input ends.
   *
   * @param {number} count The count wanted.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {boolean} Whether that many are available.
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
   */
  #fill(count, path) {
    while (this.#available < count) {
      if (this.#ended) {
        return false;
      }

      const size = InputStreamState.#BLOCK_SIZE;

      this.#makeRoom(size);

      const into = this.#buffer.subarray(this.#end, this.#end + size);
      const got  = this.#readFromSource(into, path);

      if (got === 0) {
        this.#ended = true;
        return false;
      }

      this.#end += got;
    }

    return true;
  }

  /**
   * Makes sure the buffer has room for a count of bytes after those it keeps,
   * moving them to its start or growing it as need be.
   *
   * @param {number} count The count.
   */
  #makeRoom(count) {
    if ((this.#end + count) <= this.#buffer.length) {
      return;
    }

    const available = this.#available;

    if (available === 0) {
      const buffer = (count <= this.#buffer.length)
        ? this.#buffer
        : new Uint8Array(Math.max(count, this.#buffer.length * 2));

      this.#buffer = buffer;
      this.#start  = 0;
      this.#end    = 0;
      return;
    }

    const needed = available + count;
    const buffer = ((needed <= this.#buffer.length)
        && (this.#start >= available))
      ? this.#buffer
      : new Uint8Array(Math.max(needed, this.#buffer.length * 2));

    buffer.set(this.#buffer.subarray(this.#start, this.#end), 0);

    this.#buffer = buffer;
    this.#start  = 0;
    this.#end    = available;
  }

  /**
   * Performs one read from `#source`, making a failure of the host's the error
   * of a stream's read.
   *
   * @param {Uint8Array} into Destination buffer.
   * @param {?string} path Stream name for errors, or `null`.
   * @returns {number} Bytes read (`0` at EOF).
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
   */
  #readFromSource(into, path) {
    try {
      return this.#source.read(into);
    } catch (e) {
      if ((/** @type {*} */ (e))?.code === 'ERR_SCRIPT_EXECUTION_INTERRUPTED') {
        throw e;
      }

      const file = this.#source.path ?? null;

      throw FlanRuntimeError.ioFailureOf('read', e,
        (file === null) ? { objectName: path } : { path: file });
    }
  }

  /**
   * Takes a count of the bytes not yet handed out as a `blob`, copying them
   * so that the buffer can be reused without changing the `blob`.
   *
   * @param {number} count The count, at most {@link #available}.
   * @returns {FabricBlob} The bytes.
   * @throws {FlanRuntimeError} Thrown if that is more than a `blob` may have.
   */
  #take(count) {
    FabricBlob.checkLength(count);

    const bytes = this.#buffer.slice(this.#start, this.#start + count);
    const blob  = new FabricBlob(bytes);

    this.#start += count;

    return blob;
  }

  //
  // Static members
  //

  /** @type {number} How many bytes each read from the source asks for. */
  static #BLOCK_SIZE = 65536;

  /** @type {Uint8Array} Shared empty buffer used initially and after close. */
  static #EMPTY_BUFFER = new Uint8Array(0);

  static {
    Object.freeze(this);
  }
}
