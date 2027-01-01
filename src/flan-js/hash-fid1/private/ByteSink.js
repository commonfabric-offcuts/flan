import { FlanText } from '@this/text-syntax';
import { Utf8 } from '@this/util';

/**
 * @typedef {{ update: (bytes: Uint8Array) => *, digest: () => Uint8Array }}
 *   TypeHasher An incremental hasher, as a {@link TypeDestination} makes
 *   one: it takes bytes through `update()`, which reads them during the call
 *   and keeps nothing of them, and yields its result once, through
 *   `digest()`.
 */
/**
 * @typedef {{ create: () => TypeHasher,
 *   digest: (bytes: Uint8Array) => Uint8Array }} TypeDestination Where the
 *   bytes of a {@link ByteSink} go: `Sha256` (whose `create()` and
 *   `digest()` are this shape), or `StreamCollector`, which keeps the
 *   stream itself. `digest()` takes a whole stream in one call, and reads
 *   it during the call only.
 */

/**
 * Buffer through which a hash byte stream goes to an incremental hasher, with
 * appenders for the stream's primitive encodings. We write the pieces (tags,
 * lengths, floats, short strings) into a {@link ByteSink.BUFFER_SIZE}-byte
 * `Uint8Array`, which goes to the hasher's `update()` each time it fills. An
 * array of bytes which does not fit in the space left (a big integer's
 * bytes, or a large `blob` value's own buffer, say) goes to `update()` as
 * it is, after what is buffered. We make the hasher only when the buffer
 * first fills: we digest a stream which fits in the buffer in one call,
 * which costs less than making a hasher. So no array of a whole stream is
 * built, and the memory a stream takes beyond the value is the buffer.
 *
 * An instance serves one stream: it is made, fed, and finished once, by
 * {@link #finish}. It is stateful, holding the bytes not yet sent on. It
 * takes its buffer from a pool of them as it is made, and {@link #finish}
 * gives the buffer back; an instance which is never finished (because a value's
 * walk threw) gives none back, and the pool makes another when it runs out.
 *
 * Based on `labs` `base/content-hash/src/BaseSmallChunkUpdatingHasher.ts`
 * (the Common Fabric `labs` project, 0BSD): the buffer size, the pool and its
 * size, and the rule for a piece, which is copied into the buffer if it
 * fits in the space left and otherwise sends what is buffered on and goes to
 * `update()` itself. Where `labs` takes each piece as an array, this writes
 * the stream's primitive encodings into the buffer in place.
 */
export class ByteSink {
  /** @type {TypeDestination} Where the bytes go. */
  #destination;

  /**
   * @type {Uint8Array} The buffer. Once this instance has been finished,
   * `null` (so that a use after that throws).
   */
  #buffer;

  /** @type {number} How many bytes of the buffer are pending. */
  #at = 0;

  /**
   * @type {?TypeHasher} The hasher, once the buffer has first filled, or
   * `null` before then.
   */
  #hasher = null;

  /**
   * Constructs an instance.
   *
   * @param {TypeDestination} destination Where the bytes go.
   */
  constructor(destination) {
    this.#destination = destination;
    this.#buffer      = ByteSink.#POOL.pop()
      ?? new Uint8Array(ByteSink.BUFFER_SIZE);
  }

  //
  // Instance members
  //

  /**
   * Appends one byte.
   *
   * @param {number} b The byte.
   */
  appendByte(b) {
    if (this.#at === ByteSink.BUFFER_SIZE) {
      this.#flush();
    }

    this.#buffer[this.#at++] = b;
  }

  /**
   * Appends bytes: copied into the buffer if they fit in the space left
   * there, and otherwise sent to the hasher as they are, after what is
   * buffered.
   *
   * @param {Uint8Array} bytes The bytes. They are read during the call only.
   */
  appendBytes(bytes) {
    const at     = this.#at;
    const length = bytes.length;

    if (length <= (ByteSink.BUFFER_SIZE - at)) {
      this.#buffer.set(bytes, at);
      this.#at = at + length;
    } else {
      this.#flush().update(bytes);
    }
  }

  /**
   * Appends the bytes of a `blob` value, a piece at a time, as
   * {@link #appendBytes} appends an array: from the value's own storage,
   * uncopied, of which a piece is copied into this sink's buffer if it fits in
   * the space left there, and otherwise sent to the hasher as it is.
   *
   * @param {import('@this/data-model').FabricBlob} value The value.
   */
  appendFabricBlob(value) {
    // This method and the hasher (during `update()`) only read the value's
    // storage, and do not keep it.
    const pieces = value._unsafe_borrowPieces();

    for (let i = 0; i < pieces.length; i++) {
      this.appendBytes(pieces[i]);
    }
  }

  /**
   * Appends a float as eight big-endian IEEE 754 binary64 bytes, with a
   * NaN of any bit pattern written as the canonical quiet NaN
   * `7ff8000000000000`.
   *
   * @param {number} n The float.
   */
  appendFloat64(n) {
    if (this.#at > (ByteSink.BUFFER_SIZE - 8)) {
      this.#flush();
    }

    const buffer  = this.#buffer;
    const scratch = ByteSink.#FLOAT_BYTES;
    const at      = this.#at;

    if (Number.isNaN(n)) {
      ByteSink.#FLOAT_VIEW.setUint32(0, 0x7ff80000);
      ByteSink.#FLOAT_VIEW.setUint32(4, 0);
    } else {
      ByteSink.#FLOAT_VIEW.setFloat64(0, n);
    }

    buffer[at]     = scratch[0];
    buffer[at + 1] = scratch[1];
    buffer[at + 2] = scratch[2];
    buffer[at + 3] = scratch[3];
    buffer[at + 4] = scratch[4];
    buffer[at + 5] = scratch[5];
    buffer[at + 6] = scratch[6];
    buffer[at + 7] = scratch[7];
    this.#at = at + 8;
  }

