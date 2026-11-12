import { BaseFabricValue } from '@this/data-model';
import { FabrivalInternalError } from '@this/error';
import { BaseValueParser } from '@this/parser';

import { Construction } from '#p/Construction';
import { Part } from '#p/Part';

/** @typedef {import('@this/lexer').Token} Token */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * Parser for Flan's value grammar, the literals of an expression, per the
 * manual's Flan page: FVAL1's value grammar ({@link BaseValueParser}'s
 * productions) with three extensions. The broad tag forms, which FVAL1 refuses,
 * are admitted: an instance or hash tag may be any string literal
 * (`"Odd Tag"`), or an unquoted `.`-joined run of identifiers with an optional
 * version of at least 1, including those the tag syntax leaves out
 * (`core.Globals`, `a.b`). And a parenthesized expression is admitted at each
 * value position of a compound literal (an element, a hole count, a record key
 * or value, or an instance tag), as a {@link Part}, which makes the literal a
 * {@link Construction}; and the parentheses of the payload of an instance or a
 * primitive form, `#<tag>(...)` or `##<name>(...)`, hold an expression rather
 * than a value: one which is a plain literal is that value, and any other is a
 * part. And a record entry's value may be `void`, `{ <key>: void }`, meaning
 * the record is without that key, which likewise makes the record a
 * construction. There is no document level here: an expression reads its
 * literals one value at a time, and never takes a format prefix.
 *
 * The expression grammar itself is a subclass's, which reads the expression
 * inside a part's parentheses ({@link #_impl_parseExpression}).
 */
export class LangValueParser extends BaseValueParser {
  // @defaultConstructor

  //
  // Subclass contract
  //

  /**
   * Parses one expression, after a `(` (which has been read), up to the `)`
   * that closes it, which is left unconsumed.
   *
   * @abstract
   * @returns {Expression} The expression.
   */
  _impl_parseExpression() {
    throw FabrivalInternalError.abstractMethod('_impl_parseExpression');
  }

  //
  // Instance members
  //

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

  /**
   * Makes a construction from the parts the base class hands over.
   *
   * @override
   * @param {string} type The type.
   * @param {Array<*>} parts The parts.
   * @returns {Construction} The construction.
   */
  _impl_construct(type, parts) {
    return new Construction(type, parts);
  }

  /**
   * Parses the payload in parentheses of an instance or a primitive form,
   * after the `(`: an expression, then the `)`. An expression which is a
   * literal with no steps is the value it spells; any other is a part, at
   * the given position. The `)` turns the tokenizer's line mode back on as a
   * part's does (see {@link #_impl_parsePart}).
   *
   * @override
   * @param {string} position The position: `instancePayload` or
   *   `primitivePayload`.
   * @returns {BaseFabricValue|Part} The payload.
   */
  _impl_parseParenthesizedPayload(position) {
    const mark       = this._prot_mark();
    const expression = this._impl_parseExpression();

    this._prot_expectPunctuation(')');
    this._prot_tokenizer.resumeAtLineBreaks(mark.position - 1);

    if ((expression.stepCount === 0)
        && (expression.base instanceof BaseFabricValue)) {
      mark.release();
      return expression.base;
    }

    return new Part(position, `(${mark.textSince()}`, expression);
  }

  /**
   * Parses a part, after its `(`: an expression, then the `)`. If the `(`
   * turned the tokenizer's line mode off (see `ValueTokenizer`), the `)`
   * turns it back on, since what follows is outside the part again.
   *
   * @override
   * @param {string} position The position.
   * @returns {Part} The part.
   */
  _impl_parsePart(position) {
    const mark       = this._prot_mark();
    const expression = this._impl_parseExpression();

    this._prot_expectPunctuation(')');
    this._prot_tokenizer.resumeAtLineBreaks(mark.position - 1);

    return new Part(position, `(${mark.textSince()}`, expression);
  }

  /**
   * Admits `void` as the value of a record entry.
   *
   * @override
   * @returns {object} {@link Construction.VOID}.
   */
  _impl_voidEntry() {
    return Construction.VOID;
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
