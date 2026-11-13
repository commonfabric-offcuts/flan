import { BaseTokenizer } from '@this/lexer';

/**
 * Fallback tokenizer for a `StatementTokenizer` in line mode, which
 * hands it the text it does not recognize: a line break there (which only
 * line mode leaves unskipped) is the end of the text, an `end` token at the
 * line break, which is left unconsumed; anything else is the unexpected
 * character it is to the ordinary tokenizer.
 */
export class LineEndTokenizer extends BaseTokenizer {
  // @defaultConstructor

  /** @override */
  _impl_next() {
    const c = this._prot_stream.peek();

    return ((c === '\n') || (c === '\r'))
      ? this._prot_token('end', null)
      : this._prot_unrecognized();
  }

  static {
    Object.freeze(this);
  }
}
