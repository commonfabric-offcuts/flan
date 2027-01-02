import {
  BaseFabricValue, FabricArray, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanInternalError, FlanSyntaxError } from '@this/error';
import { Call, FlanAst, Intrinsics, Literal, VarRef } from '@this/flan-ast';
import { BaseValueParser } from '@this/fval-syntax';
import { IdentifierUtil } from '@this/text-syntax';
import { TagSyntax } from '@this/util';

import { IndexedItem } from '#p/IndexedItem';
import { LiteralChecker } from '#p/LiteralChecker';
import { NodeBox } from '#p/NodeBox';
import { OptItem } from '#p/OptItem';
import { SourceText } from '#p/SourceText';
import { SpreadItem } from '#p/SpreadItem';
import { StatementTokenizer } from '#p/StatementTokenizer';
import { WithoutItem } from '#p/WithoutItem';

/** @typedef {import('@this/lexer').CharStream} CharStream */
/** @typedef {import('@this/lexer').Token} Token */
/**
 * @typedef {import('@this/flan-ast').Literal
 *   |import('@this/flan-ast').VarRef
 *   |import('@this/flan-ast').Call
 *   |import('@this/flan-ast').Message
 *   |import('@this/flan-ast').VoidWrangler
 *   |import('@this/flan-ast').Intrinsics
 *   |import('@this/flan-ast').Block
 *   |import('@this/flan-ast').If
 *   |import('@this/flan-ast').Loop|import('@this/flan-ast').Function
 *   |import('@this/flan-ast').Class
 *   |import('@this/flan-ast').IsVoid
 *   |import('@this/flan-ast').GuardCheck|import('@this/flan-ast').Try
 *   |import('@this/flan-ast').Throw|import('@this/flan-ast').Super
 *   |import('@this/flan-ast').SuperConstruct
 *   |import('@this/flan-ast').StaticRef}
 *   FlanExpression
 * An expression node.
 */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */
/**
 * @typedef {{ kind: 'elements'|'holes'|'holeRuns'|'pairs'|'removals'
 *   |'spreads'|'opt', args: Array<*>, spans: Array<?TextSpan> }} LiteralPiece
 * A piece of an array or record literal: a stretch of its items of one kind,
 * with what each gives its method's arguments, and each item's span. In
 * order, elements; runs of holes counted by a number (each its count);
 * runs of holes counted by an expression (each the call which makes them);
 * keys or indices, each with its value; keys written with `delete`, or
 * indices with `hole`; spreads (each its converted operand); and one key or
 * index with an optional value.
 */

