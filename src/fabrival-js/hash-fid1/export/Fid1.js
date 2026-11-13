import {
  BaseFabricValue, FabricBytes, FabricHash, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FabrivalInternalError } from '@this/error';
import { Sha256 } from '@this/sha256';
import { TwosComplement, Utf8 } from '@this/util';

import { ByteSink } from '#p/ByteSink';
import { StreamCollector } from '#p/StreamCollector';

/**
 * The `fid1` hash algorithm: SHA-256 over a tagged byte stream which encodes
 * a value unambiguously, as the manual's hashing page specifies (and, behind
 * it, the `labs` project's hash byte format). {@link Fid1.hash} is the
 * operation Flan's `.hash` and `.hashUsing(@fid1)` perform;
 * {@link Fid1.streamOf} exposes the byte stream itself, for checking an
 * implementation against the format's examples and fixtures.
 *
 * The value walk feeds the stream to a SHA-256 hasher as it goes, through a
 * `ByteSink`, which batches the small pieces in a buffer and passes the large
 * ones straight on; the stream as a whole is built only by
 * {@link Fid1.streamOf}. Feeding one hash context as the walk goes is based
 * on `labs` `base/data-model/src/value-hash/ValueHasher.ts`. The walk keeps
 * its own stack of the containers it is within, so that a value of any depth
 * is hashed.
 */
export class Fid1 {
  //
  // Static members
  //

  /**
   * @type {string} The algorithm name, whose symbol is the resulting hash's
   * tag.
   */
  static NAME = 'fid1';

  /** @type {FabricSymbol} The resulting hash's tag. */
  static #HASH_TAG = new FabricSymbol(Fid1.NAME);

  /** @type {number} Byte-length threshold for the direct string form. */
  static #DIRECT_STRING_MAX = 64;

  /**
   * @type {number} How many code units of a long string {@link #digestOfText}
   * encodes at a time.
   */
  static #TEXT_CHUNK = 64 * 1024;

