import {
  FabricArray, FabricBlob, FabricBoolean, FabricFloat, FabricHash, FabricInt,
  FabricMessage, FabricNull, FabricPickle, FabricQuant, FabricRecord,
  FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import { FlanSyntaxError } from '@this/error';
import {
  StandardPickleTag, StandardQuantUnit
} from '@this/standard-pickles';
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
 * types (a `quant` under a standard quant unit among them, from its tag's
 * description, `StandardQuantUnit`, and a message, from its state's
 * arguments, decoded as any array and record are) or pickles (one under a
 * standard pickle tag made from its state, which is checked against the
 * tag's description, `StandardPickleTag`), `/object` and `/quote` are
 * unwrapped, `/hole` runs become array holes, and everything else is
 * itself. Use the static method
 * {@link Fvj1Decoder.decode}; an instance is the state of one decode.
 */
export class Fvj1Decoder {
  /**
   * @type {Array<Fvj1DecodeFrame>} The arrays, records, pickles, and
   * messages open, innermost last.
   */
  #stack = [];

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Decodes an open array's items from the next one, expanding `/hole` runs and
   * decoding each scalar element in place, until an element is anything else
   * (which the next step then decodes for the array) or the array is finished.
   * Inside `/quote`, no item is a `/hole` run.
   *
   * @param {Fvj1DecodeFrame} frame The array.
   * @returns {BaseFabricValue|symbol} The array, finished, or
   *   {@link #DECODE_VALUE}.
   */
  #arrayNext(frame) {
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
        throw FlanSyntaxError.arrayTooLong(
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

    this.#stack.pop();
    return builder.build();
  }

  /**
   * Helper for {@link #valueFrom}, which begins decoding a node: decodes a
   * scalar, an escaped scalar, or a standard type whole, and opens an array,
   * record, or pickle, decoding it whole if it holds nothing to decode and
   * otherwise pushing it.
   *
   * @param {JsonNode} node The node.
   * @param {boolean} literal Whether it is decoded literally, as inside
   *   `/quote`.
   * @returns {BaseFabricValue|symbol} The value, or {@link #DECODE_VALUE} if a
   *   value opened and the next step decodes one of its contents.
   */
  #begin(node, literal) {
    switch (node.kind) {
      case 'array': {
        const frame = this.#open('array', node, literal);

        frame.items   = node.items;
        frame.builder = new FabricArray.Builder();

        return this.#arrayNext(frame);
      }

      case 'object': {
        return literal
          ? this.#beginRecord(node, node.entries, true)
          : this.#beginObject(node);
      }

      default: {
        return /** @type {BaseFabricValue} */ (Fvj1Decoder.#scalarFrom(node));
      }
    }
  }

  /**
   * Begins decoding an object outside `/quote`: a record, an escape, a
   * standard type, or a pickle.
   *
   * @param {JsonNode} node The object node.
   * @returns {BaseFabricValue|symbol} The value, or {@link #DECODE_VALUE} if a
   *   record or pickle opened and the next step decodes one of its contents.
   */
  #beginObject(node) {
    const reserved = Fvj1Decoder.#reservedEntryOf(node.entries);

    if (reserved === null) {
      return this.#beginRecord(node, node.entries, false);
    } else if (node.entries.length !== 1) {
      throw FlanSyntaxError.fvj1ReservedKeyAmongOthers(
        Fvj1Decoder.#displayKey(reserved.key), reserved.keyLocation);
    }

    const { key, value } = reserved;
    const tag = key.slice(1);

    switch (key) {
      case '/': {
        throw FlanSyntaxError.fvj1EmptyTag(reserved.keyLocation);
      }

      case '/hole': {
        throw FlanSyntaxError.fvj1HoleOutsideArray(reserved.keyLocation);
      }

      case '/object': {
        if (value.kind !== 'object') {
          throw FlanSyntaxError.fvj1EscapeNotObject(value.location);
        }
        return this.#beginRecord(node, value.entries, false);
      }

      case '/quote': {
        return this.#begin(value, true);
      }

      case `/${Fvj1Util.MESSAGE_TAG}`: {
        return this.#beginMessage(node, value);
      }
    }

    // A standard type first: its tag is a type tag, which a comparison with
    // it shows at less cost than the check of the syntax, and most reserved
    // keys in most texts are standard types.
    const standard = Fvj1Decoder.#decodeStandard(tag, value);

    if (standard !== null) {
      return standard;
    } else if (!TagSyntax.isTypeTag(tag)) {
      throw FlanSyntaxError.fvj1NotATypeTag(
        Fvj1Decoder.#displayKey(key), reserved.keyLocation);
    }

    const frame = this.#open('pickle', node, false);

    frame.tag      = new FabricSymbol(tag);
    frame.standard = StandardPickleTag.forFvj1(tag);
    frame.next     = value;
    return Fvj1Decoder.#DECODE_VALUE;
  }

  /**
   * Begins decoding a message, from the state of its `Message@1`: an object
   * of exactly `args`, an array, `keywords`, an object, and `name`, a string
   * within a symbol's limit. The message opens, and its `args` and then its
   * `keywords` are decoded for it as any array and object are, each a level
   * within it.
   *
   * @param {JsonNode} node The node where the message's text starts.
   * @param {JsonNode} state The state node.
   * @returns {symbol} {@link #DECODE_VALUE}.
   */
  #beginMessage(node, state) {
    const tag   = Fvj1Util.MESSAGE_TAG;
    const parts = Fvj1Decoder.#objectState(
      tag, state, ['args', 'keywords', 'name']);
    const name  = Fvj1Decoder.#stringState(tag, parts.name, 'name');

    if (FabricSymbol.isTooLong(name)) {
      throw FlanSyntaxError.fvj1StatePropertyTooLong(
        tag, 'name', FabricSymbol.MAX_LENGTH, parts.name.location);
    } else if (parts.args.kind !== 'array') {
      throw FlanSyntaxError.fvj1StatePropertyBadKind(
        tag, 'args', 'an array', parts.args.location);
    } else if (parts.keywords.kind !== 'object') {
      throw FlanSyntaxError.fvj1StatePropertyBadKind(
        tag, 'keywords', 'a record', parts.keywords.location);
    }

    const frame = this.#open('message', node, false);

    frame.tag   = new FabricSymbol(name);
    frame.items = [parts.args, parts.keywords];
    frame.next  = parts.args;

    return Fvj1Decoder.#DECODE_VALUE;
  }

  /**
   * Begins decoding a record, from its entries.
   *
   * @param {JsonNode} node The node where the record's text starts.
   * @param {ReadonlyArray<JsonEntry>} entries The record's entries.
   * @param {boolean} literal Whether its values are decoded literally.
   * @returns {BaseFabricValue|symbol} The record, finished, or
   *   {@link #DECODE_VALUE}.
   */
  #beginRecord(node, entries, literal) {
    const frame = this.#open('record', node, literal);

    frame.entries    = entries;
    frame.properties = [];

    return this.#recordNext(frame);
  }

  /**
   * Helper for {@link #valueFrom}, which gives the innermost open value the
   * value just decoded for it and decodes on.
   *
   * @param {Fvj1DecodeFrame} frame The open value.
   * @param {BaseFabricValue} value The value.
   * @returns {BaseFabricValue|symbol} The open value, finished, or
   *   {@link #DECODE_VALUE}.
   */
  #feed(frame, value) {
    switch (frame.kind) {
      case 'array': {
        /** @type {ArrayBuilder} */ (frame.builder).addElement(value);
        frame.index++;
        return this.#arrayNext(frame);
      }

      case 'record': {
        /** @type {Array<[string, BaseFabricValue]>} */ (frame.properties)
          .push([Fvj1Decoder.#keyOf(frame.entries[frame.index]), value]);
        frame.index++;
        return this.#recordNext(frame);
      }

      case 'message': {
        return this.#messageFeed(frame, value);
      }

      default: {
        this.#stack.pop();

        if (frame.standard !== null) {
          Fvj1Decoder.#checkRecordState(
            frame.standard, /** @type {JsonNode} */ (frame.next), value);
        }

        return new FabricPickle(
          /** @type {FabricSymbol} */ (frame.tag), value);
      }
    }
  }

  /**
   * Gives an open message the value just decoded for one of its arguments:
   * its `args`, which must have no holes, after which its `keywords` are
   * decoded next; or its `keywords`, which must be a record, which finishes
   * it.
   *
   * @param {Fvj1DecodeFrame} frame The message.
   * @param {BaseFabricValue} value The value.
   * @returns {BaseFabricValue|symbol} The message, finished, or
   *   {@link #DECODE_VALUE}.
   */
  #messageFeed(frame, value) {
    const [argsNode, keywordsNode] = frame.items;
    const tag                      = Fvj1Util.MESSAGE_TAG;

    if (frame.index === 0) {
      const args = /** @type {FabricArray} */ (value);

      if (args.size !== args.length) {
        throw FlanSyntaxError.fvj1StateArgsHole(tag, argsNode.location);
      }

      frame.args  = args;
      frame.index = 1;
      frame.next  = keywordsNode;

      return Fvj1Decoder.#DECODE_VALUE;
    } else if (value.typeName !== 'record') {
      // An object which is a tagged form of another type.
      throw FlanSyntaxError.fvj1StatePropertyBadKind(
        tag, 'keywords', 'a record', keywordsNode.location);
    }

    this.#stack.pop();

    return new FabricMessage(/** @type {FabricSymbol} */ (frame.tag),
      /** @type {FabricArray} */ (frame.args),
      /** @type {FabricRecord} */ (value));
  }

  /**
   * Opens an array, a record, a pickle, or a message, throwing a syntax
   * error if it would be deeper than `FormatLimits.MAX_DEPTH`.
   *
   * @param {string} kind What opens: `array`, `record`, `pickle`, or
   *   `message`.
   * @param {JsonNode} node The node where its text starts, for the error.
   * @param {boolean} literal Whether its contents are decoded literally.
   * @returns {Fvj1DecodeFrame} Its frame, pushed.
   * @throws {FlanSyntaxError} Thrown if it is too deep.
   */
  #open(kind, node, literal) {
    const stack = this.#stack;
    const outer = (stack.length === 0) ? 0 : stack[stack.length - 1].depth;
    const depth = outer + 1;

    if (depth > FormatLimits.MAX_DEPTH) {
      throw FlanSyntaxError.nestingTooDeep(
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
   * @returns {BaseFabricValue|symbol} The record, finished, or
   *   {@link #DECODE_VALUE}.
   */
  #recordNext(frame) {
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

      properties.push([Fvj1Decoder.#keyOf(entry), scalar]);
      frame.index++;
    }

    this.#stack.pop();
    return new FabricRecord(properties);
  }

  /**
   * Decodes a node, by a loop over the stack of the open values: each step
   * either finishes a value, which goes to the innermost open one (or is the
   * result, when none is open), or opens one, one of whose contents the next
   * step decodes.
   *
   * @param {JsonNode} node The node.
   * @returns {BaseFabricValue} The value.
   */
  #valueFrom(node) {
    const stack  = this.#stack;
    let   result = this.#begin(node, false);

    for (;;) {
      if (result === Fvj1Decoder.#DECODE_VALUE) {
        const top = stack[stack.length - 1];

        result = this.#begin(/** @type {JsonNode} */ (top.next), top.literal);
      } else if (stack.length === 0) {
        return /** @type {BaseFabricValue} */ (result);
      } else {
        result = this.#feed(
          stack[stack.length - 1], /** @type {BaseFabricValue} */ (result));
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {symbol} What a step of {@link #valueFrom} yields when the next thing
   * to do is to decode one of the contents of the innermost open value (its
   * frame's `next`), rather than a finished value.
   */
  static #DECODE_VALUE = Symbol('decodeValue');

  /** @type {ReadonlyArray<string>} The `SpecialNumber@1` states, in order. */
  static #SPECIAL_NUMBERS = Object.freeze(['-0', 'NaN', '+Infinity', '-Infinity']);

  /** @type {ReadonlyArray<number>} The values of the special numbers. */
  static #SPECIAL_VALUES = Object.freeze([-0, NaN, Infinity, -Infinity]);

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
   * Decodes a node, with a new instance. We decode arrays, records,
   * pickles, and messages in a loop over a stack of the open ones, so that
   * the depth decoded is bounded by memory, not by the engine's call stack.
   * The loop counts the value's levels as the format does, each array,
   * record, pickle, and message a level, `KeyPair@1` and `Unavailable@1`
   * included (and an escape, `/hole` entry, or standard type's state none,
   * but for the arguments of a `Message@1`, an array and a record, which
   * are levels as any are), and throws a syntax error for one past
   * `FormatLimits.MAX_DEPTH`, located at the `[` or `{` where its text
   * starts.
   *
   * @param {JsonNode} node The node.
   * @returns {BaseFabricValue} The value.
   */
  static decode(node) {
    return new Fvj1Decoder().#valueFrom(node);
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
      throw FlanSyntaxError.jsonNegativeZero(node.location);
    }

    return new FabricFloat(node.value);
  }

  /**
   * Finds the first of an object's entries whose key is reserved, which is
   * to say begins with `/`.
   *
   * @param {ReadonlyArray<JsonEntry>} entries The entries.
   * @returns {?JsonEntry} The entry, or `null` if no key is reserved.
   */
  static #reservedEntryOf(entries) {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];

      if (entry.key.charCodeAt(0) === 0x2f) { // `/`
        return entry;
      }
    }

    return null;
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
          throw FlanSyntaxError.fvj1StateBadKind(tag, '`null`', state.location);
        }
        return FabricUndefined.INSTANCE;
      }

      case 'Symbol@1': {
        const string = Fvj1Decoder.#stringState(tag, state);

        // A state past a symbol's limit is an invalid state, as one of
        // another kind is.
        if (FabricSymbol.isTooLong(string)) {
          throw FlanSyntaxError.fvj1StateSymbolTooLong(
            tag, FabricSymbol.MAX_LENGTH, state.location);
        }

        return new FabricSymbol(string);
      }

      case 'SpecialNumber@1': {
        const text  = Fvj1Decoder.#stringState(tag, state);
        const index = Fvj1Decoder.#SPECIAL_NUMBERS.indexOf(text);
        if (index < 0) {
          const what = `one of ${Fvj1Decoder.#SPECIAL_NUMBERS.map((s) => `\`"${s}"\``).join(', ')}`;
          throw FlanSyntaxError.fvj1StateBadKind(tag, what, state.location);
        }
        return new FabricFloat(Fvj1Decoder.#SPECIAL_VALUES[index]);
      }

      case 'BigInt@1': {
        return Fvj1Decoder.#integerState(tag, state);
      }

      case 'Bytes@1': {
        // A new array (see `#base64urlState()`), used no further.
        return FabricBlob._unsafe_adoptBuffer(
          Fvj1Decoder.#base64urlState(tag, state));
      }

      case 'Hash@1': {
        const parts = Fvj1Decoder.#objectState(tag, state, ['hash', 'tag']);
        const buffer = Fvj1Decoder.#base64urlState(tag, parts.hash, 'hash');
        const hashTag = Fvj1Decoder.#stringState(tag, parts.tag, 'tag');
        if (!TagSyntax.isTag(hashTag)) {
          throw FlanSyntaxError.fvj1StateHashTagOutsideSyntax(
            tag, parts.tag.location);
        }
        // A new array (see `#base64urlState()`), used no further.
        return new FabricHash(
          new FabricSymbol(hashTag), FabricBlob._unsafe_adoptBuffer(buffer));
      }
    }

    const standard = StandardQuantUnit.forFvj1Tag(tag);

    return (standard === null)
      ? null
      : new FabricQuant(new FabricSymbol(standard.unit),
        Fvj1Decoder.#integerState(tag, state));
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
        throw FlanSyntaxError.fvj1StateBase64urlBadLength(
          tag, state.location);
      }

      case 'badPadding': {
        throw FlanSyntaxError.fvj1StateBase64urlBadPadding(
          tag, state.location);
      }

      case 'badCharacter': {
        throw FlanSyntaxError.fvj1StateBase64urlBadCharacter(
          tag, problem.char, state.location);
      }

      default: {
        throw FlanSyntaxError.fvj1StateBase64urlNonCanonical(
          tag, state.location);
      }
    }
  }

  /**
   * Checks the state of a standard pickle tag, read as a pickle's
   * payload is, against the tag, throwing a syntax
   * error if the tag does not take it. The error states the problem in the
   * state's own terms: a payload that is not a record is a state that is not
   * an object, and a property of the wrong type is one that is not a string,
   * or not a `Bytes@1`, located at its value; an extra property is located at
   * its key, an empty one at its value, and any other problem at the state.
   *
   * @param {StandardPickleTag} standard The tag's description.
   * @param {JsonNode} state The state node.
   * @param {BaseFabricValue} payload The payload read from it.
   * @throws {FlanSyntaxError} Thrown if the tag does not take the
   *   payload.
   */
  static #checkRecordState(standard, state, payload) {
    const problem = standard.payloadProblemOf(payload);

    if (problem === null) {
      return;
    }

    const tag = standard.tag;
    const key = problem.key;

    if (payload.typeName !== 'record') {
      throw FlanSyntaxError.fvj1StateBadKind(
        tag, 'an object', state.location);
    }

    const entry = (key === null)
      ? undefined
      : state.entries.find((e) => e.key === key);

    if (entry === undefined) {
      throw FlanSyntaxError.fvj1StateProblem(problem, state.location);
    }

    const field = standard.fields.find((f) => f.key === key);

    if (field === undefined) {
      throw FlanSyntaxError.fvj1StateProblem(problem, entry.keyLocation);
    } else if (/** @type {FabricRecord} */ (payload).getElseNull(entry.key)
      ?.typeName !== field.typeName) {
      throw FlanSyntaxError.fvj1StatePropertyBadKind(tag, entry.key,
        (field.typeName === 'blob') ? 'a `Bytes@1` value' : 'a string',
        entry.value.location);
    }

    throw FlanSyntaxError.fvj1StateProblem(problem, entry.value.location);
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
   * @throws {FlanSyntaxError} Thrown if the count is not written as a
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
      throw FlanSyntaxError.fvj1HoleCountInvalid(count.location);
    }

    // A count of more digits than the limit has is past it, whatever double
    // its text rounds to. One of no more digits is exact as a double.
    if ((count.token.text.length > Fvj1Decoder.#HOLE_COUNT_MAX_DIGITS)
        || (count.value > (FabricArray.MAX_LENGTH - lengthSoFar))) {
      throw FlanSyntaxError.arrayTooLong(
        FabricArray.MAX_LENGTH, count.location);
    }

    return count.value;
  }

  /**
   * Decodes an integer state (minimal two's-complement bytes in base64url).
   *
   * @param {string} tag The tag, for errors.
   * @param {JsonNode} state The state node.
   * @returns {FabricInt} The integer.
   */
  static #integerState(tag, state) {
    const bytes = Fvj1Decoder.#base64urlState(tag, state);

    if (bytes.length === 0) {
      throw FlanSyntaxError.fvj1StateIntegerEmpty(tag, state.location);
    } else if (!TwosComplement.isMinimal(bytes)) {
      throw FlanSyntaxError.fvj1StateIntegerNotMinimal(tag, state.location);
    }

    const value = ((bytes.length * 8) <= FabricInt.SURE_BITS)
      ? TwosComplement.toBigint(bytes)
      : Fvj1Decoder.#largeIntegerFrom(bytes, state);

    return new FabricInt(value);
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

    return FabricInt.convertWithin(
      () => TwosComplement.toBigint(bytes), mostBits - 8, mostBits,
      () => FlanSyntaxError.intTooLarge(
        FabricInt.MAX_BITS, state.location));
  }

  /**
   * Checks that a state is an object with exactly the given properties, and
   * returns them by key.
   *
   * @param {string} tag The tag, for errors.
   * @param {JsonNode} state The state node.
   * @param {ReadonlyArray<string>} keys The keys.
   * @returns {object} The property nodes by key.
   */
  static #objectState(tag, state, keys) {
    if (state.kind !== 'object') {
      throw FlanSyntaxError.fvj1StateBadKind(tag, 'an object', state.location);
    }

    const result = {};

    for (const entry of state.entries) {
      const key = entry.key;

      if (!keys.includes(key)) {
        throw FlanSyntaxError.fvj1StateExtraProperty(
          tag, key, entry.keyLocation);
      }
      result[key] = entry.value;
    }

    for (const key of keys) {
      if (!(key in result)) {
        throw FlanSyntaxError.fvj1StateMissingProperty(
          tag, key, state.location);
      }
    }

    return result;
  }


  /**
   * Gets a record entry's key, if it is within a symbol's limit (a key being
   * a symbol).
   *
   * @param {JsonEntry} entry The entry.
   * @returns {string} The key.
   */
  static #keyOf(entry) {
    const key = entry.key;

    if (FabricSymbol.isTooLong(key)) {
      throw FlanSyntaxError.symbolTooLong(
        FabricSymbol.MAX_LENGTH, entry.keyLocation);
    }

    return key;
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
        ? FlanSyntaxError.fvj1StateBadKind(tag, 'a string', state.location)
        : FlanSyntaxError.fvj1StatePropertyBadKind(
          tag, key, 'a string', state.location);
    }

    return state.value;
  }

  static {
    Object.freeze(this);
  }
}
