import {
  BaseFabricValue, FabricArray, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanInternalError, FlanSyntaxError } from '@this/error';
import { Call, FlanAst, Intrinsics, Literal, VarRef } from '@this/flan-ast';
import { BaseValueParser } from '@this/fval-syntax';
import { TagSyntax } from '@this/util';

import { IndexedItem } from '#p/IndexedItem';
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
 *   |import('@this/flan-ast').IsVoid|import('@this/flan-ast').Try
 *   |import('@this/flan-ast').Throw|import('@this/flan-ast').Super
 *   |import('@this/flan-ast').SuperConstruct
 *   |import('@this/flan-ast').StaticRef}
 *   FlanExpression
 * An expression node.
 */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */
/**
 * @typedef {{ kind: 'literal'|'pairs'|'removals'|'records'|'opt',
 *   args: Array<*>, entries: Array<Array<*>>, spans: Array<?TextSpan> }}
 *   RecordPiece
 * A piece of a record literal, as {@link LanguageValueParser#recordNodeOf}
 * splits one: a stretch of its entries of one kind.
 */

/**
 * Parser for Flan's value grammar, the literals of an expression, per the
 * manual's Flan page: FVAL1's value grammar ({@link BaseValueParser}'s
 * productions) with three extensions. The broad tag forms, which are syntax
 * errors in FVAL1, are admitted: a pickle or hash tag may be any string
 * literal (`"Odd Tag"`), or an unquoted `.`-joined run of identifiers with an
 * optional version of at least 1, including those the tag syntax leaves out
 * (`com.example.Draft`, `a.b`), except that an unquoted pickle tag that is a
 * single identifier with no version (`#widget`) is a syntax error
 * (`@this/util`'s `TagSyntax.isUnquotedPickleTag()`). And an expression
 * is admitted at each value position of a compound literal: written as it
 * stands at an array element, a record value, or a hole count, wherever it is
 * anything other than a literal value by itself; and in parentheses at a
 * record key or a pickle tag, where a word is a literal key or tag. The
 * parentheses of the payload of a pickle, `#<tag>(...)`, hold an
 * expression rather than a value: one which is a plain literal is that value,
 * and any other is the expression. Parentheses are syntax only: an
 * expression in them is the expression's own node, with its own span. And a
 * record entry's value may be `delete`, `{ <key>: delete }`, meaning the
 * record is without that key. And an array element or a record entry may be a
 * spread, `...` and an expression. A compound literal with any of these is
 * the calls it desugars to (see {@link #_impl_construct}). There is no document
 * level here: an expression reads its literals one value at a time, and
 * never takes a format prefix.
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
   * @type {WeakSet<object>} The calls of the intrinsic `emptyArray` made for
   * runs of holes counted by an expression, which an array's desugaring
   * (see {@link #_impl_construct}) places as runs, not as elements.
   */
  #holeRuns = new WeakSet();

  /**
   * @type {WeakSet<object>} The expressions read in parentheses at an array
   * element, any of which may be an indexed entry's index (see
   * {@link #indexedEntryOf}).
   */
  #parenthesized = new WeakSet();

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see `CharStream`.
   * @param {?string} [path] The file path or other designation of the source,
   *   carried into syntax errors' locations; `null` if the source has none.
   * @param {{ origin?: object }} [options] The read options, per
   *   `CharStream.optionsFrom()`: `origin`, the line and column the text
   *   starts at, for a text which continues a longer one.
   */
  constructor(source, path = null, options = {}) {
    const sourceText = new SourceText();

    super(sourceText.chunksOf(source), path, options);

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
   * Parses the value of an array literal's indexed entry, after its `:`, up
   * to the `,` or the `]` that ends it, which is left unconsumed: `hole`
   * alone, for a hole at the index, or an expression. A subclass may admit
   * more, such as an optional value.
   *
   * @returns {FlanExpression|OptItem|WithoutItem} The value.
   */
  _impl_parseIndexedValue() {
    const mark = this._prot_mark();
    let   hole = false;

    try {
      const first = this._prot_next();

      if ((first.kind === 'word') && (first.text === 'hole')) {
        const next = this._prot_next();

        hole = next.isPunctuation(',') || next.isPunctuation(']');
      }
    } finally {
      mark.reset();
    }

    if (hole) {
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
   * positions give one to. A pickle is a call of the intrinsics object's
   * method `pickle` with its tag and payload. An array and a record are
   * the calls they desugar to (see {@link #_prot_arrayNodeOf} and
   * {@link #recordNodeOf}).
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
        this.#checkIndexedLast(parts, items);

        // Every item of an array has a position.
        const spans = parts.map(() => nextSpan());

        return new NodeBox(this._prot_arrayNodeOf(parts, spans, span));
      }

      case 'record': {
        return new NodeBox(this.#recordNodeOf(parts, positions, span));
      }

      default: {
        // A `pickle`, the one other type.
        const nodes = parts.map((part) =>
          LanguageValueParser.#nodeOf(part, nextSpan()));

        return new NodeBox(Call.of(
          Intrinsics.of(), LanguageValueParser.#PICKLE_METHOD, nodes, span));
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
   *   indexed entry; or `null` if the value is none of those.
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

    this.#holeRuns.add(run);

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

    this.#holeRuns.add(run);

    return new NodeBox(run);
  }

  /**
   * Parses a variable reference of the form `#ident("<name>")` or a message,
   * `#.<name>(<arguments>)`, at a value position, with what follows it, as
   * the expression it begins: the `#` begins one of those, and not a value,
   * when the form's word or the message's `.` is right after it. A message is
   * never a value as it stands, but the call it is, whose arguments are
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
      // The base class takes the literal's value, and builds a pickle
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

    return new SpreadItem(this._prot_spreadOf(expression, type, span), span);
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
   * Turns the tokenizer's line mode off, as an opening delimiter does, and
   * gets the state it had, for {@link #_prot_unsuspendLineMode}: for a
   * template's hole, whose `{` is read at the character level, and inside
   * which a line break is whitespace.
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

    tokenizer.lineModeOff();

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

    const className = LanguageValueParser.#SPREAD_CLASSES.get(type);
    const target    = Call.of(Intrinsics.of(),
      `${Call.GETTER_PREFIX}${className}`, []);

    return Call.of(Intrinsics.of(), Intrinsics.AS_METHOD,
      [expression, target], expression.span ?? span);
  }

  /**
   * Gets the node an array literal with an expression, a spread, or a run of
   * holes counted by an expression in it desugars to, from its items (as the
   * base class hands them over); and likewise the arguments' expression of a
   * call with a spread among its arguments (whose message is made as it
   * runs), from those
   * arguments, each in a {@link NodeBox}. The items fall into pieces: each
   * maximal stretch of literal items (literal elements and runs of holes
   * counted by a number) is a {@link Literal} of the array they make; each
   * maximal stretch of other elements is a list of elements; each spread is
   * the expression it spreads; and each run of holes counted by an
   * expression is a call of the intrinsics object's method `emptyArray` with
   * it; and at the end, each maximal stretch of indexed entries with values
   * is a list of indices and values, each maximal stretch of indexed `hole`
   * entries a list of indices, and each indexed entry with an optional value
   * a piece of its own (see {@link #addIndexedPiece}). The node is then a
   * chain of method calls, left to right: it starts with the first piece as
   * an array (a list of elements as a call of the intrinsics object's method
   * `array` with them, and a spread or an indexed entry as the empty array,
   * a {@link Literal}, which that piece then follows); a list of elements
   * after it is a call of `append` with them, each maximal stretch of
   * spreads, literals, and runs of holes after it a call of `concat` with
   * them, a list of indices and values a call of `with`, a list of indices a
   * call of `without`, and an indexed entry with an optional value a call of
   * `with` whose arguments omit the value where it produces `void` (see
   * {@link #_impl_optCallOf}). One piece which is neither a spread nor
   * an indexed entry is just that array. The last call (or the one piece)
   * has the literal's span, and each call before it the span from its first
   * piece through its last.
   *
   * @param {Array<*>} parts The items.
   * @param {Array<?TextSpan>} spans The items' spans, one per item (`null`
   *   for an item with no position).
   * @param {?TextSpan} span The literal's span.
   * @returns {*} The node.
   */
  _prot_arrayNodeOf(parts, spans, span) {
    /**
     * @type {Array<{ kind: 'array'|'elements'|'spread'|'pairs'|'holes'
     *   |'opt', node: *, elements: Array<*>, span: ?TextSpan }>}
     */
    const pieces = [];

    /** @type {?InstanceType<typeof FabricArray.Builder>} */
    let literals     = null;
    let literalSpans = [];

    /** @type {Array<*>} */
    let elements     = [];
    let elementSpans = [];

    const flushLiterals = () => {
      if (literals !== null) {
        const literalSpan = LanguageValueParser.#spanOver(literalSpans);

        pieces.push({
          kind:     'array',
          node:     Literal.of(literals.build(), literalSpan),
          elements: [],
          span:     literalSpan
        });
        literals     = null;
        literalSpans = [];
      }
    };

    const flushElements = () => {
      if (elements.length !== 0) {
        pieces.push({
          kind:     'elements',
          node:     null,
          elements,
          span:     LanguageValueParser.#spanOver(elementSpans)
        });
        elements     = [];
        elementSpans = [];
      }
    };

    for (let i = 0; i < parts.length; i++) {
      const part     = parts[i];
      const itemSpan = spans[i];
      /** @type {*} */
      const node     = (part instanceof NodeBox) ? part.node : null;

      if ((typeof part === 'number') || (part instanceof BaseFabricValue)
          || (node?.kind === 'literal')) {
        flushElements();
        literals ??= new FabricArray.Builder();

        if (typeof part === 'number') {
          literals.addHoles(part);
        } else {
          literals.addElement((node === null) ? part : node.value);
        }

        literalSpans.push(itemSpan);
      } else if (part instanceof SpreadItem) {
        flushLiterals();
        flushElements();
        pieces.push({
          kind: 'spread', node: part.expression, elements: [], span: itemSpan
        });
      } else if (part instanceof IndexedItem) {
        flushLiterals();
        flushElements();
        // The base class's position for the entry covers its index only;
        // the entry's own span covers it whole.
        LanguageValueParser.#addIndexedPiece(
          pieces, part, part.span ?? itemSpan);
      } else if (this.#holeRuns.has(node)) {
        flushLiterals();
        flushElements();
        pieces.push({
          kind:     'array',
          node:     ((node.span === null) && (itemSpan !== null))
            ? FlanAst.withSpan(node, itemSpan)
            : node,
          elements: [],
          span:     itemSpan
        });
      } else {
        flushLiterals();
        elements.push(LanguageValueParser.#nodeOf(part, itemSpan));
        elementSpans.push(itemSpan);
      }
    }

    flushLiterals();
    flushElements();

    const arrayCall = (/** @type {Array<*>} */ elems, spanFor) =>
      Call.of(Intrinsics.of(), LanguageValueParser.#ARRAY_METHOD, elems,
        spanFor);

    if (pieces.length === 1) {
      const [only] = pieces;

      if (only.kind === 'elements') {
        return arrayCall(only.elements, span);
      } else if (only.kind === 'array') {
        return FlanAst.withSpan(only.node, span);
      }
    }

    // A chain of calls, left to right.
    /** @type {Array<?TextSpan>} */
    const chainSpans = [];
    let   chain;
    let   at         = 0;

    if ((pieces[0].kind !== 'elements') && (pieces[0].kind !== 'array')) {
      // A spread or an indexed entry follows the empty array.
      chain = Literal.of(new FabricArray([]), null);
    } else {
      chain = (pieces[0].kind === 'elements')
        ? arrayCall(pieces[0].elements, pieces[0].span)
        : pieces[0].node;
      chainSpans.push(pieces[0].span);
      at = 1;
    }

    while (at < pieces.length) {
      const piece = pieces[at];
      const kind  = piece.kind;

      if ((kind === 'elements') || (kind === 'pairs') || (kind === 'holes')
          || (kind === 'opt')) {
        chainSpans.push(piece.span);
        at++;

        const callSpan = (at === pieces.length)
          ? span
          : LanguageValueParser.#spanOver(chainSpans);

        if (kind === 'opt') {
          chain = this._impl_optCallOf(chain,
            LanguageValueParser.#WITH_METHOD, piece.elements, piece.span,
            callSpan);
        } else {
          const name = /** @type {string} */ (
            LanguageValueParser.#ARRAY_PIECE_METHODS.get(kind));

          chain = Call.of(chain, name, piece.elements, callSpan);
        }
      } else {
        const arrays = [];

        while ((at < pieces.length)
            && ((pieces[at].kind === 'array')
              || (pieces[at].kind === 'spread'))) {
          arrays.push(pieces[at].node);
          chainSpans.push(pieces[at].span);
          at++;
        }

        chain = Call.of(chain, LanguageValueParser.#CONCAT_METHOD, arrays,
          (at === pieces.length)
            ? span
            : LanguageValueParser.#spanOver(chainSpans));
      }
    }

    return chain;
  }

  /**
   * Makes the node for a record literal with an expression, a spread, or a
   * `delete` entry in it, which desugars to a chain of method calls, as an
   * array literal does (see {@link #_prot_arrayNodeOf}). The entries split
   * into pieces: each maximal stretch of entries with a literal key and a
   * literal value is a `Literal` record; each maximal stretch of other
   * key-value entries is a list of keys and values (a literal key as a
   * symbol); each maximal stretch of `delete` entries is a list of keys; and
   * each maximal stretch of spreads is a list of the expressions they spread.
   * The node is then a chain of method calls, left to right: it starts with
   * the first piece as a record (a literal record as it is, a list of keys
   * and values as a call of the intrinsics object's method `record` with
   * them, and anything else as the empty record, a {@link Literal}, which
   * that piece then follows); a list of keys and values after it is a call
   * of `with`, a list of keys a call of `without`, and each maximal stretch
   * of spreads and literal records a call of `overlay` with them (the
   * literal records as they are). One piece which is a literal record or a
   * list of keys and values is just that record. Each piece later wins over
   * the ones before it, as the entries of the literal do. The last call (or
   * the one piece) has the literal's span, and each call before it the span
   * from its first entry through its last.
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

    /** @type {Array<RecordPiece>} */
    const pieces = [];
    let   at     = 0;

    /**
     * Gets the piece to add an entry of a kind to: the last one, if it is of
     * that kind, and otherwise a new one.
     *
     * @param {RecordPiece['kind']} kind The kind.
     * @returns {RecordPiece} The piece.
     */
    const pieceOf = (kind) => {
      const last = pieces[pieces.length - 1];

      if (last?.kind === kind) {
        return last;
      }

      /** @type {RecordPiece} */
      const piece = { kind, args: [], entries: [], spans: [] };

      pieces.push(piece);

      return piece;
    };

    for (const part of parts) {
      if (part instanceof SpreadItem) {
        const piece = pieceOf('records');

        piece.args.push(part.expression);
        piece.spans.push(part.span);
        continue;
      }

      const [key, value] = part;
      const keySpan      = spanAt(keys, at);
      const valueSpan    = spanAt(values, at);
      const entrySpan    = LanguageValueParser.#spanOver([keySpan, valueSpan]);
      const keyNode      = (typeof key === 'string')
        ? Literal.of(new FabricSymbol(key), keySpan)
        : LanguageValueParser.#nodeOf(key, keySpan);

      at += 2;

      if (value === WithoutItem.INSTANCE) {
        const piece = pieceOf('removals');

        piece.args.push(keyNode);
        piece.spans.push(entrySpan);
        continue;
      } else if (value instanceof OptItem) {
        // An optional entry, `k: ?v`, is a call of `with` of its own, whose
        // optional value the arguments omit where it produces `void`.
        pieces.push({
          kind: 'opt', args: [keyNode, value], entries: [],
          spans: [entrySpan]
        });
        continue;
      }

      const valueNode = LanguageValueParser.#nodeOf(value, valueSpan);

      if ((typeof key === 'string') && (valueNode.kind === 'literal')) {
        const piece = pieceOf('literal');

        piece.entries.push([key, valueNode.value]);
        piece.spans.push(entrySpan);
      } else {
        const piece = pieceOf('pairs');

        piece.args.push(keyNode, valueNode);
        piece.spans.push(entrySpan);
      }
    }

    const literalOf = (/** @type {*} */ piece) => Literal.of(
      new FabricRecord(piece.entries),
      LanguageValueParser.#spanOver(piece.spans));
    const recordCall = (/** @type {Array<*>} */ args, spanFor) =>
      Call.of(Intrinsics.of(), LanguageValueParser.#RECORD_METHOD, args,
        spanFor);

    if (pieces.length === 1) {
      const [only] = pieces;

      if (only.kind === 'literal') {
        return FlanAst.withSpan(literalOf(only), span);
      } else if (only.kind === 'pairs') {
        return recordCall(only.args, span);
      }
    }

    /** @type {Array<?TextSpan>} */
    const chainSpans = [];
    let   chain;
    let   next       = 0;

    if (pieces[0].kind === 'literal') {
      chain = literalOf(pieces[0]);
      chainSpans.push(...pieces[0].spans);
      next = 1;
    } else if (pieces[0].kind === 'pairs') {
      chain = recordCall(pieces[0].args,
        LanguageValueParser.#spanOver(pieces[0].spans));
      chainSpans.push(...pieces[0].spans);
      next = 1;
    } else {
      chain = Literal.of(new FabricRecord([]), null);
    }

    while (next < pieces.length) {
      const piece = pieces[next];
      let   name;
      let   args;

      if (piece.kind === 'opt') {
        chainSpans.push(...piece.spans);
        next++;
        chain = this._impl_optCallOf(chain,
          LanguageValueParser.#WITH_METHOD, piece.args, piece.spans[0],
          (next === pieces.length)
            ? span
            : LanguageValueParser.#spanOver(chainSpans));
        continue;
      } else if ((piece.kind === 'pairs') || (piece.kind === 'removals')) {
        name = (piece.kind === 'pairs')
          ? LanguageValueParser.#WITH_METHOD
          : LanguageValueParser.#WITHOUT_METHOD;
        args = piece.args;
        chainSpans.push(...piece.spans);
        next++;
      } else {
        name = LanguageValueParser.#OVERLAY_METHOD;
        args = [];

        while ((next < pieces.length)
            && ((pieces[next].kind === 'records')
              || (pieces[next].kind === 'literal'))) {
          const one = pieces[next];

          if (one.kind === 'literal') {
            args.push(literalOf(one));
          } else {
            args.push(...one.args);
          }

          chainSpans.push(...one.spans);
          next++;
        }
      }

      chain = Call.of(chain, name, args,
        (next === pieces.length)
          ? span
          : LanguageValueParser.#spanOver(chainSpans));
    }

    return chain;
  }

  /**
   * Checks that an array literal's indexed entries, if any, come last, after
   * every element, spread, and run of holes, throwing a syntax error located
   * at the first item which follows one if not.
   *
   * @param {Array<*>} parts The items, as the base class hands them.
   * @param {Array<number>} positions The items' positions, as the base class
   *   hands them, a start and an end for each.
   */
  #checkIndexedLast(parts, positions) {
    let indexed = false;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];

      if (part instanceof IndexedItem) {
        indexed = true;
      } else if (indexed) {
        let what = 'an element';

        if (part instanceof SpreadItem) {
          what = 'a spread';
        } else if ((typeof part === 'number')
            || this.#holeRuns.has(part?.node)) {
          what = 'a run of holes';
        }

        throw FlanSyntaxError.afterIndexedEntry(what,
          this._prot_stream.locationAt(positions[i * 2]));
      }
    }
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

    const value = this._impl_parseIndexedValue();

    return new IndexedItem(indexNode, value, this._prot_spanOf(start));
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
   * @type {string} The name of arrays' method which adds the arrays which
   * follow, in the chain an array desugars to.
   */
  static #CONCAT_METHOD = 'concat';

  /**
   * @type {string} The name of arrays' method which adds a stretch of
   * elements to the array desugared so far.
   */
  static #APPEND_METHOD = 'append';

  /**
   * @type {string} The name of the intrinsics object's method a run of holes
   * counted by an expression desugars to a call of.
   */
  static #EMPTY_ARRAY_METHOD = 'emptyArray';

  /**
   * @type {string} The name of the intrinsics object's method a pickle
   * which is not a literal desugars to a call of.
   */
  static #PICKLE_METHOD = 'pickle';

  /**
   * @type {string} The name of records' method which overlays the records
   * which follow, in the chain a record desugars to.
   */
  static #OVERLAY_METHOD = 'overlay';

  /**
   * @type {string} The name of the intrinsics object's method a record
   * desugars to a call of, for its first stretch of key-value pairs.
   */
  static #RECORD_METHOD = 'record';

  /**
   * @type {string} The name of records' and arrays' method which adds a
   * stretch of key-value or index-value pairs, in the chain a record or an
   * array desugars to.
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
   * @type {Map<string, string>} The name of the method each kind of piece of
   * an array literal which is a call of one is a call of, on the chain so far
   * (see {@link #_prot_arrayNodeOf}): a stretch of elements of `append`, of
   * indexed entries of `with`, and of indexed `hole` entries of `without`.
   */
  static #ARRAY_PIECE_METHODS = new Map([
    ['elements', LanguageValueParser.#APPEND_METHOD],
    ['pairs',    LanguageValueParser.#WITH_METHOD],
    ['holes',    LanguageValueParser.#WITHOUT_METHOD]
  ]);

  /**
   * Adds an array literal's indexed entry to the pieces it desugars to (see
   * {@link #_prot_arrayNodeOf}): an entry with a value to the stretch of
   * index-value pairs before it, if the last piece is one, and otherwise as
   * a new one, which is a call of `with`; an entry of `hole` likewise to a
   * stretch of indices, a call of `without`; and an entry with an optional
   * value as a piece of its own, a call of `with` whose arguments omit the
   * value where it produces `void`.
   *
   * @param {Array<*>} pieces The pieces so far.
   * @param {IndexedItem} item The entry.
   * @param {?TextSpan} itemSpan The entry's span.
   */
  static #addIndexedPiece(pieces, item, itemSpan) {
    const { index, value } = item;

    if (value instanceof OptItem) {
      pieces.push({
        kind: 'opt', node: null, elements: [index, value], span: itemSpan
      });
      return;
    }

    const kind = (value === WithoutItem.INSTANCE) ? 'holes' : 'pairs';
    const last = pieces[pieces.length - 1];
    const args = (kind === 'holes') ? [index] : [index, value];

    if (last?.kind === kind) {
      last.elements.push(...args);
      last.span = LanguageValueParser.#spanOver([last.span, itemSpan]);
    } else {
      pieces.push({ kind, node: null, elements: args, span: itemSpan });
    }
  }

  /**
   * Indicates whether a token, at the start of a value position, begins an
   * expression which this grammar reads there, where the base class reads no
   * value: at an array element or a record value, a word other than the
   * reserved ones (the one other kind of token the base class asks about
   * there), a `(`, the `#` of `#ident("<name>")` or of a message (see
   * {@link #_impl_parseHashFormAt}), or a prefix operator; and, at a
   * hole count, which this grammar takes as an expression written as it
   * stands, as an element is, any token that can begin an expression other
   * than a number (which the base class reads as a literal count): a word, a
   * string, a symbol, a template's opening backticks, a `(`, `[`, `{`, or
   * `#`, or a prefix operator. To take only a part there, this would admit
   * only a `(` at a hole count.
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

  static {
    Object.freeze(this);
  }
}
