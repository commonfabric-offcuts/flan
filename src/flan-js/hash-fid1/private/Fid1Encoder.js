import { FabricMessage, FabricRecord } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { Sha256 } from '@this/sha256';
import { StandardQuantUnit } from '@this/standard-pickles';
import { FlanText } from '@this/text-syntax';
import { TwosComplement, Utf8 } from '@this/util';

import { ByteSink } from '#p/ByteSink';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricChar} FabricChar */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/data-model').FabricInt} FabricInt */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricObject} FabricObject */
/** @typedef {import('@this/data-model').FabricQuant} FabricQuant */

/**
 * Encoder of a value as the `fid1` byte stream, for `Fid1`: we feed the stream
 * to a `ByteSink` as we walk the value, keeping our own stack of the containers
 * we are within, so that a value of any depth is encoded. A `quant` under one
 * of the standard quant units with an `int` value
 * (`StandardQuantUnit.forUnit()`) is fed in the stream form of its unit's
 * value, and any other `quant` in the form of a unit-and-number value. A
 * `char`, which the format has no form for, is fed under a tag byte of this
 * project's own. Feeding one hash context as the walk goes is based on `labs`
 * `base/data-model/src/value-hash/ValueHasher.ts` (0BSD). An instance is the
 * state of one walk.
 *
 * The `fid1` stream encodes data, and so an identity-bearing object (an
 * `iota` or an `object`), anywhere in the value, is a runtime error. So is a
 * string or a name with a split surrogate pair, since the format's strings are
 * UTF-16, in which the two halves are the pair. An encoder for the stream of
 * the `flan` algorithm (see `Fid1Stream`) encodes all of these as well: the
 * objects under two tag bytes of this project's own, and a split pair as the
 * three bytes of each half.
 */
export class Fid1Encoder {
  /** @type {ByteSink} The sink the walk feeds. */
  #sink;

  /**
   * @type {Array<*>} The containers the walk is within, innermost last: a
   * `FabricRecord`, the `FabricArray.ItemCursor` over an array's items, or
   * a `FabricMessage`, whose keyword arguments are yet to be fed.
   */
  #open;

  /**
   * @type {Array<?Iterator<[string, BaseFabricValue]>>} For each of {@link
   * #open}, the iterator over a record's properties, in key order (`null` for
   * an array).
   */
  #propertyIterators;

  /**
   * @type {boolean} Whether the walk feeds what the `flan` stream has beyond
   * the `fid1` stream: an identity-bearing object and a split surrogate pair
   * (else it throws a runtime error for one).
   */
  #identity;

  /**
   * Constructs an instance, the state of one walk.
   *
   * @param {ByteSink} sink The sink to feed.
   * @param {boolean} [identity] Whether to feed an identity-bearing object,
   *   where the `fid1` stream has no encoding and the walk otherwise throws
   *   a runtime error.
   */
  constructor(sink, identity = false) {
    this.#sink              = sink;
    this.#identity          = identity;
    this.#open              = [];
    this.#propertyIterators = [];
  }

  //
  // Instance members
  //

