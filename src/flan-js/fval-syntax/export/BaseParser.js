import { FlanArgError, FlanSyntaxError } from '@this/error';
import { CharStream, Token } from '@this/lexer';

import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';
import { ValueTokenizer } from '#x/ValueTokenizer';

/** @typedef {import('@this/lexer').Mark} Mark */

/**
 * Base class for the parsers: recursive descent over tokens. An instance owns
 * a {@link CharStream} over the text and a {@link ValueTokenizer} on it, which
 * is the tokenizer for ordinary syntax (or an instance of a subclass of it,
 * which a subclass of this class makes: see {@link #_impl_newTokenizer}); a
 * subclass attaches other tokenizers to the same stream for the contexts that
 * need them (see `BaseValueParser`).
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

  /** @type {WhitespaceTokenizer} Tokenizer for whitespace and comments. */
  #whitespaceTokenizer;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see {@link CharStream}.
   * @param {?string} [path] The file path or other designation of the source
   *   (such as `(stdin)`), carried into syntax errors' locations; `null` if the
   *   source has no name.
   * @param {{ errors?: string, origin?: object }} [options] The read
   *   options, per `CharStream.optionsFrom()`: `errors` is `located` (the
   *   default) or `minimal`; `origin` is where the text starts, for a text
   *   which continues a longer one.
   */
  constructor(source, path = null, options = {}) {
    this.#stream    = new CharStream(source, path, options);
    this.#tokenizer = this._impl_newTokenizer(this.#stream);
    this.#whitespaceTokenizer = new WhitespaceTokenizer(this.#stream);
  }

  //
  // Subclass contract
  //

  /**
   * Makes the tokenizer for ordinary syntax, over the given stream, once,
   * from the constructor (so before any field of a subclass is set). The
   * default makes a {@link ValueTokenizer}; a grammar whose tokens differ
   * from the value syntax's in some context makes an instance of a subclass
   * of it.
   *
   * @param {CharStream} stream The stream.
   * @returns {ValueTokenizer} The tokenizer.
   */
  _impl_newTokenizer(stream) {
    return new ValueTokenizer(stream);
  }

  //
  // Instance members
  //

  /** @returns {CharStream} The stream. */
  get _prot_stream() {
    return this.#stream;
  }

  /** @returns {ValueTokenizer} The tokenizer for ordinary syntax. */
  get _prot_tokenizer() {
    return this.#tokenizer;
  }

  /**
   * Skips whitespace and comments at the stream's current position, for a
   * decision the parser makes at the character level (such as whether a `:`
   * follows the first run of a digits form's content).
   */
  _prot_skipWhitespace() {
    // Nothing reads the last token's text or rewinds to it once what follows
    // it is skipped; ending it lets the skipped text go as it is read.
    this.#stream.endToken();
    this.#whitespaceTokenizer.skip();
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
   * Checks the token after a list's `,`: if it is the list's closing
   * delimiter, the `,` ends the list, which no list may do, in FVAL1 or in
   * Flan, and that is a syntax error, located at the `,`. Every list's
   * parser checks what follows each `,` here, so that the rule and its error
   * are one.
   *
   * @param {Token} comma The `,`.
   * @param {Token} after The token after it, read or peeked.
   * @param {string} closer The list's closing delimiter: `)`, `]`, or `}`.
   * @returns {Token} `after`, if it is not the closer.
   */
  _prot_afterComma(comma, after, closer) {
    if (after.isPunctuation(closer)) {
      throw FlanSyntaxError.trailingComma(comma.location);
    }

    return after;
  }

  /**
   * Consumes the next token, which must be the given punctuation, or throws
   * per {@link #_prot_mismatch}.
   *
   * @param {string} text The punctuation, e.g. `]`.
   * @param {?string} [what] Description of what was expected, for the error,
   *   or `null` (the default) for the punctuation in backticks, which is
   *   worked out only if there is an error.
   * @returns {Token} The consumed token.
   */
  _prot_expectPunctuation(text, what = null) {
    const token = this.#tokenizer.next();

    if (!token.isPunctuation(text)) {
      throw this._prot_mismatch(token, what ?? `\`${text}\``);
    }

    return token;
  }

  /**
   * Gets the location of the stream's current position, for an error.
   *
   * @returns {{ path: ?string, line: ?number, column: ?number,
   *   valueIndex: ?number }} The location.
   */
  _prot_location() {
    return this.#stream.location;
  }

  /**
   * Reads ahead: calls a function which may read any number of tokens, and
   * then rewinds the stream to where it was, and the tokenizer to what it had
   * noted there (see `ValueTokenizer.saveState()`). So the text is read next
   * as if nothing had read it before, even as something else. Every reading
   * ahead of more than one token is by this method; the tokenizer's `peek()`
   * is for one.
   *
   * @template T
   * @param {() => T} read The function.
   * @returns {T} What it returns.
   */
  _prot_lookAhead(read) {
    const tokenizer = this.#tokenizer;
    const state     = tokenizer.saveState();
    const mark      = this.#stream.mark();

    try {
      return read();
    } finally {
      mark.reset();
      tokenizer.restoreState(state);
    }
  }

  /**
   * Takes a mark at the stream's current position, for reading back the
   * source text of what gets parsed next (`mark.textSince()`), or to be
   * released unused (`mark.release()`). To read ahead and rewind is for
   * {@link #_prot_lookAhead}, as a mark does not rewind the tokenizer.
   *
   * @returns {Mark} The mark.
   */
  _prot_mark() {
    return this.#stream.mark();
  }

  /**
   * Constructs the syntax error for a token which is not what was required
   * where it is: an `Unexpected token` error naming it, or, if the token is
   * the end of the text, an `Expected` error naming only what was required.
   * A doc comment (a token of Flan's) is never what is required where this
   * is called: its error says where doc comments may be, rather than quote
   * the whole comment as a token.
   *
   * @param {Token} token The token.
   * @param {string} what Description of what was required, e.g.
   *   `` `,` or `]` `` or `a value`.
   * @returns {FlanSyntaxError} The error, ready to throw.
   */
  _prot_mismatch(token, what) {
    if (!(token instanceof Token)) {
      throw FlanArgError.mustBe('token', 'Token');
    }

    switch (token.kind) {
      case 'end': {
        return FlanSyntaxError.expected(what, token.location);
      }

      case 'malformed': {
        return token.value;
      }

      case 'docComment': {
        return FlanSyntaxError.docCommentNotExpected(token.location);
      }

      default: {
        return FlanSyntaxError.unexpectedToken(token.text, what,
          token.location);
      }
    }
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
   * Reads the next ordinary token, consuming it, as a token in a tag's place
   * (see `ValueTokenizer.expectTag()`): a word there may be hierarchical
   * (`a.b.c@1`). For a record key, whose unquoted form is the tag syntax.
   *
   * @returns {Token} The token.
   */
  _prot_nextInTagPlace() {
    const tokenizer = this.#tokenizer;

    tokenizer.expectTag();
    return tokenizer.next();
  }

  /**
   * Peeks at the next ordinary token without consuming it.
   *
   * @returns {Token} The token.
   */
  _prot_peek() {
    return this.#tokenizer.peek();
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
