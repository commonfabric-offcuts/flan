import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat,
  FabricHash, FabricInstance, FabricInteger, FabricNull, FabricRecord,
  FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import {
  FabrivalInternalError, FabrivalSyntaxError, PrimitivePayloadProblem
} from '@this/error';
import { TextBuilder } from '@this/lexer';
import { Base64Url, Hex, StringUtil, TagSyntax } from '@this/util';

import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';
import { HexTokenizer } from '#p/HexTokenizer';
import { ValueTokenizer } from '#p/ValueTokenizer';
import { BaseParser } from '#x/BaseParser';
import { PrimitiveFormUtil } from '#x/PrimitiveFormUtil';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * Base class for the parsers of `FabricValue` literal text: the productions the
 * value grammars share, per the manual's FVAL1 chapter
 * (`docs/manual/formats/fval1/`), data model chapter
 * (`docs/manual/data-model/`), and Flan page (`docs/manual/flan/`). There are
 * two grammars. FVAL1, the strict interchange syntax, is `@this/codec-fval1`'s
 * `Fval1Parser`, which adds the document level (a series of values, or exactly
 * one, each optionally prefixed `fval1:`); Flan's value grammar, a superset of
 * FVAL1's, is `@this/expression`'s, which reads the literals of an expression.
 * The one production they differ in is the tag of an instance or a hash: this
 * class reads the broad tag forms (a quoted string, or an unquoted `.`-joined
 * run of identifiers with an optional whole-number version) and leaves it to a
 * subclass's {@link #_impl_checkTag} to refuse what its grammar does not admit.
 *
 * Ordinary syntax comes from the base class's tokenizer. The digits of a
 * hash form (the bracketed form of a `bytes` or `hash` value, delimited by
 * {@link #HASH_FORM_OPENER} and {@link #HASH_FORM_CLOSER}) have their own
 * tokenizers on the same stream, one per base: {@link HexTokenizer} for hex
 * and {@link Base64UrlTokenizer} for base64. Just after the opener, the
 * parser looks at the stream itself to tell a base marker (a `bytes` value)
 * from a tag (a `hash` value).
 *
 * A grammar may also admit **parts** at the value positions of a compound
 * literal (FVAL1 admits none): each begins with a `(` where FVAL1 would
 * have a value, a key, a tag, a payload, or a hole count, and the concrete
 * grammar reads it ({@link #_impl_parsePart}). A compound literal with any
 * part inside it, at any depth, is not a value but a **construction**,
 * which the concrete grammar makes from the parts this class hands it
 * ({@link #_impl_construct}). One with none is a value, made here exactly
 * as it would be with no such grammar.
 *
 * Every character and token this class reads comes through
 * {@link BaseParser}'s seams: the `CharStream` (`_prot_stream`), the
 * tokenizers built on it, and `_prot_next()` / `_prot_peek()`. Locations are
 * asked of tokens and the stream only to construct errors, never while
 * reading well-formed text, which is what lets the `errors` read option
 * (located or minimal; see `CharStream`) change what an error carries
 * without changing anything here.
 */
export class BaseValueParser extends BaseParser {
  /** @type {HexTokenizer} Tokenizer for hex digits in a hash form. */
  #hexTokenizer;

  /** @type {Base64UrlTokenizer} Tokenizer for base64 digits in a hash form. */
  #base64UrlTokenizer;

  /**
   * @type {number} How many parts (see {@link #_impl_parsePart}) have been
   * read so far. A compound literal compares the count before and after its
   * contents to tell whether it is a construction.
   */
  #partCount = 0;

  /**
   * @type {number} How many levels are open where the parse is: one for
   * each array, record, instance, and primitive form being read (and,
   * through {@link #_prot_enterLevel}, whatever a subclass counts), held to
   * `BaseFabricValue.MAX_DEPTH` (see {@link #_prot_enterLevel}).
   */
  #depth = 0;

  /**
   * @type {number} The level at which the array or record that is the
   * payload of the primitive form being read may open past the limit, as
   * the form's own level may (see {@link #parsePrimitiveFormRest}); `-1`
   * outside a primitive form.
   */
  #payloadLevel = -1;

  /**
   * Constructs an instance.
   *
   * @param {string|Iterator<string>} source The text to parse, or an iterator
   *   of chunks delivering it; see `CharStream`.
   * @param {?string} [path] The file path or other designation of the source,
   *   for error locations; `null` if it has none.
   * @param {{ errors?: string }} [options] The read options; see
   *   `CharStream.optionsFrom()`.
   */
  constructor(source, path = null, options = {}) {
    super(source, path, options);

    const stream    = this._prot_stream;
    const tokenizer = this._prot_tokenizer;

    this.#hexTokenizer       = new HexTokenizer(stream, tokenizer);
    this.#base64UrlTokenizer = new Base64UrlTokenizer(stream, tokenizer);
  }

  /**
   * Parses one value, consuming its tokens. In a grammar which admits parts,
   * the result is a construction (see {@link #_impl_construct}) if the
   * value is a compound literal with parts inside it.
   *
   * @returns {BaseFabricValue|object} The value, or the construction.
   */
  parseValue() {
    return this._prot_valueFrom(this._prot_next());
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
   * Opens a level of nesting, at the token that opens it, refusing it if it
   * would be past the limit, `BaseFabricValue.MAX_DEPTH`. This class opens
   * one for each array, record, and instance, at its `[`, `{`, or `#`, and
   * for each primitive form, at its `##` (as {@link #parsePrimitiveFormRest}
   * describes); a subclass opens one for whatever else of its grammar it
   * counts, and closes it ({@link #_prot_leaveLevel}) when that has been
   * read. A syntax error ends the parse, so a level need not be closed when
   * one is thrown.
   *
   * @param {Token} token The token that opens the level, for the error.
   * @throws {FabrivalSyntaxError} Thrown if the level would be past the limit.
   */
  _prot_enterLevel(token) {
    const depth = this.#depth + 1;

    if ((depth > BaseFabricValue.MAX_DEPTH) && (depth !== this.#payloadLevel)) {
      throw FabrivalSyntaxError.nestingTooDeep(
        BaseFabricValue.MAX_DEPTH, token.location);
    }

    this.#depth = depth;
  }

  /** Closes the level of nesting most recently opened. */
  _prot_leaveLevel() {
    this.#depth--;
  }

  /**
   * Checks a tag this grammar has read, for an instance or a hash, refusing
   * it if the grammar does not admit it. The base class has already read
   * the tag in one of the broad forms (a string literal, or an unquoted tag
   * whose name is a `.`-joined run of identifiers and whose version, if
   * any, is a minimal whole number); this says whether the concrete grammar
   * takes it.
   *
   * @abstract
   * @param {string} tag_unused The tag.
   * @param {Token} token_unused The tag's token, as written: a `string`
   *   token for a quoted tag, else a `word` or `number` token.
   * @param {boolean} isHash_unused Whether it is a hash algorithm tag (else
   *   an instance type tag).
   * @throws {FabrivalSyntaxError} Thrown if the grammar refuses the tag.
   */
  _impl_checkTag(tag_unused, token_unused, isHash_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_checkTag');
  }

  /**
   * Makes a construction: what a compound literal is when it has parts
   * inside it (see {@link #_impl_parsePart}), directly or within a nested
   * compound literal, which is then a construction itself. This class calls
   * it only once a part has been read, so a grammar which admits none need
   * not implement it. The parts, by type:
   *
   * * `array`: the elements in order, each a value, a run of holes (its
   *   count, a positive `number`), a part (the count's, for a
   *   `void * (...)`), or a construction.
   * * `record`: the `[key, value]` entries in order, each key a string or a
   *   part, each value a value, a part, or a construction.
   * * `instance`: `[tag, payload]`, the tag a symbol or a part, the payload a
   *   value, a part, or a construction.
   * * `hash`: `[tag, payload]`, the tag a symbol or a part, the payload a
   *   `bytes` value or a part.
   * * `primitive`: `[typeName, payload]`, the primitive type name a string
   *   (never a part), the payload a part or a construction, which the
   *   construction checks against the type (with `PrimitiveFormUtil`) once
   *   it is evaluated.
   *
   * @abstract
   * @param {string} type_unused The type: `array`, `record`, `instance`,
   *   `hash`, or `primitive`.
   * @param {Array<*>} parts_unused The parts, as above.
   * @returns {object} The construction, which must not be a value.
   */
  _impl_construct(type_unused, parts_unused) {
    throw FabrivalInternalError.abstractMethod('_impl_construct');
  }

  /**
   * Parses what the grammar admits, beyond FVAL1, between the parentheses
   * of the payload of an instance, `#<tag>(...)`, or a primitive form,
   * `##<name>(...)`, after the `(`, which has just been read, through the
   * `)`. A grammar which admits nothing more leaves this unimplemented: this
   * default returns `null`, and the parentheses then hold a value, as in
   * FVAL1.
   *
   * @param {string} position_unused The position: `instancePayload` or
   *   `primitivePayload`.
   * @returns {?BaseFabricValue|object} The payload: a value, if what was
   *   read denotes one as it stands; else a part (see
   *   {@link #_impl_parsePart}), which makes the instance or primitive form
   *   a construction. Or `null` if the grammar admits nothing more, with
   *   nothing more consumed.
   */
  _impl_parseParenthesizedPayload(position_unused) {
    return null;
  }

  /**
   * Parses a part: what the grammar admits, beyond FVAL1, at a value position
   * of a compound literal where the next token is a `(`, which has just been
   * read. The positions: `element` (an array element), `holeCount` (the
   * count of a `void * <N>`), `recordKey`, `recordValue`, `instanceTag`,
   * `hashTag`, and `hashPayload`. (The payload in parentheses of an
   * instance or a primitive form has a hook of its own,
   * {@link #_impl_parseParenthesizedPayload}.) A primitive form's type name
   * is not such a position. A grammar which admits no parts leaves this
   * unimplemented: this default returns `null`, and the `(` is
   * then the syntax error it would be with no such hook. A grammar which
   * counts a part as a level of nesting opens it at the `(` (see
   * {@link #_prot_enterLevel}).
   *
   * @param {string} position_unused The position, as above.
   * @param {Token} open_unused The `(` token.
   * @returns {?object} The part, which must not be a value, consumed through
   *   its closing `)`; or `null` if the grammar admits none, with nothing
   *   more consumed.
   */
  _impl_parsePart(position_unused, open_unused) {
    return null;
  }

  /**
   * Parses one value whose first token has been read, consuming the rest of
   * its tokens. At a value position of a compound literal, a part (see
   * {@link #_impl_parsePart}) is admitted in its place. This is also
   * {@link #parseValue} for a subclass which has already read the first
   * token to decide what it is looking at (which passes no position). It is
   * on the path of every level of nesting, so it is called directly, with
   * no other method between, to spend as little of the stack per level as
   * can be.
   *
   * @param {object} token The first token.
   * @param {?string} [position] The value position (as
   *   {@link #_impl_parsePart} names them), if this is one.
   * @returns {BaseFabricValue|object} The value, the construction, or the
   *   part.
   */
  _prot_valueFrom(token, position = null) {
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
        return BaseValueParser.#valueFromKeyword(token);
      }

      case 'punctuation': {
        switch (token.text) {
          case '[': {
            return this.#parseArrayRest(token);
          }

          case '{': {
            return this.#parseRecordRest(token);
          }

          case '#': {
            return this.#parseInstanceRest(token);
          }

          case '##': {
            return this.#parsePrimitiveFormRest(token);
          }

          case BaseValueParser.HASH_FORM_OPENER: {
            return this.#parseHashFormRest();
          }

          case '(': {
            // As `#partOrMismatch()` would do, but here, for as little of
            // the stack per level as can be.
            const part = (position !== null)
              ? this._impl_parsePart(position, token)
              : null;

            if (part !== null) {
              this.#partCount++;
              return part;
            }

            break;
          }
        }
        break;
      }
    }

    throw this._prot_mismatch(token, 'a value');
  }

  /**
   * Parses a part at a value position, given the token just read there: if
   * it is a `(` and the grammar admits a part there (see
   * {@link #_impl_parsePart}), the part it begins, counted; otherwise, throws
   * the syntax error the token is.
   *
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @param {Token} open The token.
   * @param {string} what What is required in its place, for the error.
   * @returns {object} The part.
   */
  #partOrMismatch(position, open, what) {
    const part = ((position !== null) && open.isPunctuation('('))
      ? this._impl_parsePart(position, open)
      : null;

    if (part === null) {
      throw this._prot_mismatch(open, what);
    }

    this.#partCount++;
    return part;
  }

  /**
   * Parses the rest of an array, after the `[`, which opens a level.
   *
   * @param {Token} open The `[` token.
   * @returns {FabricArray|object} The array value, or the construction.
   */
  #parseArrayRest(open) {
    this._prot_enterLevel(open);

    // The array so far, until there is a part in it; then `items`, the
    // construction's items. And `length`, as `#parseHoles()` takes it.
    const builder = new FabricArray.Builder();
    let   items   = null;
    let   length  = 0;
    let   token   = this._prot_next();

    if (token.isPunctuation(']')) {
      this.#depth--;
      return builder.build();
    }

    for (;;) {
      if (length === FabricArray.MAX_LENGTH) {
        throw FabrivalSyntaxError.arrayTooLong(
          FabricArray.MAX_LENGTH, token.location);
      }

      // An element is a value (or a part) or a run of holes. A value is read
      // here rather than in a method of its own, for as little of the stack
      // per level as can be.
      const item = ((token.kind === 'word') && (token.text === 'void'))
        ? this.#parseHoles(length)
        : this._prot_valueFrom(token, 'element');

      if (typeof item === 'number') {
        length += item;
      } else {
        length++;
      }

      if (items !== null) {
        items.push(item);
      } else if (typeof item === 'number') {
        builder.addHoles(item);
      } else if (item instanceof BaseFabricValue) {
        builder.addElement(item);
      } else {
        // The first part (or construction): the array is a construction.
        items = BaseValueParser.#itemsOf(builder.build());
        items.push(item);
      }

      const separator = this._prot_next();

      if (separator.isPunctuation(']')) {
        this.#depth--;
        return (items === null)
          ? builder.build()
          : this._impl_construct('array', items);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `]`');
      }

      token = this._prot_next();
    }
  }

  /**
   * Makes the error for a record literal, just read through its `}`, which
   * names a key twice: located at the first key which repeats an earlier
   * one. Nothing was kept while reading the record to locate it; instead,
   * the record's text, which the stream keeps for locating errors, is read
   * again from its `{` by a fresh parser of this one's grammar, noting each
   * key's position until one repeats. Reading with minimal errors, the
   * stream keeps no text and the error has no line or column to report, so
   * there is no reading again; nor is there for a record whose text is
   * longer than a string can be, and the error is located at its `{`.
   *
   * @param {Array<Array<*>>} entries The `[key, value]` entries, in order,
   *   with a repeated key among them.
   * @param {number} start The position of the record's `{`.
   * @returns {FabrivalSyntaxError} The error.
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

    const key  = StringUtil.escapeContent(entries[at][0]);
    const text = stream.retainedTextFrom(start);

    if (text === null) {
      return FabrivalSyntaxError.duplicateKey(key, stream.locationAt(start));
    }

    // The text read already, so it reads the same way again (with no parts:
    // the record is a literal).
    const Parser = /** @type {new (source: string) => BaseValueParser} */
      (this.constructor);
    const offset = new Parser(text).#repeatedKeyOffset();

    return FabrivalSyntaxError.duplicateKey(
      key, stream.locationAt(start + offset));
  }

  /**
   * Parses the hex digits of a hash form, after the `0x` marker, through
   * and including the closer: runs of digits with whitespace between, taken
   * together.
   *
   * @param {boolean} allowEmpty Whether no digits at all is acceptable.
   * @returns {FabricBytes} The bytes.
   */
  #parseHexContent(allowEmpty) {
    const runs  = new TextBuilder();
    let   first = null; // The first digits token, for errors.
    let   count = 0;    // How many digits so far.

    for (;;) {
      const token = this.#hexTokenizer.next();

      if (token.isPunctuation(BaseValueParser.HASH_FORM_CLOSER)) {
        if (!allowEmpty && (first === null)) {
          throw FabrivalSyntaxError.emptyHashPayload(token.location);
        }
        break;
      } else if (token.kind !== 'hexRun') {
        throw this._prot_mismatch(token, BaseValueParser.#HEX_DIGITS_WHAT);
      } else if (!/^[0-9a-fA-F]*$/.test(token.value)) {
        throw FabrivalSyntaxError.invalidHexDigits(token.value, token.location);
      }

      first ??= token;
      count += token.value.length;
      BaseValueParser.#checkPayloadLength(count, token);
      runs.add(token.value);
    }

    const run = runs.text;

    if ((run.length % 2) !== 0) {
      // There are digits, so there is a first token.
      throw FabrivalSyntaxError.oddHexDigits(
        run, /** @type {Token} */ (first).location);
    }

    // Each run is hex digits, and there is an even number of them in all.
    return new FabricBytes(/** @type {Uint8Array} */ (Hex.decodeOrNull(run)));
  }

  /**
   * Parses the base64 digits of a hash form, after the marker (or where the
   * default base applies), through and including the closer: runs of digits
   * with whitespace between, taken together and validated as one base64url
   * text.
   *
   * @param {boolean} allowEmpty Whether no digits at all is acceptable.
   * @returns {FabricBytes} The bytes.
   */
  #parseBase64Content(allowEmpty) {
    const runs  = new TextBuilder();
    let   first = null; // The first digits token, for errors.
    let   count = 0;    // How many digits so far.

    for (;;) {
      const token = this.#base64UrlTokenizer.next();

      if (token.isPunctuation(BaseValueParser.HASH_FORM_CLOSER)) {
        if (!allowEmpty && (first === null)) {
          throw FabrivalSyntaxError.emptyHashPayload(token.location);
        }
        break;
      } else if (token.kind !== 'base64url') {
        throw this._prot_mismatch(token, BaseValueParser.#BASE64_DIGITS_WHAT);
      }

      first ??= token;
      count += token.value.length;
      BaseValueParser.#checkPayloadLength(count, token);
      runs.add(token.value);
    }

    const run = runs.text;

    if (run === '') {
      return new FabricBytes(new Uint8Array(0));
    }

    const bytes = Base64Url.decodeOrNull(run);

    if (bytes !== null) {
      return new FabricBytes(bytes);
    }

    // Recognition rules, in this order: a standard-base64 character, then
    // padding, then what `problemOf()` finds (length, then canonical form).
    // The run can contain nothing else, since the tokenizer scans exactly the
    // base64url alphabet plus `+`, `/`, and `=`. There are digits, so there
    // is a first token, which locates any problem.
    const firstToken = /** @type {Token} */ (first);
    const standard   = /[+/]/.exec(run);

    if (standard !== null) {
      throw FabrivalSyntaxError.hashPayloadStandardBase64Character(
        standard[0], firstToken.location);
    } else if (run.includes('=')) {
      throw FabrivalSyntaxError.hashPayloadPadded(firstToken.location);
    }

    const problem = Base64Url.problemOf(run);

    switch (problem?.kind) {
      case undefined: {
        break;
      }

      case 'badLength': {
        throw FabrivalSyntaxError.hashPayloadBadLength(firstToken.location);
      }

      case 'nonCanonical': {
        throw FabrivalSyntaxError.hashPayloadNonCanonical(firstToken.location);
      }
    }

    return new FabricBytes(Base64Url.decode(run));
  }

  /**
   * Consumes a base marker if one comes next (after whitespace): `0x` in
   * either case, or the word `base64`. A marker is a token which must be
   * followed by whitespace before any digits; with no digits, the closer may
   * follow it directly.
   *
   * @returns {?string} `hex` or `base64`, or `null` if no marker was there.
   */
  #consumeBaseMarker() {
    const stream = this._prot_stream;

    this._prot_skipWhitespace();

    let marker = null;

    if (stream.startsWith('0x') || stream.startsWith('0X')) {
      marker = stream.peek(0) + stream.peek(1);
    } else if (stream.startsWith('base64')
        && !BaseValueParser.#WORD_CHAR_REGEX.test(stream.peek(6))) {
      marker = 'base64';
    }

    if (marker === null) {
      return null;
    }

    stream.advance(marker.length);

    if (!BaseValueParser.#WHITESPACE_REGEX.test(stream.peek(0))
        && !stream.startsWith(BaseValueParser.HASH_FORM_CLOSER)) {
      throw FabrivalSyntaxError.baseMarkerNotSeparated(
        marker, this._prot_location());
    }

    return (marker === 'base64') ? 'base64' : 'hex';
  }

  /**
   * Parses the rest of a hash form, after the opener: a bytes value if a
   * base marker comes next, otherwise a hash. `base64` followed by a `:` is
   * a hash tag, not a marker, unless that `:` begins the closer.
   *
   * @returns {FabricBytes|FabricHash|object} The value, or the construction.
   */
  #parseHashFormRest() {
    const stream = this._prot_stream;

    this._prot_skipWhitespace();

    if (stream.startsWith('base64')
        && !BaseValueParser.#WORD_CHAR_REGEX.test(stream.peek(6))) {
      const mark = stream.mark();

      stream.advance(6);
      this._prot_skipWhitespace();

      const isTag = stream.startsWith(':')
        && !stream.startsWith(BaseValueParser.HASH_FORM_CLOSER);

      mark.reset();

      if (isTag) {
        return this.#parseHashRest();
      }
    }

    const base = this.#consumeBaseMarker();

    switch (base) {
      case 'hex': {
        return this.#parseHexContent(true);
      }

      case 'base64': {
        return this.#parseBase64Content(true);
      }
    }

    const token = this._prot_peek();
    const what  = 'a base marker (`0x` or `base64`) or a tag';

    if (token.isPunctuation('(')) {
      return this.#parseHashRest(what);
    } else if ((token.kind !== 'word') && (token.kind !== 'string')) {
      throw this._prot_mismatch(token, what);
    }

    return this.#parseHashRest();
  }

  /**
   * Parses the rest of a run of holes in an array, after its `void`: either
   * nothing more, for one hole, or `* <N>`, as an item of the kind
   * {@link #_impl_construct} takes for an array.
   *
   * @param {number} length The array's length so far, holes included, a
   *   part counting as one.
   * @returns {*} The item: the run's count, or a part in its place.
   */
  #parseHoles(length) {
    let count = 1;

    if (this._prot_consumePunctuation('*')) {
      const countToken = this._prot_next();

      if (countToken.isPunctuation('(')) {
        return this.#partOrMismatch('holeCount', countToken, 'a number');
      } else if (countToken.kind !== 'number') {
        throw this._prot_mismatch(countToken, 'a number');
      } else if (countToken.value === null) {
        throw FabrivalSyntaxError.invalidNumber(
          countToken.text, countToken.location);
      } else if ((typeof countToken.value !== 'bigint') || (countToken.value <= 0n)) {
        throw FabrivalSyntaxError.holeCountNotPositive(countToken.location);
      } else if (countToken.value > BigInt(FabricArray.MAX_LENGTH - length)) {
        // Compared as `bigint`s, since a count may be of any size.
        throw FabrivalSyntaxError.arrayTooLong(
          FabricArray.MAX_LENGTH, countToken.location);
      }

      count = Number(countToken.value);
    }

    return count;
  }

  /**
   * Parses the rest of a hash, after the hash form opener, when a tag (or a
   * part in its place) is known to come next: the tag, `:`, and either an
   * optional base marker (base64 by default) and the digits, or a part in
   * their place; then the closer.
   *
   * @param {string} [tagWhat] What is required in place of the tag, for a
   *   syntax error there.
   * @returns {FabricHash|object} The hash value, or the construction.
   */
  #parseHashRest(tagWhat = 'a tag') {
    const parts = this.#partCount;
    const tag   = this.#parseTag(true, tagWhat);

    this._prot_expectPunctuation(':');

    const base = this.#consumeBaseMarker();
    let   payload;

    if (base === 'hex') {
      payload = this.#parseHexContent(false);
    } else if ((base === null) && this._prot_stream.startsWith('(')) {
      // Not a digit, so read as an ordinary token.
      const open = this._prot_next();

      payload = this.#partOrMismatch(
        'hashPayload', open, BaseValueParser.#BASE64_DIGITS_WHAT);
      this._prot_expectPunctuation(BaseValueParser.HASH_FORM_CLOSER);
    } else {
      payload = this.#parseBase64Content(false);
    }

    return (this.#partCount === parts)
      ? new FabricHash(
        /** @type {FabricSymbol} */ (tag),
        /** @type {FabricBytes} */ (payload))
      : this._impl_construct('hash', [tag, payload]);
  }

  /**
   * Parses the rest of an instance, after its `#`, which opens a level: the
   * tag (or a part in its
   * place), which must immediately follow the `#`, and then the payload,
   * which is either in parentheses, `#<tag>(<payload>)` (a value, or what
   * the grammar admits there instead; see
   * {@link #_impl_parseParenthesizedPayload}), or an array or record literal
   * written directly, `#<tag> [...]` or `#<tag> {...}`, with whitespace
   * optional before the `(`, `[`, or `{`.
   *
   * @param {Token} hash The `#` token.
   * @returns {FabricInstance|object} The value, or the construction.
   */
  #parseInstanceRest(hash) {
    this.#expectAdjacent(hash, 'a tag');
    this._prot_enterLevel(hash);

    const parts     = this.#partCount;
    const tag       = this.#parseTag(false);
    const [payload] = this.#parsePayload('instancePayload');

    this.#depth--;

    return (this.#partCount === parts)
      ? new FabricInstance(
        /** @type {FabricSymbol} */ (tag),
        /** @type {BaseFabricValue} */ (payload))
      : this._impl_construct('instance', [tag, payload]);
  }

  /**
   * Checks that the token after a marker (an instance's `#` or a primitive
   * form's `##`) begins right after it, with no whitespace or comment
   * between, or throws the `Expected` error for what must follow, located
   * just past the marker.
   *
   * @param {Token} marker The marker token.
   * @param {string} what What must follow, for the error.
   */
  #expectAdjacent(marker, what) {
    const position = marker.position + marker.text.length;

    if (this._prot_peek().position !== position) {
      throw FabrivalSyntaxError.expected(
        what, this._prot_stream.locationAt(position));
    }
  }

  /**
   * Parses the payload that instances and primitive forms share, after the
   * tag or name: either in parentheses, `(<payload>)` (a value, or what the
   * grammar admits there instead; see
   * {@link #_impl_parseParenthesizedPayload}), or an array or record
   * literal written directly, with whitespace optional before the `(`, `[`,
   * or `{`.
   *
   * @param {string} position The position, for the grammar's hook:
   *   `instancePayload` or `primitivePayload`.
   * @returns {[BaseFabricValue|object, Token]} The payload (a value, a
   *   part, or a construction), and its first token, for errors: the token
   *   after a `(`, or else the `[` or `{`.
   */
  #parsePayload(position) {
    const open = this._prot_next();

    if (open.isPunctuation('[')) {
      return [this.#parseArrayRest(open), open];
    } else if (open.isPunctuation('{')) {
      return [this.#parseRecordRest(open), open];
    } else if (!open.isPunctuation('(')) {
      throw this._prot_mismatch(open, '`(`, `[`, or `{`');
    }

    const admitted = this._impl_parseParenthesizedPayload(position);

    if (admitted !== null) {
      if (!(admitted instanceof BaseFabricValue)) {
        this.#partCount++;
      }
      return [admitted, open];
    }

    const first = this._prot_next();
    const value = this._prot_valueFrom(first);

    this._prot_expectPunctuation(')');
    return [value, first];
  }

  /**
   * Parses the rest of a primitive form, `##<name>(<payload>)` (or with an
   * array or record payload written directly, as an instance's may be),
   * after its `##`, which the name must immediately follow. Which types have
   * the form is the data model's to say (each class's `HAS_PRIMITIVE_FORM`,
   * through the type registry), not a list here. For a type with a direct
   * syntax, the payload must be a value of that type and is the result; for
   * the primitive-only types, the payload is an integer or a record of the
   * shape the manual gives for that type (`PrimitiveFormUtil` says which).
   * The payload is read as an instance's is, parts and all; the name is not
   * a value position. A primitive form with parts is a construction, whose
   * payload is checked when it is evaluated.
   *
   * A primitive form opens a level, at its `##`, and so does the array or
   * record that is its payload, as an instance's do. A value has none of
   * them, so that a primitive at the limit, in a container
   * `BaseFabricValue.MAX_DEPTH` levels in, may be written in the form:
   * these two levels, and no others, may open past the limit. Nothing
   * inside them may, so that the text of a payload nests no further.
   *
   * @param {Token} marker The `##` token.
   * @returns {BaseFabricValue|object} The value, or the construction.
   */
  #parsePrimitiveFormRest(marker) {
    const what = 'a primitive type name';

    this.#expectAdjacent(marker, what);

    const nameToken = this._prot_next();
    let   typeName;

    switch (nameToken.kind) {
      case 'word': {
        typeName = nameToken.text;
        break;
      }

      case 'string': {
        typeName = nameToken.value;
        break;
      }

      default: {
        throw this._prot_mismatch(nameToken, what);
      }
    }

    if (!BaseFabricValue.hasPrimitiveForm(typeName)) {
      throw FabrivalSyntaxError.notPrimitiveTypeName(
        typeName, nameToken.location);
    }

    if (this.#depth > BaseFabricValue.MAX_DEPTH) {
      throw FabrivalSyntaxError.nestingTooDeep(
        BaseFabricValue.MAX_DEPTH, marker.location);
    }

    const parts        = this.#partCount;
    const payloadLevel = this.#payloadLevel;

    this.#depth++;
    this.#payloadLevel = this.#depth + 1;

    const [payload, first] = this.#parsePayload('primitivePayload');

    this.#payloadLevel = payloadLevel;
    this.#depth--;

    if (this.#partCount !== parts) {
      return this._impl_construct('primitive', [typeName, payload]);
    }

    const result = PrimitiveFormUtil.valueFrom(
      typeName, /** @type {BaseFabricValue} */ (payload));

    if (result instanceof PrimitivePayloadProblem) {
      throw FabrivalSyntaxError.badPrimitivePayload(result, first.location);
    }

    return result;
  }

  /**
   * Parses the rest of a record, after the `{`, which opens a level. A
   * record literal may not
   * name a key twice; this is checked once the closing `}` is read, when it
   * is known whether the record is a literal or a construction (which may),
   * and costs nothing more than building the record: a repeat shows as a
   * record with fewer properties than were written, and only then is the
   * repeat located (see {@link #duplicateKeyError}).
   *
   * @param {Token} open The `{` token.
   * @returns {FabricRecord|object} The record value, or the construction.
   */
  #parseRecordRest(open) {
    this._prot_enterLevel(open);

    const parts   = this.#partCount;
    const entries = [];
    let   token   = this._prot_nextInTagPlace();

    if (token.isPunctuation('}')) {
      this.#depth--;
      return new FabricRecord(entries);
    }

    for (;;) {
      const key = this.#recordKeyFrom(token);

      this._prot_expectPunctuation(':');

      const value = this._prot_valueFrom(this._prot_next(), 'recordValue');

      entries.push([key, value]);

      const separator = this._prot_next();

      if (separator.isPunctuation('}')) {
        this.#depth--;

        if (this.#partCount !== parts) {
          return this._impl_construct('record', entries);
        }

        const record = new FabricRecord(entries);

        if (record.size !== entries.length) {
          // The record kept fewer properties than were written.
          throw this.#duplicateKeyError(entries, open.position);
        }

        return record;
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `}`');
      }

      token = this._prot_nextInTagPlace();
    }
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
      this._prot_valueFrom(this._prot_next());
      this._prot_next(); // The `,`, since a repeat is yet to come.
    }
  }

  /**
   * Interprets a token as a record key: a string literal, or an unquoted key
   * (a tag or a minimal whole number, per `@this/util`'s `TagSyntax`, the
   * one predicate the writers quote by too), which yields a string; or a
   * `(`, which yields the part it begins if the grammar admits one. The
   * token was read in a tag's place, so a hierarchical tag is one word. A
   * word the tokenizer vouches is an identifier (`Token`'s `isIdentifier`)
   * is a tag, and is taken without testing its text again.
   *
   * @param {object} token The token.
   * @returns {string|object} The key, or the part.
   */
  #recordKeyFrom(token) {
    switch (token.kind) {
      case 'string': {
        return token.value;
      }

      case 'word':
      case 'number': {
        const text = token.text;
        if (token.isIdentifier || TagSyntax.isUnquotedKey(text)) {
          return text;
        }
        throw FabrivalSyntaxError.invalidRecordKey(text, token.location);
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
   * Parses a tag, for an instance or a hash, in one of the broad forms: a
   * string literal, or an unquoted tag, one or more identifiers joined by `.`
   * (`a.b.c`) with an optional `@<version>` (at least 1), or anything
   * else the interchange tag syntax (`@this/util`'s `TagSyntax`) admits.
   * Then the concrete grammar checks it ({@link #_impl_checkTag}). Or a `(`,
   * which begins a part in the tag's place if the grammar admits one.
   *
   * @param {boolean} isHash Whether it is a hash algorithm tag (else an
   *   instance type tag).
   * @param {string} [what] What is required, for a syntax error.
   * @returns {FabricSymbol|object} The tag, a symbol whose string is the tag
   *   text; or the part.
   */
  #parseTag(isHash, what = 'a tag') {
    const token = this._prot_next();
    let   tag;

    switch (token.kind) {
      case 'string': {
        tag = token.value;
        break;
      }

      case 'word':
      case 'number': {
        tag = BaseValueParser.#unquotedTagFrom(token);
        break;
      }

      case 'punctuation': {
        return this.#partOrMismatch(
          isHash ? 'hashTag' : 'instanceTag', token, what);
      }

      default: {
        throw this._prot_mismatch(token, what);
      }
    }

    this._impl_checkTag(tag, token, isHash);

    return new FabricSymbol(tag);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The words the value syntax reserves: the
   * keyword values (`true`, `false`, `null`, `undefined`, `infinity`, `nan`)
   * and `void` (an array hole, which is not a value on its own). No other
   * word is a value, and an expression treats any other word as a variable.
   */
  static RESERVED_WORDS = Object.freeze([
    'true', 'false', 'null', 'undefined', 'infinity', 'nan', 'void'
  ]);

  /**
   * @type {string} The opener of a hash form, the bracketed form of a
   * `bytes` or `hash` value, as the tokenizer spells it.
   */
  static HASH_FORM_OPENER = ValueTokenizer.HASH_FORM_OPENER;

  /** @type {string} The closer of a hash form, as the tokenizer spells it. */
  static HASH_FORM_CLOSER = ValueTokenizer.HASH_FORM_CLOSER;

  /**
   * @type {string} What is required among the base64 digits of a hash form,
   * for a syntax error there.
   */
  static #BASE64_DIGITS_WHAT =
    `base64 digits or \`${BaseValueParser.HASH_FORM_CLOSER}\``;

  /** @type {RegExp} Matcher for text with a decimal digit in it. */
  static #DIGIT_REGEX = /[0-9]/;

  /**
   * @type {string} What is required among the hex digits of a hash form,
   * for a syntax error there.
   */
  static #HEX_DIGITS_WHAT =
    `hex digits or \`${BaseValueParser.HASH_FORM_CLOSER}\``;

  /**
   * @type {RegExp} Matcher for a float literal with a nonzero digit before
   * any exponent, that is, one whose value is not zero.
   */
  static #NONZERO_SIGNIFICAND_REGEX = /^[^eE]*[1-9]/;

  /** @type {RegExp} Matcher for a single whitespace character. */
  static #WHITESPACE_REGEX = /^[ \t\r\n]$/;

  /** @type {RegExp} Matcher for a single word character. */
  static #WORD_CHAR_REGEX = /[0-9A-Za-z_]/;

  /**
   * Checks the length of a hash form's digits so far, which are taken
   * together as one string, against `StringUtil.MAX_LENGTH`.
   *
   * @param {number} count How many digits so far.
   * @param {Token} token The digits token just read, for the error.
   * @throws {FabrivalSyntaxError} Thrown if the count is past the limit.
   */
  static #checkPayloadLength(count, token) {
    if (count > StringUtil.MAX_LENGTH) {
      throw FabrivalSyntaxError.payloadTooLong(
        StringUtil.MAX_LENGTH, token.location);
    }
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
   * Indicates whether a float literal is out of range: its value, as the
   * conversion rounds it, is a zero or not finite, which the literal itself
   * does not say. That is, a literal with a nonzero digit before any
   * exponent became a zero, or a literal with digits (not `infinity` or
   * `nan`) became an infinity.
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
   * Gets the tag an unquoted tag token spells, which must be in the unquoted
   * form (`@this/util`'s `TagSyntax`): the interchange tag syntax, or a
   * `.`-joined run of identifiers with an optional `@<version>` that is a
   * decimal integer of at least 1 with no leading zero. A word the
   * tokenizer vouches is an identifier (`Token`'s `isIdentifier`) is in that
   * form, and is taken without testing its text again.
   *
   * @param {Token} token The `word` or `number` token.
   * @returns {string} The tag.
   * @throws {FabrivalSyntaxError} Thrown if the token is not such a tag.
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
        throw FabrivalSyntaxError.invalidTag(text, token.location);
      }

      default: {
        throw FabrivalSyntaxError.invalidTagVersion(text, token.location);
      }
    }
  }

  /**
   * Converts a keyword token (`true`, `false`, `null`, `undefined`,
   * `infinity`, `nan`) to its value.
   *
   * @param {object} token The word token.
   * @returns {BaseFabricValue} The value.
   */
  static #valueFromKeyword(token) {
    switch (token.text) {
      case 'true':      return FabricBoolean.TRUE;
      case 'false':     return FabricBoolean.FALSE;
      case 'null':      return FabricNull.INSTANCE;
      case 'undefined': return FabricUndefined.INSTANCE;
      case 'infinity':  return new FabricFloat(Infinity);
      case 'nan':       return new FabricFloat(NaN);
    }

    throw FabrivalSyntaxError.unexpectedWord(token.text, token.location);
  }

  /**
   * Converts a number token to its value.
   *
   * @param {object} token The number token.
   * @returns {FabricInteger|FabricFloat} The value.
   */
  static #valueFromNumber(token) {
    const number = token.value;

    if (typeof number === 'bigint') {
      return new FabricInteger(number);
    } else if (number === null) {
      throw FabrivalSyntaxError.invalidNumber(token.text, token.location);
    } else if (((number === 0) || !Number.isFinite(number))
        && BaseValueParser.#isOutOfRange(number, token.text)) {
      throw FabrivalSyntaxError.numberOutOfRange(token.text, token.location);
    }

    return new FabricFloat(number);
  }

  static {
    Object.freeze(this);
  }
}
