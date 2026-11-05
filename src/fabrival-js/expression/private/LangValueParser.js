import { BaseValueParser } from '@this/parser';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * Parser for the value grammar of the `fvi` language syntax, the literals of
 * an expression, per the manual's `fvi` language page: FVAL1's value grammar
 * ({@link BaseValueParser}'s productions) with the broad tag forms, which
 * FVAL1 refuses, admitted. An instance or hash tag may be any string literal
 * (`"Odd Tag"`), or an unquoted `.`-joined run of identifiers with an
 * optional whole-number version, including those the tag syntax leaves out
 * (`core.Globals`, `Abc@0`). There is no document level here: an expression
 * reads its literals one value at a time, and never takes a format prefix.
 */
export class LangValueParser extends BaseValueParser {
  // @defaultConstructor

  /**
   * Admits every tag the base class reads.
   *
   * @override
   * @param {string} tag_unused The tag.
   * @param {Token} token_unused The tag's token, as written.
   * @param {boolean} isHash_unused Whether it is a hash algorithm tag.
   */
  _impl_checkTag(tag_unused, token_unused, isHash_unused) {
    // Nothing to check.
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
