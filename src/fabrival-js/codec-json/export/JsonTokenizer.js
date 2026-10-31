import { BaseJsonTokenizer } from '#p/BaseJsonTokenizer';

/**
 * Tokenizer for JSON text, exactly as RFC 8259 defines it: the token grammar
 * of {@link BaseJsonTokenizer}, with nothing but JSON whitespace between
 * tokens. This is the strict grammar, so it overrides nothing.
 */
export class JsonTokenizer extends BaseJsonTokenizer {
  // @defaultConstructor

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
