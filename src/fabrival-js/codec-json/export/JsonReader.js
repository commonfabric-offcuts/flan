import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { Token } from '@this/lexer';
import { FormatLimits } from '@this/util';

import { BaseJsonTokenizer } from '#p/BaseJsonTokenizer';
import { JsonReadFrame } from '#p/JsonReadFrame';
import { JsonEntry } from '#x/JsonEntry';
import { JsonNode } from '#x/JsonNode';

/**
 * Reader of JSON text into {@link JsonNode}s, over a tokenizer of the JSON
 * token grammar, which is what decides whether comments may come between
 * tokens. It throws the syntax errors that are purely about the JSON layer: an
 * object may not name one key twice, an array or object may not nest past the
 * reader's depth, and the number errors come from the tokenizer. What the
 * values mean is a decoder's business.
 *
 * We read arrays and objects in a loop over a stack of the open ones, so that
 * the depth of what is read is bounded by memory, not by the engine's call
 * stack. The loop counts levels as they open, and throws a syntax error for one
 * past the reader's depth, at its opening token.
 */
export class JsonReader {
  /** @type {BaseJsonTokenizer} The tokenizer. */
  #tokenizer;

  /** @type {number} The most levels of nesting read. */
  #maxDepth;

  /**
   * @type {Array<JsonReadFrame>} The arrays and objects open in the value
   * being read, innermost last.
   */
  #stack = [];

  /**
   * Constructs an instance over a tokenizer, whose stream it shares with
   * whoever positions it.
   *
   * @param {BaseJsonTokenizer} tokenizer The tokenizer.
   * @param {number} [maxDepth] The most levels of nesting to read, each array
   *   and object a level: `FormatLimits.MAX_DEPTH` for JSON whose arrays and
   *   objects are values, and more for an encoding that spends more than one
   *   JSON level on some values. Past it, an array or object is the syntax
   *   error for nesting past `FormatLimits.MAX_DEPTH`, the limit on values,
   *   since text that deep is past that limit (or is malformed) whatever it
   *   encodes.
   */
  constructor(tokenizer, maxDepth = FormatLimits.MAX_DEPTH) {
    if (!(tokenizer instanceof BaseJsonTokenizer)) {
      throw FabrivalArgumentError.mustBe('tokenizer', 'BaseJsonTokenizer');
    } else if (!(Number.isSafeInteger(maxDepth) && (maxDepth >= 0))) {
      throw FabrivalArgumentError.mustBe('maxDepth', 'non-negative integer');
    }

    this.#tokenizer = tokenizer;
    this.#maxDepth  = maxDepth;
  }

  //
  // Instance members
  //

  /**
   * @returns {BaseJsonTokenizer} The tokenizer, for peeking at what follows.
   */
  get tokenizer() {
    return this.#tokenizer;
  }

  /**
   * Reads one JSON value, with the stream at or before its first character
   * (JSON whitespace is skipped).
   *
   * @returns {JsonNode} The value.
   */
  readValue() {
    return this.#valueFrom(this.#tokenizer.next());
  }

  /**
   * Helper for {@link #valueFrom}, which begins a value at its first token:
   * reads a scalar whole, and opens an array or object, reading it whole if
   * it is empty and otherwise pushing it.
   *
   * @param {Token} token The first token.
   * @returns {JsonNode|symbol} The value; or {@link #READ_VALUE} if an array or
   *   object opened and the next step reads a value for it.
   */
  #begin(token) {
    const scalar = JsonReader.#scalarFrom(token);

    if (scalar !== null) {
      return scalar;
    } else if (token.isPunctuation('[')) {
      return this.#beginArray(token);
    } else if (token.isPunctuation('{')) {
      return this.#beginObject(token);
    }

    if ((this.#stack.length === 0) && token.isCloser()) {
      // A closing delimiter where a value would begin, with nothing open.
      throw FabrivalSyntaxError.unmatchedCloser(token.text, token.location);
    }

    throw this.#mismatch(token, 'a value');
  }

  /**
   * Begins an array, after its `[`: read whole if it is empty, and otherwise
   * opened, wanting its first element.
   *
   * @param {Token} open The `[` token.
   * @returns {JsonNode|symbol} The empty array, or {@link #READ_VALUE}.
   */
  #beginArray(open) {
    this.#checkDepth(open);

    const token = this.#tokenizer.next();

    if (token.isPunctuation(']')) {
      return new JsonNode('array', null, open);
    }

    const frame = new JsonReadFrame('array', open);

    frame.items = [];
    this.#stack.push(frame);

