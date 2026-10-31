import { BaseJsonParser } from '#x/BaseJsonParser';
import { JsoncTokenizer } from '#x/JsoncTokenizer';

/** @typedef {import('@this/lexer').CharStream} CharStream */

/**
 * Parser for JSONC text: JSON with `//` and `/* ... *\/` comments allowed
 * wherever JSON whitespace is, and no other extension. See
 * {@link BaseJsonParser} for the whole of what it does.
 */
export class JsoncParser extends BaseJsonParser {
  // @defaultConstructor

  /** @override */
  _impl_newTokenizer(stream) {
    return new JsoncTokenizer(stream);
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
