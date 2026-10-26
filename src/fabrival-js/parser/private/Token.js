import { FabrivalArgumentError } from '@this/error';


/**
 * One token of source text, as a tokenizer produces it: its kind, its source
 * text (captured as it was scanned), its decoded value (for the kinds that
 * have one), and the location of its first character.
 */
export class Token {
  /** @type {string} The kind, one of {@link Token.KINDS}. */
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
   * @param {string} kind The kind, one of {@link Token.KINDS}.
   * @param {string} text The source text.
   * @param {*} value The decoded value: the string a string token denotes, the
   *   `bigint` or `number` a well-formed number token denotes (`null` for a
   *   malformed one), the name of a symbol token, the run of a hex or
   *   base64url token, the text a string-content token contributes; `null` for
   *   the other kinds.
   * @param {object} location The location of the first character.
   */
  constructor(kind, text, value, location) {
    if (!Token.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', Token.KINDS);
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

  /**
   * @type {ReadonlyArray<string>} The token kinds: `punctuation` (one of
   * {@link Token.PUNCTUATION}), `number`, `string`, `word` (a run of letters,
   * digits, and `_`, starting with a letter, possibly with one `@` followed by
   * more word characters, as an instance tag has), `symbol` (`@` immediately
   * followed by its name), `hexMarker` (the `0x` that begins bytes content),
   * `hexRun` (a run of word characters inside bytes content), `base64url` (an
   * unmarked hash payload), the string-content kinds `chars` (a run of
   * ordinary characters), `escape` (one escape sequence), `continuation` (a
   * backslash and the newline it hides), and `closeQuote` (the `"` that ends a
   * string), and `end` (the end of the text).
   */
  static KINDS = Object.freeze([
    'punctuation', 'number', 'string', 'word', 'symbol', 'hexMarker', 'hexRun', 'base64url',
    'chars', 'escape', 'continuation', 'closeQuote', 'end'
  ]);

  /**
   * @type {ReadonlyArray<string>} The punctuation tokens, longest first so
   * that a tokenizer trying them in order gets the longest match.
   */
  static PUNCTUATION = Object.freeze([
    '(:', ':)', '(#', '#)', '(=', '=)',
    '[', ']', '{', '}', ',', ':', '*', '.'
  ]);

  static {
    Object.freeze(this);
  }
}
