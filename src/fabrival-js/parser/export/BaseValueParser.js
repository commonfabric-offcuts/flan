import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat,
  FabricHash, FabricInstance, FabricInteger, FabricNull, FabricRecord,
  FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import {
  FabrivalInternalError, FabrivalSyntaxError, PrimitivePayloadProblem
} from '@this/error';
import { FormatLimits, StringUtil, TagSyntax } from '@this/util';

import { Base64UrlPayload } from '#p/Base64UrlPayload';
import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';
import { HexPayload } from '#p/HexPayload';
import { HexTokenizer } from '#p/HexTokenizer';
import { ValueFrame } from '#p/ValueFrame';
import { ValueTokenizer } from '#p/ValueTokenizer';
import { BaseParser } from '#x/BaseParser';
import { PrimitiveFormUtil } from '#x/PrimitiveFormUtil';

/** @typedef {import('@this/lexer').Token} Token */
/** @typedef {InstanceType<typeof FabricArray.Builder>} ArrayBuilder */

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
 * Containers are read by a loop over a stack of the containers open (see
 * {@link #valueFrom}), so text is read to `FormatLimits.MAX_DEPTH` levels of
 * nesting whatever room the engine's call stack has, and refused past that.
 * Reading recurses only into a part, which the concrete grammar reads.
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

  //
  // Subclass contract
  //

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

  //
  // Instance members
  //

  /**
   * Parses one value, consuming its tokens. In a grammar which admits parts,
   * the result is a construction (see {@link #_impl_construct}) if the
   * value is a compound literal with parts inside it.
   *
   * @returns {BaseFabricValue|object} The value, or the construction.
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
   * read the first token to decide what it is looking at.
   *
   * @param {object} token The first token.
   * @returns {BaseFabricValue|object} The value, or the construction.
   */
  _prot_valueFrom(token) {
    return this.#valueFrom(token);
  }

  /**
   * Parses one value whose first token has been read, consuming the rest of
   * its tokens. At a value position of a compound literal, a part (see
   * {@link #_impl_parsePart}) is admitted in its place.
   *
   * Containers are read by a loop over a stack of `ValueFrame`s, one per
   * open container, so that the depth of what is read is bounded by memory,
   * not by the engine's call stack. Each step either finishes a value, which
   * goes to the innermost open container (or is the result, when none is
   * open), or opens a container and asks for the first value inside it. The
   * loop counts levels as containers open (see `ValueFrame`'s `depth`) and
   * refuses one past `FormatLimits.MAX_DEPTH` at its opening token. A part
   * is the concrete grammar's to read, and any value it reads is read by a
   * loop of its own, whose count starts again from zero.
   *
   * @param {Token} token The first token.
   * @param {?string} [position] The value position (as
   *   {@link #_impl_parsePart} names them), if this is one.
   * @returns {BaseFabricValue|object} The value, the construction, or the
   *   part.
   */
  #valueFrom(token, position = null) {
    /** @type {Array<ValueFrame>} */
    const stack = [];

    for (;;) {
      let result = this.#begin(token, position, stack);

      while (result !== BaseValueParser.#WANTS_VALUE) {
        if (stack.length === 0) {
          return result;
        }

        result = this.#feed(stack[stack.length - 1], result, stack);
      }

      // The innermost frame wants a value, and says where it starts.
      const top = stack[stack.length - 1];

      token    = /** @type {Token} */ (top.token);
      position = top.position;
    }
  }

  /**
   * Helper for {@link #valueFrom}, which begins a value at its first token:
   * a value that is a single token, or a hash form, is read whole; a
   * container opens, read whole if it is empty, and otherwise pushed.
   *
   * @param {Token} token The first token.
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The value, the construction, or the part; or
   *   {@link #WANTS_VALUE} if a container opened and wants a value.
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
          return this.#beginRecord(token, stack);
        }

        case '#': {
          return this.#beginInstance(token, stack);
        }

        case '##': {
          return this.#beginPrimitiveForm(token, stack);
        }

        case BaseValueParser.HASH_FORM_OPENER: {
          return this.#parseHashFormRest();
        }

        case '(': {
          return this.#partOrMismatch(position, token, 'a value');
        }
      }
    }

    throw this._prot_mismatch(token, 'a value');
  }

  /**
   * Helper for {@link #valueFrom}, which gives a finished value to the
   * innermost open container.
   *
   * @param {ValueFrame} frame The innermost open container.
   * @param {*} value The value, construction, or part.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} What the container then yields: the container itself,
   *   finished, or {@link #WANTS_VALUE}.
   */
  #feed(frame, value, stack) {
    switch (frame.kind) {
      case 'array': {
        return this.#arrayFeed(frame, value, stack);
      }

      case 'record': {
        return this.#recordFeed(frame, value, stack);
      }

      default: {
        return this.#payloadFeed(frame, value, stack);
      }
    }
  }

  /**
   * Gets the depth of a container (an array, a record, or an instance) about
   * to open inside the innermost open one, if any, refusing it if it would
   * be deeper than `FormatLimits.MAX_DEPTH`. It is one level deeper than the
   * container it is in, except that the payload of a primitive form adds
   * nothing.
   *
   * @param {Token} open The container's opening token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {number} The depth.
   * @throws {FabrivalSyntaxError} Thrown if it is too deep.
   */
  #depthOf(open, stack) {
    if (stack.length === 0) {
      return 1;
    }

    const outer = stack[stack.length - 1];

    if (outer.kind === 'primitive') {
      return outer.depth;
    } else if (outer.depth === FormatLimits.MAX_DEPTH) {
      throw FabrivalSyntaxError.nestingTooDeep(
        FormatLimits.MAX_DEPTH, open.location);
    }

    return outer.depth + 1;
  }

  /**
   * Parses a part at a value position, after its `(`, if the grammar admits
   * one there (see {@link #_impl_parsePart}), counting it.
   *
   * @param {?string} position The value position, or `null` if this is not
   *   one.
   * @returns {?object} The part, or `null` if none is admitted.
   */
  #partAt(position) {
    if (position === null) {
      return null;
    }

    const part = this._impl_parsePart(position);

    if (part !== null) {
      this.#partCount++;
    }

    return part;
  }

  /**
   * Parses a part at a value position, given the token just read there: if
   * it is a `(` and the grammar admits a part there, the part it begins;
   * otherwise, throws the syntax error the token is.
   *
   * @param {?string} position The value position, or `null` if this is not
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
   * @returns {*} The empty array, or {@link #WANTS_VALUE}.
   */
  #beginArray(open, stack) {
    const depth = this.#depthOf(open, stack);
    const token = this._prot_next();

    if (token.isPunctuation(']')) {
      return new FabricArray.Builder().build();
    }

    const frame = new ValueFrame('array', depth);

    frame.builder = new FabricArray.Builder();
    stack.push(frame);

    return this.#arrayItemAt(frame, token, stack);
  }

  /**
   * Adds an item to an open array: a value, a run of holes (its count), a
   * part, or a construction. The array so far is a `FabricArray.Builder`
   * until its first part or construction, and from then on the items, as
   * {@link #_impl_construct} takes them.
   *
   * @param {ValueFrame} frame The array.
   * @param {*} item The item.
   */
  #arrayAdd(frame, item) {
    if (typeof item === 'number') {
      frame.length += item;
    } else {
      frame.length++;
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
      // The first part (or construction): the array is a construction.
      frame.items = BaseValueParser.#itemsOf(builder.build());
      frame.items.push(item);
    }
  }

  /**
   * Finishes an open array, after its `]`, closing it.
   *
   * @param {ValueFrame} frame The array.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {FabricArray|object} The array value, or the construction.
   */
  #arrayEnd(frame, stack) {
    stack.pop();

    return (frame.items === null)
      ? /** @type {ArrayBuilder} */ (frame.builder).build()
      : this._impl_construct('array', frame.items);
  }

  /**
   * Gives an open array the element it wanted, and reads on: the separator,
   * and then any holes, until the array wants another value or is finished.
   *
   * @param {ValueFrame} frame The array.
   * @param {*} item The element: a value, a part, or a construction.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The array, finished, or {@link #WANTS_VALUE}.
   */
  #arrayFeed(frame, item, stack) {
    this.#arrayAdd(frame, item);

    const separator = this._prot_next();

    if (separator.isPunctuation(']')) {
      return this.#arrayEnd(frame, stack);
    } else if (!separator.isPunctuation(',')) {
      throw this._prot_mismatch(separator, '`,` or `]`');
    }

    return this.#arrayItemAt(frame, this._prot_next(), stack);
  }

  /**
   * Reads an open array's items from the first token of one: each run of
   * holes, and each value that is a single token, with the separator after
   * it, until an item is any other value (which the array then wants,
   * starting at that token) or the array is finished.
   *
   * @param {ValueFrame} frame The array.
   * @param {Token} token The item's first token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The array, finished, or {@link #WANTS_VALUE}.
   */
  #arrayItemAt(frame, token, stack) {
    for (;;) {
      if (frame.length === FabricArray.MAX_LENGTH) {
        throw FabrivalSyntaxError.arrayTooLong(
          FabricArray.MAX_LENGTH, token.location);
      }

      let item;

      if ((token.kind === 'word') && (token.text === 'void')) {
        item = this.#parseHoleRunRest(frame.length);
      } else {
        item = BaseValueParser.#leafFrom(token);

        if (item === null) {
          frame.token    = token;
          frame.position = 'element';
          return BaseValueParser.#WANTS_VALUE;
        }
      }

      this.#arrayAdd(frame, item);

      const separator = this._prot_next();

      if (separator.isPunctuation(']')) {
        return this.#arrayEnd(frame, stack);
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
   * Adds to a hash form's payload as many whole runs of digits as the stream
   * has buffered, read as one token by the payload's tokenizer (see
   * `nextRuns()` of `HexTokenizer` and `Base64UrlTokenizer`), if there are
   * any, and if they would not make the digits too long; otherwise reads
   * nothing, leaving the runs to be read a token at a time, which finds the
   * run that passes the limit.
   *
   * @param {HexTokenizer|Base64UrlTokenizer} tokenizer The payload's
   *   tokenizer.
   * @param {HexPayload|Base64UrlPayload} payload The payload so far.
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
   * Parses the hex digits of a hash form, after the `0x` marker, through
   * and including the closer: runs of digits with whitespace between, taken
   * together, and decoded run by run (see {@link HexPayload}).
   *
   * @param {boolean} allowEmpty Whether no digits at all is acceptable.
   * @returns {FabricBytes} The bytes.
   */
  #parseHexContent(allowEmpty) {
    const payload = new HexPayload();
    let   first   = null; // The first digits token, for errors.
    let   runs    = 0;    // How many runs have been read a token at a time.

    for (;;) {
      if ((runs >= BaseValueParser.#RUNS_BEFORE_BULK)
          && this.#addRuns(this.#hexTokenizer, payload)) {
        continue;
      }

      const token = this.#hexTokenizer.next();

      if (token.isPunctuation(BaseValueParser.HASH_FORM_CLOSER)) {
        if (!allowEmpty && (first === null)) {
          throw FabrivalSyntaxError.emptyHashPayload(token.location);
        }
        break;
      } else if (token.kind !== 'hexRun') {
        throw this._prot_mismatch(token, BaseValueParser.#HEX_DIGITS_WHAT);
      }

      const run = token.value;

      first ??= token;
      runs++;

      // A run that would make the digits too long is checked for what else
      // is wrong with it, rather than added.
      if ((payload.digitCount + run.length) > StringUtil.MAX_LENGTH) {
        if (!BaseValueParser.#HEX_DIGITS_REGEX.test(run)) {
          throw FabrivalSyntaxError.invalidHexDigits(run, token.location);
        }
        BaseValueParser.#checkPayloadLength(
          payload.digitCount + run.length, token);
      } else if (!payload.add(run)) {
        throw FabrivalSyntaxError.invalidHexDigits(run, token.location);
      }
    }

    if (payload.hasDigitOver) {
      // There are digits, so there is a first token.
      throw FabrivalSyntaxError.oddHexDigits(
        payload.digits, /** @type {Token} */ (first).location);
    }

    // The payload's buffer is its own, and the payload is used no further.
    return FabricBytes._unsafe_adoptBytes(payload.bytes);
  }

  /**
   * Parses the base64 digits of a hash form, after the marker (or where the
   * default base applies), through and including the closer: runs of digits
   * with whitespace between, taken together and validated as one base64url
   * text, and decoded run by run (see {@link Base64UrlPayload}).
   *
   * @param {boolean} allowEmpty Whether no digits at all is acceptable.
   * @returns {FabricBytes} The bytes.
   */
  #parseBase64Content(allowEmpty) {
    const payload = new Base64UrlPayload();
    let   first   = null; // The first digits token, for errors.
    let   runs    = 0;    // How many runs have been read a token at a time.

    for (;;) {
      if ((runs >= BaseValueParser.#RUNS_BEFORE_BULK) && payload.isDecoding
          && this.#addRuns(this.#base64UrlTokenizer, payload)) {
        continue;
      }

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
      runs++;
      BaseValueParser.#checkPayloadLength(
        payload.digitCount + token.value.length, token);
      payload.add(token.value);
    }

    if (first === null) {
      return new FabricBytes(new Uint8Array(0));
    }

    // Recognition rules, in this order: a standard-base64 character, then
    // padding, then the length, then canonical form. The runs can contain
    // nothing else, since the tokenizer scans exactly the base64url alphabet
    // plus `+`, `/`, and `=`. There are digits, so there is a first token,
    // which locates any problem.
    const standard = payload.standardCharacter;

    if (standard !== null) {
      throw FabrivalSyntaxError.hashPayloadStandardBase64Character(
        standard, first.location);
    } else if (payload.padded) {
      throw FabrivalSyntaxError.hashPayloadPadded(first.location);
    }

    switch (payload.problem) {
      case null: {
        break;
      }

      case 'badLength': {
        throw FabrivalSyntaxError.hashPayloadBadLength(first.location);
      }

      default: {
        throw FabrivalSyntaxError.hashPayloadNonCanonical(first.location);
      }
    }

    // The payload's buffer is its own, and the payload is used no further.
    return FabricBytes._unsafe_adoptBytes(payload.bytes);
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
   * Parses the rest of a run of holes in an array, after its `void`: nothing
   * more for one hole, or `* <N>` for `N` of them, or `* (...)`, a part in
   * the count's place.
   *
   * @param {number} length The array's length so far, holes included, a
   *   part counting as one.
   * @returns {number|object} The count, or the part.
   */
  #parseHoleRunRest(length) {
    if (!this._prot_consumePunctuation('*')) {
      return 1;
    }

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

    return Number(countToken.value);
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
   * Begins an instance, after its `#`: the tag (or a part in its place),
   * which must immediately follow the `#`, and then the payload, which is
   * either in parentheses, `#<tag>(<payload>)` (a value, or what the grammar
   * admits there instead; see {@link #_impl_parseParenthesizedPayload}), or
   * an array or record literal written directly, `#<tag> [...]` or
   * `#<tag> {...}`, with whitespace optional before the `(`, `[`, or `{`.
   *
   * @param {Token} hash The `#` token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The instance, finished, or {@link #WANTS_VALUE}.
   */
  #beginInstance(hash, stack) {
    const depth = this.#depthOf(hash, stack);

    this.#expectAdjacent(hash, 'a tag');

    const frame = new ValueFrame('instance', depth);

    frame.parts = this.#partCount;
    frame.tag   = this.#parseTag(false);
    stack.push(frame);

    return this.#payloadAt(frame, 'instancePayload', stack);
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
   * Reads the start of the payload that instances and primitive forms share,
   * after the tag or name: either in parentheses, `(<payload>)` (a value, or
   * what the grammar admits there instead; see
   * {@link #_impl_parseParenthesizedPayload}), or an array or record literal
   * written directly, with whitespace optional before the `(`, `[`, or `{`.
   *
   * @param {ValueFrame} frame The instance or primitive form.
   * @param {string} position The position, for the grammar's hook:
   *   `instancePayload` or `primitivePayload`.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The instance or primitive form, finished (when the grammar
   *   admitted what is in the parentheses), or {@link #WANTS_VALUE}.
   */
  #payloadAt(frame, position, stack) {
    const open = this._prot_next();

    if (open.isPunctuation('[') || open.isPunctuation('{')) {
      frame.first = open;
      frame.token = open;
      return BaseValueParser.#WANTS_VALUE;
    } else if (!open.isPunctuation('(')) {
      throw this._prot_mismatch(open, '`(`, `[`, or `{`');
    }

    const admitted = this._impl_parseParenthesizedPayload(position);

    if (admitted !== null) {
      if (!(admitted instanceof BaseFabricValue)) {
        this.#partCount++;
      }

      frame.first = open;
      return this.#payloadEnd(frame, admitted, stack);
    }

    const first = this._prot_next();

    frame.first      = first;
    frame.closeParen = true;
    frame.token      = first;
    return BaseValueParser.#WANTS_VALUE;
  }

  /**
   * Finishes an instance or a primitive form, given its payload, closing it.
   * A primitive form with no parts in it is the value its payload denotes,
   * checked against its type with `PrimitiveFormUtil`.
   *
   * @param {ValueFrame} frame The instance or primitive form.
   * @param {*} payload The payload: a value, a part, or a construction.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {BaseFabricValue|object} The value, or the construction.
   */
  #payloadEnd(frame, payload, stack) {
    stack.pop();

    if (frame.kind === 'instance') {
      return (this.#partCount === frame.parts)
        ? new FabricInstance(
          /** @type {FabricSymbol} */ (frame.tag),
          /** @type {BaseFabricValue} */ (payload))
        : this._impl_construct('instance', [frame.tag, payload]);
    } else if (this.#partCount !== frame.parts) {
      return this._impl_construct('primitive', [frame.typeName, payload]);
    }

    const result = PrimitiveFormUtil.valueFrom(
      /** @type {string} */ (frame.typeName),
      /** @type {BaseFabricValue} */ (payload));

    if (result instanceof PrimitivePayloadProblem) {
      throw FabrivalSyntaxError.badPrimitivePayload(
        result, /** @type {Token} */ (frame.first).location);
    }

    return result;
  }

  /**
   * Gives an open instance or primitive form the payload it wanted, after
   * which only the `)` of a payload in parentheses remains.
   *
   * @param {ValueFrame} frame The instance or primitive form.
   * @param {*} payload The payload: a value, a part, or a construction.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {BaseFabricValue|object} The value, or the construction.
   */
  #payloadFeed(frame, payload, stack) {
    if (frame.closeParen) {
      this._prot_expectPunctuation(')');
    }

    return this.#payloadEnd(frame, payload, stack);
  }

  /**
   * Begins a primitive form, `##<name>(<payload>)` (or with an array or
   * record payload written directly, as an instance's may be), after its
   * `##`, which the name must immediately follow. Which types have the form
   * is the data model's to say (each class's `HAS_PRIMITIVE_FORM`, through
   * the type registry), not a list here. For a type with a direct syntax,
   * the payload must be a value of that type and is the result; for the
   * primitive-only types, the payload is an integer or a record of the shape
   * the manual gives for that type (`PrimitiveFormUtil` says which). The
   * payload is read as an instance's is, parts and all; the name is not a
   * value position. A primitive form with parts is a construction, whose
   * payload is checked when it is evaluated. Neither the form nor the
   * container that is its payload is a level of nesting.
   *
   * @param {Token} marker The `##` token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The value or construction, finished, or
   *   {@link #WANTS_VALUE}.
   */
  #beginPrimitiveForm(marker, stack) {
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

    const depth = (stack.length === 0) ? 0 : stack[stack.length - 1].depth;
    const frame = new ValueFrame('primitive', depth);

    frame.parts    = this.#partCount;
    frame.typeName = typeName;
    stack.push(frame);

    return this.#payloadAt(frame, 'primitivePayload', stack);
  }

  /**
   * Begins a record, after its `{`: read whole if it is empty, and otherwise
   * opened, wanting its first value. A record literal may not name a key
   * twice; this is checked once the closing `}` is read, when it is known
   * whether the record is a literal or a construction (which may), and costs
   * nothing more than building the record: a repeat shows as a record with
   * fewer properties than were written, and only then is the repeat located
   * (see {@link #duplicateKeyError}).
   *
   * @param {Token} open The `{` token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The empty record, or {@link #WANTS_VALUE}.
   */
  #beginRecord(open, stack) {
    const depth = this.#depthOf(open, stack);
    const parts = this.#partCount;
    const token = this._prot_nextInTagPlace();

    if (token.isPunctuation('}')) {
      return new FabricRecord([]);
    }

    const frame = new ValueFrame('record', depth);

    frame.parts   = parts;
    frame.entries = [];
    frame.open    = open;
    stack.push(frame);

    return this.#recordEntryAt(frame, token, stack);
  }

  /**
   * Finishes an open record, after its `}`, closing it.
   *
   * @param {ValueFrame} frame The record.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {FabricRecord|object} The record value, or the construction.
   */
  #recordEnd(frame, stack) {
    const entries = /** @type {Array<Array<*>>} */ (frame.entries);

    stack.pop();

    if (this.#partCount !== frame.parts) {
      return this._impl_construct('record', entries);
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
   * Reads an open record's entries from the first token of one: its key (or
   * a part in the key's place) and `:`, and then, for each entry whose value
   * is a single token, the value and the separator after it, until an
   * entry's value is any other value (which the record then wants, starting
   * at its first token) or the record is finished.
   *
   * @param {ValueFrame} frame The record.
   * @param {Token} token The key's token.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The record or construction, finished, or
   *   {@link #WANTS_VALUE}.
   */
  #recordEntryAt(frame, token, stack) {
    const entries = /** @type {Array<Array<*>>} */ (frame.entries);

    for (;;) {
      const key = this.#recordKeyFrom(token);

      this._prot_expectPunctuation(':');

      const first = this._prot_next();
      const leaf  = BaseValueParser.#leafFrom(first);

      if (leaf === null) {
        frame.key      = key;
        frame.token    = first;
        frame.position = 'recordValue';
        return BaseValueParser.#WANTS_VALUE;
      }

      entries.push([key, leaf]);

      const separator = this._prot_next();

      if (separator.isPunctuation('}')) {
        return this.#recordEnd(frame, stack);
      } else if (!separator.isPunctuation(',')) {
        throw this._prot_mismatch(separator, '`,` or `}`');
      }

      token = this._prot_nextInTagPlace();
    }
  }

  /**
   * Gives an open record the value it wanted, and reads on: the separator,
   * and then either the next entry or the record's end.
   *
   * @param {ValueFrame} frame The record.
   * @param {*} value The value: a value, a part, or a construction.
   * @param {Array<ValueFrame>} stack The open containers.
   * @returns {*} The record or construction, finished, or
   *   {@link #WANTS_VALUE}.
   */
  #recordFeed(frame, value, stack) {
    /** @type {Array<Array<*>>} */ (frame.entries).push([frame.key, value]);

    const separator = this._prot_next();

    if (separator.isPunctuation('}')) {
      return this.#recordEnd(frame, stack);
    } else if (!separator.isPunctuation(',')) {
      throw this._prot_mismatch(separator, '`,` or `}`');
    }

    return this.#recordEntryAt(frame, this._prot_nextInTagPlace(), stack);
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
   * @type {number} How many runs of a hash form's payload are read a token
   * at a time before the parser reads them, where it can, as many at once
   * as the stream has buffered: enough that a payload written on one line
   * (in groups or not) is read without trying, few enough that a long
   * payload in groups is read nearly all at once.
   */
  static #RUNS_BEFORE_BULK = 8;

  /** @type {RegExp} Matcher for text of nothing but hex digits. */
  static #HEX_DIGITS_REGEX = /^[0-9a-fA-F]*$/;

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

  /**
   * @type {symbol} What a step of {@link #valueFrom} yields when the
   * innermost open container wants a value, rather than a finished value.
   */
  static #WANTS_VALUE = Symbol('wantsValue');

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
   * Gets the value a token is by itself, if it is one: a string, a symbol, a
   * number, or a keyword (whose word must be one; see
   * {@link #valueFromKeyword}).
   *
   * @param {Token} token The token.
   * @returns {?BaseFabricValue} The value, or `null` if the token is not of
   *   a kind that is a value by itself.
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
        return BaseValueParser.#valueFromKeyword(token);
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
