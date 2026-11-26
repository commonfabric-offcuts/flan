import { BaseFabricValue, FabricInt } from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import {
  Call, Construction, FlanAst, Holes, Literal, Spread, VarRef, VoidEntry
} from '@this/flan-ast';
import { BaseValueParser } from '@this/fval-syntax';
import { TagSyntax } from '@this/util';

import { NodeBox } from '#p/NodeBox';
import { SourceText } from '#p/SourceText';
import { StatementTokenizer } from '#p/StatementTokenizer';

/** @typedef {import('@this/lexer').CharStream} CharStream */
/** @typedef {import('@this/lexer').Token} Token */
/**
 * @typedef {import('@this/flan-ast').Literal
 *   |import('@this/flan-ast').VarRef
 *   |import('@this/flan-ast').Construction
 *   |import('@this/flan-ast').Call
 *   |import('@this/flan-ast').VoidWrangler} FlanExpression
 * An expression node.
 */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */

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
 * is admitted at each value position of a compound literal, which makes the
 * literal a {@link Construction}: written as it stands at an array element,
 * a record value, or a hole count (where it makes a {@link Holes}), wherever
 * it is anything other than a literal value by itself; and in parentheses at
 * a record key or an instance tag, where a word is a literal key or tag. The
 * parentheses of the payload of an instance, `#<tag>(...)`, hold an
 * expression rather than a value: one which is a plain literal is that value,
 * and any other is the expression. Parentheses are syntax only: an
 * expression in them is the expression's own node, with its own span. And a
 * record entry's value may be `void`,
 * `{ <key>: void }`, meaning the record is without that key, which likewise
 * makes the record a construction. And an array element or a record entry
 * may be a {@link Spread}, `...` and an expression, which makes the literal a
 * construction too. There is no document level here: an expression reads its
 * literals one value at a time, and never takes a format prefix.
 *
 * The expression grammar itself is a subclass's, which reads the expression
 * inside parentheses ({@link #_impl_parseExpression}) and the one at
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

  /** @type {SourceText} The source's text, for the nodes' spans. */
  #sourceText;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see `CharStream`.
   * @param {?string} [path] The file path or other designation of the source,
   *   carried into syntax errors' locations; `null` if the source has none.
   */
  constructor(source, path = null) {
    const sourceText = new SourceText();

    super(sourceText.chunksOf(source), path);

    this.#sourceText = sourceText;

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
   * @param {?FlanExpression} [primary_unused]
   *   The `primary`, if it has been read already.
   * @param {?number} [start_unused] The position of the `primary`'s first
   *   token, if it has been read already.
   * @returns {FlanExpression} The expression.
   */
  _impl_parseEntryExpression(closer_unused, primary_unused = null,
      start_unused = null) {
    throw FabrivalInternalError.abstractMethod('_impl_parseEntryExpression');
  }

  /**
   * Parses one expression, after a `(` (which has been read), up to the `)`
   * that closes it, which is left unconsumed.
   *
   * @abstract
   * @returns {FlanExpression} The expression.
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
   * instance's tag or payload) in a {@link Literal}, each run of holes whose
   * count is a number (a plain number, as the base class hands it over) a
   * {@link Holes} of that count, and with a span for the construction and for
   * each node in it which the base class's positions give one to (a literal,
   * a nested construction, a run of holes, the number counting one, or a
   * `void` entry; the other nodes have theirs already). Each run of holes is
   * as written, never merged with the next; a `void` with no count written
   * has a count with no span. An instance is not a construction: it is a
   * call of the global function `newInstance` with its tag and payload, the
   * form an instance which is not a literal desugars to.
   *
   * @override
   * @param {string} type The type.
   * @param {Array<*>} parts The parts.
   * @param {?{ start: number, end: number, items: Array<number>,
   *   counts: Array<number> }} positions The positions, which this grammar
   *   asks for (see {@link #_impl_wantsItemPositions}).
   * @returns {NodeBox} The construction (or, for an instance, the call), in a
   *   box.
   */
  _impl_construct(type, parts, positions) {
    const items   = /** @type {Array<number>} */ (positions?.items ?? []);
    const counts  = /** @type {Array<number>} */ (positions?.counts ?? []);
    let   at      = 0;
    let   countAt = 0;

    /**
     * Gets the span of the next part which has a position.
     *
     * @returns {?object} The span, or `null` if there is no position.
     */
    const nextSpan = () => {
      const span = (at < items.length)
        ? this._prot_spanOf(items[at], items[at + 1])
        : null;

      at += 2;

      return span;
    };

    /**
     * Gets a node for the next part which has a position: the part as a
     * node, given the span the position makes if it has none of its own.
     *
     * @param {*} part The part.
     * @returns {*} The node.
     */
    const nodeAt = (part) => LanguageValueParser.#nodeOf(part, nextSpan());

    /**
     * Gets the {@link Holes} for a run of holes whose count is a number,
     * with the run's span and its count's.
     *
     * @param {number} count The count.
     * @returns {Holes} The node.
     */
    const holesOf = (count) => {
      const span       = nextSpan();
      const countStart = (countAt < counts.length) ? counts[countAt] : -1;
      const countSpan  = (countStart < 0)
        ? null
        : this._prot_spanOf(countStart, counts[countAt + 1]);

      countAt += 2;

      const literal = Literal.of(new FabricInt(BigInt(count)), countSpan);

      return Holes.of(literal, span);
    };

    let nodes;

    switch (type) {
      case 'array': {
        nodes = parts.map((part) => ((typeof part === 'number')
          ? holesOf(part)
          : nodeAt(part)));
        break;
      }

      case 'record': {
        nodes = parts.map((entry) => (Array.isArray(entry)
          ? [LanguageValueParser.#nodeOf(entry[0], null), nodeAt(entry[1])]
          : LanguageValueParser.#nodeOf(entry, null)));
        break;
      }

      default: {
        nodes = parts.map(nodeAt);
        break;
      }
    }

    const span = (positions === null)
      ? null
      : this._prot_spanOf(positions.start, positions.end);

    if (type === 'instance') {
      // The function the call names has no text of its own, so its
      // reference has no span.
      return new NodeBox(Call.of(
        VarRef.of(LanguageValueParser.#NEW_INSTANCE), 'op ()', nodes, span));
    }

    return new NodeBox(Construction.of(type, nodes, span));
  }

  /**
   * Continues a literal value, or a parenthesized expression, at an array
   * element or a record value with the getter calls, method calls, bracket
   * forms, and calls that follow it, which make it an expression beginning
   * with that value or expression. The token after it (which the base class
   * has read) must begin one of those; anything else is the syntax error for
   * what may follow an expression.
   *
   * @override
   * @param {BaseFabricValue|object} value The value: a literal value, a
   *   construction, or a parenthesized expression.
   * @param {number} start The position of the value's first token.
   * @param {string} position The position: `element` or `recordValue`.
   * @returns {?NodeBox} The expression, in a box, or `null` if the value is
   *   none of those.
   */
  _impl_continueValue(value, start, position) {
    const node = LanguageValueParser.#nodeOf(value, null);

    if (!FlanAst.isExpression(node)) {
      return null;
    }

    const stream = this._prot_stream;

    stream.resetToken();

    // A literal value has no span yet; it ends where the token after it
    // begins. A construction or a parenthesized expression has its own.
    const valueSpan = (node.span === null) ? this._prot_spanOf(start) : null;
    const primary   = (valueSpan === null)
      ? node
      : FlanAst.withSpan(node, valueSpan);

    return new NodeBox(this._impl_parseEntryExpression(
      LanguageValueParser.#closerAt(position), primary, start));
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
   * expression, up to the `,` or the closing bracket that ends it; at a hole
   * count, a {@link Holes} of that count.
   *
   * @override
   * @param {Token} token The token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {?NodeBox} The expression or the `Holes`, in a box, or `null` if
   *   the token begins no expression there.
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
      const expression = this._impl_parseExpression();

      this._prot_expectPunctuation(')');

      return new NodeBox(expression);
    }

    this._prot_stream.resetToken();

    const expression =
      this._impl_parseEntryExpression(LanguageValueParser.#closerAt(position));

    // A run of holes' span is the base class's position for it (see
    // `_impl_construct()`), from its `void`.
    return new NodeBox((position === 'holeCount')
      ? Holes.of(expression)
      : expression);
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
   * @returns {?NodeBox} The part, in a box, or `null` if the `#` begins a
   *   value.
   */
  _impl_parseHashFormAt(token, position) {
    return this._prot_wordFormAhead(VarRef.FORM_WORD)
      ? this._impl_parseAtValuePosition(token, position)
      : null;
  }

  /**
   * Parses the payload in parentheses of an instance, after the `(`: an
   * expression, then the `)`. An expression which is a literal by itself is
   * the value it denotes; any other is the expression. The `)` turns the
   * tokenizer's line mode back on as a part's does (see
   * {@link #_impl_parsePart}).
   *
   * @override
   * @returns {BaseFabricValue|NodeBox} The payload: a value, or an
   *   expression in a box.
   */
  _impl_parseParenthesizedPayload() {
    // The payload's `(` was just read.
    const start      = this._prot_stream.position - 1;
    const expression = this._impl_parseExpression();

    this._prot_expectPunctuation(')');
    this.#statementTokenizer?.resumeAtLineBreaks(start);

    if (expression.kind === 'literal') {
      // The base class takes the literal's value, and builds an instance
      // that is a value, if the tag is one too.
      return expression.value;
    }

    return new NodeBox(expression);
  }

  /**
   * Parses a part, after its `(`: an expression, then the `)`. If the `(`
   * turned the tokenizer's line mode off (see {@link StatementTokenizer}),
   * the `)` turns it back on, since what follows is outside the part again.
   *
   * @override
   * @param {string} position_unused The position.
   * @returns {NodeBox} The expression, in a box.
   */
  _impl_parsePart(position_unused) {
    // The part's `(` was just read.
    const start      = this._prot_stream.position - 1;
    const expression = this._impl_parseExpression();

    this._prot_expectPunctuation(')');
    this.#statementTokenizer?.resumeAtLineBreaks(start);

    return new NodeBox(expression);
  }

  /**
   * Parses a spread entry, if the token is a `...`: the expression after it,
   * up to the `,` or the closing bracket that ends it.
   *
   * @override
   * @param {Token} token The token.
   * @param {string} type The type of the literal: `array` or `record`.
   * @returns {?NodeBox} The spread entry, in a box, or `null` if the token
   *   is not a `...`.
   */
  _impl_parseSpread(token, type) {
    if (!token.isPunctuation('...')) {
      return null;
    }

    // The spread's `...` was just read.
    const start      = this._prot_stream.position - 3;
    const expression =
      this._impl_parseEntryExpression((type === 'array') ? ']' : '}');

    return new NodeBox(Spread.of(expression, this._prot_spanOf(start)));
  }

  /**
   * Admits `void` as the value of a record entry.
   *
   * @override
   * @returns {NodeBox} The `void` entry, in a box.
   */
  _impl_voidEntry() {
    return new NodeBox(VoidEntry.of());
  }

  /**
   * Asks the base class for the positions of the items of a construction,
   * so that each node in it gets a span.
   *
   * @override
   * @returns {boolean} `true`, always.
   */
  _impl_wantsItemPositions() {
    return true;
  }

  /**
   * Turns on the tokenizer's line mode (see {@link StatementTokenizer}): from
   * the next token on, a line break outside a comment ends the text, until an
   * opening delimiter turns the mode off.
   */
  _prot_endAtLineBreaks() {
    this.#statementTokenizer?.endAtLineBreaks();
  }

  /**
   * Gets the span of the source text from a position to another, less any
   * whitespace around it: what a node made from that text has as its span
   * (see the manual's page on Flan AST types).
   *
   * @param {number} start The start, in UTF-16 code units, as the stream
   *   counts position.
   * @param {number} [end] The end (exclusive), likewise; the stream's
   *   current position by default.
   * @returns {TextSpan} The span.
   */
  _prot_spanOf(start, end = this._prot_stream.position) {
    return this.#sourceText.spanOf(start, end);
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
   * @type {string} The name of the global function an instance which is not
   * a literal desugars to a call of.
   */
  static #NEW_INSTANCE = 'newInstance';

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
   * {@link Literal}, and leaves any other part (a node, a key string, or a
   * run of holes, which is a plain number) as it is; giving a node made
   * here, or one which has no span of its own, the given span.
   *
   * @param {*} part The part.
   * @param {?TextSpan} span The span for it, or `null` for none.
   * @returns {*} The part, as a construction holds it.
   */
  static #nodeOf(part, span) {
    if (part instanceof NodeBox) {
      // A node in a box, which the box types as a value.
      const node = /** @type {*} */ (part.node);

      return ((node.span === null) && (span !== null))
        ? FlanAst.withSpan(node, span)
        : node;
    }

    return (part instanceof BaseFabricValue) ? Literal.of(part, span) : part;
  }

  static {
    Object.freeze(this);
  }
}