/**
 * Parser for Flan's value grammar, the literals of an expression, per the
 * manual's page on how Flan extends FVAL1: FVAL1's value grammar
 * ({@link BaseValueParser}'s productions) with three extensions. The broad tag
 * forms, which are syntax errors in FVAL1, are admitted: a pickle or hash tag
 * may be any string literal (`"Odd Tag"`), or an unquoted `.`-joined run of
 * identifiers with an optional version of at least 1, including those the tag
 * syntax leaves out (`com.example.Draft`, `a.b`), except that an unquoted
 * pickle tag that is a single identifier with no version (`#widget`) is a
 * syntax error (`@this/util`'s `TagSyntax.isUnquotedPickleTag()`). And an
 * expression is admitted at each value position of a compound literal: without
 * parentheses at an array element, a record value, or a hole count, wherever it
 * is anything other than a literal value by itself; and in parentheses at a
 * record key, a pickle tag, or a `quant`'s unit, where a word is a literal key
 * or tag. After the `:` of a `quant`, and in the parentheses of a `char`, is an
 * expression too; and there is a form `#hash[<tag>: <expression>]`, a `hash` of
 * a tag, or an expression in parentheses, and of a `blob`. The parentheses of
 * the payload of a pickle, `#<tag>(...)`, hold an expression rather than a
 * value: one which is a plain literal is that value, and any other is the
 * expression. Parentheses are syntax only: an expression in them is the
 * expression's own node, with its own span. And a record entry's value may be
 * `delete`, `{ <key>: delete }`, meaning the record is without that key. And an
 * array element or a record entry may be a spread, `...` and an expression. A
 * compound literal with any of these is the calls it desugars to (see
 * {@link #_impl_construct}). There is no document level here: an expression
 * reads its literals one value at a time, and never takes a format prefix.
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
   * @type {Set<number>} The positions where an operand begins with a sign
   * or a prefix operator (see {@link #_prot_signedStarts}).
   */
  #signedStarts = new Set();

  /**
   * @type {WeakMap<object, FlanExpression>} The calls of the intrinsic
   * `emptyArray` made for runs of holes counted by an expression, which an
   * array's desugaring (see {@link #_impl_construct}) places as runs, not as
   * elements; each to the expression.
   */
  #holeRuns = new WeakMap();

  /**
   * @type {Array<*>} The entries of the record literal read last which isn't a
   * literal value, as {@link #_impl_construct} takes them.
   */
  #lastRecordParts = [];

  /** @type {LiteralChecker} The checker of the literals this reads. */
  #literalChecker = new LiteralChecker((span) => ((span === null)
    ? this._prot_stream.locationAt(this._prot_stream.position)
    : this.locationOfSpan(span)));

  /**
   * @type {WeakSet<object>} The expressions read in parentheses at an array
   * element, any of which may be an indexed entry's index (see
   * {@link #indexedEntryOf}).
   */
  #parenthesized = new WeakSet();

  /**
   * Constructs an instance.
   *
   * @param {string} source The text to parse.
   * @param {?string} [path] The file path or other designation of the source,
   *   carried into syntax errors' locations; `null` if the source has none.
   * @param {{ origin?: object }} [options] The read options, per
   *   `CharStream.optionsFrom()`: `origin`, the line and column the text
   *   starts at, for a text which continues a longer one.
   */
  constructor(source, path = null, options = {}) {
    super(source, path, options);

    this.#sourceText = new SourceText(source);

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
    throw FlanInternalError.abstractMethod('_impl_parseEntryExpression');
  }

  /**
   * Makes the call of a method with arguments among which is an optional one
   * (`?` and an operand), which the arguments' expression omits if the
   * operand produces `void`: what an optional entry of a record or an array
   * literal desugars to, a call of `with` with the entry's key or index and
   * its optional value (see {@link #recordNodeOf} and
   * {@link #_prot_arrayNodeOf}).
   *
   * @abstract
   * @param {FlanExpression} target_unused The call's target.
   * @param {string} name_unused The method's name.
   * @param {Array<FlanExpression|OptItem>} args_unused The arguments.
   * @param {?TextSpan} argsSpan_unused The arguments' span: the entry's.
   * @param {?TextSpan} span_unused The call's span.
   * @returns {FlanExpression} The call.
   */
  _impl_optCallOf(target_unused, name_unused, args_unused,
      argsSpan_unused, span_unused) {
    throw FlanInternalError.abstractMethod('_impl_optCallOf');
  }

  /**
   * Parses one expression between brackets which hold no list, up to the `]`
   * that ends it, which is left unconsumed. This default takes an element of
   * an array literal, whose expression ends at a `,` too.
   *
   * @returns {FlanExpression} The expression.
   */
  _impl_parseBracketExpression() {
    return this._impl_parseEntryExpression(']');
  }

  /**
   * Parses the value of an array literal's indexed entry, after its `:`, up
   * to the `,` or the `]` that ends it, which is left unconsumed: `hole`
   * alone, for a hole at the index, or an expression. A subclass may admit
   * more, such as an optional value.
   *
   * @returns {FlanExpression|OptItem|WithoutItem} The value.
   */
  _impl_parseIndexedValue() {
    const isHole = this._prot_lookAhead(() => {
      const first = this._prot_next();

      if ((first.kind !== 'word') || (first.text !== 'hole')) {
        return false;
      }

      const next = this._prot_next();

      return next.isPunctuation(',') || next.isPunctuation(']');
    });

    if (isHole) {
      this._prot_next();
      return WithoutItem.INSTANCE;
    }

    return this._impl_parseEntryExpression(']');
  }

  /**
   * Tells whether the `{` just read begins a block rather than a record, by
   * what follows it, consuming nothing. A grammar without blocks leaves this
   * unimplemented: this default returns `false`, and a `{` always begins a
   * record.
   *
   * @returns {boolean} `true` iff a block follows.
   */
  _impl_blockAhead() {
    return false;
  }

  /**
   * Parses the rest of a block, after its `{`, through its `}`.
   *
   * @abstract
   * @param {Token} open_unused The `{`.
   * @returns {FlanExpression} The block.
   */
  _impl_parseBlockRest(open_unused) {
    throw FlanInternalError.abstractMethod('_impl_parseBlockRest');
  }

  /**
   * Parses one expression, after a `(` (which has been read), up to the `)`
   * that closes it, which is left unconsumed.
   *
   * @abstract
   * @returns {FlanExpression} The expression.
   */
  _impl_parseExpression() {
    throw FlanInternalError.abstractMethod('_impl_parseExpression');
  }

  //
  // Instance members
  //

  /**
   * Gets the location (path, line, and column) where a node made from this
   * parser's text starts, from its span, as a syntax error found after the
   * parse is located.
   *
   * @param {TextSpan} span The node's span.
   * @returns {{ path: ?string, line: ?number, column: ?number,
   *   valueIndex: ?number }} The location.
   */
  locationOfSpan(span) {
    return this._prot_stream.locationAt(
      this.#sourceText.positionOf(span.start));
  }

  /**
   * Admits every tag the base class reads, except an unquoted pickle tag
   * outside what `TagSyntax.isUnquotedPickleTag()` admits (a single
   * identifier with no version), for which it throws a syntax error.
   *
   * @override
   * @param {string} tag The tag.
   * @param {Token} token The tag's token, as written.
   * @param {string} kind The kind of tag: `pickle`, `hash`, or
   *   `quantUnit`.
   */
  _impl_checkTag(tag, token, kind) {
    if ((kind !== 'pickle')   || (token.kind === 'string')) {
      return;
    }

    if (!TagSyntax.isUnquotedPickleTag(tag)) {
      throw FlanSyntaxError.identifierPickleTag(tag, token.location);
    }
  }

  /**
   * Makes the node for a compound literal from the parts the base class hands
   * over, with a span for it and for each node in it which the base class's
   * positions give one to. A pickle is a call of the intrinsics object's method
   * `pickleFrom` with its tag and payload, a `quant` and a `hash` are such
   * calls of `quantFrom` and `hashFrom`, and a `char` is the conversion of its
   * argument (see {@link #conversionOf}). An array and a record are the calls
   * they desugar to (see {@link #_prot_arrayNodeOf} and {@link #recordNodeOf}).
   *
   * @override
   * @param {string} type The type.
   * @param {Array<*>} parts The parts.
   * @param {?{ start: number, end: number, items: Array<number>,
   *   counts: Array<number>, keys: Array<number> }} positions The positions,
   *   which this grammar asks for (see {@link #_impl_wantsItemPositions}).
   * @returns {NodeBox} The node, in a box.
   */
  _impl_construct(type, parts, positions) {
    const items = /** @type {Array<number>} */ (positions?.items ?? []);
    const span  = (positions === null)
      ? null
      : this._prot_spanOf(positions.start, positions.end);
    let   at    = 0;

    /**
     * Gets the span of the next item which has a position.
     *
     * @returns {?TextSpan} The span, or `null` if there is no position.
     */
    const nextSpan = () => {
      const itemSpan = (at < items.length)
        ? this._prot_spanOf(items[at], items[at + 1])
        : null;

      at += 2;

      return itemSpan;
    };

    switch (type) {
      case 'array': {
        // Every item of an array has a position.
        const spans = parts.map(() => nextSpan());

        this.#literalChecker.checkArray(parts, spans, this.#holeRuns);
        return new NodeBox(this._prot_arrayNodeOf(parts, spans, span));
      }

      case 'record': {
        this.#literalChecker.checkRecord(parts);
        this.#checkKeysOnce(parts, positions?.keys ?? []);
        this.#lastRecordParts = parts;
        return new NodeBox(this.#recordNodeOf(parts, positions, span));
      }

      case 'char': {
        return new NodeBox(LanguageValueParser.#conversionOf(
          LanguageValueParser.#nodeOf(parts[0], nextSpan()), 'Char', span));
      }

      default: {
        // One of two parts: a `pickle`, a `quant`, or a `hash`.
        const nodes  = parts.map((part) =>
          LanguageValueParser.#nodeOf(part, nextSpan()));
        const { method, partNames } = LanguageValueParser.#FORMS[type];

        for (const [i, name] of partNames.entries()) {
          this.#literalChecker.checkPart(name, nodes[i]);
        }

        return new NodeBox(Call.of(Intrinsics.of(), method, nodes, span));
      }
    }
  }

  /**
   * Continues a literal value, or a parenthesized expression, at an array
   * element or a record value with the getter calls, method calls, bracket
   * forms, and calls that follow it, which make it an expression beginning
   * with that value or expression. The token after it (which the base class
   * has read) must begin one of those; anything else is the syntax error for
   * what may follow an expression. At an array element, a `:` after it makes
   * it an indexed entry's index instead (see {@link #indexedEntryOf}).
   *
   * @override
   * @param {BaseFabricValue|object} value The value: a literal value, a
   *   computed value, or a parenthesized expression.
   * @param {number} start The position of the value's first token.
   * @param {number} end The position just past the value's last token.
   * @param {string} position The position: `element` or `recordValue`.
   * @returns {?(NodeBox|IndexedItem)} The expression, in a box, or the
   *   indexed entry; or `null` if the value is not any of those.
   */
  _impl_continueValue(value, start, end, position) {
    if (position === 'element') {
      this._prot_stream.resetToken();

      const colon = this._prot_peek();

      if (colon.isPunctuation(':')) {
        this._prot_next();
        return this.#indexedEntryOf(value, start, end);
      }
    }

    const node = LanguageValueParser.#nodeOf(value, null);

    if (!FlanAst.isExpression(node)) {
      return null;
    }

    const stream = this._prot_stream;

    stream.resetToken();

    if (position === 'recordValue') {
      this.#checkNoFormatPrefix(start, end);
    }

    // A literal value has no span yet; it ends with its last token. A
    // computed value or a parenthesized expression has its own.
    const valueSpan =
      (node.span === null) ? this._prot_spanOf(start, end) : null;
    const primary   = (valueSpan === null)
      ? node
      : FlanAst.withSpan(node, valueSpan);

    // A number literal written with a sign may not be the base of `**`
    // (see `LanguageParser`), so where one begins is noted; its text is
    // short.
    if ((node instanceof Literal)
        && LanguageValueParser.#NUMBER_TYPES.has(node.value.typeName)
        && /^[+-]/.test(stream.retainedTextFrom(start) ?? '')) {
      this.#signedStarts.add(start);
    }

    return new NodeBox(this._impl_parseEntryExpression(
      LanguageValueParser.#closerAt(position), primary, start));
  }

  /**
   * Notes that an operand ended just now (see {@link #_prot_noteOperandEnd}),
   * at a digits form's `]`, so that a sign after it is an operator.
   *
   * @override
   */
  _impl_noteDigitsFormEnd() {
    this._prot_noteOperandEnd();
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
   * count, a call of the intrinsic `emptyArray` with that count.
   *
   * @override
   * @param {Token} token The token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {?(NodeBox|OptItem)} The expression or the call, in a
   *   box, or `null` if the token begins no expression there. (A subclass
   *   may also give an optional record entry's value, as an
   *   {@link OptItem}.)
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
      this.#parenthesized.add(expression);

      return new NodeBox(expression);
    }

    this._prot_stream.resetToken();

    const expression =
      this._impl_parseEntryExpression(LanguageValueParser.#closerAt(position));

    if (position !== 'holeCount') {
      return new NodeBox(expression);
    }

    // A run of holes counted by an expression is a call of the intrinsic
    // `emptyArray`, whose span is the base class's position for the run (see
    // `_impl_construct()`), from its `hole`.
    const run = Call.of(Intrinsics.of(),
      LanguageValueParser.#EMPTY_ARRAY_METHOD, [expression]);

    this.#holeRuns.set(run, expression);

    return new NodeBox(run);
  }

  /**
   * Parses a block at a value position, if the `{` begins one rather than a
   * record (see {@link #_impl_blockAhead}): the block, with what follows it,
   * as the expression it begins.
   *
   * @override
   * @param {Token} token The `{` token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {?NodeBox} The expression, in a box, or `null` if the `{`
   *   begins a record.
   */
  _impl_parseBraceAt(token, position) {
    if (!this._impl_blockAhead()) {
      return null;
    }

    // The block, and what follows it, as an expression whose `primary` it
    // is. (Its `{` was read already, and the look ahead leaves nothing to
    // rewind to it by.)
    const block      = this._impl_parseBlockRest(token);
    const expression = this._impl_parseEntryExpression(
      LanguageValueParser.#closerAt(position), block, token.position);

    if (position !== 'holeCount') {
      return new NodeBox(expression);
    }

    const run = Call.of(Intrinsics.of(),
      LanguageValueParser.#EMPTY_ARRAY_METHOD, [expression]);

    this.#holeRuns.set(run, expression);

    return new NodeBox(run);
  }

  /**
   * Parses a variable reference of the form `#ident("<name>")` or a message,
   * `#.<name>(<arguments>)`, at a value position, with what follows it, as
   * the expression it begins: the `#` begins one of those, and not a value,
   * when the form's word or the message's `.` is right after it. A message is
   * never a literal value: it is parsed as an expression, whose arguments are
   * expressions.
   *
   * @override
   * @param {Token} token The `#` token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {?NodeBox} The part, in a box, or `null` if the `#` begins a
   *   value.
   */
  _impl_parseHashFormAt(token, position) {
    // A `#` begins no optional entry, so what it parses is a box.
    return (this._prot_wordFormAhead(VarRef.FORM_WORD)
        || BaseValueParser.messageAhead(this._prot_stream))
      ? /** @type {?NodeBox} */ (
        this._impl_parseAtValuePosition(token, position))
      : null;
  }

  /**
   * Parses the payload in parentheses of a pickle, after the `(`: an
   * expression, then the `)`. An expression which is a literal by itself is
   * the value it denotes, where the pickle may be a value; any other is the
   * expression, whose node has its own span. The `)` turns the tokenizer's
   * line mode back on as a part's does (see {@link #_impl_parsePart}).
   *
   * @override
   * @param {() => boolean} isComputed Tells whether the pickle is a computed
   *   value whatever its payload is.
   * @returns {BaseFabricValue|NodeBox} The payload: a value, or an
   *   expression in a box.
   */
  _impl_parseParenthesizedPayload(isComputed) {
    // The payload's `(` was just read.
    const start      = this._prot_stream.position - 1;
    const expression = this._impl_parseExpression();

    this._prot_expectPunctuation(')');
    this.#statementTokenizer?.resumeAtLineBreaks(start);

    if (!isComputed() && (expression.kind === 'literal')) {
      // The base class takes the literal's value, and builds a pickle
      // that is a value.
      return expression.value;
    }

    return new NodeBox(expression);
  }

  /**
   * Parses what comes after the `:` of a `quant` or of a `hash` in the form
   * `#hash[...]`, or after the `(` of a `char`: an expression. One which is a
   * literal by itself, of a value which the type takes there (a number, or a
   * `blob`), is that value, where the whole may be a value; and for a `char`,
   * a literal is made into the `char`, or is an error if it is invalid. Any
   * other is the expression, whose node has its own span.
   *
   * @override
   * @param {string} type The type: `quant`, `hash`, or `char`.
   * @param {boolean} isComputed Whether the whole is a computed value whatever
   *   this is.
   * @returns {BaseFabricValue|NodeBox} The value, or the expression in a box.
   */
  _impl_parseSecond(type, isComputed) {
    const expression = (type === 'hash')
      ? this._impl_parseBracketExpression()
      : this._impl_parseExpression();

    if (type === 'char') {
      return this.#literalChecker.charOfElseNull(expression)
        ?? new NodeBox(expression);
    }

    const value = (!isComputed && (expression instanceof Literal))
      ? LanguageValueParser.#secondOfElseNull(type, expression.value)
      : null;

    return value ?? new NodeBox(expression);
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
   * @returns {?SpreadItem} The spread entry, or `null` if the token is not a
   *   `...`.
   */
  _impl_parseSpread(token, type) {
    if (!token.isPunctuation('...')) {
      return null;
    }

    // The spread's `...` was just read.
    const start      = this._prot_stream.position - 3;
    const expression =
      this._impl_parseEntryExpression((type === 'array') ? ']' : '}');
    const span       = this._prot_spanOf(start);

    return new SpreadItem(
      this._prot_spreadOf(expression, type, span), span, expression);
  }

  /**
   * Admits `delete` as the value of a record entry.
   *
   * @override
   * @returns {WithoutItem} The `delete` entry.
   */
  _impl_deleteEntry() {
    return WithoutItem.INSTANCE;
  }

  /**
   * Asks the base class for the positions of the items of a computed value,
   * so that each node in it gets a span.
   *
   * @override
   * @returns {boolean} `true`, always.
   */
  _impl_wantsItemPositions() {
    return true;
  }

  /**
   * Admits blocks at a value position (see {@link #_impl_parseBraceAt}).
   *
   * @override
   * @returns {boolean} `true`, always.
   */
  _impl_wantsBraceForms() {
    return true;
  }

  /**
   * Gets the fewest elements and holes which an array's item may add to it: one
   * for an element, and none for a spread, an optional element, an indexed
   * entry, or a run of holes counted by an expression.
   *
   * @override
   * @param {*} item The item.
   * @returns {number} The fewest.
   */
  _impl_leastLengthOf(item) {
    return ((item instanceof NodeBox) && !this.#holeRuns.has(item.node))
      ? 1
      : 0;
  }

  /**
   * Has the form `#hash[...]` (see {@link #_impl_parseSecond}).
   *
   * @override
   * @returns {boolean} `true`, always.
   */
  _impl_wantsHashForm() {
    return true;
  }

  /**
   * Checks the arguments of a call or a message, and a message's name, as
   * {@link LiteralChecker} checks the parts of a literal.
   *
   * @param {Array<*>} args The arguments (see `LiteralChecker.checkArgs()`).
   * @param {?FlanExpression} messageName The expression of a message's name,
   *   or `null` if they are a call's.
   */
  _prot_checkArgs(args, messageName) {
    this.#literalChecker.checkArgs(args, messageName);
  }

  /**
   * Gets the node a record literal with the given entries desugars to (see
   * {@link #recordNodeOf}), for a subclass which builds a record of entries
   * it read itself: a call's keyword arguments, for one.
   *
   * @param {Array<[string, *]>} parts The entries: each a key, and its
   *   value as the base class would hand it (a node in a {@link NodeBox},
   *   or an {@link OptItem}).
   * @param {{ items: Array<number>, keys: Array<number> }} positions The
   *   positions of the entries' values and keys: for each entry, where it
   *   starts and where it ends.
   * @param {?TextSpan} span The span of the whole.
   * @returns {*} The node.
   */
  _prot_recordNodeOf(parts, positions, span) {
    return this.#recordNodeOf(parts, positions, span);
  }

  /**
   * Gets the tokenizer's line-mode state (see `StatementTokenizer`'s
   * `saveLineMode()`), or `null` if the tokenizer has no line mode.
   *
   * @returns {?{ lineMode: boolean, opener: number }} The state.
   */
  _prot_saveLineMode() {
    return this.#statementTokenizer?.saveLineMode() ?? null;
  }

  /**
   * Restores the tokenizer's line-mode state that {@link #_prot_saveLineMode}
   * gave, and then, as after a part's `)`, turns line mode back on if the
   * opening delimiter at the given position is the one that turned it off.
   *
   * @param {?{ lineMode: boolean, opener: number }} state The state.
   * @param {number} openerPosition The position of the opening delimiter.
   */
  _prot_restoreLineMode(state, openerPosition) {
    const tokenizer = this.#statementTokenizer;

    if ((tokenizer !== null) && (state !== null)) {
      tokenizer.restoreLineMode(state);
      tokenizer.resumeAtLineBreaks(openerPosition);
    }
  }

  /**
   * Turns the tokenizer's line mode off, at a delimiter which opened just now
   * (see `StatementTokenizer`'s `markDelimiterStart()`), and gets the state it
   * had, for {@link #_prot_unsuspendLineMode}: for a template's hole, whose
   * `{` is read at the character level, and for a braced `throw`.
   *
   * @returns {?{ lineMode: boolean, opener: number }} The state it had, or
   *   `null` if the tokenizer has no line mode.
   */
  _prot_suspendLineMode() {
    const tokenizer = this.#statementTokenizer;

    if (tokenizer === null) {
      return null;
    }

    const state = tokenizer.saveLineMode();

    tokenizer.markDelimiterStart();

    return state;
  }

  /**
   * Restores the tokenizer's line-mode state that
   * {@link #_prot_suspendLineMode} gave, as it was before the hole.
   *
   * @param {?{ lineMode: boolean, opener: number }} state The state.
   */
  _prot_unsuspendLineMode(state) {
    if (state !== null) {
      this.#statementTokenizer?.restoreLineMode(state);
    }
  }

  /**
   * Notes that an operand ended just now (see `StatementTokenizer`'s
   * `markOperandEnd()`): after a template, which is read past its opening
   * token, and after a digits form, whose `]` the base's own tokenizer
   * reads.
   */
  _prot_noteOperandEnd() {
    this.#statementTokenizer?.markOperandEnd();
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
   * Turns line mode back on after the closing delimiter which matches the
   * opening one at the given position, if that is what turned it off (see
   * `StatementTokenizer`'s `resumeAtLineBreaks()`).
   *
   * @param {number} openerPosition The position of the opening delimiter.
   */
  _prot_resumeAtLineBreaks(openerPosition) {
    this.#statementTokenizer?.resumeAtLineBreaks(openerPosition);
  }

  /**
   * @returns {Set<number>} The positions, as the stream counts them, where
   * an operand begins with a sign or a prefix operator (a number written
   * with a sign, or a prefix operator's form), which a base of `**` must not
   * (see `LanguageParser`). Positions are unique within a text, so noting
   * them here costs the recursive parsing methods no frame space.
   */
  get _prot_signedStarts() {
    return this.#signedStarts;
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

  /**
   * Gets the keys of the record literal which was read last, of those which
   * aren't literal values. A record in another is read before it.
   *
   * @returns {?Array<string>} The keys, in the order of the text, or `null` if
   *   the text doesn't show what they all are: if there is a spread, or a key
   *   which isn't a literal symbol.
   */
  _prot_lastRecordKeysElseNull() {
    const keys = [];

    for (const part of this.#lastRecordParts) {
      if (part instanceof SpreadItem) {
        return null;
      }

      const [key] = part;

      if (typeof key === 'string') {
        keys.push(key);
        continue;
      }

      const node  = LanguageValueParser.#nodeOf(key, null);
      const value = (node instanceof Literal) ? node.value : null;

      if (!(value instanceof FabricSymbol)) {
        return null;
      }

      keys.push(value.string);
    }

    return keys;
  }

  /**
   * Gets the text from where a node's span starts, to read some of it again.
   *
   * @param {TextSpan} span The span.
   * @returns {{ position: number, text: string }} Where it starts, in UTF-16
   *   code units, and the text from there on.
   */
  _prot_textFrom(span) {
    const position = this.#sourceText.positionOf(span.start);

    return { position, text: this.#sourceText.textFrom(position) };
  }


  /**
   * Gets the expression a spread's operand stands for: its value converted to
   * the spread's type (`array` or `record`) by the intrinsics object's
   * `infix as`, with that type's class from the intrinsics object
   * (`intrinsics."infix as"(x, intrinsics.Array)`), as `x as Array` would,
   * so that the conversion a spread implies belongs to the syntax, and an
   * evaluation's intrinsics govern it; methods which take the converted
   * value (`concat`, `overlay`, a call's arguments) do not convert. An
   * operand which is a literal of the type already is itself, unconverted,
   * since converting it would give it back. The call carries the operand's
   * span (or, if it has none, the spread's), so that a failure to convert is
   * located at the operand, as the operand's other errors are.
   *
   * @param {FlanExpression} expression The operand.
   * @param {string} type The type: `array` or `record`.
   * @param {?TextSpan} span The spread's span.
   * @returns {FlanExpression} The expression.
   */
  _prot_spreadOf(expression, type, span) {
    if ((expression.kind === 'literal')
        && (/** @type {Literal} */ (expression).value.typeName === type)) {
      return expression;
    }

    return LanguageValueParser.#conversionOf(expression,
      /** @type {string} */ (LanguageValueParser.#SPREAD_CLASSES.get(type)),
      /** @type {?TextSpan} */ (expression.span ?? span));
  }

  /**
   * Gets the node an array literal with an expression, a spread, or a run of
   * holes counted by an expression in it desugars to, from its items (as the
   * base class hands them over); and likewise the arguments' expression of a
   * call with a spread among its arguments (whose message is made at run time),
   * from those arguments, each in a {@link NodeBox}. Items which are all
   * literal (literal elements, and runs of holes counted by a number) are a
   * {@link Literal}. Otherwise, they fall into pieces, each a stretch of items
   * of one kind, as long as it can be (see {@link LiteralPiece}). A stretch of
   * elements makes an array, by a call of the intrinsics object's method
   * `array` with them, or a `Literal` if they are all literal, and so does a
   * stretch of holes counted by a number, a `Literal`, and a run of holes
   * counted by an expression, a call of `emptyArray`. If that is the one piece
   * there is, it is the node. Otherwise, the node is a chain of calls on the
   * empty array (see {@link #chainOf}): of `concat`, with the arrays those
   * pieces make and the spreads' operands; and at the end, for the indexed
   * entries, of `with` for each stretch of them with values, of `without` for
   * each stretch of `hole`s, and of `with` for each one with an optional value
   * (see {@link #_impl_optCallOf}).
   *
   * @param {Array<*>} parts The items.
   * @param {Array<?TextSpan>} spans The items' spans, one per item (`null`
   *   for an item with no position).
   * @param {?TextSpan} span The literal's span.
   * @returns {*} The node.
   */
  _prot_arrayNodeOf(parts, spans, span) {
    /** @type {Array<LiteralPiece>} */
    const pieces = [];

    for (const [i, part] of parts.entries()) {
      const itemSpan = spans[i];

      if (typeof part === 'number') {
        LanguageValueParser.#addToPieces(pieces, 'holes', [part], itemSpan);
      } else if (part instanceof SpreadItem) {
        LanguageValueParser.#addToPieces(
          pieces, 'spreads', [part.expression], itemSpan);
      } else if (part instanceof IndexedItem) {
        LanguageValueParser.#addEntryToPieces(
          pieces, part.index, part.value, itemSpan);
      } else {
        const node = LanguageValueParser.#nodeOf(part, itemSpan);
        const kind = this.#holeRuns.has(/** @type {*} */ (part).node)
          ? 'holeRuns'
          : 'elements';

        LanguageValueParser.#addToPieces(pieces, kind, [node], itemSpan);
      }
    }

    const isLiteral = (/** @type {LiteralPiece} */ { kind, args }) =>
      (kind === 'holes')
        || ((kind === 'elements') && args.every((a) => a.kind === 'literal'));
    const literalOf = (/** @type {Array<LiteralPiece>} */ literals,
        /** @type {?TextSpan} */ literalSpan) => {
      const builder = new FabricArray.Builder();

      for (const { kind, args } of literals) {
        for (const arg of args) {
          if (kind === 'holes') {
            builder.addHoles(arg);
          } else {
            builder.addElement(arg.value);
          }
        }
      }

      return Literal.of(builder.build(), literalSpan);
    };

    if (pieces.every(isLiteral)) {
      return literalOf(pieces, span);
    }

    return this.#chainOf(pieces, new FabricArray([]),
      LanguageValueParser.#CONCAT_METHOD, (piece) => {
        const { kind, args } = piece;
        const pieceSpan      = LanguageValueParser.#spanOver(piece.spans);

        if (isLiteral(piece)) {
          return [literalOf([piece], pieceSpan)];
        } else if (kind === 'elements') {
          return [Call.of(Intrinsics.of(), LanguageValueParser.#ARRAY_METHOD,
            args, pieceSpan)];
        }

        return ((kind === 'holeRuns') || (kind === 'spreads')) ? args : null;
      }, span);
  }

  /**
   * Throws if a record's value which was just read is a word, such as `true`,
   * with a `:` right after it. That makes it a format prefix, which no
   * expression takes. (Any other word is found to be one as it is read.)
   *
   * @param {number} start The position of the value's first token.
   * @param {number} end The position just past the value's last token.
   */
  #checkNoFormatPrefix(start, end) {
    const colon = this._prot_peek();

    if (!colon.isPunctuation(':') || (colon.position !== end)) {
      return;
    }

    const stream = this._prot_stream;
    const text   = stream.retainedTextFrom(start)?.slice(0, end - start) ?? '';

    if (IdentifierUtil.isIdentifier(text)) {
      throw FlanSyntaxError.formatPrefixInExpression(
        `${text}:`, stream.locationAt(start));
    }
  }

  /**
   * Checks that a record literal which isn't a literal value has no key twice,
   * as the base class does for one which is. Only the keys which are written
   * without parentheses count, the names of shorthand entries among them, and
   * only those of entries which give a value: one with `delete` takes the key
   * away, and so repeats nothing.
   *
   * @param {Array<*>} parts The entries, as {@link #_impl_construct} takes
   *   them.
   * @param {Array<number>} keys The positions of the keys, a start and an end
   *   for each entry which isn't a spread.
   */
  #checkKeysOnce(parts, keys) {
    const seen = new Set();
    let   at   = 0;

    for (const part of parts) {
      if (part instanceof SpreadItem) {
        continue;
      }

      const [key, value] = part;

      if ((typeof key === 'string') && (value !== WithoutItem.INSTANCE)) {
        if (seen.has(key)) {
          throw FlanSyntaxError.duplicateKey(
            key, this._prot_stream.locationAt(keys[at]));
        }

        seen.add(key);
      }

      at += 2;
    }
  }

  /**
   * Makes the node for a record literal with an expression, a spread, or a
   * `delete` entry in it, which desugars to method calls as an array literal
   * does (see {@link #_prot_arrayNodeOf}). A stretch of entries with values
   * makes a record, by a call of the intrinsics object's method `record` with
   * their keys and values (a literal key as a symbol), or a {@link Literal}
   * if they are all literal; and so does an optional entry, by a call of
   * `with` on the empty record (see {@link #_impl_optCallOf}). If that is the
   * one piece there is, it is the node. Otherwise, the node is a chain of
   * calls on the empty record: of `overlay`, with the records those pieces
   * make and the spreads' operands, and of `without` for each stretch of
   * `delete` entries. Each piece later wins over the ones before it, as the
   * entries of the literal do.
   *
   * @param {Array<*>} parts The entries, as the base class hands them.
   * @param {?{ items: Array<number>, keys: Array<number> }} positions The
   *   positions of the key-value entries' values and keys, as the base class
   *   hands them, or `null` for none.
   * @param {?TextSpan} span The literal's span.
   * @returns {*} The node.
   */
  #recordNodeOf(parts, positions, span) {
    const values = positions?.items ?? [];
    const keys   = positions?.keys ?? [];

    /**
     * Gets the span at a place in a list of positions.
     *
     * @param {Array<number>} list The positions.
     * @param {number} index The place of the span's start.
     * @returns {?TextSpan} The span, or `null` if there is no position.
     */
    const spanAt = (list, index) => ((index < list.length)
      ? this._prot_spanOf(list[index], list[index + 1])
      : null);

    /** @type {Array<LiteralPiece>} */
    const pieces = [];
    let   at     = 0;

    for (const part of parts) {
      if (part instanceof SpreadItem) {
        LanguageValueParser.#addToPieces(
          pieces, 'spreads', [part.expression], part.span);
        continue;
      }

      const [key, value] = part;
      const keySpan      = spanAt(keys, at);
      const valueSpan    = spanAt(values, at);

      at += 2;

      LanguageValueParser.#addEntryToPieces(pieces,
        (typeof key === 'string')
          ? Literal.of(new FabricSymbol(key), keySpan)
          : LanguageValueParser.#nodeOf(key, keySpan),
        LanguageValueParser.#nodeOf(value, valueSpan),
        LanguageValueParser.#spanOver([keySpan, valueSpan]));
    }

    return this.#chainOf(pieces, new FabricRecord([]),
      LanguageValueParser.#OVERLAY_METHOD, ({ kind, args, spans }) => {
        const pieceSpan = LanguageValueParser.#spanOver(spans);

        switch (kind) {
          case 'pairs': {
            return [LanguageValueParser.#pairsRecordOf(args, pieceSpan)];
          }

          case 'opt': {
            return [this._impl_optCallOf(
              Literal.of(new FabricRecord([]), null),
              LanguageValueParser.#WITH_METHOD, args, pieceSpan, pieceSpan)];
          }

          case 'spreads': {
            return args;
          }

          default: {
            return null;
          }
        }
      }, span);
  }

  /**
   * Makes the node for the pieces of an array or record literal. Where there
   * is just one, and it makes an array or a record by itself, that is the
   * node. Otherwise, the node is a chain of method calls on the empty array or
   * record, left to right: each stretch of pieces which make arrays or
   * records, spreads among them, is one call of a method which joins them all
   * to what the chain has so far; and each other piece is a call of `with` or
   * `without`. The last call (or the one piece) has the literal's span, and
   * each call before it the span from the first piece through its last.
   *
   * @param {Array<LiteralPiece>} pieces The pieces.
   * @param {FabricArray|FabricRecord} empty The empty array or record.
   * @param {string} joiner The name of the method which joins.
   * @param {(piece: LiteralPiece) => ?Array<*>} joinedOf Gets the nodes of
   *   what a piece gives the method which joins, or `null` if the piece is a
   *   call of its own.
   * @param {?TextSpan} span The literal's span.
   * @returns {*} The node.
   */
  #chainOf(pieces, empty, joiner, joinedOf, span) {
    const joined = pieces.map(joinedOf);

    if ((pieces.length === 1) && (pieces[0].kind !== 'spreads')
        && (joined[0]?.length === 1)) {
      return FlanAst.withSpan(joined[0][0], span);
    }

    const start = pieces[0].spans[0];
    let   at    = 0;

    /** @type {FlanExpression} */
    let chain = Literal.of(empty, null);

    while (at < pieces.length) {
      const { kind, args, spans } = pieces[at];
      const from                  = at;
      const joins                 = (joined[at] !== null);

      do {
        at++;
      } while (joins && (at < pieces.length) && (joined[at] !== null));

      const callSpan = (at === pieces.length)
        ? span
        : LanguageValueParser.#spanOver([start, ...pieces[at - 1].spans]);

      if (joins) {
        chain = Call.of(chain, joiner,
          /** @type {Array<Array<*>>} */ (joined.slice(from, at)).flat(),
          callSpan);
      } else if (kind === 'opt') {
        chain = this._impl_optCallOf(chain, LanguageValueParser.#WITH_METHOD,
          args, spans[0], callSpan);
      } else {
        chain = Call.of(chain,
          (kind === 'pairs')
            ? LanguageValueParser.#WITH_METHOD
            : LanguageValueParser.#WITHOUT_METHOD,
          args, callSpan);
      }
    }

    return chain;
  }

  /**
   * Reads the rest of an array literal's indexed entry, `<index>: <value>`,
   * after its `:`: the value (see {@link #_impl_parseIndexedValue}), up to
   * the `,` or the `]` that ends the entry. The index, already read, must be
   * an `int` literal that is not negative, or an expression in parentheses
   * (whose value the call it desugars to checks); anything else is a syntax
   * error.
   *
   * @param {BaseFabricValue|object} index The index as the base class read
   *   it: a literal value, or a part, computed value, or expression in a box.
   * @param {number} start The position of the index's first token.
   * @param {number} end The position just past the index's last token.
   * @returns {IndexedItem} The indexed entry.
   */
  #indexedEntryOf(index, start, end) {
    const location = () => this._prot_stream.locationAt(start);
    let   indexNode;

    if (index instanceof BaseFabricValue) {
      if (index.typeName !== 'int') {
        throw FlanSyntaxError.indexedEntryIndex(location());
      }

      const value = /** @type {bigint} */ (/** @type {*} */ (index).value);

      if (value < 0n) {
        throw FlanSyntaxError.indexedEntryNegative(
          String(value), location());
      }

      indexNode = Literal.of(index, this._prot_spanOf(start, end));
    } else if ((index instanceof NodeBox)
        && this.#parenthesized.has(index.node)) {
      indexNode = /** @type {*} */ (index.node);
    } else {
      throw FlanSyntaxError.indexedEntryIndex(location());
    }

    return new IndexedItem(indexNode, this._impl_parseIndexedValue());
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, string>} The name of the class each type a
   * spread converts to has (`array`, `record`), as the intrinsics object's
   * getter of it is named (see {@link #_prot_spreadOf}).
   */
  static #SPREAD_CLASSES = new Map([['array', 'Array'], ['record', 'Record']]);

  /**
   * @type {Set<string>} The type names of the numbers, whose
   * literals may be written with a sign.
   */
  static #NUMBER_TYPES = new Set(['int', 'float']);

  /**
   * @type {ReadonlyArray<string>} The punctuation tokens that can begin an
   * expression: those which open a value or a parenthesized expression, and
   * the prefix operators.
   */
  static #EXPRESSION_OPENERS =
    Object.freeze(['(', '[', '{', '#', '!', '~', '+', '-']);

  /**
   * @type {string} The name of the intrinsics object's method a stretch of
   * an array's elements desugars to a call of.
   */
  static #ARRAY_METHOD = 'array';

  /**
   * @type {string} The name of arrays' method which joins arrays, in the
   * chain an array desugars to.
   */
  static #CONCAT_METHOD = 'concat';

  /**
   * @type {string} The name of the intrinsics object's method a run of holes
   * counted by an expression desugars to a call of.
   */
  static #EMPTY_ARRAY_METHOD = 'emptyArray';

  /**
   * @type {Record<string, { method: string, partNames: Array<string> }>} The
   * forms of two parts, by type. Of each, the name of the intrinsics
   * object's method which one that is not a literal desugars to a call of, and
   * what an error calls each of its parts.
   */
  static #FORMS = Object.freeze({
    hash:   { method: 'hashFrom', partNames: ['hash tag', 'hash payload'] },
    pickle: {
      method: 'pickleFrom', partNames: ['pickle tag', 'pickle payload']
    },
    quant:  { method: 'quantFrom', partNames: ['quant unit', 'quant value'] }
  });

  /**
   * @type {string} The name of records' method which joins records, in the
   * chain a record desugars to.
   */
  static #OVERLAY_METHOD = 'overlay';

  /**
   * @type {string} The name of the intrinsics object's method a stretch of
   * a record's entries with values desugars to a call of.
   */
  static #RECORD_METHOD = 'record';

  /**
   * @type {string} The name of records' and arrays' method which an optional
   * entry of a record, and a stretch of an array's indexed entries with
   * values, desugar to a call of.
   */
  static #WITH_METHOD = 'with';

  /**
   * @type {string} The name of records' method which removes a stretch of
   * keys (the entries written with `delete`), and of arrays' method which puts
   * holes at a stretch of indices, in the chain a record or an array
   * desugars to.
   */
  static #WITHOUT_METHOD = 'without';

  /**
   * Gets the expression which converts the value of another expression to a
   * built-in class, as `<expression> as <class>` does. It gets the class from
   * the intrinsics object, so a variable of the program with the class's name
   * does not change what it means:
   * `intrinsics."infix as"(<expression>, intrinsics.<class>)`.
   *
   * @param {FlanExpression} expression The expression.
   * @param {string} className The class's name.
   * @param {?TextSpan} span The span of the conversion.
   * @returns {Call} The expression.
   */
  static #conversionOf(expression, className, span) {
    const target = Call.of(Intrinsics.of(),
      `${Call.GETTER_PREFIX}${className}`, []);

    return Call.of(Intrinsics.of(), Intrinsics.AS_METHOD,
      [expression, target], span);
  }

  /**
   * Adds a record literal's entry or an array literal's indexed entry to the
   * pieces it desugars to: one with a value as a key or an index and the
   * value; one of `delete` or `hole` as the key or the index alone; and one
   * with an optional value as a piece of its own.
   *
   * @param {Array<LiteralPiece>} pieces The pieces so far.
   * @param {*} key The key or the index, a node.
   * @param {*} value The value: a node, an {@link OptItem}, or
   *   {@link WithoutItem.INSTANCE}.
   * @param {?TextSpan} span The entry's span.
   */
  static #addEntryToPieces(pieces, key, value, span) {
    if (value instanceof OptItem) {
      pieces.push({ kind: 'opt', args: [key, value], spans: [span] });
    } else if (value === WithoutItem.INSTANCE) {
      LanguageValueParser.#addToPieces(pieces, 'removals', [key], span);
    } else {
      LanguageValueParser.#addToPieces(pieces, 'pairs', [key, value], span);
    }
  }

  /**
   * Adds an item of an array or a record literal to the pieces it desugars
   * to: to the last one, if it is of the item's kind, and otherwise as a new
   * one.
   *
   * @param {Array<LiteralPiece>} pieces The pieces so far.
   * @param {LiteralPiece['kind']} kind The item's kind.
   * @param {Array<*>} args What the item gives the piece.
   * @param {?TextSpan} span The item's span.
   */
  static #addToPieces(pieces, kind, args, span) {
    const last = pieces[pieces.length - 1];

    if (last?.kind === kind) {
      last.args.push(...args);
      last.spans.push(span);
    } else {
      pieces.push({ kind, args, spans: [span] });
    }
  }

  /**
   * Makes the node of the record which keys and values make: a
   * {@link Literal} if they are all literal, and otherwise a call of the
   * intrinsics object's method `record` with them.
   *
   * @param {Array<*>} pairs Each key's node, followed by its value's.
   * @param {?TextSpan} span The node's span.
   * @returns {*} The node.
   */
  static #pairsRecordOf(pairs, span) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [];

    for (let i = 0; i < pairs.length; i += 2) {
      const key   = pairs[i];
      const value = pairs[i + 1];

      if ((value.kind !== 'literal') || (key.kind !== 'literal')
          || (key.value.typeName !== 'symbol')) {
        return Call.of(Intrinsics.of(), LanguageValueParser.#RECORD_METHOD,
          pairs, span);
      }

      entries.push([key.value.string, value.value]);
    }

    return Literal.of(new FabricRecord(entries), span);
  }

  /**
   * Indicates whether a token, at the start of a value position, begins an
   * expression which this grammar reads there, where the base class reads no
   * value: at an array element or a record value, a word other than the
   * reserved ones (the one other kind of token the base class asks about
   * there), a `(`, the `#` of `#ident("<name>")` or of a message (see
   * {@link #_impl_parseHashFormAt}), or a prefix operator; and, at a
   * hole count, which this grammar takes as an expression without parentheses,
   * as an element is, any token that can begin an expression other than a
   * number (which the base class reads as a literal count): a word, a string, a
   * symbol, a template's opening backticks, a `(`, `[`, `{`, or `#`, or a
   * prefix operator. To take only a part there, this would admit only a `(` at
   * a hole count.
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
      case 'symbol':
      case 'templateOpen': {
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
   * Gets the span over a stretch of items: from the first's start to the
   * last's end, or `null` if either has no span.
   *
   * @param {Array<?TextSpan>} spans The items' spans, at least one.
   * @returns {?TextSpan} The span.
   */
  static #spanOver(spans) {
    const first = spans[0] ?? null;
    const last  = spans[spans.length - 1] ?? null;

    if ((first === null) || (last === null)) {
      return null;
    }

    return Object.freeze({
      start:  first.start,
      length: (last.start + last.length) - first.start
    });
  }

  /**
   * Puts a part of a computed value which is a literal value in a
   * {@link Literal}, and leaves any other part (a node, a key string, or a
   * run of holes, which is a plain number) as it is; giving a node made
   * here, or one which has no span of its own, the given span.
   *
   * @param {*} part The part.
   * @param {?TextSpan} span The span for it, or `null` for none.
   * @returns {*} The part, as a computed value holds it.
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

  /**
   * Gets what a literal by itself after the `:` of a `quant` or of a `hash` in
   * the form `#hash[...]` gives the whole (see {@link #_impl_parseSecond}).
   *
   * @param {string} type The type: `quant` or `hash`.
   * @param {BaseFabricValue} value The literal's value.
   * @returns {?BaseFabricValue} The value which the whole takes there, or
   *   `null` if it does not take this one.
   */
  static #secondOfElseNull(type, value) {
    switch (type) {
      case 'quant': {
        return LanguageValueParser.#NUMBER_TYPES.has(value.typeName)
          ? value
          : null;
      }

      default: {
        return (value.typeName === 'blob') ? value : null;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
