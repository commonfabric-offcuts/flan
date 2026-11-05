import { BaseFabricValue, FabricInteger, FabricRecord, FabricString, Hole } from '@this/data-model';
import { FabrivalArgumentError, FabrivalInternalError } from '@this/error';
import { IntfOutputSink, Span, SpanKind, SpanSink, TextSink } from '@this/output';
import { Base64Url, IdentifierUtil, StringUtil } from '@this/util';

/**
 * Converter from `FabricValue`s to their text forms, per the language
 * manual: compact single-line form and simple indented form. The text comes
 * either plain ({@link Stringifier.stringify}) or as a sequence of spans
 * ({@link Stringifier.spans}), each a piece of text with its kind, which a
 * renderer may style. Both lay the value out with the same code, which
 * writes to an {@link IntfOutputSink}; the two differ only in the sink they
 * pass it, so the plain path builds no spans at all.
 */
export class Stringifier {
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
    Stringifier.COMPACT, Stringifier.SIMPLE_INDENTED,
    Stringifier.COMPACT_PREFIXED, Stringifier.SIMPLE_INDENTED_PREFIXED
  ]);

  /** @type {string} The format prefix, written only when a format asks. */
  static #PREFIX = 'fval1:';

  /** @type {string} One level of indentation. */
  static #INDENT = '  ';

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
   */
  static stringify(value, format = Stringifier.SIMPLE_INDENTED) {
    const out = new TextSink();

    Stringifier.#write(value, format, out);
    return out.text;
  }

  /**
   * Converts a value to spans in the given format. The spans' text, joined,
   * is the text {@link Stringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #SIMPLE_INDENTED}.
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static spans(value, format = Stringifier.SIMPLE_INDENTED) {
    const out = new SpanSink();

    Stringifier.#write(value, format, out);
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
        out.emit(SpanKind.FLOAT, Stringifier.#floatText(value.value));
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
        out.emit(SpanKind.STRING, Stringifier.#stringText(value.value));
        return;
      }

      case 'symbol': {
        out.emit(SpanKind.SYMBOL,
          `@${Stringifier.#tagText(value.string, false)}`);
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
   * Writes a value in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   */
  static #compact(value, out) {
    switch (value.typeName) {
      case 'array': {
        const elements = value.elements;
        out.emit(SpanKind.DELIMITER, '[');
        for (let i = 0; i < elements.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          const holes = Stringifier.#holesAt(elements, i);
          if (holes === 0) {
            Stringifier.#compact(elements[i], out);
          } else {
            Stringifier.#holes(holes, false, out);
            i += holes - 1;
          }
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'bytes': {
        const bytes = value.value;
        out.emit(SpanKind.DELIMITER, '[#');
        out.emit(SpanKind.KEYWORD, '0x');
        if (bytes.length !== 0) {
          out.emit(SpanKind.WHITESPACE, ' ');
          out.emit(SpanKind.BYTES, Stringifier.#hexOf(bytes, 0, bytes.length));
        }
        out.emit(SpanKind.DELIMITER, '#]');
        break;
      }

      case 'hash': {
        out.emit(SpanKind.DELIMITER, '[#');
        out.emit(SpanKind.TYPE, Stringifier.#tagText(value.tag, false));
        out.emit(SpanKind.PUNCTUATION, ':');
        out.emit(SpanKind.BYTES, Base64Url.encode(value.bytes.value));
        out.emit(SpanKind.DELIMITER, '#]');
        break;
      }

      case 'instance': {
        out.emit(SpanKind.DELIMITER, '[:');
        out.emit(SpanKind.TYPE, Stringifier.#tagText(value.tag, true));
        out.emit(SpanKind.PUNCTUATION, ':');
        Stringifier.#compact(value.payload, out);
        out.emit(SpanKind.DELIMITER, ':]');
        break;
      }

      case 'record': {
        const keys = value.sortedKeys;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.emit(SpanKind.KEY, Stringifier.#keyText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          Stringifier.#compact(value.getOrNull(keys[i]), out);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      default: {
        const payload = Stringifier.#primitivePayloadOf(value);
        if (payload === null) {
          Stringifier.#atom(value, out);
          break;
        }
        out.emit(SpanKind.DELIMITER, '[:');
        out.emit(SpanKind.TYPE, Stringifier.#primitiveTypeText(value));
        out.emit(SpanKind.PUNCTUATION, ':');
        Stringifier.#compact(payload, out);
        out.emit(SpanKind.DELIMITER, ':]');
        break;
      }
    }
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
      result += Stringifier.#HEX[bytes[i]];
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
   * Writes a value in simple indented form, at the given indentation. The
   * first line written carries no indentation (the caller places it);
   * subsequent lines are indented relative to `indent`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   */
  static #indented(value, indent, out) {
    switch (value.typeName) {
      case 'array': {
        const elements = value.elements;
        const inner    = indent + Stringifier.#INDENT;
        out.emit(SpanKind.DELIMITER, '[');
        for (let i = 0; i < elements.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          const holes = Stringifier.#holesAt(elements, i);
          if (holes === 0) {
            Stringifier.#indented(elements[i], inner, out);
          } else {
            Stringifier.#holes(holes, true, out);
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
        Stringifier.#indentedBytes(value.value, indent, out);
        break;
      }

      case 'hash': {
        Stringifier.#indentedHash(value, indent, out);
        break;
      }

      case 'instance': {
        const inner = indent + Stringifier.#INDENT;
        out.emit(SpanKind.DELIMITER, '[:');
        out.newline(inner);
        out.emit(SpanKind.TYPE, Stringifier.#tagText(value.tag, true));
        out.emit(SpanKind.PUNCTUATION, ':');
        out.emit(SpanKind.WHITESPACE, ' ');
        Stringifier.#indented(value.payload, inner, out);
        out.newline(indent);
        out.emit(SpanKind.DELIMITER, ':]');
        break;
      }

      case 'record': {
        const keys  = value.sortedKeys;
        const inner = indent + Stringifier.#INDENT;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          out.emit(SpanKind.KEY, Stringifier.#keyText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          out.emit(SpanKind.WHITESPACE, ' ');
          Stringifier.#indented(value.getOrNull(keys[i]), inner, out);
        }
        if (keys.length !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      default: {
        Stringifier.#indentedPrimitive(value, indent, out);
        break;
      }
    }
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
    const perLine = Stringifier.#BYTES_PER_LINE;
    const oneLine = (bytes.length <= perLine);
    const inner   = indent + Stringifier.#INDENT;

    if (bytes.length === 0) {
      out.emit(SpanKind.DELIMITER, '[#');
      out.emit(SpanKind.KEYWORD, '0x');
      out.emit(SpanKind.DELIMITER, '#]');
      return;
    }

    out.emit(SpanKind.DELIMITER, '[#');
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
          Stringifier.#hexOf(bytes, j, Math.min(j + 4, end)));
      }
    }

    if (oneLine) {
      out.emit(SpanKind.WHITESPACE, ' ');
    } else {
      out.newline(indent);
    }

    out.emit(SpanKind.DELIMITER, '#]');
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
  static #indentedHash(hash, indent, out) {
    const payload = Base64Url.encode(hash.bytes.value);
    const perLine = Stringifier.#HASH_CHARS_PER_LINE;
    const inner   = indent + Stringifier.#INDENT;

    out.emit(SpanKind.DELIMITER, '[#');
    out.emit(SpanKind.WHITESPACE, ' ');
    out.emit(SpanKind.TYPE, Stringifier.#tagText(hash.tag, false));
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

    out.emit(SpanKind.DELIMITER, '#]');
  }

  /**
   * Writes a value of a type with no structure of its own in simple indented
   * form: an atom, or the primitive form of a type with no direct syntax.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   */
  static #indentedPrimitive(value, indent, out) {
    const payload = Stringifier.#primitivePayloadOf(value);

    if (payload === null) {
      Stringifier.#atom(value, out);
    } else if (payload.typeName === 'record') {
      // Instance-style: the payload record spreads across lines.
      const inner = indent + Stringifier.#INDENT;
      out.emit(SpanKind.DELIMITER, '[:');
      out.newline(inner);
      out.emit(SpanKind.TYPE, Stringifier.#primitiveTypeText(value));
      out.emit(SpanKind.PUNCTUATION, ':');
      out.emit(SpanKind.WHITESPACE, ' ');
      Stringifier.#indented(payload, inner, out);
      out.newline(indent);
      out.emit(SpanKind.DELIMITER, ':]');
    } else {
      out.emit(SpanKind.DELIMITER, '[:');
      out.emit(SpanKind.WHITESPACE, ' ');
      out.emit(SpanKind.TYPE, Stringifier.#primitiveTypeText(value));
      out.emit(SpanKind.PUNCTUATION, ':');
      out.emit(SpanKind.WHITESPACE, ' ');
      Stringifier.#indented(payload, indent, out);
      out.emit(SpanKind.WHITESPACE, ' ');
      out.emit(SpanKind.DELIMITER, ':]');
    }
  }

  /**
   * Converts a record key to its output text: unquoted if it is an
   * identifier or a minimal whole number, quoted otherwise.
   *
   * @param {string} key The key.
   * @returns {string} The text.
   */
  static #keyText(key) {
    return (IdentifierUtil.isIdentifier(key) || /^(?:0|[1-9][0-9]*)$/.test(key))
      ? key
      : Stringifier.#stringText(key);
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
   * Makes the type text of a primitive form: the `/` marker and the type
   * name, one piece (as a symbol's `@` is part of its piece). The name is
   * quoted only if it does not fit the unquoted syntax, which no primitive
   * type name fails to; the quoting is for the syntax's regularity.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The text.
   */
  static #primitiveTypeText(value) {
    return `/${Stringifier.#tagText(value.typeName, false)}`;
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
   * Converts a tag (instance type tag, hash algorithm tag, or symbol string)
   * to its output text: unquoted if it fits the unquoted syntax, quoted
   * otherwise.
   *
   * @param {string} tag The tag.
   * @param {boolean} allowVersion Whether an `@<version>` suffix is part of
   *   the unquoted syntax.
   * @returns {string} The text.
   */
  static #tagText(tag, allowVersion) {
    const match = allowVersion
      ? /^([^@]*)(?:@(0|[1-9][0-9]*))?$/.exec(tag)
      : [tag, tag];

    const nameOk = allowVersion
      ? IdentifierUtil.isHierarchicalIdentifier(match?.[1] ?? '')
      : IdentifierUtil.isIdentifier(match?.[1] ?? '');

    if (match && nameOk) {
      return tag;
    }

    return Stringifier.#stringText(tag);
  }

  /**
   * Writes a value in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   */
  static #write(value, format, out) {
    BaseFabricValue.mustBeValue(value);

    switch (format) {
      case Stringifier.COMPACT: {
        Stringifier.#compact(value, out);
        return;
      }

      case Stringifier.SIMPLE_INDENTED: {
        Stringifier.#indented(value, '', out);
        return;
      }

      case Stringifier.COMPACT_PREFIXED: {
        out.emit(SpanKind.PREFIX, Stringifier.#PREFIX);
        Stringifier.#compact(value, out);
        return;
      }

      case Stringifier.SIMPLE_INDENTED_PREFIXED: {
        out.emit(SpanKind.PREFIX, Stringifier.#PREFIX);
        out.emit(SpanKind.WHITESPACE, ' ');
        Stringifier.#indented(value, '', out);
        return;
      }
    }

    throw FabrivalArgumentError.unknownFormat(format);
  }

  static {
    Object.freeze(this);
  }
}
