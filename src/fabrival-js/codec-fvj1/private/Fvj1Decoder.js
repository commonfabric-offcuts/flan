import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricDurationDay,
  FabricDurationNsec, FabricEpochDay, FabricEpochNsec, FabricFloat,
  FabricHash, FabricInstance, FabricInteger, FabricKeyPair, FabricNull,
  FabricRecord, FabricRegExp, FabricString, FabricSymbol, FabricUnavailable,
  FabricUndefined
} from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';
import { Base64Url, StringUtil, TagSyntax, TwosComplement } from '@this/util';

import { Fvj1Util } from '#p/Fvj1Util';

/** @typedef {import('@this/codec-json').JsonNode} JsonNode */

/**
 * Decoder from JSON nodes (the text's structure, as `JsonReader` reads it) to
 * values, per the manual's `fvj1.md`: tagged objects become the standard
 * types or instances, `/object` and `/quote` are unwrapped, `/hole` runs
 * become array holes, and everything else is itself.
 *
 * A value nests at most `BaseFabricValue.MAX_DEPTH` levels, counted as the
 * values are (each array, record, and instance a level), not as the JSON
 * is: an escape or a tagged form's wrapper is a level of the JSON but not
 * of the value, and the state of a standard type is no level of it at all.
 * So the decoder counts the levels itself, and refuses the container that
 * would open one past the limit, located at its JSON; the reader
 * (`JsonReader`) holds the JSON only to as deep as a value within the limit
 * can need (see `Fvj1Parser`).
 */
export class Fvj1Decoder {
  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The `SpecialNumber@1` states, in order. */
  static #SPECIAL_NUMBERS = Object.freeze(['-0', 'NaN', '+Infinity', '-Infinity']);

  /** @type {ReadonlyArray<number>} The values of the special numbers. */
  static #SPECIAL_VALUES = Object.freeze([-0, NaN, Infinity, -Infinity]);

