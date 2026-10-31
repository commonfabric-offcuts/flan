import { BaseJsonParser } from '#x/BaseJsonParser';
import { JsonTokenizer } from '#x/JsonTokenizer';

/** @typedef {import('@this/lexer').CharStream} CharStream */

/**
 * Parser for JSON text (RFC 8259), with nothing but JSON whitespace between
 * tokens. See {@link BaseJsonParser} for the whole of what it does.
 */
export class JsonParser extends BaseJsonParser {
  // @defaultConstructor

  /** @override */
  _impl_newTokenizer(stream) {
    return new JsonTokenizer(stream);
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
