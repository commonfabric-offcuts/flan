import { FabrivalSyntaxError } from '@this/error';
import { CharStream, Token } from '@this/lexer';

import { JsonTokenizer } from '#p/JsonTokenizer';


/**
 * @typedef {object} JsonNode One JSON value as read from the text, with the
 *   location of its first character.
 * @property {string} kind One of `null`, `boolean`, `number`, `string`,
 *   `array`, or `object`.
 * @property {*} value For a scalar kind, the value; otherwise `null`.
 * @property {Array<JsonNode>} items For an array, its elements; otherwise
 *   empty.
 * @property {Array<JsonEntry>} entries For an object, its members in source
 *   order; otherwise empty.
 * @property {{ path: ?string, line: number, column: number }} location Where
 *   the value starts.
 */

/**
 * @typedef {object} JsonEntry One member of a JSON object.
 * @property {string} key The key.
 * @property {{ path: ?string, line: number, column: number }} keyLocation
 *   Where the key starts.
 * @property {JsonNode} value The member's value.
 */

/**
 * Reader of JSON text into {@link JsonNode}s: recursive descent over a
 * {@link JsonTokenizer}. It enforces the format's refusals that are purely
 * about the JSON layer: an object may not name one key twice, and the number
 * refusals come from the tokenizer. What the values mean is the decoder's
 * business.
 */
export class JsonReader {
  /** @type {JsonTokenizer} The tokenizer. */
  #tokenizer;

  /**
   * Constructs an instance over a stream, which it shares with whoever
   * positions it.
   *
   * @param {CharStream} stream The stream.
   */
  constructor(stream) {
    this.#tokenizer = new JsonTokenizer(stream);
  }

  /** @returns {JsonTokenizer} The tokenizer, for peeking at what follows. */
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
      return JsonReader.#node('array', null, location, items, []);
    }

    for (;;) {
      items.push(this.#valueFrom(token));

      const next = this.#tokenizer.next();

      if (next.isPunctuation(']')) {
        return JsonReader.#node('array', null, location, items, []);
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
      return JsonReader.#node('object', null, location, [], entries);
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

      entries.push({ key, keyLocation: token.location, value });

      const next = this.#tokenizer.next();

      if (next.isPunctuation('}')) {
        return JsonReader.#node('object', null, location, [], entries);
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
        return JsonReader.#node('string', token.value, location);
      }
      case 'number': {
        return JsonReader.#node('number', token.value, location);
      }
      case 'word': {
        const kind = (token.value === null) ? 'null' : 'boolean';
        return JsonReader.#node(kind, token.value, location);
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

  /**
   * Makes a node.
   *
   * @param {string} kind The kind.
   * @param {*} value The scalar value, or `null`.
   * @param {object} location The location.
   * @param {Array<JsonNode>} [items] Array elements.
   * @param {Array<JsonEntry>} [entries] Object members.
   * @returns {JsonNode} The node.
   */
  static #node(kind, value, location, items = [], entries = []) {
    return Object.freeze({ kind, value, location, items, entries });
  }

  static {
    Object.freeze(this);
  }
}
