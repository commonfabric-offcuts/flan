import { BaseFabricValue } from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import { BaseValueParser } from '@this/parser';
import { TagSyntax } from '@this/util';

import { Construction } from '#p/Construction';
import { Part } from '#p/Part';
import { StatementTokenizer } from '#p/StatementTokenizer';

/** @typedef {import('@this/lexer').CharStream} CharStream */
/** @typedef {import('@this/lexer').Token} Token */
/** @typedef {import('#x/Expression').Expression} Expression */

/**
 * Parser for Flan's value grammar, the literals of an expression, per the
 * manual's Flan page: FVAL1's value grammar ({@link BaseValueParser}'s
 * productions) with three extensions. The broad tag forms, which are syntax
 * errors in FVAL1, are admitted: an instance or hash tag may be any string
 * literal (`"Odd Tag"`), or an unquoted `.`-joined run of identifiers with an
 * optional version of at least 1, including those the tag syntax leaves out
 * (`core.Globals`, `a.b`), except that an unquoted instance tag that is a
 * single identifier with no version (`#widget`) is a syntax error
 * (`@this/util`'s `TagSyntax.isUnquotedInstanceTag()`). And a parenthesized
 * expression is admitted at each value position of a compound literal (an
 * element, a hole count, a record key or value, or an instance tag), as a
 * {@link Part}, which makes the literal a {@link Construction}; and the
 * parentheses of the payload of an instance, `#<tag>(...)`, hold an expression
 * rather than a value: one which is a plain literal is that value, and any
 * other is a part. And a record entry's value may be `void`,
 * `{ <key>: void }`, meaning the record is without that key, which likewise
 * makes the record a construction. There is no document level here: an
 * expression reads its literals one value at a time, and never takes a format
 * prefix.
 *
 * The expression grammar itself is a subclass's, which reads the expression
 * inside a part's parentheses ({@link #_impl_parseExpression}). Its tokenizer
 * for ordinary syntax is a {@link StatementTokenizer}, whose line mode the
 * subclass turns on ({@link #_prot_endAtLineBreaks}) where a line break ends
 * an expression of a list; a part's `)` turns it back on if the part's `(`
 * turned it off.
 */
export class LangValueParser extends BaseValueParser {
  /**
   * @type {?StatementTokenizer} The tokenizer for ordinary syntax, which
   * {@link #_impl_newTokenizer} made; `null` if a subclass made another kind,
   * which has no line mode.
   */
  #statementTokenizer;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see `CharStream`.
   * @param {?string} [path] The file path or other designation of the source,
   *   carried into syntax errors' locations; `null` if the source has none.
   */
  constructor(source, path = null) {
    super(source, path);

    const tokenizer = this._prot_tokenizer;

    this.#statementTokenizer =
      (tokenizer instanceof StatementTokenizer) ? tokenizer : null;
  }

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
   * Admits every tag the base class reads, except an unquoted instance tag
   * outside what `TagSyntax.isUnquotedInstanceTag()` admits (a single
   * identifier with no version), for which it throws a syntax error.
   *
   * @override
   * @param {string} tag The tag.
   * @param {Token} token The tag's token, as written.
   * @param {string} kind The kind of tag: `instance`, `hash`, or
   *   `quantUnit`.
   */
  _impl_checkTag(tag, token, kind) {
    if ((kind !== 'instance') || (token.kind === 'string')) {
      return;
    }

    if (!TagSyntax.isUnquotedInstanceTag(tag)) {
      throw FabrivalSyntaxError.identifierInstanceTag(tag, token.location);
    }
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
   * Makes the tokenizer for ordinary syntax: a {@link StatementTokenizer},
   * which reads as the ordinary tokenizer does until its line mode is turned
   * on.
   *
   * @override
   * @param {CharStream} stream The stream.
   * @returns {StatementTokenizer} The tokenizer.
   */
  _impl_newTokenizer(stream) {
    return new StatementTokenizer(stream);
  }

  /**
   * Parses the payload in parentheses of an instance, after the `(`: an
   * expression, then the `)`. An expression which is a literal with no steps is
   * the value it denotes; any other is a part, at the position
   * `instancePayload`. The `)` turns the tokenizer's line mode back on as a
   * part's does (see {@link #_impl_parsePart}).
   *
   * @override
   * @returns {BaseFabricValue|Part} The payload.
   */
  _impl_parseParenthesizedPayload() {
    const mark       = this._prot_mark();
    const expression = this._impl_parseExpression();

    this._prot_expectPunctuation(')');
    this.#statementTokenizer?.resumeAtLineBreaks(mark.position - 1);

    if ((expression.stepCount === 0)
        && (expression.base instanceof BaseFabricValue)) {
      mark.release();
      return expression.base;
    }

    return new Part('instancePayload', `(${mark.textSince()}`, expression);
  }

  /**
   * Parses a part, after its `(`: an expression, then the `)`. If the `(`
   * turned the tokenizer's line mode off (see {@link StatementTokenizer}),
   * the `)` turns it back on, since what follows is outside the part again.
   *
   * @override
   * @param {string} position The position.
   * @returns {Part} The part.
   */
  _impl_parsePart(position) {
    const mark       = this._prot_mark();
    const expression = this._impl_parseExpression();

    this._prot_expectPunctuation(')');
    this.#statementTokenizer?.resumeAtLineBreaks(mark.position - 1);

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

  /**
   * Turns on the tokenizer's line mode (see {@link StatementTokenizer}): from
   * the next token on, a line break outside a comment ends the text, until an
   * opening delimiter turns the mode off.
   */
  _prot_endAtLineBreaks() {
    this.#statementTokenizer?.endAtLineBreaks();
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
