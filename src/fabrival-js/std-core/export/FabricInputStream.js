import { FabricBlob, FabricInt, FabricObject } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * @typedef {{ read: (buffer: Uint8Array) => number }} ByteSource Where an
 * input stream's bytes come from, which whatever makes the stream supplies:
 * `read()` reads some bytes into the buffer, waiting until there are some,
 * and gives how many, `0` meaning the input has ended. (A host's open
 * input, such as a tool's `openSource()` gives, is one.)
 */

/**
 * An input stream, per the manual's runtime chapter: an object which is a
 * place to read from, such as the standard input. It is a value of type
 * `object`, of the class which has the methods `readByte`, `readBytes`, and
 * `readAll`. Where the bytes come from is its source, which whatever made the
 * stream supplied. Every read waits until its bytes are there or the input
 * has ended, and the end of the input is no value.
 *
 * The stream reads from its source in blocks and keeps what it has read but
 * not yet handed out, so that every read starts where the last one stopped.
 */
export class FabricInputStream extends FabricObject {
  /** @type {ByteSource} Where the bytes come from. */
  #source;

  /**
   * @type {Uint8Array} Where bytes read from the source are kept until they
   * are handed out: those from {@link #start} up to {@link #end}. It grows by
   * doubling, so that reading a long input costs time in proportion to it.
   */
  #buffer = new Uint8Array(0);

  /** @type {number} Where the bytes not yet handed out start. */
  #start = 0;

  /** @type {number} Where the bytes read so far end. */
  #end = 0;

  /** @type {boolean} Whether the source has said its input has ended. */
  #ended = false;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The stream's `iota`.
   * @param {ByteSource} source Where the bytes come from.
   */
  constructor(iota, source) {
    super(iota);

    if (typeof source?.read !== 'function') {
      throw FabrivalArgumentError.mustBe('source', 'ByteSource');
    }

    this.#source = source;
  }

  //
  // Instance members
  //

  /**
   * Applies the model method `readAll`: reads the rest of the input.
   *
   * @returns {FabricBlob} The bytes, possibly none.
   */
  _model_readAll() {
    while (this.#fill(this.#available + 1)) {
      // Keep reading.
    }

    return this.#take(this.#available);
  }

  /**
   * Applies the model method `readByte`: reads the next byte.
   *
   * @returns {?FabricInt} The byte, or `null` (no value) at the end of the
   *   input.
   */
  _model_readByte() {
    if (!this.#fill(1)) {
      return null;
    }

    const byte = this.#buffer[this.#start];

    this.#start++;

    return FabricInt.from(byte);
  }

  /**
   * Applies the model method `readBytes`: reads up to a count of bytes,
   * fewer only at the end of the input. A count of `0` gives an empty
   * `blob` without reading.
   *
   * @param {BaseFabricValue} count The count, an `int` at least `0`.
   * @returns {?FabricBlob} The bytes, or `null` (no value) if the input has
   *   already ended.
   * @throws {FabrivalRuntimeError} Thrown if the count is not an `int`, or is
   *   negative.
   */
  _model_readBytes(count) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(count instanceof FabricInt)) {
      throw FabrivalRuntimeError.methodArgumentType(
        'readBytes', 1, 'int', count.typeName);
    }

    const wanted = count.value;

    if (wanted < 0n) {
      throw FabrivalRuntimeError.methodArgumentNegative('readBytes', 1, wanted);
    } else if (wanted === 0n) {
      return new FabricBlob(new Uint8Array(0));
    }

    // Read until there are enough, or the input ends. A count beyond what
    // any input holds just reads to the end.
    const limit = (wanted > BigInt(Number.MAX_SAFE_INTEGER))
      ? Number.MAX_SAFE_INTEGER
      : Number(wanted);

    this.#fill(limit);

    if (this.#available === 0) {
      return null;
    }

    return this.#take(Math.min(limit, this.#available));
  }

  /** @returns {number} How many bytes are read and not yet handed out. */
  get #available() {
    return this.#end - this.#start;
  }

  /**
   * Reads from the source until at least a count of bytes are available, or
   * the input ends.
   *
   * @param {number} count The count wanted.
   * @returns {boolean} Whether that many are available.
   */
  #fill(count) {
    while (this.#available < count) {
      if (this.#ended) {
        return false;
      }

      const size = FabricInputStream.#BLOCK_SIZE;

      this.#makeRoom(size);

      const got =
        this.#source.read(this.#buffer.subarray(this.#end, this.#end + size));

      if (got === 0) {
        this.#ended = true;
        return false;
      }

      this.#end += got;
    }

    return true;
  }

  /**
   * Makes sure the buffer has room for a count of bytes after those it
   * keeps, moving them to its start or growing it as need be.
   *
   * @param {number} count The count.
   */
  #makeRoom(count) {
    const available = this.#available;

    if ((this.#end + count) <= this.#buffer.length) {
      return;
    }

    const needed = available + count;
    const buffer = (needed <= this.#buffer.length)
      ? this.#buffer
      : new Uint8Array(Math.max(needed, this.#buffer.length * 2));

    buffer.set(this.#buffer.subarray(this.#start, this.#end), 0);
    this.#buffer = buffer;
    this.#start  = 0;
    this.#end    = available;
  }

  /**
   * Hands out the first bytes available.
   *
   * @param {number} count How many.
   * @returns {FabricBlob} The bytes.
   */
  #take(count) {
    const result =
      new FabricBlob(this.#buffer.subarray(this.#start, this.#start + count));

    this.#start += count;

    return result;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'inputStream';

  /** @type {number} How many bytes the stream asks its source for at once. */
  static #BLOCK_SIZE = 65536;

  static {
    Object.freeze(this);
  }
}
