import { FlanArgError, FlanInternalError, FlanSyntaxError } from '@this/error';

import { CharStream } from '#x/CharStream';
import { PunctuationSet } from '#x/PunctuationSet';
import { Token } from '#x/Token';

/**
 * Base class for the tokenizers. Each tokenizer attaches to a shared
 * {@link CharStream} and produces {@link Token}s from the stream's current
 * position; the parser picks the tokenizer for the lexical context it is in. A
 * token's source text is captured as it is scanned: {@link #next} tells the
 * stream where the token starts (`startToken()`), which keeps the text from
 * there buffered, and the token is made from the text consumed since. To peek,
 * a tokenizer marks the stream, scans one token, and resets to the mark, so the
 * parser can peek with one tokenizer and then read with another.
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
      throw FlanArgError.mustBe('stream', 'CharStream');
    } else if ((fallback !== null) && !(fallback instanceof BaseTokenizer)) {
      throw FlanArgError.mustBeOneOf('fallback', ['BaseTokenizer', 'null']);
    }

    this.#stream   = stream;
    this.#fallback = fallback;
  }

  //
  // Subclass contract
  //

  /**
   * Skips whatever may precede a token in this tokenizer's context, before
   * {@link #next} notes the token's start. The default skips nothing; a
   * tokenizer whose tokens may be preceded by whitespace and comments
   * overrides this to use a `WhitespaceTokenizer`.
   */
  _impl_skipLeading() {
    // @emptyBlock
  }

  /**
   * Scans the next token, with the stream positioned at its first character
   * (not at the end, and past any whitespace and comments), which the stream
   * has noted as the token's start.
   *
   * @abstract
   * @returns {Token} The token.
   */
  _impl_next() {
    throw FlanInternalError.abstractMethod('_impl_next');
  }

  //
  // Instance members
  //

  /**
   * Indicates whether the text ends before the next token, consuming whatever
   * the context allows before a token (see {@link #_impl_skipLeading}) but not
   * the token itself. It returns what `peek().kind === 'end'` would, without
   * scanning the next token, so that a long token (a string literal of millions
   * of characters, say) is scanned once, to read it, rather than also to peek
   * at it.
   *
   * @returns {boolean} `true` iff the next token is the end.
   */
  atEnd() {
    this.#stream.endToken();
    this._impl_skipLeading();
    return this.#stream.atEnd;
  }

  /**
   * Reads the next token, consuming it. First consumes whatever the context
   * allows before a token (see {@link #_impl_skipLeading}).
   *
   * @returns {Token} The token; an `end` token at the end of the text.
   */
  next() {
    const stream = this.#stream;

    stream.endToken();
    this._impl_skipLeading();
    stream.startToken();

    return stream.atEnd
      ? this._prot_token('end', null)
      : this._impl_next();
  }

  /**
   * Peeks at the next token without consuming it (or the whitespace and
   * comments before it). Where the text there is no well-formed token, the
   * result is a token of the kind `malformed`, whose value is the syntax error,
   * which {@link #next} throws: so a parser which looks ahead first reports
   * what is wrong with what it has read, if anything is. An error of the
   * stream's source (an invalid UTF-8 sequence, say) is thrown here, since
   * nothing can be told of a token which it cuts short.
   *
   * The position of a malformed token is where it starts, or, where none does
   * since a comment before it does not end, the end of the text: in any case,
   * not right after what is before it. Its error has a location of its own.
   *
   * @returns {Token} The token.
   */
  peek() {
    const stream = this.#stream;
    const mark   = stream.mark();

    try {
      return this.next();
    } catch (e) {
      if ((e instanceof FlanSyntaxError) && (e !== stream.sourceError)) {
        return new Token('malformed', '', e,
          Math.min(stream.tokenStart, stream.position), stream);
      }

      throw e;
    } finally {
      mark.reset();
    }
  }

  /**
   * Reads, as one token of the given kind, a match of a sticky regex at the
   * start of the next token (after whatever the context allows before a
   * token; see {@link #_impl_skipLeading}), made over the text the stream
   * has buffered (see `CharStream`'s `matchBuffered()`), if there is one
   * there: for a tokenizer that can take many of its tokens at once where
   * they arrive together.
   *
   * @param {string} kind The token's kind.
   * @param {RegExp} regex The regex, with the `y` flag.
   * @returns {?Token} The token, or `null` if the regex does not match there
   *   (in which case nothing past the skipped text is consumed).
   */
  _prot_nextBuffered(kind, regex) {
    const stream = this.#stream;

    stream.endToken();
    this._impl_skipLeading();
    stream.startToken();

    const text = stream.matchBuffered(regex);

    return (text === null)
      ? null
      : new Token(kind, text, null, stream.tokenStart, stream);
  }

  /**
   * Scans a punctuation token at the current position, if there is one.
   *
   * @param {PunctuationSet} punctuation The punctuation texts to try.
   * @returns {?Token} The token, or `null` if no punctuation is at the
   *   position (in which case nothing is consumed).
   */
  _prot_punctuation(punctuation) {
    const { regex, longest } = punctuation;

    return (this.#stream.match(regex, longest) === null)
      ? null
      : this._prot_token('punctuation', null);
  }

  /**
   * Consumes the maximal run of characters at the stream's current position
   * that a run regex matches, returning it.
   *
   * @param {RegExp} runRegex A sticky run regex, as `CharStream`'s
   *   `scanRun()` takes: one character class repeated with `*`, with the `y`
   *   flag.
   * @returns {string} The run, possibly empty.
   */
  _prot_scanRun(runRegex) {
    return this.#stream.scanRun(runRegex);
  }

  /** @returns {CharStream} The stream. */
  get _prot_stream() {
    return this.#stream;
  }

  /**
   * Makes a token of the given kind, spanning from the token's start to the
   * stream's current position.
   *
   * @param {string} kind The kind.
   * @param {*} value The decoded value, or `null`.
   * @param {boolean} [isIdentifier] Whether the token's scan showed its text
   *   to be an identifier (see `Token`'s `isIdentifier`). Default `false`.
   * @returns {Token} The token.
   */
  _prot_token(kind, value, isIdentifier = false) {
    const stream = this.#stream;

    return new Token(
      kind, stream.tokenText(), value, stream.tokenStart, stream,
      isIdentifier);
  }

  /**
   * Handles text which begins no token of this tokenizer, after rewinding to
   * the token's start: hands it to the fallback tokenizer if there is one,
   * and otherwise throws for an unexpected character.
   *
   * @returns {Token} The fallback's token.
   * @throws {FlanSyntaxError} Thrown if there is no fallback.
   */
  _prot_unrecognized() {
    const stream = this.#stream;

    stream.resetToken();

    if (this.#fallback !== null) {
      return this.#fallback.next();
    }

    throw FlanSyntaxError.unexpectedCharacter(
      stream.peekChar(), stream.location);
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
