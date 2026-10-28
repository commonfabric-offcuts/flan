import { FabrivalArgumentError } from '@this/error';

import { JsonNode } from '#p/JsonNode';


/**
 * One member of a JSON object as read from the text: its key, where the key
 * starts, and its value.
 */
export class JsonEntry {
  /** @type {string} The key. */
  #key;

  /** @type {{ path: ?string, line: number, column: number }} Key location. */
  #keyLocation;

  /** @type {JsonNode} The member's value. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {string} key The key.
   * @param {{ path: ?string, line: number, column: number }} keyLocation
   *   Where the key starts.
   * @param {JsonNode} value The member's value.
   */
  constructor(key, keyLocation, value) {
    if (typeof key !== 'string') {
      throw FabrivalArgumentError.mustBe('key', 'string');
    } else if (!JsonNode.isLocation(keyLocation)) {
      throw FabrivalArgumentError.mustBe('keyLocation', 'location');
    } else if (!(value instanceof JsonNode)) {
      throw FabrivalArgumentError.mustBe('value', 'JsonNode');
    }

    this.#key         = key;
    this.#keyLocation = keyLocation;
    this.#value       = value;
    Object.freeze(this);
  }

  /** @returns {string} The key. */
  get key() {
    return this.#key;
  }

  /**
   * @returns {{ path: ?string, line: number, column: number }} Where the key
   * starts.
   */
  get keyLocation() {
    return this.#keyLocation;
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
