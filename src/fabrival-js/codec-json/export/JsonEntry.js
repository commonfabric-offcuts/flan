import { FabrivalArgumentError } from '@this/error';
import { Token } from '@this/lexer';

import { JsonNode } from '#x/JsonNode';

/**
 * One member of a JSON object as read from the text: its key, the key's
 * token (which says where it starts), and its value.
 */
export class JsonEntry {
  /** @type {string} The key. */
  #key;

  /** @type {Token} The key's token. */
  #keyToken;

  /** @type {JsonNode} The member's value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {string} key The key.
   * @param {Token} keyToken The key's token.
   * @param {JsonNode} value The member's value.
   */
  constructor(key, keyToken, value) {
    if (typeof key !== 'string') {
      throw FabrivalArgumentError.mustBe('key', 'string');
    } else if (!(keyToken instanceof Token)) {
      throw FabrivalArgumentError.mustBe('keyToken', 'Token');
    } else if (!(value instanceof JsonNode)) {
      throw FabrivalArgumentError.mustBe('value', 'JsonNode');
    }

    this.#key      = key;
    this.#keyToken = keyToken;
    this.#value    = value;
    Object.freeze(this);
  }

  /** @returns {string} The key. */
  get key() {
    return this.#key;
  }

  /**
   * @returns {{ path: ?string, line: ?number, column: ?number,
   * valueIndex: ?number }} Where the key starts, worked out when asked for.
   */
  get keyLocation() {
    return this.#keyToken.location;
  }

  /** @returns {Token} The key's token. */
  get keyToken() {
    return this.#keyToken;
  }

  /** @returns {JsonNode} The member's value. */
  get value() {
    return this.#value;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
