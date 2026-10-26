import { FabrivalArgumentError, FabrivalSyntaxError } from '#x/error';
import { CharStream } from '#x/parser/CharStream';
import { Token } from '#x/parser/Token';
import { ValueTokenizer } from '#x/parser/ValueTokenizer';


/**
 * Base class for the parsers: recursive descent over tokens. An instance owns
 * a {@link CharStream} over the text and a {@link ValueTokenizer} on it, which
 * is the tokenizer for ordinary syntax; a subclass attaches other tokenizers
 * to the same stream for the contexts that need them (see `ValueParser`).
 *
 * Tokens are read in order; the one lookahead the base class offers is
 * {@link #_prot_peek} (and {@link #_prot_consumePunctuation} on top of it),
 * which scans one token and rewinds, so a parser built on this never needs
 * more of the text buffered than one token's worth.
 *
 * Syntax errors follow one rule, implemented by {@link #_prot_mismatch}: when
 * something required is missing and a token is present in its place, the
 * error names that token (`Unexpected token ...; expected ...`); when the
 * text ends instead, the error names only what was expected (`Expected ...`).
 */
export class BaseParser {
  /** @type {CharStream} The stream over the text. */
  #stream;

  /** @type {ValueTokenizer} The tokenizer for ordinary syntax. */
  #tokenizer;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see {@link CharStream}.
   * @param {?string} [path] The file path or other designation of the source
   *   (such as `stdin`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   */
  constructor(source, path = null) {
    this.#stream    = new CharStream(source, path);
    this.#tokenizer = new ValueTokenizer(this.#stream);
  }

  /** @returns {CharStream} The stream. */
  get _prot_stream() {
    return this.#stream;
  }

  /** @returns {ValueTokenizer} The tokenizer for ordinary syntax. */
  get _prot_tokenizer() {
    return this.#tokenizer;
  }

  /**
   * Consumes the next token if it is the given punctuation.
   *
   * @param {string} text The punctuation, e.g. `,`.
   * @returns {?Token} The consumed token, or `null` if the next token is not
   *   that punctuation (in which case nothing is consumed).
   */
  _prot_consumePunctuation(text) {
    const token = this.#tokenizer.peek();

    if (token.isPunctuation(text)) {
      this.#tokenizer.next();
      return token;
    }

    return null;
  }

  /**
   * Consumes the next token, which must be the given punctuation, or throws
   * per {@link #_prot_mismatch}.
   *
   * @param {string} text The punctuation, e.g. `:)`.
   * @param {string} [what] Description of what was expected, for the error.
   *   Defaults to the punctuation in backticks.
   * @returns {Token} The consumed token.
   */
  _prot_expectPunctuation(text, what = `\`${text}\``) {
    const token = this.#tokenizer.next();

    if (!token.isPunctuation(text)) {
      throw this._prot_mismatch(token, what);
    }

    return token;
  }

  /**
   * Gets the location of the stream's current position.
   *
   * @returns {{ path: ?string, line: number, column: number }} The location.
   */
  _prot_location() {
    return this.#stream.location;
  }

  /**
   * Takes a mark at the stream's current position, for
   * {@link #_prot_textSince}, which releases it; a mark that will not be read
   * back is released with {@link #_prot_releaseMark} instead.
   *
   * @returns {object} The mark (a `CharStream.Mark`).
   */
  _prot_mark() {
    return this.#stream.mark();
  }

  /**
   * Releases a mark from {@link #_prot_mark} without reading it back.
   *
   * @param {object} mark The mark.
   */
  _prot_releaseMark(mark) {
    this.#stream.release(mark);
  }

  /**
   * Constructs the syntax error for a token which is not what was required
   * where it is: an `Unexpected token` error naming it, or, if the token is
   * the end of the text, an `Expected` error naming only what was required.
   *
   * @param {Token} token The token.
   * @param {string} what Description of what was required, e.g.
   *   `` `,` or `]` `` or `a value`.
   * @returns {FabrivalSyntaxError} The error, ready to throw.
   */
  _prot_mismatch(token, what) {
    if (!(token instanceof Token)) {
      throw FabrivalArgumentError.mustBe('token', 'Token');
    }

    return (token.kind === 'end')
      ? FabrivalSyntaxError.expected(what, token.location)
      : FabrivalSyntaxError.unexpectedToken(token.text, what, token.location);
  }

  /**
   * Reads the next ordinary token, consuming it.
   *
   * @returns {Token} The token.
   */
  _prot_next() {
    return this.#tokenizer.next();
  }

  /**
   * Peeks at the next ordinary token without consuming it.
   *
   * @returns {Token} The token.
   */
  _prot_peek() {
    return this.#tokenizer.peek();
  }

  /**
   * Gets the source text consumed since a mark, with surrounding whitespace
   * trimmed, releasing the mark.
   *
   * @param {object} mark The mark, from {@link #_prot_mark}.
   * @returns {string} The text.
   */
  _prot_textSince(mark) {
    return this.#stream.textSince(mark).trim();
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