  /**
   * @type {Map<string, function(new:*, FabricInteger)>} The temporal classes
   * by tag.
   */
  static #TEMPORAL_CLASSES = new Map([
    ['DurationDay@1', FabricDurationDay], ['DurationNsec@1', FabricDurationNsec],
    ['EpochDay@1', FabricEpochDay], ['EpochNsec@1', FabricEpochNsec]
  ]);

  /**
   * Decodes a node.
   *
   * @param {JsonNode} node The node.
   * @returns {BaseFabricValue} The value.
   */
  static decode(node) {
    return Fvj1Decoder.#decode(node, 0);
  }

  /**
   * Checks that a container may open one level further in than its
   * surroundings, refusing it if that would be past the limit.
   *
   * @param {JsonNode} node The container's node, for the error.
   * @param {number} depth How many levels enclose it.
   * @throws {FabrivalSyntaxError} Thrown if the level would be past the
   *   limit.
   */
  static #checkDepth(node, depth) {
    if (depth >= BaseFabricValue.MAX_DEPTH) {
      throw FabrivalSyntaxError.nestingTooDeep(
        BaseFabricValue.MAX_DEPTH, node.location);
    }
  }

  /**
   * Decodes a node, inside the given number of levels.
   *
   * @param {JsonNode} node The node.
   * @param {number} depth How many levels enclose it.
   * @returns {BaseFabricValue} The value.
   */
  static #decode(node, depth) {
    switch (node.kind) {
      case 'null':    return FabricNull.INSTANCE;
      case 'boolean': return FabricBoolean.from(node.value);
      case 'number':  return Fvj1Decoder.#decodeNumber(node);
      case 'string':  return new FabricString(node.value);
      case 'array':   return Fvj1Decoder.#decodeArray(node, depth);
      default:        return Fvj1Decoder.#decodeObject(node, depth);
    }
  }

  /**
   * Decodes a number, refusing negative zero: the format writes that value
   * only as `SpecialNumber@1`.
   *
   * @param {JsonNode} node The number node.
   * @returns {FabricFloat} The float.
   */
  static #decodeNumber(node) {
    if (Object.is(node.value, -0)) {
      throw FabrivalSyntaxError.jsonNegativeZero(node.location);
    }

    return new FabricFloat(node.value);
  }

  /**
   * Decodes an array, expanding `/hole` runs.
   *
   * @param {JsonNode} node The array node.
   * @param {number} depth How many levels enclose it.
   * @returns {FabricArray} The array.
   */
  static #decodeArray(node, depth) {
    Fvj1Decoder.#checkDepth(node, depth);

    const items   = node.items;
    const builder = new FabricArray.Builder();

    for (let i = 0; i < items.length; i++) {
      const item  = items[i];
      const count = Fvj1Decoder.#holeCountOf(item, builder.length);

      if (count === null) {
        if (builder.length === FabricArray.MAX_LENGTH) {
          throw FabrivalSyntaxError.arrayTooLong(
            FabricArray.MAX_LENGTH, item.location);
        }

        // A nested array is decoded from here directly, rather than through
        // `#decode()`, to spend as little of the stack per level as can be.
        builder.addElement((item.kind === 'array')
          ? Fvj1Decoder.#decodeArray(item, depth + 1)
          : Fvj1Decoder.#decode(item, depth + 1));
      } else {
        builder.addHoles(count);
      }
    }

    return builder.build();
  }

  /**
   * Decodes an object: a record, an escape, a standard type, or an instance.
   *
   * @param {JsonNode} node The object node.
   * @param {number} depth How many levels enclose it.
   * @returns {BaseFabricValue} The value.
   */
  static #decodeObject(node, depth) {
    const reserved = node.entries.find((e) => e.key.startsWith('/'));

    if (reserved === undefined) {
      Fvj1Decoder.#checkDepth(node, depth);
      return Fvj1Decoder.#recordFrom(
        node.entries, Fvj1Decoder.#decode, depth + 1);
    } else if (node.entries.length !== 1) {
      throw FabrivalSyntaxError.fvj1ReservedKeyAmongOthers(
        Fvj1Decoder.#displayKey(reserved.key), reserved.keyLocation);
    }

    const { key, value } = reserved;
    const tag = key.slice(1);

    switch (key) {
      case '/': {
        throw FabrivalSyntaxError.fvj1EmptyTag(reserved.keyLocation);
      }

      case '/hole': {
        throw FabrivalSyntaxError.fvj1HoleOutsideArray(reserved.keyLocation);
      }

      case '/object': {
        if (value.kind !== 'object') {
          throw FabrivalSyntaxError.fvj1EscapeNotObject(value.location);
        }
        Fvj1Decoder.#checkDepth(node, depth);
        return Fvj1Decoder.#recordFrom(
          value.entries, Fvj1Decoder.#decode, depth + 1);
      }

      case '/quote': {
        return Fvj1Decoder.#decodeLiteral(value, depth);
      }
    }

    if (!TagSyntax.isTypeTag(tag)) {
      throw FabrivalSyntaxError.fvj1NotATypeTag(
        Fvj1Decoder.#displayKey(key), reserved.keyLocation);
    }

    const standard = Fvj1Decoder.#decodeStandard(tag, value);

    if (standard !== null) {
      return standard;
    }

    Fvj1Decoder.#checkDepth(node, depth);
    return new FabricInstance(
      new FabricSymbol(tag), Fvj1Decoder.#decode(value, depth + 1));
  }

  /**
   * Decodes a node literally, as inside `/quote`: no key is reserved and no
   * object is a tagged form.
   *
   * @param {JsonNode} node The node.
   * @param {number} depth How many levels enclose it.
   * @returns {BaseFabricValue} The value.
   */
  static #decodeLiteral(node, depth) {
    switch (node.kind) {
      case 'array': {
        Fvj1Decoder.#checkDepth(node, depth);
        const items   = node.items;
        const builder = new FabricArray.Builder();
        for (let i = 0; i < items.length; i++) {
          builder.addElement(Fvj1Decoder.#decodeLiteral(items[i], depth + 1));
        }
        return builder.build();
      }

      case 'object': {
        Fvj1Decoder.#checkDepth(node, depth);
        return Fvj1Decoder.#recordFrom(
          node.entries, Fvj1Decoder.#decodeLiteral, depth + 1);
      }

      default: {
        return Fvj1Decoder.#decode(node, depth);
      }
    }
  }

  /**
   * Decodes a standard type's state, if the tag is a standard type.
   *
   * @param {string} tag The tag.
   * @param {JsonNode} state The state node.
   * @returns {?BaseFabricValue} The value, or `null` if the tag is not a
   *   standard type.
   */
  static #decodeStandard(tag, state) {
    switch (tag) {
      case 'Undefined@1': {
        if (state.kind !== 'null') {
          throw FabrivalSyntaxError.fvj1StateBadKind(tag, '`null`', state.location);
        }
        return FabricUndefined.INSTANCE;
      }

      case 'Symbol@1': {
        return new FabricSymbol(Fvj1Decoder.#stringState(tag, state));
      }

      case 'SpecialNumber@1': {
        const text  = Fvj1Decoder.#stringState(tag, state);
        const index = Fvj1Decoder.#SPECIAL_NUMBERS.indexOf(text);
        if (index < 0) {
          const what = `one of ${Fvj1Decoder.#SPECIAL_NUMBERS.map((s) => `\`"${s}"\``).join(', ')}`;
          throw FabrivalSyntaxError.fvj1StateBadKind(tag, what, state.location);
        }
        return new FabricFloat(Fvj1Decoder.#SPECIAL_VALUES[index]);
      }

      case 'BigInt@1': {
        return Fvj1Decoder.#integerState(tag, state);
      }

      case 'Bytes@1': {
        return new FabricBytes(Fvj1Decoder.#base64urlState(tag, state));
      }

      case 'Hash@1': {
        const parts = Fvj1Decoder.#objectState(tag, state, ['hash', 'tag'], []);
        const bytes = Fvj1Decoder.#base64urlState(tag, parts.hash, 'hash');
        if (bytes.length === 0) {
          throw FabrivalSyntaxError.fvj1StateEmptyProperty(tag, 'hash', parts.hash.location);
        }
        const hashTag = Fvj1Decoder.#stringState(tag, parts.tag, 'tag');
        if (!TagSyntax.isTag(hashTag)) {
          throw FabrivalSyntaxError.fvj1StateHashTagOutsideSyntax(
            tag, parts.tag.location);
        }
        return new FabricHash(
          new FabricSymbol(hashTag), new FabricBytes(bytes));
      }

      case 'KeyPair@1': {
        const parts = Fvj1Decoder.#objectState(
          tag, state, ['algorithm', 'privateKey', 'publicKey'], []);
        const algorithm = Fvj1Decoder.#stringState(tag, parts.algorithm, 'algorithm');
        if (algorithm === '') {
          throw FabrivalSyntaxError.fvj1StateEmptyProperty(
            tag, 'algorithm', parts.algorithm.location);
        }
        return new FabricKeyPair(
          algorithm,
          new FabricBytes(Fvj1Decoder.#base64urlState(tag, parts.publicKey, 'publicKey')),
          new FabricBytes(Fvj1Decoder.#base64urlState(tag, parts.privateKey, 'privateKey')));
      }

      case 'RegExp@1': {
        const parts = Fvj1Decoder.#objectState(
          tag, state, ['flags', 'flavor', 'source'], []);
        return new FabricRegExp(
          Fvj1Decoder.#stringState(tag, parts.source, 'source'),
          Fvj1Decoder.#stringState(tag, parts.flags, 'flags'),
          Fvj1Decoder.#stringState(tag, parts.flavor, 'flavor'));
      }

      case 'Unavailable@1': {
        return Fvj1Decoder.#unavailableState(tag, state);
      }
    }

    const temporal = Fvj1Decoder.#TEMPORAL_CLASSES.get(tag);

    return temporal
      ? new temporal(Fvj1Decoder.#integerState(tag, state))
      : null;
  }

  /**
   * Decodes a base64url string state, padding allowed, to bytes.
   *
   * @param {string} tag The tag, for errors.
   * @param {JsonNode} state The state node.
   * @param {?string} [key] The property holding the state, if it is one.
   * @returns {Uint8Array} The bytes.
   */
  static #base64urlState(tag, state, key = null) {
    const text     = Fvj1Decoder.#stringState(tag, state, key);
    const bytes    = Fvj1Util.decodeBase64url(text);

    if (bytes !== null) {
      return bytes;
    }

    const problem = Fvj1Util.base64urlProblemOf(text);

    switch (problem?.kind) {
      case undefined: {
        return Base64Url.decode(Fvj1Util.unpadBase64url(text));
      }

      case 'badLength': {
        throw FabrivalSyntaxError.fvj1StateBase64urlBadLength(
          tag, state.location);
      }

      case 'badPadding': {
        throw FabrivalSyntaxError.fvj1StateBase64urlBadPadding(
          tag, state.location);
      }

      case 'badCharacter': {
        throw FabrivalSyntaxError.fvj1StateBase64urlBadCharacter(
          tag, problem.char, state.location);
      }

      default: {
        throw FabrivalSyntaxError.fvj1StateBase64urlNonCanonical(
          tag, state.location);
      }
    }
  }

  /**
   * Renders a key for an error message: its content as Flan's string
   * syntax writes it (so a control character or unpaired surrogate appears as
   * a `\u{...}` escape and the message stays on one line), without quotes.
   *
   * @param {string} key The key.
   * @returns {string} The rendering.
   */
  static #displayKey(key) {
    return StringUtil.escapeContent(key);
  }

  /**
   * Gets the hole count of an array item, if the item is a `/hole` marker.
   *
   * @param {JsonNode} item The item.
   * @param {number} lengthSoFar The length of the array before the item,
   *   holes included.
   * @returns {?number} The count, or `null` if the item is not a marker.
   * @throws {FabrivalSyntaxError} Thrown if the count is not a positive
   *   integer, or would make the array longer than `FabricArray.MAX_LENGTH`.
   */
  static #holeCountOf(item, lengthSoFar) {
    if ((item.kind !== 'object') || (item.entries.length !== 1)
        || (item.entries[0].key !== '/hole')) {
      return null;
    }

    const count = item.entries[0].value;

    if ((count.kind !== 'number') || !Number.isInteger(count.value)
        || (count.value < 1)) {
      throw FabrivalSyntaxError.fvj1HoleCountInvalid(count.location);
    } else if (count.value > (FabricArray.MAX_LENGTH - lengthSoFar)) {
      throw FabrivalSyntaxError.arrayTooLong(
        FabricArray.MAX_LENGTH, count.location);
    }

    return count.value;
  }

  /**
   * Decodes an integer state (minimal two's-complement bytes in base64url).
   *
   * @param {string} tag The tag, for errors.
   * @param {JsonNode} state The state node.
   * @returns {FabricInteger} The integer.
   */
  static #integerState(tag, state) {
    const bytes = Fvj1Decoder.#base64urlState(tag, state);

    if (bytes.length === 0) {
      throw FabrivalSyntaxError.fvj1StateIntegerEmpty(tag, state.location);
    } else if (!TwosComplement.isMinimal(bytes)) {
      throw FabrivalSyntaxError.fvj1StateIntegerNotMinimal(tag, state.location);
    }

    const value = ((bytes.length * 8) <= FabricInteger.SURE_BITS)
      ? TwosComplement.toBigint(bytes)
      : Fvj1Decoder.#largeIntegerFrom(bytes, state);

    return new FabricInteger(value);
  }

  /**
   * Converts the bytes of an integer state too many to be converted with no
   * checks around them, refusing an integer too large for this
   * implementation.
   *
   * @param {Uint8Array} bytes The minimal two's-complement bytes.
   * @param {JsonNode} state The state node, for errors.
   * @returns {bigint} The value.
   */
  static #largeIntegerFrom(bytes, state) {
    // The magnitude of a minimal state of `n` bytes is of at least
    // `8 * (n - 1)` bits, and at most `8 * n`.
    const mostBits = bytes.length * 8;

    return FabricInteger.convertWithin(
      () => TwosComplement.toBigint(bytes), mostBits - 8, mostBits,
      () => FabrivalSyntaxError.integerTooLarge(
        FabricInteger.MAX_BITS, state.location));
  }

  /**
   * Checks that a state is an object with exactly the given properties, and
   * returns them by key.
   *
   * @param {string} tag The tag, for errors.
   * @param {JsonNode} state The state node.
   * @param {Array<string>} required The required keys.
   * @param {Array<string>} optional The allowed optional keys.
   * @returns {object} The property nodes by key.
   */
  static #objectState(tag, state, required, optional) {
    if (state.kind !== 'object') {
      throw FabrivalSyntaxError.fvj1StateBadKind(tag, 'an object', state.location);
    }

    const result = {};

    for (const entry of state.entries) {
      const key = entry.key;

      if (!(required.includes(key) || optional.includes(key))) {
        throw FabrivalSyntaxError.fvj1StateExtraProperty(
          tag, key, entry.keyLocation);
      }
      result[key] = entry.value;
    }

    for (const key of required) {
      if (!(key in result)) {
        throw FabrivalSyntaxError.fvj1StateMissingProperty(
          tag, key, state.location);
      }
    }

    return result;
  }

  /**
   * Makes a record from object entries, decoding each value with the given
   * function, with a plain loop, which costs no stack per level beyond the
   * frames of the decoding itself.
   *
   * @param {ReadonlyArray<object>} entries The entries.
   * @param {(node: JsonNode, depth: number) => BaseFabricValue} decodeValue
   *   The value decoder.
   * @param {number} depth How many levels enclose each value.
   * @returns {FabricRecord} The record.
   */
  static #recordFrom(entries, decodeValue, depth) {
    const properties = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const value = entry.value;

      // A nested object, the commonest nesting, is decoded from here
      // directly, rather than through `#decode()`, to spend as little of the
      // stack per level as can be.
      properties.push([entry.key,
        ((value.kind === 'object') && (decodeValue === Fvj1Decoder.#decode))
          ? Fvj1Decoder.#decodeObject(value, depth)
          : decodeValue(value, depth)]);
    }

    return new FabricRecord(properties);
  }

  /**
   * Checks that a state (or one of its properties) is a string, returning it.
   *
   * @param {string} tag The tag, for errors.
   * @param {JsonNode} state The node.
   * @param {?string} [key] The property holding the state, if it is one.
   * @returns {string} The string.
   */
  static #stringState(tag, state, key = null) {
    if (state.kind !== 'string') {
      throw (key === null)
        ? FabrivalSyntaxError.fvj1StateBadKind(tag, 'a string', state.location)
        : FabrivalSyntaxError.fvj1StatePropertyBadKind(
          tag, key, 'a string', state.location);
    }

    return state.value;
  }

  /**
   * Decodes an `Unavailable@1` state.
   *
   * @param {string} tag The tag.
   * @param {JsonNode} state The state node.
   * @returns {FabricUnavailable} The value.
   */
  static #unavailableState(tag, state) {
    const parts  = Fvj1Decoder.#objectState(
      tag, state, ['reason'], ['errorKind', 'errorMessage']);
    const reason = Fvj1Decoder.#stringState(tag, parts.reason, 'reason');
    const kind   = parts.errorKind
      ? Fvj1Decoder.#stringState(tag, parts.errorKind, 'errorKind')
      : null;
    const message = parts.errorMessage
      ? Fvj1Decoder.#stringState(tag, parts.errorMessage, 'errorMessage')
      : null;

    if (!FabricUnavailable.REASONS.includes(reason)) {
      throw FabrivalSyntaxError.fvj1StateUnavailableUnknownReason(
        reason, state.location);
    } else if (reason === 'error') {
      if (kind === null) {
        throw FabrivalSyntaxError.fvj1StateUnavailableErrorNeedsKind(
          state.location);
      } else if (!FabricUnavailable.ERROR_KINDS.includes(kind)) {
        throw FabrivalSyntaxError.fvj1StateUnavailableUnknownErrorKind(
          kind, state.location);
      }
    } else if (kind !== null) {
      throw FabrivalSyntaxError.fvj1StateUnavailableReasonTakesNoKind(
        reason, state.location);
    } else if (message !== null) {
      throw FabrivalSyntaxError.fvj1StateUnavailableReasonTakesNoMessage(
        reason, state.location);
    }

    return new FabricUnavailable(reason, kind, message);
  }

  static {
    Object.freeze(this);
  }
}
