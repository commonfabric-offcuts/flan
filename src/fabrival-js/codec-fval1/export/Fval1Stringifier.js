import { BaseFabricValue, FabricInteger, FabricRecord, FabricString, Hole } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalInternalError, FabrivalRuntimeError
} from '@this/error';
import { IntfOutputSink, Span, SpanKind, SpanSink, TextSink } from '@this/output';
import { Base64Url, IdentifierUtil, StringUtil, TagSyntax } from '@this/util';

/**
 * Converter from `FabricValue`s to FVAL1 text, per the manual's FVAL1 chapter:
 * compact single-line form and simple indented form. The text comes either
 * plain ({@link Fval1Stringifier.stringify}) or as a sequence of spans
 * ({@link Fval1Stringifier.spans}), each a piece of text with its kind, which a
 * renderer may style. Both lay the value out with the same code, which
 * writes to an {@link IntfOutputSink}; the two differ only in the sink they
 * pass it, so the plain path builds no spans at all.
 *
 * FVAL1 is strict: a value with a tag outside its syntax (an instance
 * tagged `widget`, `core.Globals`, or `"Odd Tag"`, none a type tag; a hash
 * tagged `"x-y"`, not a tag) is refused, not quoted. The layout is an
 * instance's, so that a subclass can reuse it all and differ only in how it
 * writes a tag ({@link #_impl_tagText}): the `debug` writer (`@this/debug`'s
 * `DebugStringifier`) does so to write every value. The static entry points
 * write with one shared instance.
 */
export class Fval1Stringifier {
  /**
   * Constructs an instance. An instance has no state: its class decides how
   * tags are written (see {@link #_impl_tagText}).
   */
  constructor() {
    Object.freeze(this);
  }

  /**
   * Writes a value in the given format to a sink. This is the entry point a
   * subclass's own static methods use; {@link Fval1Stringifier.stringify} and
   * {@link Fval1Stringifier.spans} wrap it.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   * @throws {FabrivalRuntimeError} Thrown if the value has a tag that
   *   {@link #_impl_tagText} refuses.
   */
  write(value, format, out) {
    this.#write(value, format, out);
  }

  /**
   * Converts a tag (an instance type tag or a hash algorithm tag) to its
   * output text. FVAL1 writes an instance tag only if it fits the type tag
   * syntax, and a hash tag only if it fits the tag syntax (both
   * `@this/util`'s `TagSyntax`), as itself, and refuses any other. A
   * subclass may write other tags some other way; this is the only
   * difference the layout code allows.
   *
   * @param {string} tag The tag's text, its symbol's string.
   * @param {boolean} isHash Whether it is a hash algorithm tag (else an
   *   instance type tag).
   * @returns {string} The text.
   * @throws {FabrivalRuntimeError} Thrown if the tag cannot be written.
   */
  _impl_tagText(tag, isHash) {
    if (isHash ? TagSyntax.isTag(tag) : TagSyntax.isTypeTag(tag)) {
      return tag;
    }

    throw isHash
      ? FabrivalRuntimeError.fval1HashTagNotWritable(tag)
      : FabrivalRuntimeError.fval1InstanceTagNotWritable(tag);
  }

  /**
   * Writes a value in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   */
  #compact(value, out) {
    switch (value.typeName) {
      case 'array': {
        const elements = value.elements;
        out.emit(SpanKind.DELIMITER, '[');
        for (let i = 0; i < elements.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          const holes = Fval1Stringifier.#holesAt(elements, i);
          if (holes === 0) {
            this.#compact(elements[i], out);
          } else {
            Fval1Stringifier.#holes(holes, false, out);
            i += holes - 1;
          }
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'bytes': {
        const bytes = value.value;
        out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_OPENER);
        out.emit(SpanKind.KEYWORD, '0x');
        if (bytes.length !== 0) {
          out.emit(SpanKind.WHITESPACE, ' ');
          out.emit(SpanKind.BYTES,
            Fval1Stringifier.#hexOf(bytes, 0, bytes.length));
        }
        out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_CLOSER);
        break;
      }

      case 'hash': {
        out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_OPENER);
        out.emit(SpanKind.TYPE, this._impl_tagText(value.tag.string, true));
        out.emit(SpanKind.PUNCTUATION, ':');
        out.emit(SpanKind.BYTES, Base64Url.encode(value.bytes.value));
        out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_CLOSER);
        break;
      }

      case 'instance': {
        this.#compactTagged(this.#instanceTagText(value), value.payload, out);
        break;
      }

