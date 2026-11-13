import {
  FabricArray, FabricBoolean, FabricBytes, FabricDurationDay,
  FabricDurationNsec, FabricEpochDay, FabricEpochNsec, FabricFloat,
  FabricHash, FabricInstance, FabricInteger, FabricKeyPair, FabricNull,
  FabricRecord, FabricRegExp, FabricString, FabricSymbol, FabricUnavailable,
  FabricUndefined
} from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';
import {
  Base64Url, FormatLimits, StringUtil, TagSyntax, TwosComplement
} from '@this/util';

import { Fvj1DecodeFrame } from '#p/Fvj1DecodeFrame';
import { Fvj1Util } from '#p/Fvj1Util';

/** @typedef {import('@this/codec-json').JsonEntry} JsonEntry */
/** @typedef {import('@this/codec-json').JsonNode} JsonNode */
/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {InstanceType<typeof FabricArray.Builder>} ArrayBuilder */

/**
 * Decoder from JSON nodes (the text's structure, as `JsonReader` reads it) to
 * values, per the manual's `fvj1.md`: tagged objects become the standard
 * types or instances, `/object` and `/quote` are unwrapped, `/hole` runs
 * become array holes, and everything else is itself.
 */
export class Fvj1Decoder {
  //
  // Static members
  //

  /**
   * @type {symbol} What a step of {@link #decode} yields when the next thing to
   * do is to decode one of the contents of the innermost open value (its
   * frame's `next`), rather than a finished value.
   */
  static #DECODE_VALUE = Symbol('decodeValue');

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
   * @type {RegExp} Matcher for a hole count as written: a positive integer
   * in digits alone, with no fraction or exponent.
   */
  static #HOLE_COUNT_REGEX = /^[1-9][0-9]*$/;

  /**
   * @type {number} The most digits a hole count within
   * `FabricArray.MAX_LENGTH` can have.
   */
  static #HOLE_COUNT_MAX_DIGITS = String(FabricArray.MAX_LENGTH).length;