    return this.#arrayItemAt(frame, token);
  }

  /**
   * Begins an object, after its `{`: read whole if it is empty or has one
   * member whose value is a scalar, and otherwise opened, either wanting its
   * first member's value or read on from its second member.
   *
   * @param {Token} open The `{` token.
   * @returns {JsonNode|symbol} The object, finished, or {@link #READ_VALUE}.
   */
  #beginObject(open) {
    this.#checkDepth(open);

    const token = this.#tokenizer.next();

    if (token.isPunctuation('}')) {
      return new JsonNode('object', null, open);
    }

    // The first member, read before a frame is made for the object: an
    // object of one member whose value is a scalar is then finished with no
    // frame at all, and that is most objects where each value of a type JSON
    // lacks is written as one, as in FVJ1.
    if (token.kind !== 'string') {
      throw this.#mismatch(token, 'a string key');
    }

    const colon = this.#tokenizer.next();

    if (!colon.isPunctuation(':')) {
      throw this.#mismatch(colon, '`:`');
    }

    const first  = this.#tokenizer.next();
    const scalar = JsonReader.#scalarFrom(first);

    if (scalar === null) {
      const frame = new JsonReadFrame('object', open);

      frame.entries  = [];
      frame.key      = token.value;
      frame.keyToken = token;
      frame.token    = first;
      this.#stack.push(frame);

      return JsonReader.#READ_VALUE;
    }

    const entry = new JsonEntry(token.value, token, scalar);
    const next  = this.#tokenizer.next();

    if (next.isPunctuation('}')) {
      return new JsonNode('object', null, open, [], [entry]);
    } else if (!next.isPunctuation(',')) {
      throw this.#mismatch(next, '`,` or `}`');
    }

    const frame = new JsonReadFrame('object', open);

    frame.entries = [entry];
    this.#stack.push(frame);

    return this.#objectMemberAt(frame, this.#tokenizer.next());
  }

  /**
   * Reads an open array's elements from the first token of one: each scalar,
   * with the separator after it, until an element is an array or object (which
   * the next step then reads for the array, starting at that token) or the
   * array is finished.
   *
   * @param {JsonReadFrame} frame The array.
   * @param {Token} token The element's first token.
   * @returns {JsonNode|symbol} The array, finished, or {@link #READ_VALUE}.
   */
  #arrayItemAt(frame, token) {
    const items = /** @type {Array<JsonNode>} */ (frame.items);

    for (;;) {
      const scalar = JsonReader.#scalarFrom(token);

      if (scalar === null) {
        frame.token = token;
        return JsonReader.#READ_VALUE;
      }

      items.push(scalar);

      const next = this.#tokenizer.next();

      if (next.isPunctuation(']')) {
        this.#stack.pop();
        return new JsonNode('array', null, frame.open, items);
      } else if (!next.isPunctuation(',')) {
        throw this.#mismatch(next, '`,` or `]`');
      }

      token = this.#tokenizer.next();
    }
  }

  /**
   * Checks that an array or object may open, inside the ones open, throwing if
   * it would nest past the reader's depth.
   *
   * @param {Token} open The `[` or `{` token.
   * @throws {FabrivalSyntaxError} Thrown if it would be too deep.
   */
  #checkDepth(open) {
    if (this.#stack.length >= this.#maxDepth) {
      throw FabrivalSyntaxError.nestingTooDeep(
        FormatLimits.MAX_DEPTH, open.location);
    }
  }

  /**
   * Gives the innermost open array or object the value just read for it, and
   * reads on: the separator, and then the next element or member, or the end.
   *
   * @param {JsonReadFrame} frame The array or object.
   * @param {JsonNode} value The value.
   * @returns {JsonNode|symbol} The array or object, finished, or
   *   {@link #READ_VALUE}.
   */
  #feed(frame, value) {
    const next = this.#tokenizer.next();

    if (frame.kind === 'array') {
      /** @type {Array<JsonNode>} */ (frame.items).push(value);

      if (next.isPunctuation(']')) {
        this.#stack.pop();
        return new JsonNode(
          'array', null, frame.open, /** @type {Array<JsonNode>} */ (frame.items));
      } else if (!next.isPunctuation(',')) {
        throw this.#mismatch(next, '`,` or `]`');
      }

      return this.#arrayItemAt(frame, this.#tokenizer.next());
    }

    /** @type {Array<JsonEntry>} */ (frame.entries).push(new JsonEntry(
      /** @type {string} */ (frame.key),
      /** @type {Token} */ (frame.keyToken),
      value));

    if (next.isPunctuation('}')) {
      this.#stack.pop();
      return new JsonNode('object', null, frame.open, [],
        /** @type {Array<JsonEntry>} */ (frame.entries));
    } else if (!next.isPunctuation(',')) {
      throw this.#mismatch(next, '`,` or `}`');
    }

    return this.#objectMemberAt(frame, this.#tokenizer.next());
  }

  /**
   * Constructs the syntax error for a token which is not what was required.
   *
   * @param {Token} token The token.
   * @param {string} what What was required.
   * @returns {FabrivalSyntaxError} The error.
   */
  #mismatch(token, what) {
    return (token.kind === 'end')
      ? FabrivalSyntaxError.expected(what, token.location)
      : FabrivalSyntaxError.unexpectedToken(token.text, what, token.location);
  }

  /**
   * Reads an open object's members from the first token of one: its key, `:`,
   * and then, for each member whose value is a scalar, the value and the
   * separator after it, until a member's value is an array or object (which the
   * next step then reads for the object, starting at its first token) or the
   * object is finished.
   *
   * @param {JsonReadFrame} frame The object.
   * @param {Token} token The key's token.
   * @returns {JsonNode|symbol} The object, finished, or {@link #READ_VALUE}.
   */
  #objectMemberAt(frame, token) {
    const entries = /** @type {Array<JsonEntry>} */ (frame.entries);

    for (;;) {
      if (token.kind !== 'string') {
        throw this.#mismatch(token, 'a string key');
      }

      const key = token.value;

      if (JsonReader.#hasKey(frame, entries, key)) {
        throw FabrivalSyntaxError.duplicateKey(key, token.location);
      }

      const colon = this.#tokenizer.next();

      if (!colon.isPunctuation(':')) {
        throw this.#mismatch(colon, '`:`');
      }

      const first  = this.#tokenizer.next();
      const scalar = JsonReader.#scalarFrom(first);

      if (scalar === null) {
        frame.key      = key;
        frame.keyToken = token;
        frame.token    = first;
        return JsonReader.#READ_VALUE;
      }

      entries.push(new JsonEntry(key, token, scalar));

      const next = this.#tokenizer.next();

      if (next.isPunctuation('}')) {
        this.#stack.pop();
        return new JsonNode('object', null, frame.open, [], entries);
      } else if (!next.isPunctuation(',')) {
        throw this.#mismatch(next, '`,` or `}`');
      }

      token = this.#tokenizer.next();
    }
  }

  /**
   * Reads a value, given its first token, by a loop over a stack of the
   * arrays and objects open: each step either finishes a value, which goes
   * to the innermost open one (or is the result, when none is open), or
   * opens one, whose first value the next step reads.
   *
   * @param {Token} token The first token.
   * @returns {JsonNode} The value.
   */
  #valueFrom(token) {
    // A read that throws leaves its frames, so each read starts a stack of its
    // own.
    const stack = [];

    this.#stack = stack;

    for (;;) {
      let result = this.#begin(token);

      while (result !== JsonReader.#READ_VALUE) {
        if (stack.length === 0) {
          return /** @type {JsonNode} */ (result);
        }

        result = this.#feed(
          stack[stack.length - 1], /** @type {JsonNode} */ (result));
      }

      // The next step reads a value for the innermost frame, whose token
      // records where the value starts.
      token = /** @type {Token} */ (stack[stack.length - 1].token);
    }
  }

  //
  // Static members
  //

  /**
   * @type {symbol} What a step of {@link #valueFrom} yields when the next thing
   * to do is to read a value for the innermost open array or object, rather
   * than a finished value.
   */
  static #READ_VALUE = Symbol('readValue');

  /**
   * @type {number} The most members an object's keys are compared one by one
   * for, to find a key named twice: past this many, the keys go into a set
   * (see {@link #hasKey}).
   */
  static #KEY_SCAN_MAX = 8;

  /**
   * Indicates whether an open object already has a member with the given
   * key, among the members read so far (every one before the member whose
   * key this is). Most objects have few members, and for those we compare
   * the keys one by one, which costs less than making a set; an object with
   * more gets a set, made when it passes {@link #KEY_SCAN_MAX} members and
   * added to from then on, so that reading stays linear in the member count.
   *
   * @param {JsonReadFrame} frame The object.
   * @param {Array<JsonEntry>} entries Its members so far.
   * @param {string} key The key.
   * @returns {boolean} `true` iff a member has it.
   */
  static #hasKey(frame, entries, key) {
    const count = entries.length;

    if (count <= JsonReader.#KEY_SCAN_MAX) {
      for (let i = 0; i < count; i++) {
        if (entries[i].key === key) {
          return true;
        }
      }

      return false;
    }

    let keys = frame.keys;

    if (keys === null) {
      keys = new Set();
      frame.keys = keys;
    }

    // The set holds the keys of the members before `frame.keyCount`; the
    // members read since then, by this point all but the one in question,
    // are added now.
    for (let i = frame.keyCount; i < count; i++) {
      keys.add(entries[i].key);
    }

    frame.keyCount = count;

    return keys.has(key);
  }

  /**
   * Gets the node a token is by itself, if it is a scalar: a string, a
   * number, `true`, `false`, or `null`.
   *
   * @param {Token} token The token.
   * @returns {?JsonNode} The node, or `null` if the token is not a scalar.
   */
  static #scalarFrom(token) {
    switch (token.kind) {
      case 'string': {
        return new JsonNode('string', token.value, token);
      }

      case 'number': {
        return new JsonNode('number', token.value, token);
      }

      case 'word': {
        const kind = (token.value === null) ? 'null' : 'boolean';
        return new JsonNode(kind, token.value, token);
      }

      default: {
        return null;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