  // The tag bytes: the names and values of `labs`
  // `docs/specs/space-model-formal-spec/2-hash-byte-format.md` section 2; the
  // feeding below follows that document section by section.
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
  static #TAG_BYTES         = 0x25;
  static #TAG_INTEGER       = 0x26;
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
   * Hashes a value.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricHash} The hash, tagged `fid1`.
   */
  static hash(value) {
    return new FabricHash(
      Fid1.#HASH_TAG, new FabricBytes(Fid1.digestOf(value)));
  }

  /**
   * Computes the digest of a value: the SHA-256 of its byte stream.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Uint8Array} The 32-byte digest.
   */
  static digestOf(value) {
    BaseFabricValue.mustBeValue(value);

    const sink = new ByteSink(Sha256);

    Fid1.#walk(sink, value);

    return sink.finish();
  }

  /**
   * Produces the byte stream which a value hashes over.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Uint8Array} The bytes.
   */
  static streamOf(value) {
    BaseFabricValue.mustBeValue(value);

    const sink = new ByteSink(StreamCollector);

    Fid1.#walk(sink, value);

    return sink.finish();
  }

  /**
   * Feeds a value, as a complete tagged encoding, walking it with a stack of
   * the containers it is within: we feed an array's or record's opening tag
   * as we reach it, then each of its items in turn, then its end tag; and an
   * instance's tag, then its payload. No call recurses, so the depth of the
   * value is bounded by memory alone.
   *
   * @param {ByteSink} sink The sink.
   * @param {BaseFabricValue} value The value.
   */
  static #walk(sink, value) {
    /**
     * @type {Array<*>} The containers the walk is within, innermost last:
     *   a `FabricRecord`, or the `FabricArray.ItemCursor` over an array's
     *   items.
     */
    const open = [];

    /**
     * @type {Array<number>} For each of `open`, the index in a record's
     *   sorted keys of the next one to feed (unused for an array).
     */
    const keyAt = [];

    /** @type {?BaseFabricValue} The value to feed next, if known. */
    let next = value;

    for (;;) {
      if (next !== null) {
        next = Fid1.#feedValue(sink, next, open, keyAt);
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
        const keys = top.sortedKeys;
        let   at   = keyAt[depth - 1];

        while (at < keys.length) {
          const key = keys[at++];

          Fid1.#feedString(sink, key);
          next = Fid1.#feedValue(sink, top.getOrNull(key), open, keyAt);

          if ((next !== null) || (open.length !== depth)) {
            break;
          }
        }

        keyAt[depth - 1] = at;
      } else {
        // An array's items: each element, and each maximal run of holes.
        while (top.next()) {
          if (top.holeCount !== 0) {
            sink.appendByte(Fid1.#TAG_HOLE);
            sink.appendLeb128(top.holeCount);
            continue;
          }

          next = Fid1.#feedValue(sink, top.element, open, keyAt);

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
      sink.appendByte(Fid1.#TAG_END);
      open.pop();
      keyAt.pop();
    }
  }

  /**
   * Feeds one value as a complete tagged encoding, except for a container:
   * of an array or record, feeds the opening tag and pushes it onto the
   * walk's stack, for {@link #walk} to feed its items; of an instance, feeds
   * the tag and returns the payload, for the walk to feed next.
   *
   * @param {ByteSink} sink The sink.
   * @param {BaseFabricValue} value The value.
   * @param {Array<*>} open The walk's stack of containers.
   * @param {Array<number>} keyAt The walk's index of each record's next key.
   * @returns {?BaseFabricValue} The value to feed next (an instance's
   *   payload), or `null` if the walk goes on from its stack.
   */
  static #feedValue(sink, value, open, keyAt) {
    switch (value.typeName) {
      case 'array': {
        sink.appendByte(Fid1.#TAG_ARRAY);
        open.push(value.items());
        keyAt.push(0);
        break;
      }

      case 'boolean': {
        sink.appendByte(Fid1.#TAG_BOOLEAN);
        sink.appendByte(value.value ? 0x01 : 0x00);
        break;
      }

      case 'bytes': {
        Fid1.#feedBytes(sink, value);
        break;
      }

      case 'durationDay': {
        Fid1.#feedInteger(sink, Fid1.#TAG_DURATION_DAY, value.value);
        break;
      }

      case 'durationNsec': {
        Fid1.#feedInteger(sink, Fid1.#TAG_DURATION_NSEC, value.value);
        break;
      }

      case 'epochDay': {
        Fid1.#feedInteger(sink, Fid1.#TAG_EPOCH_DAY, value.value);
        break;
      }

      case 'epochNsec': {
        Fid1.#feedInteger(sink, Fid1.#TAG_EPOCH_NSEC, value.value);
        break;
      }

      case 'float': {
        sink.appendByte(Fid1.#TAG_FLOAT);
        sink.appendFloat64(value.value);
        break;
      }

      case 'hash': {
        const bytes = value.bytes;

        sink.appendByte(Fid1.#TAG_HASH);
        Fid1.#feedString(sink, value.tag.string);
        sink.appendLeb128(bytes.length);
        sink.appendFabricBytes(bytes);
        break;
      }

      case 'instance': {
        sink.appendByte(Fid1.#TAG_INSTANCE);
        Fid1.#feedString(sink, value.tag.string);
        return value.payload;
      }

      case 'integer': {
        Fid1.#feedInteger(sink, Fid1.#TAG_INTEGER, value.value);
        break;
      }

      case 'keyPair': {
        sink.appendByte(Fid1.#TAG_KEY_PAIR);
        Fid1.#feedString(sink, value.algorithm);
        Fid1.#feedBytes(sink, value.publicKey);
        Fid1.#feedBytes(sink, value.privateKey);
        break;
      }

      case 'null': {
        sink.appendByte(Fid1.#TAG_NULL);
        break;
      }

      case 'record': {
        sink.appendByte(Fid1.#TAG_RECORD);
        open.push(value);
        keyAt.push(0);
        break;
      }

      case 'regExp': {
        sink.appendByte(Fid1.#TAG_REG_EXP);
        Fid1.#feedString(sink, value.source);
        Fid1.#feedString(sink, value.flags);
        Fid1.#feedString(sink, value.flavor);
        break;
      }

      case 'string': {
        Fid1.#feedString(sink, value.value);
        break;
      }

      case 'symbol': {
        sink.appendByte(Fid1.#TAG_SYMBOL);
        Fid1.#feedString(sink, value.string);
        break;
      }

      case 'unavailable': {
        sink.appendByte(Fid1.#TAG_UNAVAILABLE);
        Fid1.#feedString(sink, value.reason);
        Fid1.#feedStringOrNull(sink, value.errorKind);
        Fid1.#feedStringOrNull(sink, value.errorMessage);
        break;
      }

      case 'undefined': {
        sink.appendByte(Fid1.#TAG_UNDEFINED);
        break;
      }

      default: {
        throw FabrivalInternalError.unexpectedTypeName(value.typeName);
      }
    }

    return null;
  }

  /**
   * Feeds a `bytes` value, as a complete tagged `bytes` encoding.
   *
   * @param {ByteSink} sink The sink.
   * @param {FabricBytes} bytes The value.
   */
  static #feedBytes(sink, bytes) {
    sink.appendByte(Fid1.#TAG_BYTES);
    sink.appendLeb128(bytes.length);
    sink.appendFabricBytes(bytes);
  }

  /**
   * Feeds an integer under the given tag: the tag, the byte length, and the
   * minimal two's-complement bytes.
   *
   * @param {ByteSink} sink The sink.
   * @param {number} tag The tag byte.
   * @param {bigint} value The integer.
   */
  static #feedInteger(sink, tag, value) {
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
   * @param {ByteSink} sink The sink.
   * @param {string} text The string.
   */
  static #feedString(sink, text) {
    if (!sink.appendShortText(
      Fid1.#TAG_STRING, text, Fid1.#DIRECT_STRING_MAX)) {
      sink.appendByte(Fid1.#TAG_STRING_HASH);
      sink.appendBytes(Fid1.#digestOfText(text));
    }
  }

  /**
   * Computes the SHA-256 of a string's UTF-8 (WTF-8) bytes, for the hashed
   * string form. We encode a string of up to {@link Fid1.#TEXT_CHUNK} code
   * units whole and digest it in one call, and encode a longer one and feed
   * it to a hasher a chunk at a time, so that its encoding is never held
   * whole.
   * A chunk never ends between the two halves of a surrogate pair, so each
   * encodes as it does within the whole.
   *
   * @param {string} text The string.
   * @returns {Uint8Array} The digest.
   */
  static #digestOfText(text) {
    const length = text.length;

    if (length <= Fid1.#TEXT_CHUNK) {
      return Sha256.digest(Utf8.encode(text));
    }

    const hasher = Sha256.create();

    for (let at = 0; at < length;) {
      let end = Math.min(at + Fid1.#TEXT_CHUNK, length);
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

  /**
   * Feeds a string where the format allows a `null` in its place.
   *
   * @param {ByteSink} sink The sink.
   * @param {?string} text The string, or `null`.
   */
  static #feedStringOrNull(sink, text) {
    if (text === null) {
      sink.appendByte(Fid1.#TAG_NULL);
    } else {
      Fid1.#feedString(sink, text);
    }
  }

  static {
    Object.freeze(this);
  }
}
