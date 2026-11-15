import { FabricRecord } from '@this/data-model';
import { FabrivalInternalError } from '@this/error';
import { Sha256 } from '@this/sha256';
import { TwosComplement, Utf8 } from '@this/util';

import { ByteSink } from '#p/ByteSink';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricBlob} FabricBlob */

/**
 * Encoder of a value as the `fid1` byte stream, for `Fid1`: we feed the
 * stream to a `ByteSink` as we walk the value, keeping our own stack of the
 * containers we are within, so that a value of any depth is encoded. Feeding
 * one hash context as the walk goes is based on `labs`
 * `base/data-model/src/value-hash/ValueHasher.ts`. An instance is the state of
 * one walk.
 */
export class Fid1Encoder {
  /** @type {ByteSink} The sink the walk feeds. */
  #sink;

  /**
   * @type {Array<*>} The containers the walk is within, innermost last: a
   * `FabricRecord`, or the `FabricArray.ItemCursor` over an array's items.
   */
  #open;

  /**
   * @type {Array<?Iterator<[string, BaseFabricValue]>>} For each of {@link
   * #open}, the iterator over a record's properties, in key order (`null` for
   * an array).
   */
  #propertyIterators;

  /**
   * Constructs an instance, the state of one walk.
   *
   * @param {ByteSink} sink The sink to feed.
   */
  constructor(sink) {
    this.#sink              = sink;
    this.#open              = [];
    this.#propertyIterators = [];
  }

  //
  // Instance members
  //

