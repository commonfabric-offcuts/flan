import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricFunction } from '#x/FabricFunction';
import { FabricInt } from '#x/FabricInt';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `blob`: an ordered sequence of bytes. The
 * constructor copies the contents in, and {@link #value} and
 * {@link #copyInto} copy them out, so an instance is immutable no matter what
 * callers do with the arrays they pass in or get back. Two named exceptions
 * avoid a copy, each allowed only where the linter permits it:
 * {@link FabricBlob._unsafe_adoptBuffer} adopts a buffer its caller hands
 * over and must never use again, and {@link #_unsafe_borrowBuffer} lends
 * this instance's own buffer to a consumer that only reads it.
 */
export class FabricBlob extends BaseFabricValue {
  /**
   * @type {Uint8Array} The bytes. Never exposed, except as
   * {@link #_unsafe_borrowBuffer} lends it.
   */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {Uint8Array} bytes The bytes, which are copied.
   */
  constructor(bytes) {
    super();

    if (!(bytes instanceof Uint8Array)) {
      throw FabrivalArgError.mustBe('bytes', 'Uint8Array');
    }

    this.#bytes = (bytes.length === 0)
      ? FabricBlob.#NO_BYTES
      : new Uint8Array(bytes);
  }

  //
  // Instance members
  //

  /** @returns {number} The length in bytes. */
  get length() {
    return this.#bytes.length;
  }

  /** @returns {number} The length in bytes (same as `length`). */
  get size() {
    return this.#bytes.length;
  }

  /** @returns {Uint8Array} A copy of the bytes. */
  get value() {
    return new Uint8Array(this.#bytes);
  }

  /**
   * Copies some or all of the bytes into the given target array, as an
   * alternative to {@link #value} which avoids allocating a new array. The
   * slice `[sliceStart, sliceEnd)` of this instance's bytes is written to
   * `target` starting at `targetOffset`.
   *
   * @param {Uint8Array} target The array to copy into.
   * @param {number} [targetOffset] Where in `target` to start writing.
   *   Default `0`.
   * @param {number} [sliceStart] Index of the first byte to copy. Default `0`.
   * @param {number} [sliceEnd] Index just past the last byte to copy. Default
   *   is the length of this instance.
   * @returns {number} The number of bytes copied.
   * @throws {FabrivalArgError} Thrown if `target` is not a `Uint8Array`.
   * @throws {FabrivalArgError} Thrown if the slice or the target range is
   *   out of bounds.
   */
  copyInto(
      target, targetOffset = 0, sliceStart = 0,
      sliceEnd = this.#bytes.length) {
    const length = this.#bytes.length;

    if (!(target instanceof Uint8Array)) {
      throw FabrivalArgError.mustBe('target', 'Uint8Array');
    }

    /** @type {Array<[string, number]>} */
    const counts = [
      ['targetOffset', targetOffset], ['sliceStart', sliceStart],
      ['sliceEnd', sliceEnd]
    ];

    for (const [name, n] of counts) {
      if (!Number.isInteger(n) || (n < 0)) {
        throw FabrivalArgError.mustBeNonNegativeInteger(name, n);
      }
    }

    if ((sliceStart > sliceEnd) || (sliceEnd > length)) {
      throw FabrivalArgError.sliceOutOfRange(sliceStart, sliceEnd, length);
    }

    const count = sliceEnd - sliceStart;

    if ((targetOffset + count) > target.length) {
      throw FabrivalArgError.copyOverrunsTarget(
        count, targetOffset, target.length);
    }

    target.set(this.#bytes.subarray(sliceStart, sliceEnd), targetOffset);
    return count;
  }

  /** @override */
  _impl_equals(other) {
    const a = this.#bytes;
    const b = other.#bytes;

    if (a.length !== b.length) {
      return false;
    }

    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }

    return true;
  }

  /**
   * Order byte by byte, a blob which begins another being before it.
   *
   * @override
   */
  _impl_compare(other) {
    const a     = this.#bytes;
    const b     = /** @type {FabricBlob} */ (other).#bytes;
    const count = Math.min(a.length, b.length);

    for (let i = 0; i < count; i++) {
      if (a[i] !== b[i]) {
        return a[i] - b[i];
      }
    }

    return a.length - b.length;
  }

  /**
   * The method `op ?[]`, which a bracket form (`x[k]`) calls in a position
   * which accepts `void`: the byte at the given index, or `void` if the
   * index is out of range (negative included). The lookup of `op []`, with
   * `void` in place of that error.
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {?FabricInt} The byte, in the range 0 through 255, or `null` for
   *   `void`.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not an `int`.
   */
  ['_model_op ?[]'](key) {
    const bytes = this.#bytes;
    const index = this._prot_getIndexElseNull(key, bytes.length);

    return (index === null) ? null : FabricInt.from(bytes[index]);
  }

  /**
   * The method `forEach`: calls the given function once for each byte, in
   * order of index, with two arguments, the index and the byte (both
   * `int`s). The function is called as any call is (see
   * `FabricFunction.call()`), so it must take two arguments, and an escape
   * from it (such as `break`) passes through. The result is `void`.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {null} `null`, for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, or by a
   *   call of it.
   */
  _model_forEach(fn) {
    const func  = FabricFunction.mustBeFunctionArg('forEach', 1, fn);
    const bytes = this.#bytes;

    for (let i = 0; i < bytes.length; i++) {
      func.call([FabricInt.from(i), FabricInt.from(bytes[i])]);
    }

    return null;
  }

  /**
   * The method `keys`: the indices of this blob's bytes, in order, as an
   * array of `int`s.
   *
   * @returns {FabricArray} The indices.
   */
  _model_keys() {
    const length  = this.#bytes.length;
    const indices = [];

    for (let i = 0; i < length; i++) {
      indices.push(FabricInt.from(i));
    }

    return new FabricArray(indices);
  }

  /**
   * The method `map`: makes a blob of the results of calling the given
   * function once for each byte, in order of index, with two arguments, the
   * index and the byte (both `int`s). Each result must be an `int` from 0 to
   * 255, which takes its byte's place; `void` and anything else are errors.
   * The function is called as any call is (see `FabricFunction.call()`), and
   * an escape from it passes through. Where every result is the byte it was
   * called with, the result is this blob, not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricBlob} The blob.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, if a
   *   result is not an `int` from 0 to 255, or by a call of it.
   */
  _model_map(fn) {
    const func    = FabricFunction.mustBeFunctionArg('map', 1, fn);
    const bytes   = this.#bytes;
    const result  = new Uint8Array(bytes.length);
    let   changed = false;

    for (let i = 0; i < bytes.length; i++) {
      const byte = FabricBlob.#byteResult(
        func.call([FabricInt.from(i), FabricInt.from(bytes[i])]));

      result[i] = byte;
      changed ||= (byte !== bytes[i]);
    }

    if (!changed) {
      return this;
    }

    // The bytes are this method's own, made above and shared with nothing,
    // so the instance takes them over rather than copying them.
    const blob = new FabricBlob(FabricBlob.#NO_BYTES);

    blob.#bytes = result;
    return blob;
  }

  /** @returns {FabricInt} The model method `get length`: the length. */
  ['_model_get length']() {
    return FabricInt.from(this.#bytes.length);
  }

  /** @returns {FabricInt} The model method `get size`: the size. */
  ['_model_get size']() {
    return FabricInt.from(this.#bytes.length);
  }

  /**
   * The method `endsWith`: whether this blob's last byte is the given one.
   *
   * @param {BaseFabricValue} item The byte, an `int` from 0 to 255.
   * @returns {FabricBoolean} The answer.
   * @throws {FabrivalRuntimeError} Thrown if `item` is not such an `int`.
   */
  _model_endsWith(item) {
    const byte  = FabricBlob.#byteArg('endsWith', item);
    const bytes = this.#bytes;

    return FabricBoolean.from(
      (bytes.length !== 0) && (bytes[bytes.length - 1] === byte));
  }

  /**
   * The method `endsWithSeq`: whether this blob ends with the bytes of the
   * given one. Every blob ends with the empty blob.
   *
   * @param {BaseFabricValue} seq The blob to look for.
   * @returns {FabricBoolean} The answer.
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not a `blob`.
   */
  _model_endsWithSeq(seq) {
    const search = FabricBlob.#seqArg('endsWithSeq', seq);
    const bytes  = this.#bytes;
    const at     = bytes.length - search.length;

    return FabricBoolean.from(
      (at >= 0) && FabricBlob.#matchesAt(bytes, search, at));
  }

  /**
   * The method `locate`: the index of the first occurrence of the given byte
   * at or after the keyword argument `from` (see
   * `BaseFabricValue._prot_searchFrom()`; default `0`), or `void` if there
   * is none.
   *
   * @param {BaseFabricValue} item The byte, an `int` from 0 to 255.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `item` is not such an `int`, or
   *   `from` is not an `int`.
   */
  _model_locate(item, keywords = null) {
    const byte  = FabricBlob.#byteArg('locate', item);
    const bytes = this.#bytes;
    const from  = this._prot_searchFrom(keywords, bytes.length, 0);
    const at    = bytes.indexOf(byte, from);

    return (at < 0) ? null : FabricInt.from(at);
  }

  /**
   * The method `locateLast`: the index of the last occurrence of the given
   * byte at or before the keyword argument `from` (default the length), or
   * `void` if there is none.
   *
   * @param {BaseFabricValue} item The byte, an `int` from 0 to 255.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `item` is not such an `int`, or
   *   `from` is not an `int`.
   */
  _model_locateLast(item, keywords = null) {
    const byte   = FabricBlob.#byteArg('locateLast', item);
    const bytes  = this.#bytes;
    const length = bytes.length;
    const from   = this._prot_searchFrom(keywords, length, length);

    if (length === 0) {
      return null;
    }

    const at = bytes.lastIndexOf(byte, Math.min(from, length - 1));

    return (at < 0) ? null : FabricInt.from(at);
  }

  /**
   * The method `locateLastSeq`: the index of the last occurrence of the
   * given blob's bytes starting at or before the keyword argument `from`
   * (default the length), or `void` if there is none. The empty blob occurs
   * at `from`.
   *
   * @param {BaseFabricValue} seq The blob to look for.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not a `blob`, or
   *   `from` is not an `int`.
   */
  _model_locateLastSeq(seq, keywords = null) {
    const search = FabricBlob.#seqArg('locateLastSeq', seq);
    const bytes  = this.#bytes;
    const length = bytes.length;
    const from   = this._prot_searchFrom(keywords, length, length);

    for (let at = Math.min(from, length - search.length); at >= 0; at--) {
      if (FabricBlob.#matchesAt(bytes, search, at)) {
        return FabricInt.from(at);
      }
    }

    return null;
  }

  /**
   * The method `locateSeq`: the index of the first occurrence of the given
   * blob's bytes starting at or after the keyword argument `from` (default
   * `0`), or `void` if there is none. The empty blob occurs at `from`.
   *
   * @param {BaseFabricValue} seq The blob to look for.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not a `blob`, or
   *   `from` is not an `int`.
   */
  _model_locateSeq(seq, keywords = null) {
    const search = FabricBlob.#seqArg('locateSeq', seq);
    const bytes  = this.#bytes;
    const from   = this._prot_searchFrom(keywords, bytes.length, 0);
    const last   = bytes.length - search.length;

    for (let at = from; at <= last; at++) {
      if (FabricBlob.#matchesAt(bytes, search, at)) {
        return FabricInt.from(at);
      }
    }

    return null;
  }

  /**
   * The method `startsWith`: whether this blob's first byte is the given
   * one.
   *
   * @param {BaseFabricValue} item The byte, an `int` from 0 to 255.
   * @returns {FabricBoolean} The answer.
   * @throws {FabrivalRuntimeError} Thrown if `item` is not such an `int`.
   */
  _model_startsWith(item) {
    const byte  = FabricBlob.#byteArg('startsWith', item);
    const bytes = this.#bytes;

    return FabricBoolean.from((bytes.length !== 0) && (bytes[0] === byte));
  }

  /**
   * The method `startsWithSeq`: whether this blob starts with the bytes of
   * the given one. Every blob starts with the empty blob.
   *
   * @param {BaseFabricValue} seq The blob to look for.
   * @returns {FabricBoolean} The answer.
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not a `blob`.
   */
  _model_startsWithSeq(seq) {
    const search = FabricBlob.#seqArg('startsWithSeq', seq);

    return FabricBoolean.from(
      (search.length <= this.#bytes.length)
      && FabricBlob.#matchesAt(this.#bytes, search, 0));
  }

  /**
   * Gets the byte at the given index.
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {FabricInt} The byte, in the range 0 through 255.
   */
  ['_model_op []'](key) {
    const index = this._prot_indexFromKey(key, this.#bytes.length);

    return FabricInt.from(this.#bytes[index]);
  }

  /**
   * The model method `op [..]`, which the slice form `[<start>..<end>]`
   * calls: the blob of the bytes of the indexes from `start`
   * through `end`, both included, or from `start` to the end with no `end`.
   * See `BaseFabricValue._prot_sliceRange()` for the bounds and their
   * clamping; a slice of the whole value is the value itself.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricBlob} The slice.
   */
  ['_model_op [..]'](start, end = null) {
    return this.#sliced('op [..]', start, end);
  }

  /**
   * The model method `op [..!]`, which the slice form `[<start>..!<end>]`
   * calls: the blob of the bytes of the indexes from `start`
   * up to but not including `end`, or from `start` to the end with no `end`.
   * As `op [..]` otherwise.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricBlob} The slice.
   */
  ['_model_op [..!]'](start, end = null) {
    return this.#sliced('op [..!]', start, end);
  }

  /**
   * The method `op as`, a blob's side of the coercion protocol (see the
   * intrinsics object's `infix as`): the blob as an `array` of its bytes, each
   * an `int`, as `[i]` and `forEach` give them. Any other target is no answer.
   *
   * @param {BaseFabricValue} type The target.
   * @returns {?FabricArray} The array, or `null` (`void`) for no answer.
   */
  ['_model_op as'](type) {
    if (!((type instanceof FabricSymbol) && (type.string === 'array'))) {
      return null;
    }

    const bytes    = this.#bytes;
    const elements = [];

    for (let i = 0; i < bytes.length; i++) {
      elements.push(FabricInt.from(bytes[i]));
    }

    return new FabricArray(elements);
  }

  /**
   * Lends out this instance's buffer: the array that holds its bytes,
   * itself, not a copy. **Unsafe.** The array is writable (JS has no read-only
   * `Uint8Array`, and a `subarray()` of it would be just as writable), and
   * writing to it changes this value, which is meant to be immutable,
   * breaking everything that relies on that: its equality with other values,
   * every hash of it, and every holder of it, all of whom see the change.
   * This is for a consumer that only reads the bytes, during the call that
   * gets them, and neither keeps the array nor hands it to anything that
   * might keep or change it: feeding a hasher or an encoder, say, where a
   * copy would be made only to be read once and dropped. Anything else gets
   * a copy, from {@link #value} or {@link #copyInto}. The linter reports a
   * use of an `_unsafe_*` member outside the files it allows (see
   * `src/eslint.config.mjs`), so that each new use is a deliberate one.
   *
   * @returns {Uint8Array} The buffer, to be read during the caller's call
   *   only: never written to, kept, or exposed.
   */
  _unsafe_borrowBuffer() {
    return this.#bytes;
  }

  /**
   * Makes a slice of this blob, for `op [..]` and `op [..!]`: its bytes from
   * one index to another, copied.
   *
   * @param {string} name The method's name.
   * @param {BaseFabricValue} start The start.
   * @param {?BaseFabricValue} end The end, or `null` for none.
   * @returns {FabricBlob} The slice.
   */
  #sliced(name, start, end) {
    const bytes        = this.#bytes;
    const { from, to } = this._prot_sliceRange(name, start, end, bytes.length);

    return ((from === 0) && (to === bytes.length))
      ? this
      : new FabricBlob(bytes.subarray(from, to));
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'blob';

  /**
   * @type {number} The fewest bytes {@link FabricBlob._unsafe_adoptBuffer}
   * takes an `ArrayBuffer` over for: below about this, making the new
   * `ArrayBuffer` costs more than copying the bytes.
   */
  static #TRANSFER_MIN = 1024;

  /**
   * @type {boolean} Whether the host has `ArrayBuffer.prototype.transfer()`
   * (ES2024).
   */
  static #CAN_TRANSFER = (typeof (/** @type {*} */ (ArrayBuffer.prototype))
    .transfer === 'function');

  /**
   * @type {Uint8Array} The bytes of every empty instance, shared, and frozen
   * (an empty array has no bytes to change). {@link #_unsafe_adoptBuffer}
   * also constructs an instance from it before giving it the buffer it takes
   * over.
   */
  static #NO_BYTES = Object.freeze(new Uint8Array(0));

  /**
   * Makes an instance by adopting a buffer, an array whose bytes the caller
   * hands over, and so never uses again. **Unsafe**, for the caller: where it
   * can, the instance takes the array's `ArrayBuffer` over, uncopied, with
   * `ArrayBuffer.prototype.transfer()`, which detaches the caller's array
   * (it then reads as empty, and is unusable afterwards, as is any other
   * view of the same `ArrayBuffer`). The instance itself stays immutable
   * either way, since nothing but it can reach its storage afterwards; what
   * the caller gives up is the array, and anything else that was looking at
   * its `ArrayBuffer`. This is for a caller that made the array itself, has
   * shared it with nothing, and is done with it, such as a reader handing over
   * the buffer it decoded into; anything else uses the constructor, which
   * copies. The linter reports a use of an `_unsafe_*` member outside the
   * files it allows (see `src/eslint.config.mjs`).
   *
   * It can when the array covers the whole of an `ArrayBuffer` (not a part,
   * whose rest may belong to others, nor a `SharedArrayBuffer`, which cannot
   * be detached) of at least {@link FabricBlob.#TRANSFER_MIN} bytes;
   * otherwise it copies, as the constructor does. An empty array, often a
   * constant shared by many users, is never taken over. Since the caller
   * cannot tell which happened, it must treat the array as gone either way.
   * An `ArrayBuffer` that can be neither detached nor told apart beforehand (a
   * `WebAssembly.Memory`'s) makes this throw.
   *
   * Based on `labs` `base/bytes/src/buffers.ts` (the Common Fabric `labs`
   * project), whose `toOwnedUint8Array()` takes over a ceded buffer under the
   * same conditions.
   *
   * @param {Uint8Array} buffer The buffer, handed over.
   * @returns {FabricBlob} The instance.
   */
  static _unsafe_adoptBuffer(buffer) {
    if (!(buffer instanceof Uint8Array)) {
      throw FabrivalArgError.mustBe('buffer', 'Uint8Array');
    }

    // The length first: getting a small array's `buffer` costs more than
    // copying it.
    if (!FabricBlob.#CAN_TRANSFER
        || (buffer.length < FabricBlob.#TRANSFER_MIN)) {
      return new FabricBlob(buffer);
    }

    const arrayBuffer = buffer.buffer;

    if ((arrayBuffer instanceof ArrayBuffer)
        && (buffer.byteOffset === 0)
        && (buffer.byteLength === arrayBuffer.byteLength)) {
      const result = new FabricBlob(FabricBlob.#NO_BYTES);

      result.#bytes = new Uint8Array(
        /** @type {*} */ (arrayBuffer).transfer());

      return result;
    }

    return new FabricBlob(buffer);
  }

  /**
   * Gets the byte a result of the function given to `map` stands for, which
   * must be an `int` from 0 to 255.
   *
   * @param {?BaseFabricValue} result The result, or `null` for `void`.
   * @returns {number} The byte.
   * @throws {FabrivalRuntimeError} Thrown if `result` is `void`, not an
   *   `int`, or out of range.
   */
  static #byteResult(result) {
    const expected = 'an `int` from 0 to 255';

    if (result === null) {
      throw FabrivalRuntimeError.methodFunctionResult(
        'map', expected, '`void`');
    } else if (!(result instanceof FabricInt)) {
      throw FabrivalRuntimeError.methodFunctionResult(
        'map', expected, `\`${result.typeName}\``);
    }

    const value = result.value;

    if ((value < 0n) || (value > 255n)) {
      throw FabrivalRuntimeError.methodFunctionResult(
        'map', expected, `\`${value}\``);
    }

    return Number(value);
  }

  /**
   * Gets the byte of a search method's item argument, which must be an `int`
   * from 0 to 255.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @returns {number} The byte.
   * @throws {FabrivalRuntimeError} Thrown if `arg` is not such an `int`.
   */
  static #byteArg(name, arg) {
    if (!(arg instanceof FabricInt)) {
      throw FabrivalRuntimeError.methodArgType(name, 1, 'int', arg.typeName);
    }

    const value = arg.value;

    if ((value < 0n) || (value > 255n)) {
      throw FabrivalRuntimeError.methodArgRange(name, 1, 0n, 255n, value);
    }

    return Number(value);
  }

  /**
   * Indicates whether the given bytes occur in a buffer at an index, which
   * leaves room for all of them.
   *
   * @param {Uint8Array} bytes The buffer.
   * @param {Uint8Array} search The bytes.
   * @param {number} at The index, in `0 <= at <= bytes.length - search.length`.
   * @returns {boolean} `true` iff so.
   */
  static #matchesAt(bytes, search, at) {
    for (let i = 0; i < search.length; i++) {
      if (bytes[at + i] !== search[i]) {
        return false;
      }
    }

    return true;
  }

  /**
   * Gets the bytes of a search method's sequence argument, which must be a
   * `blob`.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @returns {Uint8Array} Its bytes (its own buffer, only to be read).
   * @throws {FabrivalRuntimeError} Thrown if `arg` is not a `blob`.
   */
  static #seqArg(name, arg) {
    if (!(arg instanceof FabricBlob)) {
      throw FabrivalRuntimeError.methodArgType(name, 1, 'blob', arg.typeName);
    }

    return arg.#bytes;
  }

  static {
    this._prot_register();
    this._prot_optArgs('op [..]', 1);
    this._prot_optArgs('op [..!]', 1);
    this._prot_keywordArgs('locate', ['from']);
    this._prot_keywordArgs('locateLast', ['from']);
    this._prot_keywordArgs('locateLastSeq', ['from']);
    this._prot_keywordArgs('locateSeq', ['from']);
    Object.freeze(this);
  }
}