  /**
   * Appends a non-negative integer as unsigned LEB128, by the encoding
   * procedure of the DWARF standard, version 5 (which defines LEB128 in
   * section 7.6, and gives the procedure in Appendix C, figure C.1,
   * "Algorithm to encode an unsigned integer").
   *
   * @param {number} n The integer, a safe integer.
   */
  appendLeb128(n) {
    if (this.#at > (ByteSink.BUFFER_SIZE - ByteSink.#LEB128_MAX)) {
      this.#flush();
    }

    const buffer = this.#buffer;
    let   at     = this.#at;
    let   rest   = n;

    do {
      const low = rest % 128;
      rest = Math.floor(rest / 128);
      buffer[at++] = (rest === 0) ? low : (low | 0x80);
    } while (rest !== 0);

    this.#at = at;
  }

  /**
   * Appends a tag byte, a one-byte length, and the UTF-8 (WTF-8) encoding of
   * text, as long as the encoding is at most `maxLength` bytes and the text
   * has no mark in it (see `FlanText`); otherwise appends nothing.
   *
   * @param {number} tag The tag byte.
   * @param {string} text The text.
   * @param {number} maxLength The most bytes the encoding may take, below
   *   128 (so that the length, as LEB128, is one byte).
   * @returns {boolean} Whether the encoding was appended.
   */
  appendShortText(tag, text, maxLength) {
    if (text.length > maxLength) {
      // Every code unit takes at least one byte.
      return false;
    }

    if (this.#at > (ByteSink.BUFFER_SIZE - (2 + maxLength))) {
      this.#flush();
    }

    const buffer  = this.#buffer;
    const at      = this.#at;
    const written =
      Utf8.encodeInto(text, buffer, at + 2, at + 2 + maxLength);

    if (written < 0) {
      return false;
    } else if ((written !== text.length) && FlanText.hasMark(text)) {
      // Checked only for text which is not ASCII, since most text is ASCII and
      // needs no check.
      return false;
    }

    buffer[at]     = tag;
    buffer[at + 1] = written;
    this.#at = at + 2 + written;

    return true;
  }

  /**
   * Finishes the stream, returning what the destination makes of it: the
   * digest for `Sha256`. A stream which never filled the buffer goes to the
   * destination's `digest()` in one call, and any other is sent on in full
   * and finished by its hasher. This instance can be used no further.
   *
   * @returns {Uint8Array} The result.
   */
  finish() {
    const buffer = this.#buffer;
    let   result;

    if (this.#hasher === null) {
      result = this.#destination.digest(buffer.subarray(0, this.#at));
    } else {
      result = this.#flush().digest();
    }

    this.#buffer = /** @type {*} */ (null);
    this.#at     = 0;

    if (ByteSink.#POOL.length < ByteSink.#POOL_MAX) {
      ByteSink.#POOL.push(buffer);
    }

    return result;
  }

  /**
   * Sends what is buffered to the hasher, making the hasher if this is the
   * first time, and empties the buffer. With nothing buffered, it makes the
   * hasher (if need be) and sends nothing.
   *
   * @returns {TypeHasher} The hasher.
   */
  #flush() {
    const hasher = this.#hasher ?? this.#destination.create();

    this.#hasher = hasher;

    if (this.#at !== 0) {
      hasher.update(this.#buffer.subarray(0, this.#at));
      this.#at = 0;
    }

    return hasher;
  }


  //
  // Static members
  //

  /** @type {number} Size of the buffer, in bytes, as in `labs`. */
  static BUFFER_SIZE = 4096;

  /**
   * @type {number} The most bytes {@link #appendLeb128} writes, that of the
   * largest safe integer (`2^53 - 1`, 53 bits, seven to a byte).
   */
  static #LEB128_MAX = 8;

  /** @type {number} The most buffers {@link ByteSink.#POOL} keeps. */
  static #POOL_MAX = 8;

  /**
   * @type {Array<Uint8Array>} Buffers no instance holds, for the next
   * instance to take. Nothing in one needs clearing: an instance tracks how
   * much of its buffer is in use.
   */
  static #POOL = [];

  /**
   * @type {DataView} Scratch space in which {@link #appendFloat64} forms a
   * float's bytes, over {@link ByteSink.#FLOAT_BYTES}. Based on `labs`
   * `base/data-model/src/value-hash/float64BytesOf.ts` (0BSD), which forms
   * them in one reused buffer the same way.
   */
  static #FLOAT_VIEW = new DataView(new ArrayBuffer(8));

  /** @type {Uint8Array} The bytes of {@link ByteSink.#FLOAT_VIEW}. */
  static #FLOAT_BYTES = new Uint8Array(ByteSink.#FLOAT_VIEW.buffer);

  static {
    Object.freeze(this);
  }
}
