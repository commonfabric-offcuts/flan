import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';

/**
 * Tokenizer for whitespace and comments: the one lexical rule that several
 * contexts share. It produces no tokens; {@link #skip} consumes what is at the
 * stream's current position and stops at the first character that is neither
 * whitespace nor the start of a comment. A tokenizer whose tokens may be
 * preceded by whitespace and comments composes one of these; a parser uses
 * one directly before a character-level decision.
 */
export class WhitespaceTokenizer {
  /** @type {CharStream} The stream. */
  #stream;

  /**
   * Constructs an instance.
   *
   * @param {CharStream} stream The stream to skip over.
   */
  constructor(stream) {
    if (!(stream instanceof CharStream)) {
      throw FabrivalArgumentError.mustBe('stream', 'CharStream');
    }

    this.#stream = stream;
    Object.freeze(this);
  }

  /**
   * Skips whitespace and comments at the stream's current position. Throws on
   * an unterminated block comment.
   *
   * @throws {FabrivalSyntaxError} Thrown if a block comment never ends.
   */
  skip() {
    const stream = this.#stream;

    for (;;) {
      const c = stream.peek();

      if ((c === ' ') || (c === '\n') || (c === '\r') || (c === '\t')) {
        stream.advance();
      } else if ((c === '/') && (stream.peek(1) === '/')) {
        while (!stream.atEnd
            && (stream.peek() !== '\n') && (stream.peek() !== '\r')) {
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

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