      case 'record': {
        const keys = value.sortedKeys;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.emit(SpanKind.KEY, Fval1Stringifier.#keyText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          this.#compact(value.getOrNull(keys[i]), out);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      default: {
        const payload = Fval1Stringifier.#primitivePayloadOf(value);
        if (payload === null) {
          Fval1Stringifier.#atom(value, out);
          break;
        }
        this.#compactTagged(
          Fval1Stringifier.#primitiveTypeText(value), payload, out);
        break;
      }
    }
  }

  /**
   * Writes a value in simple indented form, at the given indentation. The
   * first line written carries no indentation (the caller places it);
   * subsequent lines are indented relative to `indent`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   */
  #indented(value, indent, out) {
    switch (value.typeName) {
      case 'array': {
        const elements = value.elements;
        const inner    = indent + Fval1Stringifier.#INDENT;
        out.emit(SpanKind.DELIMITER, '[');
        for (let i = 0; i < elements.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          const holes = Fval1Stringifier.#holesAt(elements, i);
          if (holes === 0) {
            this.#indented(elements[i], inner, out);
          } else {
            Fval1Stringifier.#holes(holes, true, out);
            i += holes - 1;
          }
        }
        if (elements.length !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'bytes': {
        Fval1Stringifier.#indentedBytes(value.value, indent, out);
        break;
      }

      case 'hash': {
        this.#indentedHash(value, indent, out);
        break;
      }

      case 'instance': {
        this.#indentedTagged(
          this.#instanceTagText(value), value.payload, indent, out);
        break;
      }

      case 'record': {
        const keys  = value.sortedKeys;
        const inner = indent + Fval1Stringifier.#INDENT;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          out.emit(SpanKind.KEY, Fval1Stringifier.#keyText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          out.emit(SpanKind.WHITESPACE, ' ');
          this.#indented(value.getOrNull(keys[i]), inner, out);
        }
        if (keys.length !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      default: {
        this.#indentedPrimitive(value, indent, out);
        break;
      }
    }
  }

  /**
   * Writes a `hash` value in simple indented form: on one line if its
   * payload is short enough, otherwise with the payload broken into lines,
   * each one level in.
   *
   * @param {BaseFabricValue} hash The hash.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   */
  #indentedHash(hash, indent, out) {
    const payload = Base64Url.encode(hash.bytes.value);
    const perLine = Fval1Stringifier.#HASH_CHARS_PER_LINE;
    const inner   = indent + Fval1Stringifier.#INDENT;

    out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_OPENER);
    out.emit(SpanKind.WHITESPACE, ' ');
    out.emit(SpanKind.TYPE, this._impl_tagText(hash.tag.string, true));
    out.emit(SpanKind.PUNCTUATION, ':');

    if (payload.length <= perLine) {
      out.emit(SpanKind.WHITESPACE, ' ');
      out.emit(SpanKind.BYTES, payload);
      out.emit(SpanKind.WHITESPACE, ' ');
    } else {
      for (let i = 0; i < payload.length; i += perLine) {
        out.newline(inner);
        out.emit(SpanKind.BYTES, payload.slice(i, i + perLine));
      }
      out.newline(indent);
    }

    out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_CLOSER);
  }

  /**
   * Makes the text an instance begins with: the `#` marker and the tag, one
   * piece (as a symbol's `@` is part of its piece).
   *
   * @param {BaseFabricValue} instance The instance.
   * @returns {string} The text.
   * @throws {FabrivalRuntimeError} Thrown if the tag cannot be written.
   */
  #instanceTagText(instance) {
    return `#${this._impl_tagText(instance.tag.string, false)}`;
  }

  /**
   * Writes a value of a type with no structure of its own in simple indented
   * form: an atom, or the primitive form of a type with no direct syntax.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   */
  #indentedPrimitive(value, indent, out) {
    const payload = Fval1Stringifier.#primitivePayloadOf(value);

    if (payload === null) {
      Fval1Stringifier.#atom(value, out);
    } else {
      this.#indentedTagged(
        Fval1Stringifier.#primitiveTypeText(value), payload, indent, out);
    }
  }

  /**
   * Writes the tagged shape that instances and primitive forms share, in
   * compact form: the tag text (`#<tag>` or `##<name>`), then the payload,
   * directly if it is an array or a record and in parentheses otherwise.
   *
   * @param {string} tagText The tag text, marker included.
   * @param {BaseFabricValue} payload The payload.
   * @param {IntfOutputSink} out Where to write.
   */
  #compactTagged(tagText, payload, out) {
    out.emit(SpanKind.TYPE, tagText);

    if (Fval1Stringifier.#isBracketed(payload)) {
      this.#compact(payload, out);
    } else {
      out.emit(SpanKind.DELIMITER, '(');
      this.#compact(payload, out);
      out.emit(SpanKind.DELIMITER, ')');
    }
  }

  /**
   * Writes the tagged shape that instances and primitive forms share, in
   * simple indented form: as {@link #compactTagged}, with a space between
   * the tag text and an array or record payload, and the payload at the
   * value's own level.
   *
   * @param {string} tagText The tag text, marker included.
   * @param {BaseFabricValue} payload The payload.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   */
  #indentedTagged(tagText, payload, indent, out) {
    out.emit(SpanKind.TYPE, tagText);

    if (Fval1Stringifier.#isBracketed(payload)) {
      out.emit(SpanKind.WHITESPACE, ' ');
      this.#indented(payload, indent, out);
    } else {
      out.emit(SpanKind.DELIMITER, '(');
      this.#indented(payload, indent, out);
      out.emit(SpanKind.DELIMITER, ')');
    }
  }

  /**
   * Writes a value in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   */
  #write(value, format, out) {
    BaseFabricValue.mustBeValue(value);

    switch (format) {
      case Fval1Stringifier.COMPACT: {
        this.#compact(value, out);
        return;
      }

      case Fval1Stringifier.SIMPLE_INDENTED: {
        this.#indented(value, '', out);
        return;
      }

      case Fval1Stringifier.COMPACT_PREFIXED: {
        out.emit(SpanKind.PREFIX, Fval1Stringifier.#PREFIX);
        this.#compact(value, out);
        return;
      }

      case Fval1Stringifier.SIMPLE_INDENTED_PREFIXED: {
        out.emit(SpanKind.PREFIX, Fval1Stringifier.#PREFIX);
        out.emit(SpanKind.WHITESPACE, ' ');
        this.#indented(value, '', out);
        return;
      }
    }

    throw FabrivalArgumentError.unknownFormat(format);
  }

  //
  // Static members
  //

  /** @type {string} Format name: compact single-line form. */
  static COMPACT = 'compact';

  /** @type {string} Format name: simple indented form. */
  static SIMPLE_INDENTED = 'simple-indented';

  /** @type {string} Format name: compact form with the `fval1:` prefix. */
  static COMPACT_PREFIXED = 'compact:prefixed';

  /**
   * @type {string} Format name: simple indented form with the `fval1:`
   * prefix.
   */
  static SIMPLE_INDENTED_PREFIXED = 'simple-indented:prefixed';

  /** @type {ReadonlyArray<string>} All the format names. */
  static FORMATS = Object.freeze([
    Fval1Stringifier.COMPACT, Fval1Stringifier.SIMPLE_INDENTED,
    Fval1Stringifier.COMPACT_PREFIXED, Fval1Stringifier.SIMPLE_INDENTED_PREFIXED
  ]);

  /** @type {string} The format prefix, written only when a format asks. */
  static #PREFIX = 'fval1:';

  /** @type {string} One level of indentation. */
  static #INDENT = '  ';

  /**
   * @type {string} The opener of a hash form, the bracketed form of a
   * `bytes` or `hash` value. This and {@link #HASH_FORM_CLOSER} are the one
   * place the writers spell the form's delimiters.
   */
  static #HASH_FORM_OPENER = '[:';

  /**
   * @type {string} The closer of a hash form; see {@link #HASH_FORM_OPENER}.
   */
  static #HASH_FORM_CLOSER = ':]';

  /**
   * @type {number} How many bytes of a `bytes` value fit on one line in
   * simple indented form: a value of this many or fewer is written on a
   * single line, and a longer one is broken into lines of this many.
   */
  static #BYTES_PER_LINE = 32;

  /**
   * @type {number} How many base64 characters of a hash payload go on one
   * line in simple indented form, and the most a payload may have while
   * staying on the form's single line.
   */
  static #HASH_CHARS_PER_LINE = 48;

  /**
   * @type {Fval1Stringifier} The instance the static entry points write with.
   */
  static #INSTANCE = new Fval1Stringifier();

  /** @type {ReadonlyArray<string>} Each byte value's two hex digits. */
  static #HEX = Object.freeze(Array.from(
    { length: 256 }, (_unused, b) => b.toString(16).padStart(2, '0')));

  /**
   * Converts a value to text in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #SIMPLE_INDENTED}.
   * @returns {string} The text, with no trailing newline.
   * @throws {FabrivalRuntimeError} Thrown if the value has a tag outside its
   *   syntax.
   */
  static stringify(value, format = Fval1Stringifier.SIMPLE_INDENTED) {
    const out = new TextSink();

    Fval1Stringifier.#INSTANCE.#write(value, format, out);
    return out.text;
  }

  /**
   * Converts a value to spans in the given format. The spans' text, joined,
   * is the text {@link Fval1Stringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #SIMPLE_INDENTED}.
   * @returns {ReadonlyArray<Span>} The spans.
   * @throws {FabrivalRuntimeError} Thrown if the value has a tag outside its
   *   syntax.
   */
  static spans(value, format = Fval1Stringifier.SIMPLE_INDENTED) {
    const out = new SpanSink();

    Fval1Stringifier.#INSTANCE.#write(value, format, out);
    return out.spans;
  }

  /**
   * Writes an unstructured (or barely structured) value, which is the same
   * in both formats.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   */
  static #atom(value, out) {
    switch (value.typeName) {
      case 'boolean': {
        out.emit(SpanKind.BOOLEAN, value.value ? 'true' : 'false');
        return;
      }

      case 'float': {
        out.emit(SpanKind.FLOAT, Fval1Stringifier.#floatText(value.value));
        return;
      }

      case 'integer': {
        out.emit(SpanKind.INTEGER, value.value.toString());
        return;
      }

      case 'null': {
        out.emit(SpanKind.NULL, 'null');
        return;
      }

      case 'string': {
        out.emit(SpanKind.STRING, Fval1Stringifier.#stringText(value.value));
        return;
      }

      case 'symbol': {
        out.emit(SpanKind.SYMBOL, Fval1Stringifier.#symbolText(value.string));
        return;
      }

      case 'undefined': {
        out.emit(SpanKind.NULL, 'undefined');
        return;
      }
    }

    throw FabrivalInternalError.unexpectedTypeName(value.typeName);
  }

  /**
   * Converts a float to text, per the manual's `float` page: ECMAScript
   * `Number::toString`, plus a trailing `.` when the result would otherwise
   * look like an integer, and `infinity` / `-infinity` / `nan`.
   *
   * @param {number} value The float.
   * @returns {string} The text.
   */
  static #floatText(value) {
    if (!Number.isFinite(value)) {
      if (Number.isNaN(value)) {
        return 'nan';
      }
      return (value > 0) ? 'infinity' : '-infinity';
    } else if (Object.is(value, -0)) {
      return '-0.';
    }

    // `Number::toString` writes a whole number below 1e21 as bare digits,
    // and anything else with a `.` or an exponent.
    const text = String(value);

    return (Number.isInteger(value) && (Math.abs(value) < 1e21))
      ? `${text}.`
      : text;
  }

  /**
   * Converts a range of bytes to lower case hex.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} start The index of the first byte to convert.
   * @param {number} end The index just past the last.
   * @returns {string} The hex.
   */
  static #hexOf(bytes, start, end) {
    let result = '';

    for (let i = start; i < end; i++) {
      result += Fval1Stringifier.#HEX[bytes[i]];
    }

    return result;
  }

  /**
   * Writes a run of holes: `void` for one, `void * <N>` (indented) or
   * `void*<N>` (compact) for more.
   *
   * @param {number} holes The count.
   * @param {boolean} spaced Whether to space around the `*`.
   * @param {IntfOutputSink} out Where to write.
   */
  static #holes(holes, spaced, out) {
    out.emit(SpanKind.KEYWORD, 'void');

    if (holes !== 1) {
      if (spaced) {
        out.emit(SpanKind.WHITESPACE, ' ');
      }
      out.emit(SpanKind.PUNCTUATION, '*');
      if (spaced) {
        out.emit(SpanKind.WHITESPACE, ' ');
      }
      out.emit(SpanKind.INTEGER, String(holes));
    }
  }

  /**
   * Counts the run of adjacent holes starting at an index of an array's
   * elements, so that the run is written as one item.
   *
   * @param {ReadonlyArray<*>} elements The elements.
   * @param {number} index The index.
   * @returns {number} The length of the run, `0` if the element at `index`
   *   is not a hole.
   */
  static #holesAt(elements, index) {
    let end = index;

    while ((end < elements.length) && (elements[end] === Hole.INSTANCE)) {
      end++;
    }

    return end - index;
  }

  /**
   * Writes a `bytes` value in simple indented form: on one line if it is
   * short enough, otherwise broken into lines, each one level in. Either way
   * the bytes go in groups of four.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   */
  static #indentedBytes(bytes, indent, out) {
    const perLine = Fval1Stringifier.#BYTES_PER_LINE;
    const oneLine = (bytes.length <= perLine);
    const inner   = indent + Fval1Stringifier.#INDENT;

    if (bytes.length === 0) {
      out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_OPENER);
      out.emit(SpanKind.KEYWORD, '0x');
      out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_CLOSER);
      return;
    }

    out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_OPENER);
    out.emit(SpanKind.WHITESPACE, ' ');
    out.emit(SpanKind.KEYWORD, '0x');

    for (let i = 0; i < bytes.length; i += perLine) {
      if (oneLine) {
        out.emit(SpanKind.WHITESPACE, ' ');
      } else {
        out.newline(inner);
      }
      const end = Math.min(i + perLine, bytes.length);
      for (let j = i; j < end; j += 4) {
        if (j !== i) {
          out.emit(SpanKind.WHITESPACE, ' ');
        }
        out.emit(SpanKind.BYTES,
          Fval1Stringifier.#hexOf(bytes, j, Math.min(j + 4, end)));
      }
    }

    if (oneLine) {
      out.emit(SpanKind.WHITESPACE, ' ');
    } else {
      out.newline(indent);
    }

    out.emit(SpanKind.DELIMITER, Fval1Stringifier.#HASH_FORM_CLOSER);
  }

  /**
   * Indicates whether an instance's payload is written directly after the
   * tag, with its own brackets (an array or a record), rather than in
   * parentheses.
   *
   * @param {BaseFabricValue} payload The payload.
   * @returns {boolean} `true` iff so.
   */
  static #isBracketed(payload) {
    const typeName = payload.typeName;

    return (typeName === 'array') || (typeName === 'record');
  }

  /**
   * Converts a record key to its output text: unquoted if it may be written
   * unquoted (a tag or a minimal whole number, per `@this/util`'s
   * `TagSyntax`, the one predicate the reader takes keys by too), quoted
   * otherwise.
   *
   * @param {string} key The key.
   * @returns {string} The text.
   */
  static #keyText(key) {
    return TagSyntax.isUnquotedKey(key)
      ? key
      : Fval1Stringifier.#stringText(key);
  }

  /**
   * Gets the primitive-form payload of a value whose type has no direct syntax
   * (the temporal types, `keyPair`, `regExp`, `unavailable`), or `null` for a
   * value whose type has one and so never prints in primitive form.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?BaseFabricValue} The payload, or `null`.
   */
  static #primitivePayloadOf(value) {
    switch (value.typeName) {
      case 'epochNsec':
      case 'epochDay':
      case 'durationNsec':
      case 'durationDay': {
        return FabricInteger.from(value.value);
      }

      case 'keyPair': {
        return new FabricRecord([
          ['algorithm', new FabricString(value.algorithm)],
          ['publicKey', value.publicKey],
          ['privateKey', value.privateKey]
        ]);
      }

      case 'regExp': {
        return new FabricRecord([
          ['source', new FabricString(value.source)],
          ['flags', new FabricString(value.flags)],
          ['flavor', new FabricString(value.flavor)]
        ]);
      }

      case 'unavailable': {
        const entries = [['reason', new FabricString(value.reason)]];
        if (value.errorKind !== null) {
          entries.push(['errorKind', new FabricString(value.errorKind)]);
        }
        if (value.errorMessage !== null) {
          entries.push(['errorMessage', new FabricString(value.errorMessage)]);
        }
        return new FabricRecord(entries);
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Makes the type text of a primitive form: the `##` marker and the type
   * name, one piece (as a symbol's `@` is part of its piece). The name is
   * quoted only if it does not fit the unquoted syntax, which no primitive
   * type name fails to; the quoting is for the syntax's regularity.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The text.
   */
  static #primitiveTypeText(value) {
    return `##${Fval1Stringifier.#nameText(value.typeName)}`;
  }

  /**
   * Converts a string to its quoted-and-escaped output text.
   *
   * @param {string} string The string.
   * @returns {string} The text.
   */
  static #stringText(string) {
    return `"${StringUtil.escapeContent(string)}"`;
  }

  /**
   * Converts a symbol's string to the symbol's output text: `@` and the
   * string unquoted if it is in the unquoted form (`@this/util`'s
   * `TagSyntax`, the form a tag may take unquoted: `@Tag@1`,
   * `@core.Globals`), and `@` and the string quoted otherwise.
   *
   * @param {string} string The symbol's string.
   * @returns {string} The text.
   */
  static #symbolText(string) {
    return TagSyntax.isUnquoted(string)
      ? `@${string}`
      : `@${Fval1Stringifier.#stringText(string)}`;
  }

  /**
   * Converts a primitive type name to its output text: unquoted if it is an
   * identifier, quoted otherwise.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static #nameText(name) {
    return IdentifierUtil.isIdentifier(name)
      ? name
      : Fval1Stringifier.#stringText(name);
  }

  static {
    Object.freeze(this);
  }
}
