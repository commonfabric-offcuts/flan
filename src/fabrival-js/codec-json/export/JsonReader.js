import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { Token } from '@this/lexer';

import { BaseJsonTokenizer } from '#p/BaseJsonTokenizer';
import { JsonEntry } from '#x/JsonEntry';
import { JsonNode } from '#x/JsonNode';

/**
 * Reader of JSON text into {@link JsonNode}s: recursive descent over a
 * tokenizer of the JSON token grammar, which is what decides whether
 * comments may come between tokens. It enforces the refusals that are purely
 * about the JSON layer: an object may not name one key twice, the number
 * refusals come from the tokenizer, and arrays and objects may nest only so
 * deep. What the values mean is a decoder's business.
 */
export class JsonReader {
  /** @type {BaseJsonTokenizer} The tokenizer. */
  #tokenizer;

  /** @type {number} How many levels arrays and objects may nest. */
  #maxLevels;

  /** @type {number} How many levels are open where the reading is. */
  #depth = 0;

  /**
   * Constructs an instance over a tokenizer, whose stream it shares with
   * whoever positions it.
   *
   * @param {BaseJsonTokenizer} tokenizer The tokenizer.
   * @param {number} [maxLevels] How many levels arrays and objects may nest,
   *   each array or object a level: a `[` or `{` that opens one more is
   *   refused, as a value nested deeper than this implementation's values
   *   can be. The default is `BaseFabricValue.MAX_DEPTH`, which is right for
   *   a decoder that makes a value level of each JSON level; a decoder whose
   *   values may be shallower than their JSON gives as many as the deepest
   *   JSON of a value within that limit can need.
   */
  constructor(tokenizer, maxLevels = BaseFabricValue.MAX_DEPTH) {
    if (!(tokenizer instanceof BaseJsonTokenizer)) {
      throw FabrivalArgumentError.mustBe('tokenizer', 'BaseJsonTokenizer');
    } else if (!Number.isSafeInteger(maxLevels) || (maxLevels < 0)) {
      throw FabrivalArgumentError.mustBeNonNegativeInteger(
        'maxLevels', maxLevels);
    }

    this.#tokenizer = tokenizer;
    this.#maxLevels = maxLevels;
  }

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
   * Reads the rest of an array, with the `[`, which opens a level, already
   * consumed.
   *
   * @param {Token} open The `[` token.
   * @returns {JsonNode} The array.
   */
  #readArray(open) {
    this.#enterLevel(open);

    const items = [];
    let   token = this.#tokenizer.next();

    if (token.isPunctuation(']')) {
      this.#depth--;
      return new JsonNode('array', null, open, items);
    }

    for (;;) {
      // A nested array or object is read from here directly, rather than
      // through `#valueFrom()`, to spend as little of the stack per level as
      // can be.
      if (token.isPunctuation('[')) {
        items.push(this.#readArray(token));
      } else if (token.isPunctuation('{')) {
        items.push(this.#readObject(token));
      } else {
        items.push(this.#valueFrom(token));
      }

      const next = this.#tokenizer.next();

      if (next.isPunctuation(']')) {
        this.#depth--;
        return new JsonNode('array', null, open, items);
      } else if (!next.isPunctuation(',')) {
        throw this.#mismatch(next, '`,` or `]`');
      }

      token = this.#tokenizer.next();
    }
  }

  /**
   * Reads the rest of an object, with the `{`, which opens a level, already
   * consumed.
   *
   * @param {Token} open The `{` token.
   * @returns {JsonNode} The object.
   */
  #readObject(open) {
    this.#enterLevel(open);

    const entries = [];
    const keys    = new Set();
    let   token   = this.#tokenizer.next();

    if (token.isPunctuation('}')) {
      this.#depth--;
      return new JsonNode('object', null, open);
    }

    for (;;) {
      if (token.kind !== 'string') {
        throw this.#mismatch(token, 'a string key');
      }

      const key = token.value;

      if (keys.has(key)) {
        throw FabrivalSyntaxError.duplicateKey(key, token.location);
      }

      keys.add(key);

      const colon = this.#tokenizer.next();

      if (!colon.isPunctuation(':')) {
        throw this.#mismatch(colon, '`:`');
      }

      // As in `#readArray()`, a nested array or object is read from here
      // directly.
      const first = this.#tokenizer.next();
      let   value;

      if (first.isPunctuation('{')) {
        value = this.#readObject(first);
      } else if (first.isPunctuation('[')) {
        value = this.#readArray(first);
      } else {
        value = this.#valueFrom(first);
      }

      entries.push(new JsonEntry(key, token, value));

      const next = this.#tokenizer.next();

      if (next.isPunctuation('}')) {
        this.#depth--;
        return new JsonNode('object', null, open, [], entries);
      } else if (!next.isPunctuation(',')) {
        throw this.#mismatch(next, '`,` or `}`');
      }

      token = this.#tokenizer.next();
    }
  }

  /**
   * Opens a level of nesting, at the `[` or `{` that opens it, refusing it
   * if it would be past {@link #maxLevels}. A syntax error ends the reading,
   * so a level need not be closed when one is thrown.
   *
   * @param {Token} open The `[` or `{` token.
   * @throws {FabrivalSyntaxError} Thrown if the level would be past the
   *   limit.
   */
  #enterLevel(open) {
    if (this.#depth === this.#maxLevels) {
      throw FabrivalSyntaxError.nestingTooDeep(
        BaseFabricValue.MAX_DEPTH, open.location);
    }

    this.#depth++;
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
   * Reads a value, given its first token.
   *
   * @param {Token} token The first token.
   * @returns {JsonNode} The value.
   */
  #valueFrom(token) {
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

      case 'punctuation': {
        if (token.text === '[') {
          return this.#readArray(token);
        } else if (token.text === '{') {
          return this.#readObject(token);
        }
        break;
      }
    }

    throw this.#mismatch(token, 'a value');
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
