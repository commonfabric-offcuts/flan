import { FabrivalArgumentError } from '@this/error';
import { Token } from '@this/lexer';

/**
 * One JSON value as read from the text: its kind, its scalar value if it has
 * one, its elements or members if it is a container, and its first token,
 * which records where it starts. Instances are deep-frozen: the element and
 * member arrays are frozen, and what they hold is itself a `JsonNode` or
 * `JsonEntry`. The location is worked out only if something needs it, which
 * is when an error is being made (see `@this/lexer`'s `Token`).
 */
export class JsonNode {
  /** @type {string} The kind, one of {@link JsonNode.KINDS}. */
  #kind;

  /** @type {*} For a scalar kind, the value; otherwise `null`. */
  #value;

  /** @type {Token} The first token. */
  #token;

  /** @type {ReadonlyArray<JsonNode>} For an array, its elements. */
  #items;

  /** @type {ReadonlyArray<object>} For an object, its members (`JsonEntry`). */
  #entries;

  /**
   * Constructs an instance.
   *
   * @param {string} kind The kind, one of {@link JsonNode.KINDS}.
   * @param {*} value For a scalar kind, the value; otherwise `null`.
   * @param {Token} token The value's first token (for a container, its
   *   opening bracket), which records where it starts.
   * @param {ReadonlyArray<JsonNode>} [items] For an array, its elements.
   * @param {ReadonlyArray<object>} [entries] For an object, its members, each
   *   a `JsonEntry`.
   */
  constructor(kind, value, token, items = JsonNode.#NONE,
      entries = JsonNode.#NONE) {
    // Most nodes are scalars, with no items and no entries, so we check
    // those only where there are some, which spares a scalar the cost.
    if (!JsonNode.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', JsonNode.KINDS);
    } else if (!(token instanceof Token)) {
      throw FabrivalArgumentError.mustBe('token', 'Token');
    } else if ((items.length !== 0)
        && !items.every((item) => item instanceof JsonNode)) {
      throw FabrivalArgumentError.mustBe('items', 'Array<JsonNode>');
    } else if ((entries.length !== 0)
        && !entries.every((e) => JsonNode.#isEntry(e))) {
      throw FabrivalArgumentError.mustBe('entries', 'Array<JsonEntry>');
    }

    this.#kind    = kind;
    this.#value   = value;
    this.#token   = token;
    this.#items   = JsonNode.#frozenCopy(items);
    this.#entries = JsonNode.#frozenCopy(entries);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<object>} For an object, its members in source
   * order, each a `JsonEntry`; otherwise empty.
   */
  get entries() {
    return this.#entries;
  }

  /** @returns {ReadonlyArray<JsonNode>} For an array, its elements. */
  get items() {
    return this.#items;
  }

  /** @returns {string} The kind, one of {@link JsonNode.KINDS}. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {{ path: ?string, line: ?number, column: ?number,
   * valueIndex: ?number }} Where the value starts, worked out when asked
   * for.
   */
  get location() {
    return this.#token.location;
  }

  /** @returns {Token} The value's first token. */
  get token() {
    return this.#token;
  }

  /** @returns {*} For a scalar kind, the value; otherwise `null`. */
  get value() {
    return this.#value;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The kinds. */
  static KINDS = Object.freeze(
    ['null', 'boolean', 'number', 'string', 'array', 'object']);

  /**
   * @type {ReadonlyArray<*>} The empty array, for the items and entries a
   * node does not have (which is most of them, so it is shared).
   */
  static #NONE = Object.freeze([]);

  /**
   * Makes a frozen copy of an array, or uses the shared empty one.
   *
   * @param {ReadonlyArray<*>} array The array.
   * @returns {ReadonlyArray<*>} The copy.
   */
  static #frozenCopy(array) {
    return (array.length === 0) ? JsonNode.#NONE : Object.freeze([...array]);
  }

  /**
   * Indicates whether the given thing has the shape of a `JsonEntry`. (That
   * class imports this one, so the check is structural rather than an
   * `instanceof`.)
   *
   * @param {*} entry The thing in question.
   * @returns {boolean} `true` iff it looks like an entry.
   */
  static #isEntry(entry) {
    return (typeof entry === 'object') && (entry !== null)
      && (typeof entry.key === 'string')
      && (entry.keyToken instanceof Token)
      && (entry.value instanceof JsonNode);
  }

  static {
    Object.freeze(this);
  }
}
