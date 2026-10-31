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

  /** @override */
  _impl_skipComment() {
    const stream = this._prot_stream;

    if (stream.peek() !== '/') {
      return false;
    }

    const next = stream.peek(1);

    if (next === '/') {
      while (!stream.atEnd
          && (stream.peek() !== '\n') && (stream.peek() !== '\r')) {
        stream.advance();
      }
      return true;
    } else if (next === '*') {
      const location = stream.location;

      stream.advance(2);

      while (!stream.startsWith('*/')) {
        if (stream.atEnd) {
          throw FabrivalSyntaxError.unterminatedBlockComment(location);
        }
        stream.advance();
      }

      stream.advance(2);
      return true;
    }

    return false;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
