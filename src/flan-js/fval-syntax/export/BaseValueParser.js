import {
  BaseFabricValue, FabricArray, FabricBlob, FabricBoolean, FabricChar,
  FabricFloat, FabricHash, FabricInt, FabricMessage, FabricNull, FabricPickle,
  FabricQuant, FabricRecord, FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import { FlanInternalError, FlanSyntaxError } from '@this/error';
import { FlanText, IdentifierUtil } from '@this/text-syntax';
import { FormatLimits, StringUtil, TagSyntax } from '@this/util';

import { Base64UrlPayload } from '#p/Base64UrlPayload';
import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';
import { HexPayload } from '#p/HexPayload';
import { HexTokenizer } from '#p/HexTokenizer';
import { PositionedFrame } from '#p/PositionedFrame';
import { ValueFrame } from '#p/ValueFrame';
import { BaseParser } from '#x/BaseParser';
import { ValueTokenizer } from '#x/ValueTokenizer';

/** @typedef {import('@this/lexer').CharStream} CharStream */
/** @typedef {import('@this/lexer').Token} Token */
/** @typedef {InstanceType<typeof FabricArray.Builder>} ArrayBuilder */
/**
 * @typedef {(parser: BaseValueParser, hash: Token) =>
 *   (FabricBlob|FabricChar|FabricHash|FabricQuant|object)} WordFormParser
 *   Function that parses the rest of a form that a `#` and a word begin, after
 *   the word, given the `#`'s token: a value, or a computed value.
 */

/**
 * Base class for the parsers of `FabricValue` literal text: the productions the
 * value grammars share, per the manual's FVAL1 chapter
 * (`docs/formats/fval1/`), the pages of the types' classes
 * (`src/flan-system/skeletons/core/base/`), and the Flan chapter
 * (`docs/flan/`). There are two grammars. FVAL1, the strict interchange syntax,
 * is `@this/codec-fval1`'s `Fval1Parser`, which adds the document level (a
 * series of values, or exactly one, each optionally prefixed `fval1:`); Flan's
 * value grammar, a superset of FVAL1's, is `@this/flan-parse`'s, which reads
 * the literals of an expression.
 * The one production they differ in is the tag of a pickle or a hash: this
 * class reads the broad tag forms (a quoted string, or an unquoted `.`-joined
 * run of identifiers with an optional whole-number version) and leaves it to a
 * subclass's {@link #_impl_checkTag} to throw a syntax error for what its
 * grammar does not admit.
 *
 * Ordinary syntax comes from the base class's tokenizer. The content of a
 * digits form (`#<base>[...]`, the form of a `blob` or `hash` value) has
 * tokenizers of its own on the same stream, one per base: {@link HexTokenizer}
 * for hex and {@link Base64UrlTokenizer} for base64. Just after a `#`, the
 * parser looks at the stream itself: for a digit, which begins the hex base
 * `0x`; for a `.`, which begins a message; and otherwise for one of the words
 * that begin a form of their own (`base64`, `char`, `quant`, and, in a grammar
 * which has its form, `hash`; see {@link #WORD_FORMS}). Anything else after a
 * `#` begins a pickle.
 *
 * A grammar may also admit **parts** at the value positions of a compound
 * literal (FVAL1 admits none): each begins with a `(` where FVAL1 would
 * have a value, a key, a tag, a payload, or a hole count, and the concrete
 * grammar reads it ({@link #_impl_parsePart}). A grammar may also admit
 * `delete` as the value of a record entry, `{ <key>: delete }`, meaning the
 * record is without that key ({@link #_impl_deleteEntry}; FVAL1 admits
 * none).
 * And a grammar may admit a **spread entry** as an array element or a record
 * entry, beginning with a punctuation token where FVAL1 has none
 * ({@link #_impl_parseSpread}; FVAL1 admits none). A compound literal with
 * any part, `delete` entry, or spread entry inside it, at any depth, is not a
 * value but a **computed value**, which the concrete grammar makes from the
 * parts this class hands it ({@link #_impl_construct}). One with none of them
 * is a value, made here exactly as it would be with no such grammar.
 *
 * We read containers in a loop over a stack of the open ones (see
 * {@link #valueFrom}), so text is read to `FormatLimits.MAX_DEPTH` levels of
 * nesting whatever room the engine's call stack has, and is a syntax error past
 * that. Reading recurses only into a part, which the concrete grammar reads.
 *
 * Every character and token this class reads comes through {@link BaseParser}'s
 * seams: the `CharStream` (`_prot_stream`), the tokenizers built on it, and
 * `_prot_next()` / `_prot_peek()`. This class asks tokens and the stream for
 * locations only to construct errors, never while reading well-formed text,
 * which is what lets the `errors` read option (located or minimal; see
 * `CharStream`) change what an error carries without changing anything here.
 */
export class BaseValueParser extends BaseParser {
  /** @type {HexTokenizer} Tokenizer for hex digits in a digits form. */
  #hexTokenizer;

  /**
   * @type {Base64UrlTokenizer} Tokenizer for base64 digits in a digits form.
   */
  #base64UrlTokenizer;

  /**
   * @type {number} How many parts (see {@link #_impl_parsePart}), `delete`
   * record entries (see {@link #_impl_deleteEntry}), and spread entries (see
   * {@link #_impl_parseSpread}) have been read so far, none of which is a
   * value. A compound literal compares the count before and after its
   * contents to tell whether it is a computed value.
   */
  #nonValueCount = 0;

  /**
   * @type {boolean} Whether the grammar asks for the positions of the items
   * of a compound literal which is a computed value (see
   * {@link #_impl_wantsItemPositions}).
   */
  #itemPositions;

  /**
   * @type {boolean} Whether the grammar has forms beginning with `{` at a
   * value position other than a record (see {@link #_impl_wantsBraceForms}).
   */
  #braceForms;

  /**
   * @type {boolean} Whether the grammar has the form `#hash[<tag>: <blob>]`
   * (see {@link #_impl_wantsHashForm}).
   */
  #hashForm;

  /**
   * @type {number} The position of the count token of the run of holes just
   * read, when the grammar asks for item positions, or `-1` if the run's
   * count is not written.
   */
  #countStart = -1;

  /**
   * @type {number} The position just past the count token of the run of
   * holes just read, as with {@link #countStart}.
   */
  #countEnd = -1;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see `CharStream`.
   * @param {?string} [path] The file path or other designation of the source,
   *   for error locations; `null` if it has none.
   * @param {{ errors?: string, origin?: object }} [options] The read
   *   options; see `CharStream.optionsFrom()`.
   */
  constructor(source, path = null, options = {}) {
    super(source, path, options);

    const stream    = this._prot_stream;
    const tokenizer = this._prot_tokenizer;

    this.#hexTokenizer       = new HexTokenizer(stream, tokenizer);
    this.#base64UrlTokenizer = new Base64UrlTokenizer(stream, tokenizer);
    this.#itemPositions      = this._impl_wantsItemPositions();
    this.#braceForms         = this._impl_wantsBraceForms();
    this.#hashForm           = this._impl_wantsHashForm();
  }

  //
  // Subclass contract
  //

  /**
   * Checks a tag this grammar has read, for a pickle, a hash, or a quant,
   * throwing a syntax error if the grammar does not admit it. The base class
   * has already read the tag in one of the broad forms (a string literal, or
   * an unquoted tag whose name is a `.`-joined run of identifiers and whose
   * version, if any, is a minimal whole number); this decides whether the
   * concrete grammar takes it.
   *
   * @abstract
   * @param {string} tag_unused The tag.
   * @param {Token} token_unused The tag's token, as written: a `string`
   *   token for a quoted tag, else a `word` or `number` token.
   * @param {string} kind_unused The kind of tag: `pickle` for a pickle
   *   type tag, `hash` for a hash algorithm tag, or `quantUnit` for a quant's
   *   unit.
   * @throws {FlanSyntaxError} Thrown if the grammar does not admit the tag.
   */
  _impl_checkTag(tag_unused, token_unused, kind_unused) {
    throw FlanInternalError.abstractMethod('_impl_checkTag');
  }

  /**
   * Makes a computed value: what a compound literal is when it has parts (see
   * {@link #_impl_parsePart}), `delete` record entries (see
   * {@link #_impl_deleteEntry}), or spread entries (see
   * {@link #_impl_parseSpread}) inside it, directly or within a nested
   * compound literal, which is then a computed value itself. This class calls
   * it only once one of them has been read, so a grammar which admits none
   * need not implement it. The parts, by type:
   *
   * * `array`: the elements in order, each a value, a run of holes (its
   *   count, a positive `number`), a part (the count's, for a
   *   `hole * (...)`), a spread entry, or a computed value.
   * * `record`: the entries in order, each a spread entry or a
   *   `[key, value]` pair, each key a string or a part, each value a value,
   *   a part, a computed value, or what {@link #_impl_deleteEntry} gives
   *   for `delete`. This class leaves it to this method to check for a key
   *   which is given twice.
   * * `pickle`: `[tag, payload]`, the tag a symbol or a part, the payload a
   *   value, a part, or a computed value.
   * * `quant` and `hash`: `[unit, value]` and `[tag, payload]`, the unit or
   *   the tag a symbol or a part, and the other what {@link
   *   #_impl_parseSecond} gives for it.
   * * `char`: `[content]`, what {@link #_impl_parseSecond} gives for it.
   *
   * If the grammar asks for item positions (see
   * {@link #_impl_wantsItemPositions}), this class gives the positions too, as
   * the stream counts them: the computed value's own, from its opening token
   * (the `[`, the `{`, or the pickle's `#`) through its closing one, and a
   * start and an end (exclusive) for each item, flattened into one array, in
   * order: for an array, one pair per item, a run of holes included (from its
   * `hole` through its count), with each run written as its own item, never
   * merged with the next; for a record, one per `[key, value]` pair, for its
   * value (none for a spread entry); for a pickle, a `quant`, or a `hash`, one
   * for each of its two parts; and for a `char`, one for its content. Each
   * item's range runs from its first token through its last. For an array, also
   * a start and an end for the count of each run of holes whose count is a
   * number, flattened in the same way (`counts`): the count's own token, or
   * `-1` and `-1` for a `hole` with no count written. For a record, also a
   * start and an end for the key of each `[key, value]` pair, flattened in the
   * same way (`keys`): the key's token, or a part's text from its `(` through
   * its `)`.
   *
   * @abstract
   * @param {string} type_unused The type: `array`, `record`, `pickle`,
   *   `quant`, `hash`, or `char`.
   * @param {Array<*>} parts_unused The parts, as above.
   * @param {?{ start: number, end: number, items: Array<number>,
   *   counts: Array<number>, keys: Array<number> }} positions_unused The
   *   positions, as above, or `null` if the grammar does not ask for them.
   * @returns {object} The computed value, which must not be a value.
   */
  _impl_construct(type_unused, parts_unused, positions_unused) {
    throw FlanInternalError.abstractMethod('_impl_construct');
  }

  /**
   * Checks that an array which holds a part may go on with an item, given the
   * item's first token, just read: for a grammar in which some items may not
   * follow others. This default does nothing.
   *
   * @param {ReadonlyArray<*>} items_unused The items before it.
   * @param {Token} token_unused The item's first token.
   * @throws {FlanSyntaxError} Thrown if it may not.
   */
  _impl_checkItemStart(items_unused, token_unused) {
    // @emptyBlock
  }

  /**
   * Gets the fewest elements and holes which an array's item may add to it, for
   * an item which is not a value: a part or a computed value. This default
   * returns `1`.
   *
   * @param {*} item_unused The item.
   * @returns {number} The fewest.
   */
  _impl_leastLengthOf(item_unused) {
    return 1;
  }

  /**
   * Checks the same as {@link #_impl_checkItemStart}, once the item has been
   * read and before anything after it is, for an item which its first token
   * does not settle. This default does nothing.
   *
   * @param {ReadonlyArray<*>} items_unused The items before it.
   * @param {Token} token_unused The item's first token.
   * @throws {FlanSyntaxError} Thrown if it may not.
   */
  _impl_checkItemEnd(items_unused, token_unused) {
    // @emptyBlock
  }

  /**
   * Continues a value at an array element or a record value, given the
   * token that follows it, if the grammar admits more there than FVAL1
   * does: the token is neither the `,` nor the closing bracket that FVAL1
   * requires after the value, and has just been read. A grammar which admits
   * nothing more leaves this unimplemented: this default returns `null`, and
   * the token is then the syntax error it would be with no such hook. The
   * value is a literal value or a computed value, never a part, a spread entry,
   * a run of holes, or a `delete` entry.
   *
   * @param {BaseFabricValue|object} value_unused The value.
   * @param {number} start_unused The position of the value's first token.
   * @param {number} end_unused The position just past the value's last
   *   token, before the whitespace and comments after it.
   * @param {string} position_unused The position: `element` or
   *   `recordValue`.
   * @returns {?object} What the value and its continuation make, which must
   *   not be a value, consumed up to the `,` or closing bracket after it; or
   *   `null` if the grammar admits nothing more, with nothing more consumed.
   */
  _impl_continueValue(value_unused, start_unused, end_unused,
      position_unused) {
    return null;
  }

  /**
   * Notes that a digits form (`#0x[...]` or `#base64[...]`) has just been
   * read, through its closing `]`, which the base's own tokenizer read
   * rather than the ordinary one: for a grammar whose ordinary tokenizer
   * reads a token by the one before it, as Flan's reads a sign after a value
   * as an operator. This default does nothing.
   */
  _impl_noteDigitsFormEnd() {
    // @emptyBlock
  }

  /**
   * Parses what the grammar admits, beyond FVAL1, at a value position of a
   * compound literal, beginning with the given token, which has just been
   * read there and begins no value of FVAL1: a word other than the reserved
   * ones, a `(`, any other punctuation token that begins no value (nor, at
   * an array element, a spread entry), or, for a hole count, anything but a
   * number. The positions:
   * `element` (an array element), `recordValue`, and `holeCount` (the count
   * of a `hole * <N>`). A grammar which admits nothing more leaves this
   * unimplemented: this default returns `null`, and the token is then the
   * syntax error it would be with no such hook.
   *
   * @param {Token} token_unused The token.
   * @param {string} position_unused The position, as above.
   * @returns {?object} What the grammar makes of it, which must not be a
   *   value, consumed up to the `,` or closing bracket after it; or `null` if
   *   the grammar admits nothing there, with nothing more consumed.
   */
  _impl_parseAtValuePosition(token_unused, position_unused) {
    return null;
  }

  /**
   * Parses what a `#` begins at a value position, if the grammar has a form
   * there which is not a value: asked before the `#` is read as the start of
   * a value, with the stream right after the `#` and nothing of the form
   * consumed. The base grammar has no such form.
   *
   * @param {Token} token_unused The `#` token.
   * @param {string} position_unused The position: `element`, `recordValue`,
   *   or `holeCount`.
   * @returns {?object} What the grammar makes of it, which must not be a
   *   value, consumed up to the `,` or closing bracket after it; or `null`
   *   if the `#` begins a value, with nothing consumed.
   */
  _impl_parseHashFormAt(token_unused, position_unused) {
    return null;
  }

  /**
   * Parses what a `{` begins at a value position, if the grammar has a form
   * there which is not a record: asked, when the grammar has such forms
   * (see {@link #_impl_wantsBraceForms}), before the `{` is read as the start
   * of a record, with the stream right after the `{` and nothing of the
   * form consumed. The base grammar has no such form.
   *
   * @param {Token} token_unused The `{` token.
   * @param {string} position_unused The position: `element`, `recordValue`,
   *   or `holeCount`.
   * @returns {?object} What the grammar makes of it, which must not be a
   *   value, consumed up to the `,` or closing bracket after it; or `null`
   *   if the `{` begins a record, with nothing consumed.
   */
  _impl_parseBraceAt(token_unused, position_unused) {
    return null;
  }

  /**
   * Parses what the grammar admits, beyond FVAL1, between the parentheses
   * of the payload of a pickle, `#<tag>(...)`, after the `(`, which has
   * just been read, through the `)`. A grammar which admits nothing more
   * leaves this unimplemented: this default returns `null`, and the
   * parentheses then hold a value, as in FVAL1.
   *
   * @param {() => boolean} isComputed_unused Tells whether the pickle is a
   *   computed value whatever its payload is, for what has been read of it so
   *   far: its tag, and once the payload has been read, what is inside that,
   *   where a part makes it one even if the payload denotes a value
   *   (`#<tag>([(1)])`).
   * @returns {?BaseFabricValue|object} The payload: a value, if what was
   *   read denotes one as it stands, and the pickle may be a value; else a
   *   part (see {@link #_impl_parsePart}), which makes the pickle a computed
   *   value. Or `null` if the grammar admits nothing more, with nothing more
   *   consumed.
   */
  _impl_parseParenthesizedPayload(isComputed_unused) {
    return null;
  }

  /**
   * Parses what the grammar admits, beyond FVAL1, after the `:` of a `quant` or
   * of the form `#hash[<tag>: <blob>]` (see {@link #_impl_wantsHashForm}), or
   * after the `(` of a `char`, up to the `)` or the `]` that ends it, which is
   * left unconsumed. A grammar which admits nothing more leaves this
   * unimplemented: this default returns `null`, and what FVAL1 has there is
   * then required: a number, or for a `char`, a string, a symbol, or an
   * `int`.
   *
   * @param {string} type_unused The type: `quant`, `hash`, or `char`.
   * @param {boolean} isComputed_unused Whether the whole is a computed value
   *   whatever this is, its unit or tag being a part.
   * @returns {?BaseFabricValue|object} A value, if what was read denotes, as it
   *   stands, one which the type takes there (for a `char`, the `char` itself),
   *   and the whole may be a value; else a part (see {@link #_impl_parsePart}),
   *   which makes the whole a computed value. Or `null` if the grammar admits
   *   nothing more, with nothing consumed.
   */
  _impl_parseSecond(type_unused, isComputed_unused) {
    return null;
  }

  /**
   * Parses a part: what the grammar admits, beyond FVAL1, at a key position
   * of a compound literal where the next token is a `(`, which has just been
   * read. The positions: `recordKey`, `pickleTag`, `quantUnit`, and `hashTag`
   * (that of the form `#hash[...]`, not of a digits form). (The value positions
   * have a hook of their own, {@link #_impl_parseAtValuePosition}, and so does
   * the payload in parentheses of a pickle,
   * {@link #_impl_parseParenthesizedPayload}.) Nothing in a digits form
   * is such a position. A grammar which admits no parts leaves this
   * unimplemented: this default returns `null`, and the `(` is
   * then the syntax error it would be with no such hook.
   *
   * @param {string} position_unused The position, as above.
   * @returns {?object} The part, which must not be a value, consumed through
   *   its closing `)`; or `null` if the grammar admits none, with nothing
   *   more consumed.
   */
  _impl_parsePart(position_unused) {
    return null;
  }

  /**
   * Parses a spread entry, if the grammar admits one beginning with the
   * given token, which has just been read at the start of an array element
   * or a record entry: a punctuation token that begins no element or entry
   * there in FVAL1 (or a `(`, at the start of a record entry, where it may
   * begin a key's part instead). A grammar which admits no spread entry
   * leaves this unimplemented: this default returns `null`, and the token is
   * then the syntax error it would be with no such hook (or the part it
   * begins).
   *
   * @param {Token} token_unused The token.
   * @param {string} type_unused The type of the literal: `array` or
   *   `record`.
   * @returns {?object} The spread entry, which must not be a value, consumed
   *   through the end of its expression, before the `,` or closing bracket
   *   after it; or `null` if the token begins none, with nothing more
   *   consumed.
   */
  _impl_parseSpread(token_unused, type_unused) {
    return null;
  }

  /**
   * Parses a shorthand record entry, if the grammar admits one and the given
   * token begins one: an entry written without its key's own text, whose
   * key comes from what follows (Flan's `:<name>`, for `<name>: <name>`).
   * This class hands the value to {@link #_impl_construct} as it would an
   * entry's computed value, and the entry makes the record a computed value.
   * Called only for a punctuation token, which begins no key (but for a
   * `(`, which may begin a key's part instead). A grammar which admits no
   * shorthand entry leaves this unimplemented: this default returns `null`,
   * and the token is then the syntax error it would be with no such hook (or
   * the part it begins).
   *
   * @param {Token} token_unused The token.
   * @returns {?[string, *]} The entry, its key and its value, which must
   *   not be a value, consumed through its end, before the `,` or `}` after
   *   it; or `null` if the token begins none, with nothing more consumed.
   */
  _impl_parseShorthandEntry(token_unused) {
    return null;
  }

  /**
   * Gets the syntax error of a record entry whose key no `:` follows, if
   * the grammar has one more telling than the general mismatch, given the
   * key's token and the token read after it. This default returns
   * `null`, for the general mismatch.
   *
   * @param {Token} key_unused The key's token.
   * @param {Token} next_unused The token after it, not a `:`.
   * @returns {?FlanSyntaxError} The error, or `null` for the general one.
   */
  _impl_entryWithoutColon(key_unused, next_unused) {
    return null;
  }

  /**
   * Gets what stands for `delete` as the value of a record entry,
   * `{ <key>: delete }`, which means that the record is without that key, if
   * the grammar admits such an entry. This class hands it to
   * {@link #_impl_construct} as the entry's value, and, like a part, it
   * makes the record a computed value. A grammar which admits no such entry
   * leaves this unimplemented: this default returns `null`, and the `delete`
   * is then the syntax error it is wherever a value is expected.
   *
   * @returns {?object} What stands for `delete`, which must not be a value;
   *   or `null` if the grammar admits no such entry.
   */
  _impl_deleteEntry() {
    return null;
  }

  /**
   * Indicates whether this grammar asks for the positions of the items of a
   * compound literal which is a computed value, which this class then keeps as
   * it reads and gives to {@link #_impl_construct}. Asked once, as the
   * instance is constructed, so it must depend on nothing the subclass sets
   * up. A grammar which admits no parts leaves this unimplemented: this
   * default returns `false`, and nothing is kept.
   *
   * @returns {boolean} `true` iff the grammar asks for item positions.
   */
  _impl_wantsItemPositions() {
    return false;
  }

  /**
   * Indicates whether this grammar has forms beginning with `{` at a value
   * position which are not records, which this class then asks about (see
   * {@link #_impl_parseBraceAt}). Asked once, as the instance is
   * constructed, so it must depend on nothing the subclass sets up. A
   * grammar with none leaves this unimplemented: this default returns
   * `false`, and a `{` always begins a record.
   *
   * @returns {boolean} `true` iff the grammar has such forms.
   */
  _impl_wantsBraceForms() {
    return false;
  }

  /**
   * Indicates whether this grammar has the form `#hash[<tag>: <blob>]`, whose
   * parts are read as those of a `quant` are, but for what comes after the
   * `:`, which {@link #_impl_parseSecond} reads. Asked once, as the instance
   * is constructed, so it must depend on nothing the subclass sets up. A
   * grammar with no such form leaves this unimplemented: this default returns
   * `false`, and `#hash` begins a pickle.
   *
   * @returns {boolean} `true` iff the grammar has the form.
   */
  _impl_wantsHashForm() {
    return false;
  }

  //
  // Instance members
  //

  /**
   * Parses one value, consuming its tokens. In a grammar which admits parts,
   * the result is a computed value (see {@link #_impl_construct}) if the
   * value is a compound literal with parts inside it.
   *
   * @returns {BaseFabricValue|object} The value, or the computed value.
   */
  parseValue() {
    return this.#valueFrom(this._prot_next());
  }

  /**
   * Consumes the `:` of a format prefix, if the given just-read word token is
   * one: a word immediately followed by `:` (no whitespace between) at the
   * top level is a format prefix, whatever the word. The caller decides what
   * to do with it (FVAL1 recognizes only `fval1:`; an expression takes
   * none).
   *
   * @param {object} token The word token just read, which the stream is
   *   just past.
   * @returns {?string} The prefix as written, colon included, or `null` if
   *   the word is not one (in which case nothing is consumed).
   */
  _prot_consumeFormatPrefix(token) {
    // The character right after the word settles most cases without reading
    // the next token, which may not have arrived yet when the word ends a
    // line.
    if (this._prot_stream.peek() !== ':') {
      return null;
    }

    const colon    = this._prot_peek();
    const adjacent = colon.isPunctuation(':')
      && (colon.position === (token.position + token.text.length));

    if (!adjacent) {
      return null;
    }

    this._prot_next(); // The `:`.

    return `${token.text}:`;
  }

  /**
   * Parses one value whose first token has been read, consuming the rest of
   * its tokens. This is {@link #parseValue} for a subclass which has already
   * read the first token to decide what it is looking at. Like
   * {@link #parseValue}, it takes the value to be outside every delimiter:
   * a first token which is a closing delimiter is reported as unmatched. A
   * subclass which reads a value inside a delimiter of its own reports a
   * closing delimiter there itself.
   *
   * @param {object} token The first token.
   * @returns {BaseFabricValue|object} The value, or the computed value.
   */
  _prot_valueFrom(token) {
    return this.#valueFrom(token);
  }

  /**
   * Indicates whether the given word is next in the stream, as the word of a
   * form which a `#` begins: with the stream right after the `#`, the word
   * is there, and is the whole of the tag that would be read there (so
   * neither a word character, nor a `@`, nor a `.` and a word character
   * follows it). Consumes nothing. We look at the stream itself rather than
   * at the next token, which a form other than a pickle would never use.
   *
   * @param {string} word The word.
   * @returns {boolean} `true` iff it is next.
   */
  _prot_wordFormAhead(word) {
    const stream = this._prot_stream;

    if (!stream.startsWith(word)) {
      return false;
    }

    const after = stream.peek(word.length);

    return !BaseValueParser.#WORD_CHAR_REGEX.test(after) && (after !== '@')
      && ((after !== '.')
        || !BaseValueParser.#WORD_CHAR_REGEX.test(
          stream.peek(word.length + 1)));
  }

  /**
   * Parses one value whose first token has been read, consuming the rest of
   * its tokens. At a value position of a compound literal, a part (see
   * {@link #_impl_parsePart}) is admitted in its place.
   *
   * We read containers in a loop over a stack of `ValueFrame`s, one per open
   * container, so that the depth of what is read is bounded by memory, not by
   * the engine's call stack. Each step either finishes a value, which goes to
   * the innermost open container (or is the result, when none is open), or
   * opens a container, whose first value the next step reads. The loop counts
   * levels as containers open (see `ValueFrame`'s `depth`) and throws a syntax
   * error for one past `FormatLimits.MAX_DEPTH` at its opening token. The
   * concrete grammar reads a part, and any value it reads is read by a loop of
   * its own, whose count starts again from zero.
   *
   * @param {Token} token The first token.
   * @param {?string} [position] The value position (as
   *   {@link #_impl_parsePart} names them), if this is one.
   * @returns {BaseFabricValue|object} The value, the computed value, or the
   *   part.
   */
  #valueFrom(token, position = null) {
    /** @type {Array<ValueFrame>} */
    const stack = [];

    for (;;) {
      let result = this.#begin(token, position, stack);

      while (result !== BaseValueParser.#PARSE_VALUE) {
        if (stack.length === 0) {
          return result;
        }

        result = this.#feed(stack[stack.length - 1], result, stack);
      }

      // The next step parses a value for the innermost frame, whose token
      // records where the value starts.
      const top = stack[stack.length - 1];

      token    = /** @type {Token} */ (top.token);
      position = top.position;
    }
  }

  /**
   * Helper for {@link #valueFrom}, which begins a value at its first token:
   * reads a value that is a single token, or a digits form, whole, and opens a
   * container, reading it whole if it is empty and otherwise pushing it. At an
   * array element, a punctuation token that begins no value may begin a spread
   * entry instead (see {@link #_impl_parseSpread}); and at a value position, a
   * word other than the reserved ones, a `(`, or another punctuation token
   * that begins no value may begin what the grammar admits there (see
   * {@link #_impl_parseAtValuePosition}).
   *
   * @param {Token} token The first token.
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The value, the computed value, or the part; or
   *   {@link #PARSE_VALUE} if a container opened and the next step parses a
   *   value for it.
   */
  #begin(token, position, stack) {
    const leaf = BaseValueParser.#leafFrom(token);

    if (leaf !== null) {
      return leaf;
    } else if (token.kind === 'punctuation') {
      switch (token.text) {
        case '[': {
          return this.#beginArray(token, stack);
        }

        case '{': {
          if (this.#braceForms && (position !== null)) {
            const parsed = this._impl_parseBraceAt(token, position);

            if (parsed !== null) {
              this.#nonValueCount++;
              return parsed;
            }
          }

          return this.#beginRecord(token, stack);
        }

        case '#': {
          if (BaseValueParser.#isDigit(this._prot_stream.peek())) {
            return this.#parseHexFormRest();
          }

          if (position !== null) {
            const parsed = this._impl_parseHashFormAt(token, position);

            if (parsed !== null) {
              this.#nonValueCount++;
              return parsed;
            }
          }

          if (BaseValueParser.messageAhead(this._prot_stream)) {
            return this.#beginMessage(token, stack);
          }

          const parseRest = this.#wordFormHere();

          return (parseRest === null)
            ? this.#beginPickle(token, stack)
            : parseRest(this, token);
        }

        case '(': {
          return this.#atValuePositionOr(token, position, 'a value');
        }
      }

      if (position === 'element') {
        const spread = this.#spreadAt(token, 'array');

        if (spread !== null) {
          return spread;
        }
      }

      const parsed = this.#atValuePosition(token, position);

      if (parsed !== null) {
        return parsed;
      }
    } else if (token.kind === 'word') {
      // A word which is not one of the reserved ones.
      const parsed = this.#atValuePosition(token, position);

      if (parsed === null) {
        throw FlanSyntaxError.unexpectedWord(token.text, token.location);
      }

      return parsed;
    } else if (token.kind !== 'end') {
      // A token of a kind this grammar does not make, which a subclass's
      // tokenizer does (a template's opener, in Flan's): the subclass's, at
      // a value position.
      const parsed = this.#atValuePosition(token, position);

      if (parsed !== null) {
        return parsed;
      }
    }

    if ((stack.length === 0) && (position === null) && token.isCloser()) {
      // A closing delimiter where a value would begin, outside every
      // container and every value position: nothing is open.
      throw FlanSyntaxError.unmatchedCloser(token.text, token.location);
    }

    throw this._prot_mismatch(token, 'a value');
  }

  /**
   * Helper for {@link #valueFrom}, which gives a finished value to the
   * innermost open container.
   *
   * @param {ValueFrame} frame The innermost open container.
   * @param {*} value The value, computed value, or part.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} What the container then yields: the container itself,
   *   finished, or {@link #PARSE_VALUE}.
   */
  #feed(frame, value, stack) {
    switch (frame.kind) {
      case 'array': {
        return this.#arrayFeed(frame, value, stack);
      }

      case 'record': {
        return this.#recordFeed(frame, value, stack);
      }

      case 'message': {
        return this.#messageFeed(frame, value, stack);
      }

      default: {
        return this.#payloadFeed(frame, value, stack);
      }
    }
  }

  /**
   * Gets the depth of a container (an array, a record, a pickle, or a
   * message) about to open inside the innermost open one, if any, throwing a
   * syntax error if it would be deeper than `FormatLimits.MAX_DEPTH`. It is
   * one level deeper than the container it is in.
   *
   * @param {Token} open The container's opening token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {number} The depth.
   * @throws {FlanSyntaxError} Thrown if it is too deep.
   */
  #depthOf(open, stack) {
    if (stack.length === 0) {
      return 1;
    }

    const outer = stack[stack.length - 1];

    if (outer.depth === FormatLimits.MAX_DEPTH) {
      throw FlanSyntaxError.nestingTooDeep(
        FormatLimits.MAX_DEPTH, open.location);
    }

    return outer.depth + 1;
  }

  /**
   * Parses what the grammar admits at a value position, beginning with the
   * given token, if anything (see {@link #_impl_parseAtValuePosition}),
   * counting it.
   *
   * @param {Token} token The token, just read.
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @returns {?object} What the grammar makes of it, or `null` if it admits
   *   nothing there.
   */
  #atValuePosition(token, position) {
    if (position === null) {
      return null;
    }

    const parsed = this._impl_parseAtValuePosition(token, position);

    if (parsed !== null) {
      this.#nonValueCount++;
    }

    return parsed;
  }

  /**
   * Parses what the grammar admits at a value position, beginning with the
   * given token (see {@link #_impl_parseAtValuePosition}); or, if it admits
   * nothing there, throws the syntax error the token is.
   *
   * @param {Token} token The token, just read.
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @param {string} what What is required in its place, for the error.
   * @returns {object} What the grammar makes of it.
   */
  #atValuePositionOr(token, position, what) {
    const parsed = this.#atValuePosition(token, position);

    if (parsed === null) {
      throw this._prot_mismatch(token, what);
    }

    return parsed;
  }

  /**
   * Continues a value at an array element or a record value, given the token
   * after it, which is neither a `,` nor the closing bracket, if the grammar
   * admits that (see {@link #_impl_continueValue}), counting what it makes;
   * or, if not, throws the syntax error the token is.
   *
   * @param {*} value The value.
   * @param {number} start The position of the value's first token.
   * @param {number} end The position just past the value's last token.
   * @param {string} position The position: `element` or `recordValue`.
   * @param {Token} token The token after the value, just read.
   * @param {string} what What is required in its place, for the error.
   * @returns {object} What the grammar makes of the value and what follows
   *   it.
   */
  #continueOr(value, start, end, position, token, what) {
    const continued = this._impl_continueValue(value, start, end, position);

    if (continued === null) {
      throw this._prot_mismatch(token, what);
    }

    this.#nonValueCount++;

    return continued;
  }

  /**
   * Makes the frame for a container about to open: a `PositionedFrame` if
   * the grammar asks for item positions, and else a plain `ValueFrame`.
   *
   * @param {string} kind What is opening; see `ValueFrame`.
   * @param {number} depth The nesting depth; see `ValueFrame`.
   * @param {Token} open The container's opening token.
   * @returns {ValueFrame} The frame.
   */
  #newFrame(kind, depth, open) {
    return this.#itemPositions
      ? new PositionedFrame(kind, depth, open.position)
      : new ValueFrame(kind, depth);
  }

  /**
   * Notes the position of an item of an open array, when the grammar asks
   * for item positions (see {@link #notePosition}); and, for a run of holes
   * whose count is a number, the position of the count as well (see
   * {@link #countStart}).
   *
   * @param {ValueFrame} frame The array, a `PositionedFrame`.
   * @param {*} item The item.
   * @param {number} start The position of its first token.
   * @param {number} end The position just past its last token.
   */
  #noteItem(frame, item, start, end) {
    this.#notePosition(frame, start, end);

    if (typeof item === 'number') {
      /** @type {PositionedFrame} */ (frame).counts.push(
        this.#countStart, this.#countEnd);
    }
  }

  /**
   * Notes the position of an item of an open container, when the grammar
   * asks for item positions: from its first token through its last. An item
   * may go on past the value it begins with (see {@link #continueOr}), which
   * only the token after that value tells, so its end is given.
   *
   * @param {ValueFrame} frame The container, a `PositionedFrame`.
   * @param {number} start The position of the item's first token.
   * @param {number} [end] The position just past its last token; the stream's
   *   current position by default.
   */
  #notePosition(frame, start, end = this._prot_stream.position) {
    /** @type {PositionedFrame} */ (frame).spans.push(start, end);
  }

  /**
   * Parses a part at a key position, after its `(`, if the grammar admits
   * one there (see {@link #_impl_parsePart}), counting it.
   *
   * @param {?string} position The key position, or `null` if this is not
   *   one.
   * @returns {?object} The part, or `null` if none is admitted.
   */
  #partAt(position) {
    if (position === null) {
      return null;
    }

    const part = this._impl_parsePart(position);

    if (part !== null) {
      this.#nonValueCount++;
    }

    return part;
  }

  /**
   * Gets the positions of a container to give {@link #_impl_construct},
   * when the grammar asks for them: the container's own, through the stream's
   * current position, just past its closing token, and its items'.
   *
   * @param {ValueFrame} frame The container.
   * @returns {?{ start: number, end: number, items: Array<number>,
   *   counts: Array<number>, keys: Array<number> }} The positions, or `null`
   *   if the grammar does not ask for them.
   */
  #positionsOf(frame) {
    if (!this.#itemPositions) {
      return null;
    }

    const { start, spans, counts, keys } =
      /** @type {PositionedFrame} */ (frame);

    return {
      start, end: this._prot_stream.position, items: spans, counts, keys
    };
  }

  /**
   * Parses a part at a key position, given the token just read there: if
   * it is a `(` and the grammar admits a part there, the part it begins;
   * otherwise, throws the syntax error the token is.
   *
   * @param {?string} position The key position, or `null` if this is not
   *   one.
   * @param {Token} open The token.
   * @param {string} what What is required in its place, for the error.
   * @returns {object} The part.
   */
  #partOrMismatch(position, open, what) {
    const part = open.isPunctuation('(') ? this.#partAt(position) : null;

    if (part === null) {
      throw this._prot_mismatch(open, what);
    }

    return part;
  }

  /**
   * Begins an array, after its `[`: read whole if it is empty, and otherwise
   * opened, wanting its first element.
   *
   * @param {Token} open The `[` token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The empty array, or {@link #PARSE_VALUE}.
   */
  #beginArray(open, stack) {
    const depth = this.#depthOf(open, stack);
    const token = this._prot_next();

    if (token.isPunctuation(']')) {
      return new FabricArray.Builder().build();
    }

    const frame = this.#newFrame('array', depth, open);

    if (this.#itemPositions) {
      // Each item as written, with no runs of holes merged, so that each has
      // its own position; the array is built from them at its close if it
      // turns out to hold no part.
      frame.items = [];
    } else {
      frame.builder = new FabricArray.Builder();
    }

    stack.push(frame);

    return this.#arrayItemAt(frame, token, stack);
  }

  /**
   * Adds an item to an open array: a value, a run of holes (its count), a
   * part, or a computed value. The array so far is a `FabricArray.Builder`
   * until its first part or computed value, and from then on the items, as
   * {@link #_impl_construct} takes them.
   *
   * @param {ValueFrame} frame The array.
   * @param {*} item The item.
   * @param {Token} token The item's first token.
   * @throws {FlanSyntaxError} Thrown if the array is then sure to be too long.
   */
  #arrayAdd(frame, item, token) {
    if (typeof item === 'number') {
      frame.length += item;
    } else if (item instanceof BaseFabricValue) {
      frame.length++;
    } else {
      frame.length += this._impl_leastLengthOf(item);
    }

    if (frame.length > FabricArray.MAX_LENGTH) {
      throw FlanSyntaxError.arrayTooLong(
        FabricArray.MAX_LENGTH, token.location);
    }

    if (frame.items !== null) {
      frame.items.push(item);
      return;
    }

    // No part yet, so the array so far is in the builder.
    const builder = /** @type {ArrayBuilder} */ (frame.builder);

    if (typeof item === 'number') {
      builder.addHoles(item);
    } else if (item instanceof BaseFabricValue) {
      builder.addElement(item);
    } else {
      // The first part (or computed value): the array is a computed value.
      frame.items = BaseValueParser.#itemsOf(builder.build());
      frame.items.push(item);
    }
  }

  /**
   * Finishes an open array, after its `]`, closing it.
   *
   * @param {ValueFrame} frame The array.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {FabricArray|object} The array value, or the computed value.
   */
  #arrayEnd(frame, stack) {
    stack.pop();

    const items = frame.items;

    if (items === null) {
      return /** @type {ArrayBuilder} */ (frame.builder).build();
    } else if (this.#itemPositions) {
      // The items are kept as written (see `#beginArray()`); with no part
      // among them, the array is a value.
      const array = BaseValueParser.#arrayElseNull(items);

      if (array !== null) {
        return array;
      }
    }

    return this._impl_construct('array', items, this.#positionsOf(frame));
  }

  /**
   * Gives an open array the element just parsed for it, and reads on: the
   * separator, and then any holes, until the next step is to parse another
   * value for the array, or the array is finished.
   *
   * @param {ValueFrame} frame The array.
   * @param {*} item The element: a value, a part, or a computed value.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The array, finished, or {@link #PARSE_VALUE}.
   */
  #arrayFeed(frame, item, stack) {
    if (frame.items !== null) {
      this._impl_checkItemEnd(frame.items, /** @type {Token} */ (frame.token));
    }

    const start     = /** @type {Token} */ (frame.token).position;
    let   end       = this._prot_stream.position;
    let   separator = this._prot_next();

    if (!separator.isPunctuation(',') && !separator.isPunctuation(']')) {
      item = this.#continueOr(
        item, start, end, 'element', separator, '`,` or `]`');
      end       = this._prot_stream.position;
      separator = this._prot_next();
    }

    if (this.#itemPositions) {
      this.#noteItem(frame, item, start, end);
    }

    this.#arrayAdd(frame, item, /** @type {Token} */ (frame.token));

    if (separator.isPunctuation(']')) {
      return this.#arrayEnd(frame, stack);
    } else if (!separator.isPunctuation(',')) {
      throw this._prot_mismatch(separator, '`,` or `]`');
    }

    return this.#arrayItemAt(frame,
      this._prot_afterComma(separator, this._prot_next(), ']'), stack);
  }

  /**
   * Reads an open array's items from the first token of one: each run of holes,
   * and each value that is a single token, with the separator after it, until
   * an item is any other value (which the next step then parses for the array,
   * starting at that token) or the array is finished.
   *
   * @param {ValueFrame} frame The array.
   * @param {Token} token The item's first token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The array, finished, or {@link #PARSE_VALUE}.
   */
  #arrayItemAt(frame, token, stack) {
    for (;;) {
      // Where an item may be a part, it may add nothing to the length.
      if ((frame.length === FabricArray.MAX_LENGTH)
          && (frame.items === null)) {
        throw FlanSyntaxError.arrayTooLong(
          FabricArray.MAX_LENGTH, token.location);
      }

      if (frame.items !== null) {
        this._impl_checkItemStart(frame.items, token);
      }

      let item;
      let end;
      let separator;

      if ((token.kind === 'word') && (token.text === 'hole')) {
        item      = this.#parseHoleRunRest(frame.length);
        end       = this._prot_stream.position;
        separator = this._prot_next();
      } else {
        item = BaseValueParser.#leafFrom(token);

        if (item === null) {
          frame.token    = token;
          frame.position = 'element';
          return BaseValueParser.#PARSE_VALUE;
        }

        end       = this._prot_stream.position;
        separator = this._prot_next();

        if (!separator.isPunctuation(',') && !separator.isPunctuation(']')) {
          item = this.#continueOr(
            item, token.position, end, 'element', separator, '`,` or `]`');
          end       = this._prot_stream.position;
          separator = this._prot_next();
        }
      }

      if (this.#itemPositions) {
        this.#noteItem(frame, item, token.position, end);
      }

      this.#arrayAdd(frame, item, token);

      if (separator.isPunctuation(']')) {
        return this.#arrayEnd(frame, stack);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `]`');
      }

      token = this._prot_afterComma(separator, this._prot_next(), ']');
    }
  }

  /**
   * Makes the error for a record literal, just read through its `}`, which
   * names a key twice: located at the first key which repeats an earlier one.
   * Reading the record kept nothing to locate it; instead, a fresh parser of
   * this one's grammar reads the record's text, which the stream keeps for
   * locating errors, again from its `{`, noting each key's position until one
   * repeats. Reading with minimal errors, the stream keeps no text and the
   * error has no line or column to report, so there is no reading again; nor is
   * there for a record whose text is longer than a string can be, and the error
   * is located at its `{`.
   *
   * @param {Array<Array<*>>} entries The `[key, value]` entries, in order,
   *   with a repeated key among them.
   * @param {number} start The position of the record's `{`.
   * @returns {FlanSyntaxError} The error.
   */
  #duplicateKeyError(entries, start) {
    const stream = this._prot_stream;
    const seen   = new Set();
    let   at     = 0;

    // There is a repeat, so this stops at it.
    while (!seen.has(entries[at][0])) {
      seen.add(entries[at][0]);
      at++;
    }

    const key  = entries[at][0];
    const text = stream.retainedTextFrom(start);

    if (text === null) {
      return FlanSyntaxError.duplicateKey(key, stream.locationAt(start));
    }

    // The text read already, so it reads the same way again (with no parts:
    // the record is a literal).
    const Parser = /** @type {new (source: string) => BaseValueParser} */
      (this.constructor);
    const offset = new Parser(text).#repeatedKeyOffset();

    return FlanSyntaxError.duplicateKey(
      key, stream.locationAt(start + offset));
  }

  /**
   * Adds to a digits form's content as many whole runs of digits as the
   * stream has buffered, read as one token by the base's tokenizer (see
   * `nextRuns()` of `HexTokenizer` and `Base64UrlTokenizer`), if there are
   * any, and if they would not make the digits too long; otherwise reads
   * nothing, leaving the runs to be read a token at a time, which finds the
   * run that passes the limit.
   *
   * @param {HexTokenizer|Base64UrlTokenizer} tokenizer The base's tokenizer.
   * @param {HexPayload|Base64UrlPayload} payload The digits so far.
   * @returns {boolean} `true` if runs were added.
   */
  #addRuns(tokenizer, payload) {
    const mark  = this._prot_stream.mark();
    const token = tokenizer.nextRuns();

    if ((token === null)
        || ((payload.digitCount + token.text.length) > StringUtil.MAX_LENGTH)) {
      mark.reset();
      return false;
    }

    mark.release();
    payload.addRuns(token.text);

    return true;
  }

  /**
   * Makes the error for a `#` which a decimal digit follows, where the base
   * `0x` is not: an invalid tag, naming the run of word characters after the
   * `#`, and consuming it.
   *
   * @returns {FlanSyntaxError} The error.
   */
  #noBaseError() {
    const location = this._prot_location();
    const mark     = this._prot_mark();

    this._prot_stream.skipRun(BaseValueParser.#BASE_RUN_REGEX);

    return FlanSyntaxError.invalidTag(mark.textSince(), location);
  }

  /**
   * Parses the hex digits of a digits form, after the `[` and any tag and
   * its `:`, through and including the `]`: runs of digits with whitespace
   * and comments between, taken together, and decoded run by run (see
   * {@link HexPayload}).
   *
   * @param {?Token} lead The first token of the digits, if it has been read
   *   already, or `null` if not.
   * @returns {FabricBlob} The bytes.
   */
  #parseHexDigits(lead) {
    const payload = new HexPayload();
    let   token   = lead;
    let   first   = null; // The first digits token, for errors.
    let   runs    = 0;    // How many runs have been read a token at a time.

    for (;; token = null) {
      if (token === null) {
        if ((runs >= BaseValueParser.#RUNS_BEFORE_BULK)
            && this.#addRuns(this.#hexTokenizer, payload)) {
          continue;
        }

        token = this.#hexTokenizer.next();
      }

      if (token.isPunctuation(']')) {
        break;
      } else if (token.kind !== 'hexRun') {
        throw this._prot_mismatch(token, BaseValueParser.#HEX_DIGITS_WHAT);
      }

      const run = token.text;

      first ??= token;
      runs++;

      // We check a run that would make the digits too long for what else is
      // wrong with it, rather than adding it.
      if ((payload.digitCount + run.length) > StringUtil.MAX_LENGTH) {
        if (!BaseValueParser.#HEX_DIGITS_REGEX.test(run)) {
          throw FlanSyntaxError.invalidHexDigits(run, token.location);
        }
        BaseValueParser.#checkPayloadLength(
          payload.digitCount + run.length, token);
      } else if (!payload.add(run)) {
        throw FlanSyntaxError.invalidHexDigits(run, token.location);
      }
    }

    if (payload.hasDigitOver) {
      // There are digits, so there is a first token.
      throw FlanSyntaxError.oddHexDigits(
        payload.digits, /** @type {Token} */ (first).location);
    }

    // The payload's buffer is its own, and the payload is used no further.
    return FabricBlob._unsafe_adoptBuffer(payload.bytes);
  }

  /**
   * Parses the base64 digits of a digits form, after the `[` and any tag and
   * its `:`, through and including the `]`: runs of digits with whitespace
   * and comments between, taken together and validated as one base64url
   * text, and decoded run by run (see {@link Base64UrlPayload}).
   *
   * @param {?Token} lead The first token of the digits, if it has been read
   *   already, or `null` if not.
   * @returns {FabricBlob} The bytes.
   */
  #parseBase64Digits(lead) {
    const payload = new Base64UrlPayload();
    let   token   = lead;
    let   first   = null; // The first digits token, for errors.
    let   runs    = 0;    // How many runs have been read a token at a time.

    for (;; token = null) {
      if (token === null) {
        if ((runs >= BaseValueParser.#RUNS_BEFORE_BULK) && payload.isDecoding
            && this.#addRuns(this.#base64UrlTokenizer, payload)) {
          continue;
        }

        token = this.#base64UrlTokenizer.next();
      }

      if (token.isPunctuation(']')) {
        break;
      } else if (token.kind !== 'base64url') {
        throw this._prot_mismatch(token, BaseValueParser.#BASE64_DIGITS_WHAT);
      }

      first ??= token;
      runs++;
      BaseValueParser.#checkPayloadLength(
        payload.digitCount + token.text.length, token);
      payload.add(token.text);
    }

    if (first === null) {
      return new FabricBlob(new Uint8Array(0));
    }

    // Recognition rules, in this order: a standard-base64 character, then
    // padding, then the length, then canonical form. The runs can contain
    // nothing else, since the tokenizer scans exactly the base64url alphabet
    // plus `+`, `/`, and `=`. There are digits, so there is a first token,
    // which locates any problem.
    const standard = payload.standardCharacter;

    if (standard !== null) {
      throw FlanSyntaxError.base64PayloadStandardCharacter(
        standard, first.location);
    } else if (payload.padded) {
      throw FlanSyntaxError.base64PayloadPadded(first.location);
    }

    switch (payload.problem) {
      case null: {
        break;
      }

      case 'badLength': {
        throw FlanSyntaxError.base64PayloadBadLength(first.location);
      }

      default: {
        throw FlanSyntaxError.base64PayloadNonCanonical(first.location);
      }
    }

    // The payload's buffer is its own, and the payload is used no further.
    return FabricBlob._unsafe_adoptBuffer(payload.bytes);
  }

  /**
   * Parses the rest of a digits form in base64, `#base64[<content>]`, after
   * its `#` and the word `base64`, as {@link #parseDigitsFormRest} reads it.
   *
   * @returns {FabricBlob|FabricHash} The value.
   */
  #parseBase64FormRest() {
    return this.#parseDigitsFormRest(false);
  }

  /**
   * Parses the rest of a digits form in hex, `#0x[<content>]`, after its `#`,
   * which a decimal digit follows (a tag never begins with one): the base
   * `0x`, which comes right after the `#`, then the rest as
   * {@link #parseDigitsFormRest} reads it. A `#` and a digit begin no other
   * form, so anything other than `0x` there is an invalid tag.
   *
   * @returns {FabricBlob|FabricHash} The value.
   */
  #parseHexFormRest() {
    const stream = this._prot_stream;

    if (!stream.startsWith('0x')
        || BaseValueParser.#WORD_CHAR_REGEX.test(stream.peek(2))) {
      throw this.#noBaseError();
    }

    stream.advance(2);

    return this.#parseDigitsFormRest(true);
  }

  /**
   * Parses the rest of a digits form, `#<base>[<content>]`, after its base,
   * `0x` (hex) or `base64`: a `blob` value, or a `hash` value if the content
   * begins with a tag and a `:`. Whitespace and comments may come between the
   * base and the `[`. The form is not a container, and does not count as a
   * level of nesting.
   *
   * Telling a hash from bytes takes no more lookahead than one token, and
   * reads no text twice: the content's first token is read by the base's
   * tokenizer (`nextLead()`), whose first run takes in what a tag may have
   * besides. A string is a tag. A run is a tag if a `:` follows it, after
   * any whitespace and comments, and is otherwise the first run of the
   * digits, which are then read on from it. No part is admitted anywhere in
   * the form, in any grammar.
   *
   * @param {boolean} isHex Whether the base is hex, rather than base64.
   * @returns {FabricBlob|FabricHash} The value.
   */
  #parseDigitsFormRest(isHex) {
    const stream = this._prot_stream;

    this._prot_expectPunctuation('[');

    const tokenizer = isHex ? this.#hexTokenizer : this.#base64UrlTokenizer;
    const lead      = tokenizer.nextLead();
    let   tag       = null;

    switch (lead.kind) {
      case 'hexRun':
      case 'base64url':
      case 'tagRun': {
        this._prot_skipWhitespace();

        if (stream.peek() === ':') {
          stream.advance();
          tag = this.#tagFrom(lead, 'hash');
        }
        break;
      }

      case 'string': {
        tag = this.#tagFrom(lead, 'hash');
        this._prot_expectPunctuation(':');
        break;
      }

      default: {
        if (!lead.isPunctuation(']')) {
          throw this._prot_mismatch(lead, isHex
            ? BaseValueParser.#HEX_LEAD_WHAT
            : BaseValueParser.#BASE64_LEAD_WHAT);
        }
        break;
      }
    }

    // The lead is the first token of the digits, unless it was the tag.
    const first = (tag === null) ? lead : null;
    const bytes = isHex
      ? this.#parseHexDigits(first)
      : this.#parseBase64Digits(first);

    this._impl_noteDigitsFormEnd();

    return (tag === null)
      ? bytes
      : new FabricHash(/** @type {FabricSymbol} */ (tag), bytes);
  }

  /**
   * Parses the rest of a `char` value, `#char(<string, symbol, or int>)`, after
   * its `#` and the word: the `(` (after any whitespace and comments), what the
   * grammar admits after that (see {@link #_impl_parseSecond}) or, in a grammar
   * which admits nothing more, a string or a symbol of one code point or an
   * `int` which is one; and the `)`. The form does not count as a level of
   * nesting.
   *
   * @param {Token} hash The `#` token.
   * @returns {FabricChar|object} The value, or the computed value.
   */
  #parseCharRest(hash) {
    const opener = this._prot_next();

    if (opener.isPunctuation('[')) {
      throw FlanSyntaxError.charInBrackets(opener.location);
    } else if (!opener.isPunctuation('(')) {
      throw this._prot_mismatch(opener, '`(`');
    }

    this._prot_skipWhitespace();

    const stream     = this._prot_stream;
    const start      = stream.position;
    const content    =
      this._impl_parseSecond('char', false) ?? this.#charContent();
    const contentEnd = stream.position;

    this._prot_expectPunctuation(')');

    if (content instanceof FabricChar) {
      return content;
    }

    this.#nonValueCount++;

    return this._impl_construct('char', [content], this.#itemPositions
      ? {
        start:  hash.position,
        end:    stream.position,
        items:  [start, contentEnd],
        counts: [],
        keys:   []
      }
      : null);
  }

  /**
   * Parses the content of a `char` in FVAL1: a string or a symbol of one code
   * point, or an `int` which is one.
   *
   * @returns {FabricChar} The `char`.
   */
  #charContent() {
    const token = this._prot_next();

    if ((token.kind === 'string') || (token.kind === 'symbol')) {
      const text   = /** @type {string} */ (token.value);
      const result = FabricChar.fromTextElseNull(text);

      if (result === null) {
        throw FlanSyntaxError.charWrongLength(
          token.kind, FlanText.lengthOf(text), token.location);
      }

      return result;
    } else if (token.kind === 'number') {
      const value = BaseValueParser.#valueFromNumber(token);

      if (value instanceof FabricInt) {
        const result = FabricChar.fromIntElseNull(value.value);

        if (result === null) {
          throw FlanSyntaxError.charOutOfRange(token.text, token.location);
        }

        return result;
      }
    }

    throw this._prot_mismatch(token, 'a string, a symbol, or an `int`');
  }

  /**
   * Parses the rest of a `quant` value, `#quant(<unit>: <number>)`, or of a
   * `hash` value in the form `#hash[<tag>: <blob>]`, after its `#` and the
   * word: the `(` or the `[` (after any whitespace and comments), the unit or
   * the tag, the `:`, what the grammar admits after that (see
   * {@link #_impl_parseSecond}) or, for a `quant` in a grammar which admits
   * nothing more, exactly one number; and the `)` or the `]`. (Brackets are
   * for what holds a sequence, as a hash holds bytes; a `quant` is just its
   * two parts.) The unit or the tag is read as a pickle's tag is, in a tag's
   * place: the concrete grammar checks it ({@link #_impl_checkTag}), or reads
   * the part in its place if it admits one. The form does not count as a level
   * of nesting.
   *
   * @param {Token} hash The `#` token.
   * @param {string} type The type: `quant` or `hash`.
   * @returns {FabricQuant|FabricHash|object} The value, or the computed value.
   */
  #parsePairRest(hash, type) {
    const isQuant = (type === 'quant');
    const opener  = this._prot_next();

    if (isQuant && opener.isPunctuation('[')) {
      throw FlanSyntaxError.quantInBrackets(opener.location);
    } else if (!opener.isPunctuation(isQuant ? '(' : '[')) {
      throw this._prot_mismatch(opener, isQuant ? '`(`' : '`[`');
    }

    const stream     = this._prot_stream;
    const nonValues  = this.#nonValueCount;
    const firstToken = this._prot_nextInTagPlace();
    const first      =
      this.#tagFrom(firstToken, isQuant ? 'quantUnit' : 'hashTag');
    const firstEnd   = stream.position;
    const isComputed = (this.#nonValueCount !== nonValues);

    this._prot_expectPunctuation(':');
    this._prot_skipWhitespace();

    const secondStart = stream.position;
    const second      =
      this._impl_parseSecond(type, isComputed) ?? this.#quantNumber();
    const secondEnd   = stream.position;

    this._prot_expectPunctuation(isQuant ? ')' : ']');

    if (!isComputed && (second instanceof BaseFabricValue)) {
      const tag = /** @type {FabricSymbol} */ (first);

      return isQuant
        ? new FabricQuant(tag, /** @type {FabricInt|FabricFloat} */ (second))
        : new FabricHash(tag, /** @type {FabricBlob} */ (second));
    }

    this.#nonValueCount++;

    return this._impl_construct(type, [first, second], this.#itemPositions
      ? {
        start:  hash.position,
        end:    stream.position,
        items:  [firstToken.position, firstEnd, secondStart, secondEnd],
        counts: [],
        keys:   []
      }
      : null);
  }

  /**
   * Parses the number of a `quant` in FVAL1: an `int` or a `float`, as a
   * number literal or one of the words `infinity` and `nan`.
   *
   * @returns {FabricInt|FabricFloat} The number.
   */
  #quantNumber() {
    const token = this._prot_next();

    if (token.kind === 'number') {
      return BaseValueParser.#valueFromNumber(token);
    } else if ((token.kind === 'word')
        && ((token.text === 'infinity') || (token.text === 'nan'))) {
      return /** @type {FabricFloat} */ (
        BaseValueParser.#valueFromKeywordElseNull(token));
    }

    throw this._prot_mismatch(token, 'a number');
  }

  /**
   * Parses the rest of a run of holes in an array, after its `hole`: nothing
   * more for one hole, or `* <N>` for `N` of them, or `*` and what the
   * grammar admits in the count's place (see
   * {@link #_impl_parseAtValuePosition}).
   *
   * @param {number} length The least that the array's length so far may be,
   *   holes included.
   * @returns {number|object} The count, or what the grammar made of the
   *   count.
   */
  #parseHoleRunRest(length) {
    if (!this._prot_consumePunctuation('*')) {
      if (this.#itemPositions) {
        this.#countStart = -1;
        this.#countEnd   = -1;
      }

      return 1;
    }

    const countToken = this._prot_next();

    if (this.#itemPositions) {
      this.#countStart = countToken.position;
      this.#countEnd   = this._prot_stream.position;
    }

    const count = (countToken.kind === 'number')
      ? ValueTokenizer.numberValueOf(countToken)
      : null;

    if (countToken.kind !== 'number') {
      return this.#atValuePositionOr(countToken, 'holeCount', 'a number');
    } else if (count === null) {
      throw FlanSyntaxError.invalidNumber(
        countToken.text, countToken.location);
    } else if ((typeof count !== 'bigint') || (count <= 0n)) {
      throw FlanSyntaxError.holeCountNotPositive(countToken.location);
    } else if (count > BigInt(FabricArray.MAX_LENGTH - length)) {
      // Compared as `bigint`s, since a count may be of any size.
      throw FlanSyntaxError.arrayTooLong(
        FabricArray.MAX_LENGTH, countToken.location);
    }

    return Number(count);
  }

  /**
   * Begins a pickle, after its `#`: the tag (or a part in its place),
   * which must immediately follow the `#`, and then the payload, which is
   * either in parentheses, `#<tag>(<payload>)` (a value, or what the grammar
   * admits there instead; see {@link #_impl_parseParenthesizedPayload}), or
   * an array or record literal written directly, `#<tag> [...]` or
   * `#<tag> {...}`, with whitespace optional before the `(`, `[`, or `{`.
   *
   * @param {Token} hash The `#` token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The pickle, finished, or {@link #PARSE_VALUE}.
   */
  #beginPickle(hash, stack) {
    const depth = this.#depthOf(hash, stack);

    this.#expectAdjacent(hash, 'a tag');

    const frame = this.#newFrame('pickle', depth, hash);

    const tagToken = this._prot_next();

    frame.nonValues = this.#nonValueCount;
    frame.tag       = this.#tagFrom(tagToken, 'pickle');

    if (this.#itemPositions) {
      this.#notePosition(frame, tagToken.position);
    }

    stack.push(frame);

    return this.#payloadAt(frame, stack);
  }

  /**
   * Begins a message, `#.<name>(<arguments>)`, with the stream right after
   * its `#`: reads the `.`, the name (an identifier or a string literal,
   * which follows the `.` with no whitespace or comment between), and the
   * `(`; then reads the message whole if it has no arguments, and otherwise
   * opens it, wanting its first argument. The message is a level of nesting,
   * and its argument list is another, so that each argument is two levels
   * deeper than the message's container, as the arguments of a message are
   * the elements of an `array` and the values of a `record` within it.
   *
   * Each argument is a positional one, a value, or a keyword one, a keyword
   * (an identifier or a string literal) and `:` and a value, the keyword ones
   * after all the positional ones. A message is read only of values: a
   * grammar which admits parts reads a message itself where one could hold
   * them (see {@link #_impl_parseHashFormAt}).
   *
   * @param {Token} hash The `#` token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The message, finished, or {@link #PARSE_VALUE}.
   */
  #beginMessage(hash, stack) {
    const depth  = this.#depthOf(hash, stack);
    const stream = this._prot_stream;

    stream.advance(1); // The `.`.
    this.#expectAdjacent(hash, 'a message name', 1);

    const name = this.#messageNameFrom(this._prot_next());
    const open = this._prot_expectPunctuation('(');

    if (depth === FormatLimits.MAX_DEPTH) {
      // The argument list is a level of its own.
      throw FlanSyntaxError.nestingTooDeep(
        FormatLimits.MAX_DEPTH, open.location);
    }

    const token = this._prot_next();
    const frame = this.#newFrame('message', depth + 1, hash);

    frame.name     = name;
    frame.builder  = new FabricArray.Builder();
    frame.entries  = [];
    frame.keywords = new Set();

    if (token.isPunctuation(')')) {
      return this.#messageEnd(frame, stack, false);
    }

    stack.push(frame);

    return this.#messageArgAt(frame, token, stack);
  }

  /**
   * Reads an open message's arguments from the first token of one: each
   * argument whose value is a single token, with the separator after it,
   * until an argument's value is any other value (which the next step then
   * parses for the message, starting at its first token) or the message is
   * finished. An argument is a keyword one when its first token is an
   * identifier or a string literal and a `:` follows it.
   *
   * @param {ValueFrame} frame The message.
   * @param {Token} token The argument's first token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The message, finished, or {@link #PARSE_VALUE}.
   */
  #messageArgAt(frame, token, stack) {
    const entries = /** @type {Array<*>} */ (frame.entries);
    const keys    = /** @type {Set<string>} */ (frame.keywords);

    for (;;) {
      let first = token;
      let key   = null;

      if (((token.kind === 'word') || (token.kind === 'string'))
          && this._prot_peek().isPunctuation(':')) {
        key = this.#messageNameFrom(token);

        if (keys.has(key)) {
          throw FlanSyntaxError.keywordArgTwice(key, token.location);
        }

        keys.add(key);
        this._prot_next(); // The `:`.
        first = this._prot_next();
      } else if (entries.length !== 0) {
        throw FlanSyntaxError.positionalAfterKeyword(token.location);
      }

      const leaf = BaseValueParser.#leafFrom(first);

      if (leaf === null) {
        frame.key   = key;
        frame.token = first;
        return BaseValueParser.#PARSE_VALUE;
      } else if (key === null) {
        /** @type {ArrayBuilder} */ (frame.builder).addElement(leaf);
      } else {
        entries.push([key, leaf]);
      }

      const separator = this._prot_next();

      if (separator.isPunctuation(')')) {
        return this.#messageEnd(frame, stack, true);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `)`');
      }

      token = this._prot_afterComma(separator, this._prot_next(), ')');
    }
  }

  /**
   * Finishes a message, after its `)`, closing it if it is open.
   *
   * @param {ValueFrame} frame The message.
   * @param {Array<ValueFrame>} stack The open containers.
   * @param {boolean} pushed Whether the message is open (on the stack).
   * @returns {FabricMessage} The message.
   */
  #messageEnd(frame, stack, pushed) {
    if (pushed) {
      stack.pop();
    }

    const entries  = /** @type {Array<Array<*>>} */ (frame.entries);
    const keywords = (entries.length === 0)
      ? BaseValueParser.#NO_KEYWORDS
      : new FabricRecord(entries);

    return new FabricMessage(
      new FabricSymbol(/** @type {string} */ (frame.name)),
      /** @type {ArrayBuilder} */ (frame.builder).build(), keywords);
  }

  /**
   * Gives an open message the value just parsed for one of its arguments,
   * and reads on: the separator, and then either the next argument or the
   * message's end.
   *
   * @param {ValueFrame} frame The message.
   * @param {*} value The value.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The message, finished, or {@link #PARSE_VALUE}.
   */
  #messageFeed(frame, value, stack) {
    if (frame.key === null) {
      /** @type {ArrayBuilder} */ (frame.builder).addElement(value);
    } else {
      /** @type {Array<*>} */ (frame.entries).push([frame.key, value]);
    }

    const separator = this._prot_next();

    if (separator.isPunctuation(')')) {
      return this.#messageEnd(frame, stack, true);
    } else if (!separator.isPunctuation(',')) {
      throw this._prot_mismatch(separator, '`,` or `)`');
    }

    return this.#messageArgAt(frame,
      this._prot_afterComma(separator, this._prot_next(), ')'), stack);
  }

  /**
   * Interprets a token as the name of a message or one of its keywords: an
   * identifier, a reserved word included, or a string literal, whose text is
   * the name.
   *
   * @param {Token} token The token.
   * @returns {string} The name.
   */
  #messageNameFrom(token) {
    switch (token.kind) {
      case 'word': {
        if (!(token.isIdentifier || IdentifierUtil.isIdentifier(token.text))) {
          throw FlanSyntaxError.notIdentifier(token.text, token.location);
        }
        return token.text;
      }

      case 'string': {
        return BaseValueParser.#symbolText(token.value, token);
      }

      default: {
        throw this._prot_mismatch(token, 'an identifier or a string');
      }
    }
  }

  /**
   * Finds the form other than a pickle that a `#` begins, if any, with the
   * stream right after the `#`: one of {@link #WORD_FORMS}, whose word is
   * there, and is the whole of the tag that would be read there (so neither
   * a word character, nor a `@`, nor a `.` and a word character follows it).
   * `hash` begins one only in a grammar which has the form (see
   * {@link #_impl_wantsHashForm}). If there is one, consumes the word. We look
   * at the stream itself rather than at the next token, which a form other than
   * a pickle would never use.
   *
   * @returns {?WordFormParser} Function that parses the rest of the form,
   *   or `null` if the `#` begins no such form.
   */
  #wordFormHere() {
    for (const [word, parseRest] of BaseValueParser.#WORD_FORMS) {
      if (this._prot_wordFormAhead(word)
          && ((word !== 'hash') || this.#hashForm)) {
        this._prot_stream.advance(word.length);
        return parseRest;
      }
    }

    return null;
  }

  /**
   * Checks that the token after a marker (a pickle's `#`, or a message's
   * `#.`) begins right after it, with no whitespace or comment between, or
   * throws the `Expected` error for what must follow, located just past the
   * marker.
   *
   * @param {Token} marker The marker token.
   * @param {string} what What must follow, for the error.
   * @param {number} [extra] How many characters the marker takes past its
   *   token, read from the stream itself (the `.` of a message's `#.`).
   */
  #expectAdjacent(marker, what, extra = 0) {
    const position = marker.position + marker.text.length + extra;

    if (this._prot_peek().position !== position) {
      throw FlanSyntaxError.expected(
        what, this._prot_stream.locationAt(position));
    }
  }

  /**
   * Reads the start of a pickle's payload, after the tag: either in
   * parentheses, `(<payload>)` (a value, or what the grammar admits there
   * instead; see {@link #_impl_parseParenthesizedPayload}), or an array or
   * record literal written directly, with whitespace optional before the
   * `(`, `[`, or `{`.
   *
   * @param {ValueFrame} frame The pickle.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The pickle, finished (when the grammar admitted what is in
   *   the parentheses), or {@link #PARSE_VALUE}.
   */
  #payloadAt(frame, stack) {
    const open = this._prot_next();

    if (open.isPunctuation('[') || open.isPunctuation('{')) {
      frame.token = open;
      return BaseValueParser.#PARSE_VALUE;
    } else if (!open.isPunctuation('(')) {
      throw this._prot_mismatch(open, '`(`, `[`, or `{`');
    }

    const admitted = this._impl_parseParenthesizedPayload(
      () => this.#nonValueCount !== frame.nonValues);

    if (admitted !== null) {
      if (!(admitted instanceof BaseFabricValue)) {
        this.#nonValueCount++;
      }

      if (this.#itemPositions) {
        this.#notePosition(frame, open.position);
      }

      return this.#payloadEnd(frame, admitted, stack);
    }

    frame.closeParen = true;
    frame.token      = this._prot_next();
    return BaseValueParser.#PARSE_VALUE;
  }

  /**
   * Finishes a pickle, given its payload, closing it.
   *
   * @param {ValueFrame} frame The pickle.
   * @param {*} payload The payload: a value, a part, or a computed value.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {BaseFabricValue|object} The value, or the computed value.
   */
  #payloadEnd(frame, payload, stack) {
    stack.pop();

    return (this.#nonValueCount === frame.nonValues)
      ? new FabricPickle(
        /** @type {FabricSymbol} */ (frame.tag),
        /** @type {BaseFabricValue} */ (payload))
      : this._impl_construct(
        'pickle', [frame.tag, payload], this.#positionsOf(frame));
  }

  /**
   * Gives an open pickle the payload just parsed for it, after which only
   * the `)` of a payload in parentheses remains.
   *
   * @param {ValueFrame} frame The pickle.
   * @param {*} payload The payload: a value, a part, or a computed value.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {BaseFabricValue|object} The value, or the computed value.
   */
  #payloadFeed(frame, payload, stack) {
    if (this.#itemPositions) {
      this.#notePosition(frame, /** @type {Token} */ (frame.token).position);
    }

    if (frame.closeParen) {
      this._prot_expectPunctuation(')');
    }

    return this.#payloadEnd(frame, payload, stack);
  }

  /**
   * Begins a record, after its `{`: read whole if it is empty, and otherwise
   * opened, wanting its first value. A record literal may not name a key
   * twice; we check that once the closing `}` is read. For a computed value,
   * the concrete grammar does so (see {@link #_impl_construct}). For a
   * literal, the check costs nothing more than building the record: a repeat
   * shows as a record with fewer properties than were written, and only then
   * do we locate the repeat (see {@link #duplicateKeyError}).
   *
   * @param {Token} open The `{` token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The empty record, or {@link #PARSE_VALUE}.
   */
  #beginRecord(open, stack) {
    const depth     = this.#depthOf(open, stack);
    const nonValues = this.#nonValueCount;
    const token     = this._prot_nextInTagPlace();

    if (token.isPunctuation('}')) {
      return new FabricRecord([]);
    }

    const frame = this.#newFrame('record', depth, open);

    frame.nonValues = nonValues;
    frame.entries   = [];
    frame.open      = open;
    stack.push(frame);

    return this.#recordEntryAt(frame, token, stack);
  }

  /**
   * Finishes an open record, after its `}`, closing it.
   *
   * @param {ValueFrame} frame The record.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {FabricRecord|object} The record value, or the computed value.
   */
  #recordEnd(frame, stack) {
    const entries = /** @type {Array<*>} */ (frame.entries);

    stack.pop();

    if (this.#nonValueCount !== frame.nonValues) {
      return this._impl_construct('record', entries, this.#positionsOf(frame));
    }

    const record = new FabricRecord(entries);

    if (record.size !== entries.length) {
      // The record kept fewer properties than were written.
      throw this.#duplicateKeyError(
        entries, /** @type {Token} */ (frame.open).position);
    }

    return record;
  }

  /**
   * Reads an open record's entries from the first token of one: a spread
   * entry, if the grammar admits one there (see {@link #_impl_parseSpread}),
   * or else its key (or a part in the key's place) and `:`, and then, for each
   * spread entry and each entry whose value is a single token (or `delete`,
   * if the grammar admits it there; see {@link #_impl_deleteEntry}), the
   * entry and the separator after it, until an entry's value is any other
   * value (which the next step then parses for the record, starting at its
   * first token) or the record is finished.
   *
   * @param {ValueFrame} frame The record.
   * @param {Token} token The key's token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The record or computed value, finished, or
   *   {@link #PARSE_VALUE}.
   */
  #recordEntryAt(frame, token, stack) {
    const entries = /** @type {Array<*>} */ (frame.entries);

    for (;;) {
      const spread = (token.kind === 'punctuation')
        ? this.#spreadAt(token, 'record')
        : null;

      const shorthand = ((spread === null) && (token.kind === 'punctuation'))
        ? this.#shorthandAt(frame, token)
        : null;

      let separator;

      if (spread !== null) {
        entries.push(spread);
        separator = this._prot_next();
      } else if (shorthand !== null) {
        entries.push(shorthand);
        separator = this._prot_next();
      } else {
        const key = this.#recordKeyFrom(token);

        if (this.#itemPositions) {
          /** @type {PositionedFrame} */ (frame).keys.push(
            token.position, this._prot_stream.position);
        }

        const colon = this._prot_next();

        if (!colon.isPunctuation(':')) {
          throw this._impl_entryWithoutColon(token, colon)
            ?? this._prot_mismatch(colon, '`:`');
        }

        const first    = this._prot_next();
        const isDelete =
          (first.kind === 'word') && (first.text === BaseValueParser.#DELETE);
        let   leaf     = isDelete
          ? this.#deleteEntryFrom(first)
          : BaseValueParser.#leafFrom(first);

        if (leaf === null) {
          frame.key      = key;
          frame.token    = first;
          frame.position = 'recordValue';
          return BaseValueParser.#PARSE_VALUE;
        }

        let end = this._prot_stream.position;

        separator = this._prot_next();

        if (!isDelete && !separator.isPunctuation(',')
            && !separator.isPunctuation('}')) {
          leaf = this.#continueOr(leaf, first.position, end, 'recordValue',
            separator, '`,` or `}`');
          end       = this._prot_stream.position;
          separator = this._prot_next();
        }

        if (this.#itemPositions) {
          this.#notePosition(frame, first.position, end);
        }

        entries.push([key, leaf]);
      }

      if (separator.isPunctuation('}')) {
        return this.#recordEnd(frame, stack);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `}`');
      }

      token = this._prot_afterComma(
        separator, this._prot_nextInTagPlace(), '}');
    }
  }

  /**
   * Gives an open record the value just parsed for it, and reads on: the
   * separator, and then either the next entry or the record's end.
   *
   * @param {ValueFrame} frame The record.
   * @param {*} value The value: a value, a part, or a computed value.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The record or computed value, finished, or
   *   {@link #PARSE_VALUE}.
   */
  #recordFeed(frame, value, stack) {
    const start     = /** @type {Token} */ (frame.token).position;
    let   end       = this._prot_stream.position;
    let   separator = this._prot_next();

    if (!separator.isPunctuation(',') && !separator.isPunctuation('}')) {
      value = this.#continueOr(
        value, start, end, 'recordValue', separator, '`,` or `}`');
      end       = this._prot_stream.position;
      separator = this._prot_next();
    }

    if (this.#itemPositions) {
      this.#notePosition(frame, start, end);
    }

    /** @type {Array<*>} */ (frame.entries).push([frame.key, value]);

    if (separator.isPunctuation('}')) {
      return this.#recordEnd(frame, stack);
    } else if (!separator.isPunctuation(',')) {
      throw this._prot_mismatch(separator, '`,` or `}`');
    }

    return this.#recordEntryAt(frame,
      this._prot_afterComma(separator, this._prot_nextInTagPlace(), '}'),
      stack);
  }

  /**
   * Reads a record literal which names a key twice, from its `{`, as far as
   * the first key which repeats an earlier one: for {@link
   * #duplicateKeyError}, on a fresh parser over that record's text.
   *
   * @returns {number} The position of that key, in this parser's text.
   */
  #repeatedKeyOffset() {
    const seen = new Set();

    this._prot_next(); // The `{`.

    for (;;) {
      const token = this._prot_nextInTagPlace();
      const key   = this.#recordKeyFrom(token);

      if (seen.has(key)) {
        return token.position;
      }

      seen.add(key);
      this._prot_expectPunctuation(':');
      this.#valueFrom(this._prot_next());
      this._prot_next(); // The `,`, since a repeat is yet to come.
    }
  }

  /**
   * Interprets a token as a record key: a string literal, or an unquoted key (a
   * tag or a minimal whole number, per `@this/util`'s `TagSyntax`, the one
   * predicate the writers quote by too), which yields a string; or a `(`, which
   * yields the part it begins if the grammar admits one. The token was read in
   * a tag's place, so a hierarchical tag is one word. A word the tokenizer
   * flags as an identifier (`Token`'s `isIdentifier`) is a tag, and is taken
   * without testing its text again.
   *
   * @param {object} token The token.
   * @returns {string|object} The key, or the part.
   */
  #recordKeyFrom(token) {
    switch (token.kind) {
      case 'string': {
        // A key is a symbol, so it is held to a symbol's limit.
        return BaseValueParser.#symbolText(token.value, token);
      }

      case 'word':
      case 'number': {
        const text = token.text;
        if (token.isIdentifier) {
          return text;
        } else if (TagSyntax.isUnquotedKey(text)) {
          // A whole number key may be of any length but for a symbol's
          // limit (a key in the tag syntax is short enough by its own).
          return BaseValueParser.#symbolText(text, token);
        }
        throw FlanSyntaxError.invalidRecordKey(text, token.location);
      }

      case 'punctuation': {
        return this.#partOrMismatch('recordKey', token, 'a record key');
      }

      default: {
        throw this._prot_mismatch(token, 'a record key');
      }
    }
  }

  /**
   * Parses a spread entry beginning with the given token, if the grammar
   * admits one (see {@link #_impl_parseSpread}), counting it.
   *
   * @param {Token} token The token, just read at the start of an array
   *   element or a record entry.
   * @param {string} type The type of the literal: `array` or `record`.
   * @returns {?object} The spread entry, or `null` if the token begins none.
   */
  #spreadAt(token, type) {
    const spread = this._impl_parseSpread(token, type);

    if (spread !== null) {
      this.#nonValueCount++;
    }

    return spread;
  }

  /**
   * Interprets a token as a tag, for a pickle, a hash, or a quant's unit,
   * in one of the broad forms: a string literal, or an unquoted tag, one or
   * more identifiers joined by `.` (`a.b.c`) with an optional `@<version>`
   * (at least 1), or anything else the interchange tag syntax (`@this/util`'s
   * `TagSyntax`) admits. Then the concrete grammar checks it
   * ({@link #_impl_checkTag}). Or, but for the tag of a digits form, a `(`,
   * which begins a part in the tag's place if the grammar admits one. Such a
   * hash's unquoted tag
   * is a run of the base's tokenizer (`hexRun`, `base64url`, or `tagRun`),
   * since the first token of a digits form's content is read before it is
   * known to be a tag, and is taken as a `word` would be.
   *
   * @param {Token} token The token.
   * @param {string} kind The kind of tag: `pickle` for a pickle type
   *   tag, `hash` for a hash algorithm tag in a digits form, `hashTag` for one
   *   in the form `#hash[...]`, or `quantUnit` for a quant's unit.
   * @returns {FabricSymbol|object} The tag, or the part.
   */
  #tagFrom(token, kind) {
    const what = (kind === 'quantUnit') ? 'a unit' : 'a tag';
    let   tag;

    switch (token.kind) {
      case 'string': {
        tag = BaseValueParser.#symbolText(token.value, token);
        break;
      }

      case 'word':
      case 'number':
      case 'hexRun':
      case 'base64url':
      case 'tagRun': {
        tag = BaseValueParser.#unquotedTagFrom(token);
        break;
      }

      case 'punctuation': {
        return this.#partOrMismatch(
          BaseValueParser.#TAG_POSITIONS.get(kind) ?? null, token, what);
      }

      default: {
        throw this._prot_mismatch(token, what);
      }
    }

    this._impl_checkTag(tag, token, (kind === 'hashTag') ? 'hash' : kind);

    return new FabricSymbol(tag);
  }

  /**
   * Parses a shorthand record entry beginning with the given token, if the
   * grammar admits one (see {@link #_impl_parseShorthandEntry}), counting
   * it and noting its positions: the whole entry is both its key's and its
   * value's.
   *
   * @param {ValueFrame} frame The record.
   * @param {Token} token The token, just read at the start of the entry.
   * @returns {?[string, *]} The entry, or `null` if the token begins none.
   */
  #shorthandAt(frame, token) {
    const entry = this._impl_parseShorthandEntry(token);

    if (entry === null) {
      return null;
    }

    this.#nonValueCount++;

    if (this.#itemPositions) {
      /** @type {PositionedFrame} */ (frame).keys.push(
        token.position, this._prot_stream.position);
      this.#notePosition(frame, token.position);
    }

    return entry;
  }

  /**
   * Gets what stands for `delete` as the value of a record entry (see
   * {@link #_impl_deleteEntry}), counting it, given the `delete` token.
   *
   * @param {Token} token The `delete` token.
   * @returns {object} What stands for `delete`.
   * @throws {FlanSyntaxError} Thrown if the grammar admits no such
   *   entry.
   */
  #deleteEntryFrom(token) {
    const entry = this._impl_deleteEntry();

    if (entry === null) {
      throw FlanSyntaxError.unexpectedWord(token.text, token.location);
    }

    this.#nonValueCount++;

    return entry;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The words the value syntax reserves: the
   * keyword values (`true`, `false`, `null`, `undefined`, `infinity`, `nan`);
   * `void`, which is not a value (in Flan, it is the expression which
   * produces none); `hole`, which is not a value either: it is an array hole
   * (a run of them `hole * <N>`); and `delete`, which is not a value either:
   * in a grammar which admits it (see {@link #_impl_deleteEntry}), a record
   * entry's value meaning the record is without that key. No other word is a
   * value, and an expression treats any other word as a variable.
   */
  static RESERVED_WORDS = Object.freeze([
    'true', 'false', 'null', 'undefined', 'infinity', 'nan', 'void', 'hole',
    'delete'
  ]);

  /**
   * @type {string} The word which, as a record entry's value, means the record
   * is without that key, in a grammar which admits it (see
   * {@link #_impl_deleteEntry}).
   */
  static #DELETE = 'delete';

  /** @type {FabricRecord} The keyword arguments of a message with none. */
  static #NO_KEYWORDS = new FabricRecord([]);

  /**
   * @type {string} What is required among the base64 digits of a digits
   * form, for a syntax error there.
   */
  static #BASE64_DIGITS_WHAT = 'base64 digits or `]`';

  /**
   * @type {string} What is required first in the content of a digits form
   * in base64, for a syntax error there.
   */
  static #BASE64_LEAD_WHAT = 'base64 digits, a tag, or `]`';

  /**
   * @type {RegExp} Run regex for what is reported where a `#` and a digit
   * begin no base: the word characters after the `#`.
   */
  static #BASE_RUN_REGEX = /[0-9A-Za-z_]*/y;

  /** @type {RegExp} Matcher for text with a decimal digit in it. */
  static #DIGIT_REGEX = /[0-9]/;

  /**
   * @type {number} How many runs of a digits form's content are read a token
   * at a time before the parser reads them, where it can, as many at once
   * as the stream has buffered: enough that a payload written on one line
   * (in groups or not) is read without trying, few enough that a long
   * payload in groups is read nearly all at once.
   */
  static #RUNS_BEFORE_BULK = 8;

  /** @type {RegExp} Matcher for text of nothing but hex digits. */
  static #HEX_DIGITS_REGEX = /^[0-9a-fA-F]*$/;

  /**
   * @type {string} What is required among the hex digits of a digits form,
   * for a syntax error there.
   */
  static #HEX_DIGITS_WHAT = 'hex digits or `]`';

  /**
   * @type {string} What is required first in the content of a digits form
   * in hex, for a syntax error there.
   */
  static #HEX_LEAD_WHAT = 'hex digits, a tag, or `]`';

  /**
   * @type {RegExp} Matcher for a float literal with a nonzero digit before
   * any exponent, that is, one whose value is not zero.
   */
  static #NONZERO_SIGNIFICAND_REGEX = /^[^eE]*[1-9]/;

  /**
   * @type {symbol} What a step of {@link #valueFrom} yields when the next thing
   * to do is to parse a value for the innermost open container, rather than a
   * finished value.
   */
  static #PARSE_VALUE = Symbol('parseValue');

  /**
   * @type {ReadonlyMap<string, string>} The key position which a tag of each
   * kind (see {@link #tagFrom}) is in, for those where a grammar may admit a
   * part (see {@link #_impl_parsePart}).
   */
  static #TAG_POSITIONS = new Map([
    ['hashTag',   'hashTag'],
    ['pickle',    'pickleTag'],
    ['quantUnit', 'quantUnit']
  ]);

  /** @type {RegExp} Matcher for a single word character. */
  static #WORD_CHAR_REGEX = /[0-9A-Za-z_]/;

  /**
   * @type {Map<string, WordFormParser>} The words which, right after a `#`,
   * begin a form other than a pickle, each with the function that parses the
   * rest of its form, after the word: `base64` begins a `blob` or `hash` value
   * in base64, `char` a `char` value, `quant` a `quant` value, and `hash`, in a
   * grammar which has the form (see {@link #_impl_wantsHashForm}), a `hash`
   * value of a tag and a `blob`. Any other word after a `#` is a pickle's tag.
   */
  static #WORD_FORMS = new Map(
    /** @type {Array<[string, WordFormParser]>} */ ([
      ['base64', (parser) => parser.#parseBase64FormRest()],
      ['char',   (parser, hash) => parser.#parseCharRest(hash)],
      ['hash',   (parser, hash) => parser.#parsePairRest(hash, 'hash')],
      ['quant',  (parser, hash) => parser.#parsePairRest(hash, 'quant')]
    ]));

  /**
   * Indicates whether a message is next in the stream, with the stream right
   * after a `#`: a `.`, and not a second one (which begins no message, and is
   * left to be the error of a pickle's tag). Consumes nothing.
   *
   * @param {CharStream} stream The stream.
   * @returns {boolean} `true` iff a message is next.
   */
  static messageAhead(stream) {
    return (stream.peek() === '.') && (stream.peek(1) !== '.');
  }

  /**
   * Checks the length of a digits form's digits so far, which are taken
   * together as one string, against `StringUtil.MAX_LENGTH`.
   *
   * @param {number} count How many digits so far.
   * @param {Token} token The digits token just read, for the error.
   * @throws {FlanSyntaxError} Thrown if the count is past the limit.
   */
  static #checkPayloadLength(count, token) {
    if (count > StringUtil.MAX_LENGTH) {
      throw FlanSyntaxError.payloadTooLong(
        StringUtil.MAX_LENGTH, token.location);
    }
  }

  /**
   * Builds the array value that a list of items is, if it is one: if every
   * item is a value or a run of holes (its count).
   *
   * @param {Array<*>} items The items, as {@link #_impl_construct} takes
   *   them.
   * @returns {?FabricArray} The array, or `null` if an item is neither.
   */
  static #arrayElseNull(items) {
    const builder = new FabricArray.Builder();

    for (const item of items) {
      if (typeof item === 'number') {
        builder.addHoles(item);
      } else if (item instanceof BaseFabricValue) {
        builder.addElement(item);
      } else {
        return null;
      }
    }

    return builder.build();
  }

  /**
   * Lists an array's items as {@link #_impl_construct} takes them: each
   * element, and each run of holes as its count.
   *
   * @param {FabricArray} array The array.
   * @returns {Array<BaseFabricValue|number>} The items.
   */
  static #itemsOf(array) {
    const result = [];
    const items  = array.items();

    while (items.next()) {
      result.push(items.element ?? items.holeCount);
    }

    return result;
  }

  /**
   * Indicates whether a character is a decimal digit.
   *
   * @param {string} c The character, or `''`.
   * @returns {boolean} `true` iff so.
   */
  static #isDigit(c) {
    return (c >= '0') && (c <= '9');
  }

  /**
   * Indicates whether a float literal is out of range: its value, as the
   * conversion rounds it, is a zero or not finite, which the literal itself
   * does not show. That is, a literal with a nonzero digit before any exponent
   * became a zero, or a literal with digits (not `infinity` or `nan`) became an
   * infinity.
   *
   * @param {number} number The value, a zero or not finite.
   * @param {string} text The literal.
   * @returns {boolean} `true` iff the literal is out of range.
   */
  static #isOutOfRange(number, text) {
    return (number === 0)
      ? BaseValueParser.#NONZERO_SIGNIFICAND_REGEX.test(text)
      : BaseValueParser.#DIGIT_REGEX.test(text);
  }

  /**
   * Gets the tag an unquoted tag token denotes, which must be in the unquoted
   * form (`@this/util`'s `TagSyntax`): the interchange tag syntax, or a
   * `.`-joined run of identifiers with an optional `@<version>` that is a
   * decimal integer of at least 1 with no leading zero. A word the tokenizer
   * flags as an identifier (`Token`'s `isIdentifier`) is in that form, and is
   * taken without testing its text again.
   *
   * @param {Token} token The `word` or `number` token.
   * @returns {string} The tag.
   * @throws {FlanSyntaxError} Thrown if the token is not such a tag.
   */
  static #unquotedTagFrom(token) {
    const text = token.text;

    if (token.isIdentifier) {
      return text;
    }

    switch (TagSyntax.unquotedFlaw(text)) {
      case null: {
        return text;
      }

      case 'name': {
        throw FlanSyntaxError.invalidTag(text, token.location);
      }

      default: {
        throw FlanSyntaxError.invalidTagVersion(text, token.location);
      }
    }
  }

  /**
   * Gets the value a token is by itself, if it is one: a string, a symbol, a
   * number, or a keyword (see {@link #valueFromKeywordElseNull}).
   *
   * @param {Token} token The token.
   * @returns {?BaseFabricValue} The value, or `null` if the token is not of
   *   a kind that is a value by itself, or is a word other than a keyword.
   */
  static #leafFrom(token) {
    switch (token.kind) {
      case 'string': {
        return new FabricString(token.value);
      }

      case 'symbol': {
        return new FabricSymbol(token.value);
      }

      case 'number': {
        return BaseValueParser.#valueFromNumber(token);
      }

      case 'word': {
        return BaseValueParser.#valueFromKeywordElseNull(token);
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Converts a keyword token (`true`, `false`, `null`, `undefined`,
   * `infinity`, `nan`) to its value.
   *
   * @param {object} token The word token.
   * @returns {?BaseFabricValue} The value, or `null` if the word is not a
   *   keyword.
   */
  static #valueFromKeywordElseNull(token) {
    switch (token.text) {
      case 'true':      return FabricBoolean.TRUE;
      case 'false':     return FabricBoolean.FALSE;
      case 'null':      return FabricNull.INSTANCE;
      case 'undefined': return FabricUndefined.INSTANCE;
      case 'infinity':  return new FabricFloat(Infinity);
      case 'nan':       return new FabricFloat(NaN);
    }

    return null;
  }

  /**
   * Converts a number token to its value.
   *
   * @param {object} token The number token.
   * @returns {FabricInt|FabricFloat} The value.
   */
  static #valueFromNumber(token) {
    return BaseValueParser.#valueFromNumberValue(token, token.value);
  }

  /**
   * Converts a number token's value to a value of the data model.
   *
   * @param {object} token The number token.
   * @param {*} number The token's value, or what its text converts to.
   * @returns {FabricInt|FabricFloat} The value.
   */
  static #valueFromNumberValue(token, number) {
    if (typeof number === 'bigint') {
      return new FabricInt(number);
    } else if (number === null) {
      throw FlanSyntaxError.invalidNumber(token.text, token.location);
    } else if (number === ValueTokenizer.DEFERRED_NUMBER) {
      // A long number scanned in a tag's place, not converted there (as a
      // record key, only its text is used), and now read as a value. Checked
      // after the common cases, which it costs nothing.
      return BaseValueParser.#valueFromNumberValue(
        token, ValueTokenizer.numberValueOf(token));
    } else if (((number === 0) || !Number.isFinite(number))
        && BaseValueParser.#isOutOfRange(number, token.text)) {
      throw FlanSyntaxError.numberOutOfRange(token.text, token.location);
    }

    return new FabricFloat(number);
  }

  /**
   * Gets the text of a quoted key or tag, which is a symbol's, if it is
   * within a symbol's limit (`FabricSymbol.MAX_LENGTH`).
   *
   * @param {string} text The text.
   * @param {Token} token The token it is written as, for the error's location.
   *   We take the token rather than its location because working out a
   *   location counts the text from the start of the value, so doing it for
   *   every key would take time quadratic in the length of a value.
   * @returns {string} `text`.
   */
  static #symbolText(text, token) {
    if (FabricSymbol.isTooLong(text)) {
      throw FlanSyntaxError.symbolTooLong(
        FabricSymbol.MAX_LENGTH, token.location);
    }

    return text;
  }

  static {
    Object.freeze(this);
  }
}