  /**
   * Feeds a value, as a complete tagged encoding, walking it with a stack of
   * the containers it is within: we feed an array's or record's opening tag
   * as we reach it, then each of its items in turn, then its end tag; and an
   * instance's tag, then its payload. No call recurses, so the depth of the
   * value is bounded by memory alone.
   *
   * @param {BaseFabricValue} value The value.
   */
  encode(value) {
    const sink      = this.#sink;
    const open      = this.#open;
    const iterators = this.#propertyIterators;

    /** @type {?BaseFabricValue} The value to feed next, if known. */
    let next = value;

    for (;;) {
      if (next !== null) {
        next = this.#feedValue(next);
        continue;
      }

      const depth = open.length;

      if (depth === 0) {
        return;
      }

      // Feeds the innermost container's items, until one is a container
      // (which `#feedValue()` has pushed) or an instance (whose payload is
      // `next`), or the items are used up.
      const top = open[depth - 1];

      if (top instanceof FabricRecord) {
        // The keys are in code point order, which is the order of their
        // UTF-8 (WTF-8) bytes, as the format requires.
        const properties = /** @type {Iterator<[string, BaseFabricValue]>} */
          (iterators[depth - 1]);

        for (;;) {
          const step = properties.next();

          if (step.done) {
            break;
          }

          const [key, member] = step.value;

          this.#feedString(key);
          next = this.#feedValue(member);

          if ((next !== null) || (open.length !== depth)) {
            break;
          }
        }
      } else {
        // An array's items: each element, and each maximal run of holes.
        while (top.next()) {
          if (top.holeCount !== 0) {
            sink.appendByte(Fid1Encoder.#TAG_HOLE);
            sink.appendLeb128(top.holeCount);
            continue;
          }

          next = this.#feedValue(top.element);

          if ((next !== null) || (open.length !== depth)) {
            break;
          }
        }
      }

      if ((next !== null) || (open.length !== depth)) {
        // The walk goes into the item found.
        continue;
      }

      // The container's items are used up.
      sink.appendByte(Fid1Encoder.#TAG_END);
      open.pop();
      iterators.pop();
    }
  }

  /**
   * Feeds one value as a complete tagged encoding, except for a container:
   * of an array or record, feeds the opening tag and pushes it onto the
   * walk's stack, for {@link #encode} to feed its items; of an instance, feeds
   * the tag and returns the payload, for the walk to feed next.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?BaseFabricValue} The value to feed next (an instance's
   *   payload), or `null` if the walk goes on from its stack.
   */
  #feedValue(value) {
    const sink = this.#sink;

    switch (value.typeName) {
      case 'array': {
        sink.appendByte(Fid1Encoder.#TAG_ARRAY);
        this.#open.push(value.items());
        this.#propertyIterators.push(null);
        break;
      }

      case 'boolean': {
        sink.appendByte(Fid1Encoder.#TAG_BOOLEAN);
        sink.appendByte(value.value ? 0x01 : 0x00);
        break;
      }

      case 'blob': {
        this.#feedBlob(value);
        break;
      }

      case 'durationDay': {
        this.#feedInteger(Fid1Encoder.#TAG_DURATION_DAY, value.value);
        break;
      }

      case 'durationNsec': {
        this.#feedInteger(Fid1Encoder.#TAG_DURATION_NSEC, value.value);
        break;
      }

      case 'epochDay': {
        this.#feedInteger(Fid1Encoder.#TAG_EPOCH_DAY, value.value);
        break;
      }

      case 'epochNsec': {
        this.#feedInteger(Fid1Encoder.#TAG_EPOCH_NSEC, value.value);
        break;
      }

      case 'float': {
        sink.appendByte(Fid1Encoder.#TAG_FLOAT);
        sink.appendFloat64(value.value);
        break;
      }

      case 'hash': {
        const blob = value.blob;

        sink.appendByte(Fid1Encoder.#TAG_HASH);
        this.#feedString(value.tag.string);
        sink.appendLeb128(blob.length);
        sink.appendFabricBlob(blob);
        break;
      }

      case 'instance': {
        sink.appendByte(Fid1Encoder.#TAG_INSTANCE);
        this.#feedString(value.tag.string);
        return value.payload;
      }

      case 'int': {
        this.#feedInteger(Fid1Encoder.#TAG_INT, value.value);
        break;
      }

      case 'keyPair': {
        sink.appendByte(Fid1Encoder.#TAG_KEY_PAIR);
        this.#feedString(value.algorithm);
        this.#feedBlob(value.publicKey);
        this.#feedBlob(value.privateKey);
        break;
      }

      case 'null': {
        sink.appendByte(Fid1Encoder.#TAG_NULL);
        break;
      }

      case 'record': {
        sink.appendByte(Fid1Encoder.#TAG_RECORD);
        this.#open.push(value);
        this.#propertyIterators.push(
          /** @type {FabricRecord} */ (value).entries());
        break;
      }

      case 'regExp': {
        sink.appendByte(Fid1Encoder.#TAG_REG_EXP);
        this.#feedString(value.source);
        this.#feedString(value.flags);
        this.#feedString(value.flavor);
        break;
      }

      case 'string': {
        this.#feedString(value.value);
        break;
      }

      case 'symbol': {
        sink.appendByte(Fid1Encoder.#TAG_SYMBOL);
        this.#feedString(value.string);
        break;
      }

      case 'unavailable': {
        sink.appendByte(Fid1Encoder.#TAG_UNAVAILABLE);
        this.#feedString(value.reason);
        this.#feedStringOrNull(value.errorKind);
        this.#feedStringOrNull(value.errorMessage);
        break;
      }

      case 'undefined': {
        sink.appendByte(Fid1Encoder.#TAG_UNDEFINED);
        break;
      }

      default: {
        throw FabrivalInternalError.unexpectedTypeName(value.typeName);
      }
    }

    return null;
  }

  /**
   * Feeds a `blob`, as a complete tagged `blob` encoding.
   *
   * @param {FabricBlob} blob The value.
   */
  #feedBlob(blob) {
    const sink = this.#sink;

    sink.appendByte(Fid1Encoder.#TAG_BLOB);
    sink.appendLeb128(blob.length);
    sink.appendFabricBlob(blob);
  }

  /**
   * Feeds an integer under the given tag: the tag, the byte length, and the
   * minimal two's-complement bytes.
   *
   * @param {number} tag The tag byte.
   * @param {bigint} value The integer.
   */
  #feedInteger(tag, value) {
    const sink  = this.#sink;
    const bytes = TwosComplement.fromBigint(value);

    sink.appendByte(tag);
    sink.appendLeb128(bytes.length);
    sink.appendBytes(bytes);
  }

  /**
   * Feeds a string, as a complete tagged `string` encoding: the direct form
   * (tag, byte length, UTF-8 bytes) when the UTF-8 encoding is at most 64
   * bytes, and the hashed form (tag, SHA-256 of the UTF-8 bytes) otherwise.
   *
   * @param {string} text The string.
   */
  #feedString(text) {
    const sink = this.#sink;

    if (!sink.appendShortText(
      Fid1Encoder.#TAG_STRING, text, Fid1Encoder.#DIRECT_STRING_MAX)) {
      sink.appendByte(Fid1Encoder.#TAG_STRING_HASH);
      sink.appendBytes(Fid1Encoder.#digestOfText(text));
    }
  }

  /**
   * Feeds a string where the format allows a `null` in its place.
   *
   * @param {?string} text The string, or `null`.
   */
  #feedStringOrNull(text) {
    if (text === null) {
      this.#sink.appendByte(Fid1Encoder.#TAG_NULL);
    } else {
      this.#feedString(text);
    }
  }

  //
  // Static members
  //

  /** @type {number} Byte-length threshold for the direct string form. */
  static #DIRECT_STRING_MAX = 64;

  /**
   * @type {number} How many code units of a long string {@link #digestOfText}
   * encodes at a time.
   */
  static #TEXT_CHUNK = 64 * 1024;

  // The tag bytes: the values of `labs`
  // `docs/specs/space-model-formal-spec/2-hash-byte-format.md` section 2, under
  // this project's names for the types; the feeding below follows that
  // document section by section.
  static #TAG_END           = 0x00;
  static #TAG_HOLE          = 0x01;
  static #TAG_ARRAY         = 0x10;
  static #TAG_RECORD        = 0x11;
  static #TAG_INSTANCE      = 0x12;
  static #TAG_NULL          = 0x20;
  static #TAG_UNDEFINED     = 0x21;
  static #TAG_BOOLEAN       = 0x22;
  static #TAG_FLOAT         = 0x23;
  static #TAG_STRING        = 0x24;
  static #TAG_BLOB          = 0x25;
  static #TAG_INT           = 0x26;
  static #TAG_EPOCH_NSEC    = 0x27;
  static #TAG_EPOCH_DAY     = 0x28;
  static #TAG_HASH          = 0x29;
  static #TAG_SYMBOL        = 0x2a;
  static #TAG_REG_EXP       = 0x2b;
  static #TAG_KEY_PAIR      = 0x2c;
  static #TAG_UNAVAILABLE   = 0x2d;
  static #TAG_DURATION_NSEC = 0x2e;
  static #TAG_DURATION_DAY  = 0x2f;
  static #TAG_STRING_HASH   = 0xf0;

  /**
   * Computes the SHA-256 of a string's UTF-8 (WTF-8) bytes, for the hashed
   * string form. We encode a string of up to {@link Fid1Encoder.#TEXT_CHUNK}
   * code units whole and digest it in one call, and encode a longer one and
   * feed it to a hasher a chunk at a time, so that its encoding is never held
   * whole.
   * A chunk never ends between the two halves of a surrogate pair, so each
   * encodes as it does within the whole.
   *
   * @param {string} text The string.
   * @returns {Uint8Array} The digest.
   */
  static #digestOfText(text) {
    const length = text.length;

    if (length <= Fid1Encoder.#TEXT_CHUNK) {
      return Sha256.digest(Utf8.encode(text));
    }

    const hasher = Sha256.create();

    for (let at = 0; at < length;) {
      let end = Math.min(at + Fid1Encoder.#TEXT_CHUNK, length);
      const last = text.charCodeAt(end - 1);

      if ((end < length) && (last >= 0xd800) && (last <= 0xdbff)) {
        // A high surrogate, which may pair with the next code unit.
        end--;
      }

      hasher.update(Utf8.encode(text.slice(at, end)));
      at = end;
    }

    return hasher.digest();
  }

  static {
    Object.freeze(this);
  }
}
