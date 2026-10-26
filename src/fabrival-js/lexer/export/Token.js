import { FabrivalArgumentError } from '@this/error';


/**
 * One token of source text, as a tokenizer produces it: its kind, its source
 * text (captured as it was scanned), its decoded value (for the kinds that
 * have one), and the location of its first character. The kinds are each
 * tokenizer's to define, with two the base class uses: `punctuation` for a
 * token from a tokenizer's fixed punctuation set, and `end` for the end of
 * the text.
 */
export class Token {
  /** @type {string} The kind. */
  #kind;

  /** @type {string} The source text, exactly as written. */
  #text;

  /** @type {*} The decoded value, or `null`. */
  #value;

  /** @type {{ path: ?string, line: number, column: number }} The location. */
  #location;

  /**
   * Constructs an instance.
   *
   * @param {string} kind The kind, a non-empty string.
   * @param {string} text The source text.
   * @param {*} value The decoded value, as the tokenizer defines it for the
   *   kind (the string a string token denotes, the number a well-formed
   *   number token denotes, and so on); `null` where the kind has none.
   * @param {object} location The location of the first character.
   */
  constructor(kind, text, value, location) {
    if ((typeof kind !== 'string') || (kind === '')) {
      throw FabrivalArgumentError.mustBe('kind', 'non-empty string');
    }

    this.#kind     = kind;
    this.#text     = text;
    this.#value    = value;
    this.#location = Object.freeze({ ...location });
    Object.freeze(this);
  }

  /** @returns {string} The kind. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {{ path: ?string, line: number, column: number }} The location of
   * the first character.
   */
  get location() {
    return this.#location;
  }

  /** @returns {string} The source text. */
  get text() {
    return this.#text;
  }

  /** @returns {*} The decoded value, or `null`. */
  get value() {
    return this.#value;
  }

  /**
   * Indicates whether this is a punctuation token with the given text.
   *
   * @param {string} text The punctuation text, e.g. `,` or `(:`.
   * @returns {boolean} `true` iff so.
   */
  isPunctuation(text) {
    return (this.#kind === 'punctuation') && (this.#text === text);
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
