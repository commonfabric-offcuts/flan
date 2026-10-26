import { FabrivalArgumentError, FabrivalInternalError, FabrivalSyntaxError } from '#x/error';
import { CharStream } from '#x/parser/CharStream';
import { Token } from '#x/parser/Token';


/**
 * Base class for the tokenizers. Each tokenizer attaches to a shared
 * {@link CharStream} and produces {@link Token}s from the stream's current
 * position; the parser picks the tokenizer for the lexical context it is in.
 * A token's source text is captured as it is scanned, by marking the stream at
 * the token's start and reading the text consumed since (which releases the
 * mark). Peeking is by marking the stream, scanning one token, and resetting
 * to the mark, so a tokenizer holds no state of its own, and the parser can
 * peek with one tokenizer and then read with another. Every path through a
 * scan ends by using its mark exactly once, so no mark outlives its token.
 *
 * A tokenizer for a special context may be given a fallback tokenizer (the
 * ordinary one), to which it hands anything it does not itself recognize, so
 * that the parser can name a wrong token rather than a wrong character.
 */
export class BaseTokenizer {
  /** @type {CharStream} The stream. */
  #stream;

  /** @type {?BaseTokenizer} The fallback tokenizer, if any. */
  #fallback;

  /**
   * Constructs an instance.
   *
   * @param {CharStream} stream The stream to tokenize.
   * @param {?BaseTokenizer} [fallback] Tokenizer to hand text to that this one
   *   does not recognize; `null` to report such text as an unexpected
   *   character instead.
   */
  constructor(stream, fallback = null) {
    if (!(stream instanceof CharStream)) {
      throw FabrivalArgumentError.mustBe('stream', 'CharStream');
    } else if ((fallback !== null) && !(fallback instanceof BaseTokenizer)) {
      throw FabrivalArgumentError.mustBeOneOf('fallback', ['BaseTokenizer', 'null']);
    }

    this.#stream   = stream;
    this.#fallback = fallback;
  }

  /**
   * Reads the next token, consuming it. Whitespace and comments before it are
   * skipped.
   *
   * @returns {Token} The token; an `end` token at the end of the text.
   */
  next() {
    const stream = this.#stream;

    this.skipSpace();

    const mark = stream.mark();

    if (stream.atEnd) {
      return this._prot_token('end', mark, null);
    }

    return this._impl_next(mark);
  }

  /**
   * Peeks at the next token without consuming it (or the whitespace and
   * comments before it).
   *
   * @returns {Token} The token.
   */
  peek() {
    const stream = this.#stream;
    const mark   = stream.mark();

    try {
      return this.next();
    } finally {
      stream.reset(mark);
    }
  }

  /**
   * Skips whitespace and comments at the stream's current position, which is
   * the same for every lexical context. Throws on an unterminated block
   * comment.
   */
  skipSpace() {
    const stream = this.#stream;

    for (;;) {
      const c = stream.peek();

      if ((c === ' ') || (c === '\n') || (c === '\r') || (c === '\t')) {
        stream.advance();
      } else if ((c === '/') && (stream.peek(1) === '/')) {
        while (!stream.atEnd && (stream.peek() !== '\n')) {
          stream.advance();
        }
      } else if ((c === '/') && (stream.peek(1) === '*')) {
        const location = stream.location;
        stream.advance(2);
        while (!stream.startsWith('*/')) {
          if (stream.atEnd) {
            throw FabrivalSyntaxError.unterminatedBlockComment(location);
          }
          stream.advance();
        }
        stream.advance(2);
      } else {
        return;
      }
    }
  }

  /**
   * Scans the next token, with the stream positioned at its first character
   * (not at the end, and past any whitespace and comments).
   *
   * @abstract
   * @param {object} mark_unused Mark at the token's first character.
   * @returns {Token} The token.
   */
  _impl_next(mark_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_next');
  }

  /**
   * Scans a punctuation token at the current position, if there is one.
   *
   * @param {object} mark Mark at the token's first character; used (and so
   *   released) only if a punctuation token is made.
   * @returns {?Token} The token, or `null` if no punctuation is at the
   *   position.
   */
  _prot_punctuation(mark) {
    const stream = this.#stream;

    for (const text of Token.PUNCTUATION) {
      if (stream.startsWith(text)) {
        stream.advance(text.length);
        return this._prot_token('punctuation', mark, null);
      }
    }

    return null;
  }

  /**
   * Consumes the maximal run of characters at the stream's current position
   * matching the given single-character regex, returning it.
   *
   * @param {RegExp} charRegex Regex which must match a single character.
   * @returns {string} The run, possibly empty.
   */
  _prot_scanRun(charRegex) {
    const stream = this.#stream;
    const mark   = stream.mark();

    while (!stream.atEnd && charRegex.test(stream.peek())) {
      stream.advance();
    }

    return stream.textSince(mark);
  }

  /** @returns {CharStream} The stream. */
  get _prot_stream() {
    return this.#stream;
  }

  /**
   * Makes a token of the given kind, spanning from the mark to the stream's
   * current position.
   *
   * @param {string} kind The kind.
   * @param {object} mark Mark at the token's first character.
   * @param {*} value The decoded value, or `null`.
   * @returns {Token} The token.
   */
  _prot_token(kind, mark, value) {
    const stream = this.#stream;

    return new Token(kind, stream.textSince(mark), value, mark.location);
  }

  /**
   * Handles text which begins no token of this tokenizer: hands it to the
   * fallback tokenizer if there is one, and otherwise throws for an
   * unexpected character.
   *
   * @param {object} mark Mark at the text's first character.
   * @returns {Token} The fallback's token.
   * @throws {FabrivalSyntaxError} Thrown if there is no fallback.
   */
  _prot_unrecognized(mark) {
    const stream = this.#stream;

    stream.reset(mark);

    if (this.#fallback !== null) {
      return this.#fallback.next();
    }

    const c    = stream.peek();
    const char = ((c >= '\ud800') && (c <= '\udbff')) ? c + stream.peek(1) : c;

    throw FabrivalSyntaxError.unexpectedCharacter(char, mark.location);
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
