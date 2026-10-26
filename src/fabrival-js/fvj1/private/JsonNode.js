import { FabrivalArgumentError } from '@this/error';


/**
 * One JSON value as read from the text: its kind, its scalar value if it has
 * one, its elements or members if it is a container, and where it starts.
 * Instances are deep-frozen: the element and member arrays are frozen, and
 * what they hold is itself a `JsonNode` or `JsonEntry`.
 */
export class JsonNode {
  /** @type {string} The kind, one of {@link JsonNode.KINDS}. */
  #kind;

  /** @type {*} For a scalar kind, the value; otherwise `null`. */
  #value;

  /** @type {{ path: ?string, line: number, column: number }} Start location. */
  #location;

  /** @type {ReadonlyArray<JsonNode>} For an array, its elements. */
  #items;

  /** @type {ReadonlyArray<object>} For an object, its members (`JsonEntry`). */
  #entries;

  /**
   * Constructs an instance.
   *
   * @param {string} kind The kind, one of {@link JsonNode.KINDS}.
   * @param {*} value For a scalar kind, the value; otherwise `null`.
   * @param {{ path: ?string, line: number, column: number }} location Where
   *   the value starts.
   * @param {Array<JsonNode>} [items] For an array, its elements.
   * @param {Array<object>} [entries] For an object, its members, each a
   *   `JsonEntry`.
   */
  constructor(kind, value, location, items = [], entries = []) {
    if (!JsonNode.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', JsonNode.KINDS);
    } else if (!JsonNode.isLocation(location)) {
      throw FabrivalArgumentError.mustBe('location', 'location');
    } else if (!items.every((item) => item instanceof JsonNode)) {
      throw FabrivalArgumentError.mustBe('items', 'Array<JsonNode>');
    } else if (!entries.every((e) => JsonNode.#isEntry(e))) {
      throw FabrivalArgumentError.mustBe('entries', 'Array<JsonEntry>');
    }

    this.#kind     = kind;
    this.#value    = value;
    this.#location = location;
    this.#items    = Object.freeze([...items]);
    this.#entries  = Object.freeze([...entries]);
    Object.freeze(this);
  }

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
   * @returns {{ path: ?string, line: number, column: number }} Where the
   * value starts.
   */
  get location() {
    return this.#location;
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
   * Indicates whether the given thing is a location, as the lexer produces
   * them.
   *
   * @param {*} location The thing in question.
   * @returns {boolean} `true` iff it is a location.
   */
  static isLocation(location) {
    return (typeof location === 'object') && (location !== null)
      && (typeof location.line === 'number')
      && (typeof location.column === 'number');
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
      && JsonNode.isLocation(entry.keyLocation)
      && (entry.value instanceof JsonNode);
  }

  static {
    Object.freeze(this);
  }
}