  /**
   * Feeds a value, as a complete tagged encoding, walking it with a stack of
   * the containers it is within: we feed an array's or record's opening tag
   * as we reach it, then each of its items in turn, then its end tag; a
   * pickle's tag, then its payload; and a message's tag and name, then its
   * positional arguments, then its keyword arguments. No call recurses, so
   * the depth of the value is bounded by memory alone.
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
      // (which `#feedValue()` has pushed) or a pickle or a message (whose
      // payload or arguments are `next`), or the items are used up.
      const top = open[depth - 1];

      if (top instanceof FabricMessage) {
        // A message whose positional arguments are fed: its keyword
        // arguments come next, and then it is done, with no end tag of its
        // own.
        open.pop();
        iterators.pop();
        next = top.keywords;
        continue;
      } else if (top instanceof FabricRecord) {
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
   * walk's stack, for {@link #encode} to feed its items; of a pickle, feeds
   * the tag and returns the payload, for the walk to feed next; and of a
   * message, feeds the tag and the name, pushes it, and returns its
   * positional arguments.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?BaseFabricValue} The value to feed next (a pickle's
   *   payload, or a message's positional arguments), or `null` if the walk
   *   goes on from its stack.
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
        sink.appendByte(Fid1Encoder.#TAG_BLOB);
        sink.appendLeb128(value.length);
        sink.appendFabricBlob(value);
        break;
      }

      case 'char': {
        this.#feedInteger(Fid1Encoder.#TAG_CHAR,
          BigInt(/** @type {FabricChar} */ (value).value));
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

      case 'pickle': {
        return this.#feedPickle(value);
      }

      case 'int': {
        this.#feedInteger(Fid1Encoder.#TAG_INT, value.value);
        break;
      }

      case 'message': {
        return this.#feedMessage(/** @type {FabricMessage} */ (value));
      }

      case 'null': {
        sink.appendByte(Fid1Encoder.#TAG_NULL);
        break;
      }

      case 'quant': {
        this.#feedQuant(/** @type {FabricQuant} */ (value));
        break;
      }

      case 'record': {
        sink.appendByte(Fid1Encoder.#TAG_RECORD);
        this.#open.push(value);
        this.#propertyIterators.push(
          /** @type {FabricRecord} */ (value).entries());
        break;
      }

      case 'string': {
        this.#feedString(value.text);
        break;
      }

      case 'symbol': {
        sink.appendByte(Fid1Encoder.#TAG_SYMBOL);
        this.#feedString(value.string);
        break;
      }

      case 'undefined': {
        sink.appendByte(Fid1Encoder.#TAG_UNDEFINED);
        break;
      }

      case 'iota': {
        this.#checkIdentity(value);
        this.#feedInteger(Fid1Encoder.#TAG_IOTA,
          /** @type {FabricIota} */ (value).sequence);
        break;
      }

      case 'object': {
        this.#checkIdentity(value);
        sink.appendByte(Fid1Encoder.#TAG_OBJECT);
        this.#feedInteger(Fid1Encoder.#TAG_IOTA,
          /** @type {FabricObject} */ (value).iota.sequence);
        break;
      }

      default: {
        throw FlanInternalError.unexpectedTypeName(value.typeName);
      }
    }

    return null;
  }

  /**
   * Checks that this walk feeds an identity-bearing object, given one.
   *
   * @param {BaseFabricValue} value The object.
   * @throws {FlanRuntimeError} Thrown if this walk does not: an
   *   identity-bearing object is not data, and `fid1` hashes data.
   */
  #checkIdentity(value) {
    if (!this.#identity) {
      throw FlanRuntimeError.cannotHashClass(value.className, 'fid1');
    }
  }

  /**
   * Feeds a message: the tag byte and the name, and then (by the walk) the
   * positional arguments as a complete array and the keyword arguments as a
   * complete record. The message goes on the walk's stack, so that the walk
   * feeds its keyword arguments once its positional ones are done.
   *
   * @param {FabricMessage} message The message.
   * @returns {BaseFabricValue} The positional arguments, for the walk to feed
   *   next.
   */
  #feedMessage(message) {
    this.#sink.appendByte(Fid1Encoder.#TAG_MESSAGE);
    this.#feedString(message.name.string);
    this.#open.push(message);
    this.#propertyIterators.push(null);
    return message.args;
  }

  /**
   * Feeds a pickle: the tag byte and the tag, and then (by the walk) the
   * payload.
   *
   * @param {FabricPickle} pickle The pickle.
   * @returns {BaseFabricValue} The payload, for the walk to feed next.
   */
  #feedPickle(pickle) {
    this.#sink.appendByte(Fid1Encoder.#TAG_PICKLE);
    this.#feedString(pickle.tag.string);
    return pickle.payload;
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
   * Feeds a `quant`. Under one of the standard quant units, with an `int`
   * value, it is fed as the hash byte format's value of that kind: the unit's
   * tag byte, and then the `int` as an integer's length and bytes. Any other
   * is fed as the format's unit-and-number value: the `quant` tag byte, the
   * unit as a string, and the value as a complete value.
   *
   * @param {FabricQuant} quant The quant.
   */
  #feedQuant(quant) {
    const unit     = quant.unit.string;
    const value    = quant.value;
    const standard = StandardQuantUnit.forUnit(unit);

    if ((standard !== null) && (value.typeName === 'int')) {
      this.#feedInteger(standard.hashTagByte,
        /** @type {FabricInt} */ (value).value);
      return;
    }

    this.#sink.appendByte(Fid1Encoder.#TAG_QUANT);
    this.#feedString(unit);
    this.#feedValue(value);
  }

  /**
   * Does {@link #feedString} for a string whose form has a mark in it.
   *
   * @param {string} text The string.
   */
  #feedMarkedString(text) {
    const sink = this.#sink;

    if (!this.#identity && FlanText.hasSplitPair(text)) {
      throw FlanRuntimeError.cannotHashSplitSurrogatePair('fid1');
    }

    // A mark stands for nothing, so the encoding is that of what is between
    // them.
    const segments = FlanText.segmentsOf(text);
    let   length   = 0;

    for (const segment of segments) {
      length += Utf8.encode(segment).length;
    }

    if (length <= Fid1Encoder.#DIRECT_STRING_MAX) {
      sink.appendByte(Fid1Encoder.#TAG_STRING);
      sink.appendLeb128(length);

      for (const segment of segments) {
        sink.appendBytes(Utf8.encode(segment));
      }
    } else {
      const hasher = Sha256.create();

      for (const segment of segments) {
        Fid1Encoder.#updateWithText(hasher, segment);
      }

      sink.appendByte(Fid1Encoder.#TAG_STRING_HASH);
      sink.appendBytes(hasher.digest());
    }
  }

  /**
   * Feeds a string, as a complete tagged `string` encoding: the direct form
   * (tag, byte length, UTF-8 bytes) when the UTF-8 encoding is at most 64
   * bytes, and the hashed form (tag, SHA-256 of the UTF-8 bytes) otherwise.
   *
   * @param {string} text The string, in the form `FlanText` defines.
   * @throws {FlanRuntimeError} Thrown if the string has a split surrogate pair
   *   and this is a `fid1` stream.
   */
  #feedString(text) {
    const sink = this.#sink;

    if (sink.appendShortText(
      Fid1Encoder.#TAG_STRING, text, Fid1Encoder.#DIRECT_STRING_MAX)) {
      return;
    } else if (FlanText.hasMark(text)) {
      this.#feedMarkedString(text);
    } else {
      sink.appendByte(Fid1Encoder.#TAG_STRING_HASH);
      sink.appendBytes(Fid1Encoder.#digestOfText(text));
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

  // The tag bytes: the values of section 2 of the `labs` project's
  // specification of the stream
  // (`archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md`),
  // under this project's names for the types, except those of the standard
  // quant units, which their descriptions give; the feeding below follows that
  // document section by section.
  static #TAG_END         = 0x00;
  static #TAG_HOLE        = 0x01;
  static #TAG_ARRAY       = 0x10;
  static #TAG_RECORD      = 0x11;
  static #TAG_PICKLE      = 0x12;
  static #TAG_NULL        = 0x20;
  static #TAG_UNDEFINED   = 0x21;
  static #TAG_BOOLEAN     = 0x22;
  static #TAG_FLOAT       = 0x23;
  static #TAG_STRING      = 0x24;
  static #TAG_BLOB        = 0x25;
  static #TAG_INT         = 0x26;
  static #TAG_HASH        = 0x29;
  static #TAG_SYMBOL      = 0x2a;
  static #TAG_QUANT       = 0x30;
  static #TAG_STRING_HASH = 0xf0;

  // The tag byte of a message, which the format reserves as `TAG_MESSAGE`
  // (section 4.23), as it reserves `TAG_QUANT`.
  static #TAG_MESSAGE = 0x13;

  // The tag bytes of the identity-bearing objects and of a `char`, which are
  // this project's own: values the format leaves unassigned, which change if it
  // assigns them.
  static #TAG_IOTA   = 0x80;
  static #TAG_OBJECT = 0x81;
  static #TAG_CHAR   = 0x82;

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

    Fid1Encoder.#updateWithText(hasher, text);

    return hasher.digest();
  }

  /**
   * Feeds a string's UTF-8 (WTF-8) bytes to a hasher, a chunk at a time (see
   * {@link #digestOfText}).
   *
   * @param {*} hasher The hasher, as `Sha256.create()` makes it.
   * @param {string} text The string.
   */
  static #updateWithText(hasher, text) {
    const { length } = text;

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
  }

  static {
    Object.freeze(this);
  }
}
