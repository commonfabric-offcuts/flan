import {
  BaseFabricValue, FabricArray, FabricBytes, FabricHash, FabricSymbol
} from '@this/data-model';
import { FabrivalInternalError, FabrivalRuntimeError } from '@this/error';
import { Sha256 } from '@this/sha256';
import { StackOverflow, TwosComplement, Utf8 } from '@this/util';

import { ByteSink } from '#p/ByteSink';

/**
 * The `fid1` hash algorithm: SHA-256 over a tagged byte stream which encodes
 * a value unambiguously, as the manual's hashing page specifies (and, behind
 * it, the `labs` project's hash byte format). {@link Fid1.hash} is the
 * operation Flan's `.hash` and `.hashUsing(@fid1)` perform;
 * {@link Fid1.streamOf} exposes the byte stream itself, for checking an
 * implementation against the format's examples and fixtures.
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
    return Sha256.digest(Fid1.streamOf(value));
  }

  /**
   * Produces the byte stream which a value hashes over. This is where
   * every value is hashed from, so it is where the engine's stack overflow,
   * if a caller leaves too little of the stack for the value, becomes a
   * runtime error.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Uint8Array} The bytes.
   */
  static streamOf(value) {
    BaseFabricValue.mustBeValue(value);

    const sink = new ByteSink();

    try {
      Fid1.#feedValue(sink, value);
    } catch (e) {
      throw StackOverflow.translate(
        e, () => FabrivalRuntimeError.nestingOutOfStack());
    }

    return sink.bytes;
  }

  /**
   * Feeds a value, as a complete tagged encoding.
   *
   * @param {ByteSink} sink The sink.
   * @param {BaseFabricValue} value The value.
   */
  static #feedValue(sink, value) {
    switch (value.typeName) {
      case 'array': {
        Fid1.#feedArray(sink, value);
        break;
      }

      case 'boolean': {
        sink.appendByte(Fid1.#TAG_BOOLEAN);
        sink.appendByte(value.value ? 0x01 : 0x00);
        break;
      }

      case 'bytes': {
        Fid1.#feedBytes(sink, value.value);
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
        const bytes = value.bytes.value;

        sink.appendByte(Fid1.#TAG_HASH);
        Fid1.#feedString(sink, value.tag.string);
        sink.appendLeb128(bytes.length);
        sink.appendBytes(bytes);
        break;
      }

      case 'instance': {
        sink.appendByte(Fid1.#TAG_INSTANCE);
        Fid1.#feedString(sink, value.tag.string);
        Fid1.#feedValue(sink, value.payload);
        break;
      }

      case 'integer': {
        Fid1.#feedInteger(sink, Fid1.#TAG_INTEGER, value.value);
        break;
      }

      case 'keyPair': {
        sink.appendByte(Fid1.#TAG_KEY_PAIR);
        Fid1.#feedString(sink, value.algorithm);
        Fid1.#feedBytes(sink, value.publicKey.value);
        Fid1.#feedBytes(sink, value.privateKey.value);
        break;
      }

      case 'null': {
        sink.appendByte(Fid1.#TAG_NULL);
        break;
      }

      case 'record': {
        // The keys are in code point order, which is the order of their
        // UTF-8 (WTF-8) bytes, as the format requires.
        sink.appendByte(Fid1.#TAG_RECORD);

        for (const key of value.sortedKeys) {
          Fid1.#feedString(sink, key);
          Fid1.#feedValue(sink, value.getOrNull(key));
        }

        sink.appendByte(Fid1.#TAG_END);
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
  }

  /**
   * Feeds an array: the tag, each element and each maximal run of holes,
   * and the end marker.
   *
   * @param {ByteSink} sink The sink.
   * @param {FabricArray} array The array.
   */
  static #feedArray(sink, array) {
    const items = array.items();

    sink.appendByte(Fid1.#TAG_ARRAY);

    while (items.next()) {
      if (items.holeCount === 0) {
        Fid1.#feedValue(sink, items.element);
      } else {
        sink.appendByte(Fid1.#TAG_HOLE);
        sink.appendLeb128(items.holeCount);
      }
    }

    sink.appendByte(Fid1.#TAG_END);
  }

  /**
   * Feeds a byte array, as a complete tagged `bytes` encoding.
   *
   * @param {ByteSink} sink The sink.
   * @param {Uint8Array} bytes The bytes.
   */
  static #feedBytes(sink, bytes) {
    sink.appendByte(Fid1.#TAG_BYTES);
    sink.appendLeb128(bytes.length);
    sink.appendBytes(bytes);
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
    const bytes = Utf8.encode(text);

    if (bytes.length <= Fid1.#DIRECT_STRING_MAX) {
      sink.appendByte(Fid1.#TAG_STRING);
      sink.appendLeb128(bytes.length);
      sink.appendBytes(bytes);
    } else {
      sink.appendByte(Fid1.#TAG_STRING_HASH);
      sink.appendBytes(Sha256.digest(bytes));
    }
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
