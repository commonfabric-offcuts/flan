import { FabrivalSyntaxError } from '@this/error';

import { BaseJsonTokenizer } from '#p/BaseJsonTokenizer';

/**
 * Tokenizer for JSONC text: JSON (RFC 8259) in which a `//` comment (through
 * the end of its line) or a `/* ... *\/` comment may appear wherever JSON
 * whitespace may. That is the whole difference from JSON; there are no
 * trailing commas, no single quotes, and no other extension. A block comment
 * that never ends is a syntax error, located at its start.
 */
export class JsoncTokenizer extends BaseJsonTokenizer {
  // @defaultConstructor

  //
  // Instance members
  //

  /** @override */
  _impl_skipComment() {
    const stream = this._prot_stream;

    if (stream.peek() !== '/') {
      return false;
    }

    const next = stream.peek(1);

    if (next === '/') {
      stream.skipRun(JsoncTokenizer.#LINE_COMMENT_RUN_REGEX);
      return true;
    } else if (next === '*') {
      const start = stream.position;

      stream.advance(2);

      for (;;) {
        stream.skipRun(JsoncTokenizer.#NOT_STAR_RUN_REGEX);
        if (stream.startsWith('*/')) {
          break;
        } else if (stream.atEnd) {
          throw FabrivalSyntaxError.unterminatedBlockComment(
            stream.locationAt(start));
        }
        stream.advance(); // A `*` not followed by `/`.
      }

      stream.advance(2);
      return true;
    }

    return false;
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Run regex for the rest of a line comment: everything up to
   * a line break.
   */
  static #LINE_COMMENT_RUN_REGEX = /[^\n\r]*/y;

  /**
   * @type {RegExp} Run regex for the inside of a block comment up to a `*`,
   * which might start its end.
   */
  static #NOT_STAR_RUN_REGEX = /[^*]*/y;

  static {
    Object.freeze(this);
  }
}
