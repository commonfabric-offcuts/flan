import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';

/**
 * Tokenizer for whitespace and comments: the one lexical rule that several
 * contexts share. It produces no tokens; {@link #skip} consumes what is at the
 * stream's current position and stops at the first character that is neither
 * whitespace nor the start of a comment, and {@link #skipWithinLine} does the
 * same but stops at a line break outside a comment. A tokenizer whose tokens
 * may be preceded by whitespace and comments composes one of these; a parser
 * uses one directly before a character-level decision.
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

  //
  // Instance members
  //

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
        stream.skipRun(WhitespaceTokenizer.#WHITESPACE_RUN_REGEX);
        continue;
      } else if (c !== '/') {
        return;
      }

      const next = stream.peek(1);

      if (next === '/') {
        stream.skipRun(WhitespaceTokenizer.#LINE_COMMENT_RUN_REGEX);
      } else if (next === '*') {
        const start = stream.position;

        stream.advance(2);
        for (;;) {
          stream.skipRun(WhitespaceTokenizer.#NOT_STAR_RUN_REGEX);
          if (stream.startsWith('*/')) {
            break;
          } else if (stream.atEnd) {
            throw FabrivalSyntaxError.unterminatedBlockComment(
              stream.locationAt(start));
          }
          stream.advance(); // A `*` not followed by `/`.
        }
        stream.advance(2);
      } else {
        return;
      }
    }
  }

  /**
   * Skips whitespace and comments at the stream's current position, as
   * {@link #skip} does, except that it stops at a line break which is not
   * inside a comment: one in the whitespace, or the one that ends a `//`
   * comment. A line break inside a block comment is skipped with the
   * comment. Throws on an unterminated block comment.
   *
   * @returns {string} The character it stopped at (a line break's first
   *   character, if it stopped at one), or `''` at the end of the text.
   * @throws {FabrivalSyntaxError} Thrown if a block comment never ends.
   */
  skipWithinLine() {
    const stream = this.#stream;

    for (;;) {
      const c = stream.peek();

      if ((c === ' ') || (c === '\t')) {
        stream.skipRun(WhitespaceTokenizer.#LINE_WHITESPACE_RUN_REGEX);
        continue;
      } else if (c !== '/') {
        return c;
      }

      const next = stream.peek(1);

      if (next === '/') {
        // The run stops at the line break that ends the comment.
        stream.skipRun(WhitespaceTokenizer.#LINE_COMMENT_RUN_REGEX);
      } else if (next === '*') {
        const start = stream.position;

        stream.advance(2);
        for (;;) {
          stream.skipRun(WhitespaceTokenizer.#NOT_STAR_RUN_REGEX);
          if (stream.startsWith('*/')) {
            break;
          } else if (stream.atEnd) {
            throw FabrivalSyntaxError.unterminatedBlockComment(
              stream.locationAt(start));
          }
          stream.advance(); // A `*` not followed by `/`.
        }
        stream.advance(2);
      } else {
        return c;
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Run regex for the rest of a line comment: everything up to
   * a line break.
   */
  static #LINE_COMMENT_RUN_REGEX = /[^\n\r]*/y;

  /** @type {RegExp} Run regex for whitespace other than line breaks. */
  static #LINE_WHITESPACE_RUN_REGEX = /[ \t]*/y;

  /**
   * @type {RegExp} Run regex for the inside of a block comment up to a `*`,
   * which might start its end.
   */
  static #NOT_STAR_RUN_REGEX = /[^*]*/y;

  /** @type {RegExp} Run regex for whitespace. */
  static #WHITESPACE_RUN_REGEX = /[ \t\n\r]*/y;

  static {
    Object.freeze(this);
  }
}
