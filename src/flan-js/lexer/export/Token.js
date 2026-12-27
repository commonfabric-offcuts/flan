import { FlanArgError } from '@this/error';

/**
 * One token of source text, as a tokenizer produces it: its kind, its source
 * text (captured as it was scanned), its decoded value (for the kinds that
 * have one), and the position of its first character. The kinds are each
 * tokenizer's to define, with three the base class uses: `punctuation` for a
 * token from a tokenizer's fixed punctuation set, `end` for the end of the
 * text, and `malformed` for text which is not a token, found in looking ahead
 * (see `BaseTokenizer`'s `peek()`).
 *
 * A token also records whether its text is an identifier (`@this/util`'s
 * `IdentifierUtil`), where the tokenizer found that out at no cost from how it
 * scanned the token ({@link #isIdentifier}), so that a parser can take such a
 * token where an identifier or a tag is allowed without testing its text again.
 *
 * A token's location (line and column) is not worked out when it is made, only
 * if something needs it, which is when a syntax error is being made: see
 * `CharStream`'s `locationAt()`.
 */
export class Token {
  /** @type {string} The kind. */
  #kind;

  /** @type {string} The source text, exactly as written. */
  #text;

  /** @type {*} The decoded value, or `null`. */
  #value;

  /** @type {number} The absolute position of the first character. */
  #position;

  /**
   * @type {boolean} Whether the text is known to be an identifier; see
   * {@link #isIdentifier}.
   */
  #isIdentifier;

  /**
   * @type {{ locationAt: function(number): object }} What locates the
   * position: the stream the token was read from.
   */
  #locator;

  /**
   * Constructs an instance.
   *
   * @param {string} kind The kind, a non-empty string.
   * @param {string} text The source text.
   * @param {*} value The decoded value, as the tokenizer defines it for the
   *   kind (the string a string token denotes, the number a well-formed
   *   number token denotes, and so on); `null` where the kind has none.
   * @param {number} position The absolute position of the first character.
   * @param {{ locationAt: function(number): object }} locator What locates
   *   the position: the `CharStream` the token was read from.
   * @param {boolean} [isIdentifier] Whether the text is known to be an
   *   identifier; see {@link #isIdentifier}. Default `false`.
   */
  constructor(kind, text, value, position, locator, isIdentifier = false) {
    if ((typeof kind !== 'string') || (kind === '')) {
      throw FlanArgError.mustBe('kind', 'non-empty string');
    }

    this.#kind         = kind;
    this.#text         = text;
    this.#value        = value;
    this.#position     = position;
    this.#locator      = locator;
    this.#isIdentifier = isIdentifier;

    // Deliberately not frozen, where `Object.freeze(this)` would otherwise sit:
    // a token is a transient of the lexer made once per token on the reading
    // hot path, and freezing each one measured 12-18% slower on structured
    // documents. The interface is as-if frozen all the same: every field is
    // private and every member is a getter, so the state cannot be changed
    // through the class. (What remains observable is only that
    // `Object.isFrozen()` returns `false`, and that a property could be added
    // from outside; the code does neither.)
  }

  /**
   * @returns {boolean} Whether the text is known to be an identifier
   * (`@this/text-syntax`'s `IdentifierUtil`: an ASCII letter or `_`, then ASCII
   * letters, digits, and `_`, of at most `IdentifierUtil.MAX_LENGTH`
   * characters in all). `true` only if it is one; a tokenizer sets it where
   * its scan of the token showed it, which `@this/fval-syntax`'s value
   * tokenizer does for every `word` token whose text is an identifier. `false`
   * means only that the tokenizer did not flag the text, which a caller then
   * tests if it matters.
   */
  get isIdentifier() {
    return this.#isIdentifier;
  }

  /** @returns {string} The kind. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {{ path: ?string, line: ?number, column: ?number, valueIndex:
   * ?number }} The location of the first character, frozen. This is worked out
   * on first use, for an error.
   */
  get location() {
    return this.#locator.locationAt(this.#position);
  }

  /** @returns {number} The absolute position of the first character. */
  get position() {
    return this.#position;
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
   * @param {string} text The punctuation text, e.g. `,` or `#`.
   * @returns {boolean} `true` iff so.
   */
  isPunctuation(text) {
    return (this.#kind === 'punctuation') && (this.#text === text);
  }

  /**
   * Indicates whether this is a closing delimiter: the punctuation `)`, `]`,
   * or `}`. This is for error reporting, which words a closing delimiter with
   * nothing open as its own mistake.
   *
   * @returns {boolean} `true` iff so.
   */
  isCloser() {
    const text = this.#text;

    return (this.#kind === 'punctuation')
      && ((text === ')') || (text === ']') || (text === '}'));
  }

  static {
    Object.freeze(this);
  }
}
