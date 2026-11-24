import { BaseFabricValue } from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import { BaseValueParser } from '@this/fval-syntax';
import { TagSyntax } from '@this/util';

import { Construction } from '#p/Construction';
import { Literal } from '#p/Literal';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';
import { StatementTokenizer } from '#p/StatementTokenizer';
import { VoidEntry } from '#p/VoidEntry';
import { Variable } from '#x/Variable';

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
 * (`@this/util`'s `TagSyntax.isUnquotedInstanceTag()`). And an expression
 * is admitted at each value position of a compound literal, as a {@link Part},
 * which makes the literal a {@link Construction}: written as it stands at an
 * array element, a record value, or a hole count, wherever it is anything
 * other than a literal value by itself; and in parentheses at a record
 * key or an instance tag, where a word is a literal key or tag. The
 * parentheses of the payload of an instance, `#<tag>(...)`, hold an
 * expression rather than a value: one which is a plain literal is that value,
 * and any other is a part. And a record entry's value may be `void`,
 * `{ <key>: void }`, meaning the record is without that key, which likewise
 * makes the record a construction. And an array element or a record entry
 * may be a {@link Spread}, `...` and an expression, which makes the literal a
 * construction too. There is no document level here: an expression reads its
 * literals one value at a time, and never takes a format prefix.
 *
 * The expression grammar itself is a subclass's, which reads the expression
 * inside a part's parentheses ({@link #_impl_parseExpression}) and the one at
 * an element, a record value, a hole count, or after a spread's `...`
 * ({@link #_impl_parseEntryExpression}). Its tokenizer
 * for ordinary syntax is a {@link StatementTokenizer}, whose line mode the
 * subclass turns on ({@link #_prot_endAtLineBreaks}) where a line break ends
 * an expression of a list; a part's `)` turns it back on if the part's `(`
 * turned it off.
 */
export class LanguageValueParser extends BaseValueParser {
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
   * Parses one expression among the entries of a compound literal (an array
   * element, a record value, a hole count, or a spread's operand), from the
   * next token, up to the `,` or the closing bracket that ends it, which is
   * left unconsumed. Given the expression's `primary` (as the grammar names
   * it), which has been read already, it parses what follows that.
   *
   * @abstract
   * @param {string} closer_unused The closing bracket of the literal the
   *   expression is in: `]` for an array, `}` for a record.
   * @param {?(Literal|Construction|Expression)} [primary_unused]
   *   The `primary`, if it has been read already.
   * @returns {Expression} The expression.
   */
  _impl_parseEntryExpression(closer_unused, primary_unused = null) {
    throw FabrivalInternalError.abstractMethod('_impl_parseEntryExpression');
  }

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
   * Makes a construction from the parts the base class hands over, with each
   * literal value among them (an array element, a record entry's value, an
   * instance's tag or payload) in a {@link Literal}.
   *
   * @override
   * @param {string} type The type.
   * @param {Array<*>} parts The parts.
   * @returns {Construction} The construction.
   */
  _impl_construct(type, parts) {
    const literalOf = LanguageValueParser.#literalOf;

    return Construction.of(type, (type === 'record')
      ? parts.map((entry) => (Array.isArray(entry)
        ? [entry[0], literalOf(entry[1])]
        : entry))
      : parts.map(literalOf));
  }

  /**
   * Continues a literal value, or a parenthesized expression, at an array
   * element or a record value with the getter calls, method calls, bracket
   * forms, and calls that follow it, which make it an expression beginning
   * with that value or expression, as a {@link Part} at that position. The
   * token after it (which the base class has read) must begin one of those;
   * anything else is the syntax error for what may follow an expression.
   *
   * @override
   * @param {BaseFabricValue|object} value The value: a literal value, a
   *   construction, or a part holding a parenthesized expression.
   * @param {number} start The position of the value's first token.
   * @param {string} position The position: `element` or `recordValue`.
   * @returns {?Part} The part, or `null` if the value is none of those.
   */
  _impl_continueValue(value, start, position) {
    let primary;

    if (value instanceof BaseFabricValue) {
      primary = Literal.of(value);
    } else if (value instanceof Construction) {
      primary = value;
    } else if (value instanceof Part) {
      primary = value.expression;
    } else {
      return null;
    }

    const stream = this._prot_stream;

    stream.resetToken();

    const mark       = this._prot_mark();
    const expression = this._impl_parseEntryExpression(
      LanguageValueParser.#closerAt(position), primary);
    const rest       = mark.textSince();

    // The value's own text is kept for locating errors, from which we take
    // it: we have no mark from the value's start, since an ordinary literal
    // value is read without one.
    const text = stream.retainedTextFrom(start) ?? `…${rest}`;

    return Part.of(position, text.trimEnd(), expression);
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
   * Parses an expression at a value position, beginning with the given token,
   * if the token can begin one there (see {@link #beginsExpressionAt}): the
   * expression, up to the `,` or the closing bracket that ends it, as a
   * {@link Part} at that position.
   *
   * @override
   * @param {Token} token The token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {?Part} The part, or `null` if the token begins no expression
   *   there.
   */
  _impl_parseAtValuePosition(token, position) {
    if (!LanguageValueParser.#beginsExpressionAt(token, position)) {
      return null;
    }

    if (token.isPunctuation('(') && (position !== 'holeCount')) {
      // We read the parenthesized expression here, as a key's part is read,
      // and leave anything applied to it to `_impl_continueValue()`, which
      // the base class calls only if something follows (as it does at an
      // element or a record value, not at a hole count). Read through the
      // expression grammar's `primary`, it would nest one more expression in
      // the call stack for each such level of a program, and cost a look at
      // the token after the `)` besides.
      const mark       = this._prot_mark();
      const expression = this._impl_parseExpression();

      this._prot_expectPunctuation(')');

      return Part.of(position, `(${mark.textSince()}`, expression);
    }

    this._prot_stream.resetToken();

    const mark       = this._prot_mark();
    const expression =
      this._impl_parseEntryExpression(LanguageValueParser.#closerAt(position));

    return Part.of(position, mark.textSince().trimEnd(), expression);
  }

  /**
   * Parses a variable reference of the form `#ident("<name>")` at a value
   * position, with what follows it, as the expression it begins: the `#`
   * begins that form, and not a value, when the form's word is right after
   * it.
   *
   * @override
   * @param {Token} token The `#` token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {?Part} The part, or `null` if the `#` begins a value.
   */
  _impl_parseHashFormAt(token, position) {
    return this._prot_wordFormAhead(Variable.FORM_WORD)
      ? this._impl_parseAtValuePosition(token, position)
      : null;
  }

  /**
   * Parses the payload in parentheses of an instance, after the `(`: an
   * expression, then the `)`. An expression which is a literal by itself is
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

    const primary = expression.primary;

    if ((expression.accessCount === 0) && (primary.kind === 'literal')) {
      // The base class takes the literal's value, and builds an instance
      // that is a value, if the tag is one too.
      mark.release();
      return primary.value;
    }

    return Part.of('instancePayload', `(${mark.textSince()}`, expression);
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

    return Part.of(position, `(${mark.textSince()}`, expression);
  }

  /**
   * Parses a spread entry, if the token is a `...`: the expression after it,
   * up to the `,` or the closing bracket that ends it.
   *
   * @override
   * @param {Token} token The token.
   * @param {string} type The type of the literal: `array` or `record`.
   * @returns {?Spread} The spread entry, or `null` if the token is not a
   *   `...`.
   */
  _impl_parseSpread(token, type) {
    if (!token.isPunctuation('...')) {
      return null;
    }

    const mark       = this._prot_mark();
    const expression =
      this._impl_parseEntryExpression((type === 'array') ? ']' : '}');

    return Spread.of(type, `...${mark.textSince()}`.trimEnd(), expression);
  }

  /**
   * Admits `void` as the value of a record entry.
   *
   * @override
   * @returns {VoidEntry} The `void` entry.
   */
  _impl_voidEntry() {
    return VoidEntry.of();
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

  /**
   * @type {ReadonlyArray<string>} The punctuation tokens that can begin an
   * expression: those which open a value or a parenthesized expression, and
   * the prefix operators.
   */
  static #EXPRESSION_OPENERS =
    Object.freeze(['(', '[', '{', '#', '!', '~', '+', '-']);

  /**
   * Indicates whether a token, at the start of a value position, begins an
   * expression which this grammar reads there, where the base class reads no
   * value: at an array element or a record value, a word other than the
   * reserved ones (the one other kind of token the base class asks about
   * there), a `(`, the `#` of `#ident("<name>")` (see
   * {@link #_impl_parseHashFormAt}), or a prefix operator; and, at a
   * hole count, which this grammar takes as an expression written as it
   * stands, as an element is, any token that can begin an expression other
   * than a number (which the base class reads as a literal count): a word, a
   * string, a symbol, a `(`, `[`, `{`, or `#`, or a prefix operator. To take
   * only a part there, this would admit only a `(` at a hole count.
   *
   * @param {Token} token The token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {boolean} `true` iff the token begins an expression there.
   */
  static #beginsExpressionAt(token, position) {
    if ((position !== 'holeCount') && (token.kind !== 'punctuation')) {
      return true;
    }

    switch (token.kind) {
      case 'word':
      case 'string':
      case 'symbol': {
        return true;
      }

      case 'punctuation': {
        return LanguageValueParser.#EXPRESSION_OPENERS.includes(token.text);
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Gets the closing bracket of the literal a value position is in.
   *
   * @param {string} position The position: `element`, `holeCount`, or
   *   `recordValue`.
   * @returns {string} The closing bracket: `]` or `}`.
   */
  static #closerAt(position) {
    return (position === 'recordValue') ? '}' : ']';
  }

  /**
   * Puts a part of a construction which is a literal value in a
   * {@link Literal}, and leaves any other part (a node, or a run of holes,
   * which is a plain number) as it is.
   *
   * @param {*} part The part.
   * @returns {*} The part, as a construction holds it.
   */
  static #literalOf(part) {
    return (part instanceof BaseFabricValue) ? Literal.of(part) : part;
  }

  static {
    Object.freeze(this);
  }
}