  /**
   * Decodes a node. We decode arrays, records, and instances in a loop over a
   * stack of the open ones, so that the depth decoded is bounded by memory, not
   * by the engine's call stack. The loop counts the value's levels as the
   * format does, each array, record, and instance a level (and an escape,
   * `/hole` entry, or standard type's state none), and throws a syntax error
   * for one past `FormatLimits.MAX_DEPTH`, located at the `[` or `{` where its
   * text starts.
   *
   * @param {JsonNode} node The node.
   * @returns {BaseFabricValue} The value.
   */
  static decode(node) {
    /** @type {Array<Fvj1DecodeFrame>} */
    const stack  = [];
    let   result = Fvj1Decoder.#begin(node, false, stack);

    for (;;) {
      if (result === Fvj1Decoder.#DECODE_VALUE) {
        const top = stack[stack.length - 1];

        result = Fvj1Decoder.#begin(
          /** @type {JsonNode} */ (top.next),
          top.literal, stack);
      } else if (stack.length === 0) {
        return /** @type {BaseFabricValue} */ (result);
      } else {
        result = Fvj1Decoder.#feed(
          stack[stack.length - 1],
          /** @type {BaseFabricValue} */ (result), stack);
      }
    }
  }

  /**
   * Helper for {@link #decode}, which begins decoding a node: decodes a
   * scalar, an escaped scalar, or a standard type whole, and opens an array,
   * record, or instance, decoding it whole if it holds nothing to decode and
   * otherwise pushing it.
   *
   * @param {JsonNode} node The node.
   * @param {boolean} literal Whether it is decoded literally, as inside
   *   `/quote`.
   * @param {Array<Fvj1DecodeFrame>} stack The open values.
   * @returns {BaseFabricValue|symbol} The value, or {@link #DECODE_VALUE} if a
   *   value opened and the next step decodes one of its contents.
   */
  static #begin(node, literal, stack) {
    switch (node.kind) {
      case 'array': {
        const frame = Fvj1Decoder.#open('array', node, literal, stack);

        frame.items   = node.items;
        frame.builder = new FabricArray.Builder();

        return Fvj1Decoder.#arrayNext(frame, stack);
      }

      case 'object': {
        return literal
          ? Fvj1Decoder.#beginRecord(node, node.entries, true, stack)
          : Fvj1Decoder.#beginObject(node, stack);
      }

      default: {
        return /** @type {BaseFabricValue} */ (Fvj1Decoder.#scalarFrom(node));
      }
    }
  }

  /**
   * Begins decoding a record, from its entries.
   *
   * @param {JsonNode} node The node where the record's text starts.
   * @param {ReadonlyArray<JsonEntry>} entries The record's entries.
   * @param {boolean} literal Whether its values are decoded literally.
   * @param {Array<Fvj1DecodeFrame>} stack The open values.
   * @returns {BaseFabricValue|symbol} The record, finished, or
   *   {@link #DECODE_VALUE}.
   */
  static #beginRecord(node, entries, literal, stack) {
    const frame = Fvj1Decoder.#open('record', node, literal, stack);

    frame.entries    = entries;
    frame.properties = [];

    return Fvj1Decoder.#recordNext(frame, stack);
  }

  /**
   * Helper for {@link #feed}, which gives an open value the value just decoded
   * for it and decodes on.
   *
   * @param {Fvj1DecodeFrame} frame The open value.
   * @param {BaseFabricValue} value The value.
   * @param {Array<Fvj1DecodeFrame>} stack The open values.
   * @returns {BaseFabricValue|symbol} The open value, finished, or
   *   {@link #DECODE_VALUE}.
   */
  static #feed(frame, value, stack) {
    switch (frame.kind) {
      case 'array': {
        /** @type {ArrayBuilder} */ (frame.builder).addElement(value);
        frame.index++;
        return Fvj1Decoder.#arrayNext(frame, stack);
      }

      case 'record': {
        /** @type {Array<[string, BaseFabricValue]>} */ (frame.properties)
          .push([frame.entries[frame.index].key, value]);
        frame.index++;
        return Fvj1Decoder.#recordNext(frame, stack);
      }

      default: {
        stack.pop();
        return new FabricInstance(
          /** @type {FabricSymbol} */ (frame.tag), value);
      }
    }
  }

  /**
   * Opens an array, a record, or an instance, throwing a syntax error if it
   * would be deeper than `FormatLimits.MAX_DEPTH`.
   *
   * @param {string} kind What opens: `array`, `record`, or `instance`.
   * @param {JsonNode} node The node where its text starts, for the error.
   * @param {boolean} literal Whether its contents are decoded literally.
   * @param {Array<Fvj1DecodeFrame>} stack The open values.
   * @returns {Fvj1DecodeFrame} Its frame, pushed.
   * @throws {FabrivalSyntaxError} Thrown if it is too deep.
   */
  static #open(kind, node, literal, stack) {
    const outer = (stack.length === 0) ? 0 : stack[stack.length - 1].depth;
    const depth = outer + 1;

    if (depth > FormatLimits.MAX_DEPTH) {
      throw FabrivalSyntaxError.nestingTooDeep(
        FormatLimits.MAX_DEPTH, node.location);
    }

    const frame = new Fvj1DecodeFrame(kind, depth, literal);

    stack.push(frame);
    return frame;
  }

  /**
   * Decodes an open record's entries from the next one: each scalar value in
   * place, until a value is anything else (which the next step then decodes for
   * the record) or the record is finished.
   *
   * @param {Fvj1DecodeFrame} frame The record.
   * @param {Array<Fvj1DecodeFrame>} stack The open values.
   * @returns {BaseFabricValue|symbol} The record, finished, or
   *   {@link #DECODE_VALUE}.
   */
  static #recordNext(frame, stack) {
    const entries    = frame.entries;
    const properties =
      /** @type {Array<[string, BaseFabricValue]>} */ (frame.properties);

    while (frame.index < entries.length) {
      const entry  = entries[frame.index];
      const scalar = Fvj1Decoder.#scalarFrom(entry.value);

      if (scalar === null) {
        frame.next = entry.value;
        return Fvj1Decoder.#DECODE_VALUE;
      }

      properties.push([entry.key, scalar]);
      frame.index++;
    }

    stack.pop();
    return new FabricRecord(properties);
  }

  /**
   * Gets the value a scalar node denotes: `null`, a boolean, a number (never
   * negative zero, which the format writes only as `SpecialNumber@1`), or a
   * string.
   *
   * @param {JsonNode} node The node.
   * @returns {?BaseFabricValue} The value, or `null` if the node is an array
   *   or object.
   */
  static #scalarFrom(node) {
    switch (node.kind) {
      case 'null':    return FabricNull.INSTANCE;
      case 'boolean': return FabricBoolean.from(node.value);
      case 'number':  return Fvj1Decoder.#decodeNumber(node);
      case 'string':  return new FabricString(node.value);
      default:        return null;
    }
  }

  /**
   * Decodes a number, throwing a syntax error for negative zero: the format
   * writes that value only as `SpecialNumber@1`.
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
   * Decodes an open array's items from the next one, expanding `/hole` runs and
   * decoding each scalar element in place, until an element is anything else
   * (which the next step then decodes for the array) or the array is finished.
   * Inside `/quote`, no item is a `/hole` run.
   *
   * @param {Fvj1DecodeFrame} frame The array.
   * @param {Array<Fvj1DecodeFrame>} stack The open values.
   * @returns {BaseFabricValue|symbol} The array, finished, or
   *   {@link #DECODE_VALUE}.
   */
  static #arrayNext(frame, stack) {
    const items   = frame.items;
    const builder = /** @type {ArrayBuilder} */ (frame.builder);

    while (frame.index < items.length) {
      const item  = items[frame.index];
      const count = frame.literal
        ? null
        : Fvj1Decoder.#holeCountOf(item, builder.length);

      if (count !== null) {
        builder.addHoles(count);
        frame.index++;
        continue;
      } else if (!frame.literal
          && (builder.length === FabricArray.MAX_LENGTH)) {
        throw FabrivalSyntaxError.arrayTooLong(
          FabricArray.MAX_LENGTH, item.location);
      }

      const scalar = Fvj1Decoder.#scalarFrom(item);

      if (scalar === null) {
        frame.next = item;
        return Fvj1Decoder.#DECODE_VALUE;
      }

      builder.addElement(scalar);
      frame.index++;
    }

    stack.pop();
    return builder.build();
  }

  /**
   * Begins decoding an object outside `/quote`: a record, an escape, a
   * standard type, or an instance.
   *
   * @param {JsonNode} node The object node.
   * @param {Array<Fvj1DecodeFrame>} stack The open values.
   * @returns {BaseFabricValue|symbol} The value, or {@link #DECODE_VALUE} if a
   *   record or instance opened and the next step decodes one of its contents.
   */
  static #beginObject(node, stack) {
    const reserved = node.entries.find((e) => e.key.startsWith('/'));

    if (reserved === undefined) {
      return Fvj1Decoder.#beginRecord(node, node.entries, false, stack);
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
        return Fvj1Decoder.#beginRecord(node, value.entries, false, stack);
      }

      case '/quote': {
        return Fvj1Decoder.#begin(value, true, stack);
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

    const frame = Fvj1Decoder.#open('instance', node, false, stack);

    frame.tag  = new FabricSymbol(tag);
    frame.next = value;
    return Fvj1Decoder.#DECODE_VALUE;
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
        // A new array (see `#base64urlState()`), used no further.
        return FabricBytes._unsafe_adoptBytes(
          Fvj1Decoder.#base64urlState(tag, state));
      }

      case 'Hash@1': {
        const parts = Fvj1Decoder.#objectState(tag, state, ['hash', 'tag'], []);
        const bytes = Fvj1Decoder.#base64urlState(tag, parts.hash, 'hash');
        const hashTag = Fvj1Decoder.#stringState(tag, parts.tag, 'tag');
        if (!TagSyntax.isTag(hashTag)) {
          throw FabrivalSyntaxError.fvj1StateHashTagOutsideSyntax(
            tag, parts.tag.location);
        }
        // A new array (see `#base64urlState()`), used no further.
        return new FabricHash(
          new FabricSymbol(hashTag), FabricBytes._unsafe_adoptBytes(bytes));
      }

      case 'KeyPair@1': {
        const parts = Fvj1Decoder.#objectState(
          tag, state, ['algorithm', 'privateKey', 'publicKey'], []);
        const algorithm = Fvj1Decoder.#stringState(tag, parts.algorithm, 'algorithm');
        if (algorithm === '') {
          throw FabrivalSyntaxError.fvj1StateEmptyProperty(
            tag, 'algorithm', parts.algorithm.location);
        }
        const publicKey =
          Fvj1Decoder.#base64urlState(tag, parts.publicKey, 'publicKey');
        const privateKey =
          Fvj1Decoder.#base64urlState(tag, parts.privateKey, 'privateKey');
        // New arrays (see `#base64urlState()`), used no further.
        return new FabricKeyPair(
          algorithm,
          FabricBytes._unsafe_adoptBytes(publicKey),
          FabricBytes._unsafe_adoptBytes(privateKey));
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
   * @returns {Uint8Array} The bytes, in a new array which nothing else
   *   holds.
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
   * @throws {FabrivalSyntaxError} Thrown if the count is not written as a
   *   positive integer in digits alone, or would make the array longer than
   *   `FabricArray.MAX_LENGTH`.
   */
  static #holeCountOf(item, lengthSoFar) {
    if ((item.kind !== 'object') || (item.entries.length !== 1)
        || (item.entries[0].key !== '/hole')) {
      return null;
    }

    const count = item.entries[0].value;

    // We check the count as written, in its token's text, not its value: a
    // fraction or an exponent is a syntax error even where the value is a whole
    // number, as in `2.0`.
    if ((count.kind !== 'number')
        || !Fvj1Decoder.#HOLE_COUNT_REGEX.test(count.token.text)) {
      throw FabrivalSyntaxError.fvj1HoleCountInvalid(count.location);
    }

    // A count of more digits than the limit has is past it, whatever double
    // its text rounds to. One of no more digits is exact as a double.
    if ((count.token.text.length > Fvj1Decoder.#HOLE_COUNT_MAX_DIGITS)
        || (count.value > (FabricArray.MAX_LENGTH - lengthSoFar))) {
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
   * checks around them, throwing a syntax error for an integer too large for
   * this implementation.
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
