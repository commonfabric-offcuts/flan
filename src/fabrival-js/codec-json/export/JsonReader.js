import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { Token } from '@this/lexer';

import { BaseJsonTokenizer } from '#p/BaseJsonTokenizer';
import { JsonEntry } from '#x/JsonEntry';
import { JsonNode } from '#x/JsonNode';

/**
 * Reader of JSON text into {@link JsonNode}s: recursive descent over a
 * tokenizer of the JSON token grammar, which is what decides whether
 * comments may come between tokens. It enforces the refusals that are purely
 * about the JSON layer: an object may not name one key twice, and the number
 * refusals come from the tokenizer. What the values mean is a decoder's
 * business.
 */
export class JsonReader {
  /** @type {BaseJsonTokenizer} The tokenizer. */
  #tokenizer;

  /**
   * Constructs an instance over a tokenizer, whose stream it shares with
   * whoever positions it.
   *
   * @param {BaseJsonTokenizer} tokenizer The tokenizer.
   */
  constructor(tokenizer) {
    if (!(tokenizer instanceof BaseJsonTokenizer)) {
      throw FabrivalArgumentError.mustBe('tokenizer', 'BaseJsonTokenizer');
    }

    this.#tokenizer = tokenizer;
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
   * Reads the rest of an array, with the `[` already consumed.
   *
   * @param {object} location Location of the `[`.
   * @returns {JsonNode} The array.
   */
  #readArray(location) {
    const items = [];
    let   token = this.#tokenizer.next();

    if (token.isPunctuation(']')) {
      return new JsonNode('array', null, location, items);
    }

    for (;;) {
      items.push(this.#valueFrom(token));

      const next = this.#tokenizer.next();

      if (next.isPunctuation(']')) {
        return new JsonNode('array', null, location, items);
      } else if (!next.isPunctuation(',')) {
        throw this.#mismatch(next, '`,` or `]`');
      }

      token = this.#tokenizer.next();
    }
  }

  /**
   * Reads the rest of an object, with the `{` already consumed.
   *
   * @param {object} location Location of the `{`.
   * @returns {JsonNode} The object.
   */
  #readObject(location) {
    const entries = [];
    const keys    = new Set();
    let   token   = this.#tokenizer.next();

    if (token.isPunctuation('}')) {
      return new JsonNode('object', null, location, [], entries);
    }

    for (;;) {
      if (token.kind !== 'string') {
        throw this.#mismatch(token, 'a string key');
      }

      const key = token.value;

      if (keys.has(key)) {
        throw FabrivalSyntaxError.jsonDuplicateKey(key, token.location);
      }

      keys.add(key);

      const colon = this.#tokenizer.next();

      if (!colon.isPunctuation(':')) {
        throw this.#mismatch(colon, '`:`');
      }

      const value = this.readValue();

      entries.push(new JsonEntry(key, token.location, value));

      const next = this.#tokenizer.next();

      if (next.isPunctuation('}')) {
        return new JsonNode('object', null, location, [], entries);
      } else if (!next.isPunctuation(',')) {
        throw this.#mismatch(next, '`,` or `}`');
      }

      token = this.#tokenizer.next();
    }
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
    const location = token.location;

    switch (token.kind) {
      case 'string': {
        return new JsonNode('string', token.value, location);
      }

      case 'number': {
        return new JsonNode('number', token.value, location);
      }

      case 'word': {
        const kind = (token.value === null) ? 'null' : 'boolean';
        return new JsonNode(kind, token.value, location);
      }

      case 'punctuation': {
        if (token.text === '[') {
          return this.#readArray(location);
        } else if (token.text === '{') {
          return this.#readObject(location);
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
