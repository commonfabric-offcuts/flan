import { BaseFabricValue, FabricInteger, FabricRecord, FabricString } from '@this/data-model';
import { FabrivalInternalError, FabrivalRuntimeError } from '@this/error';
import { IntfOutputSink, SpanKind } from '@this/output';
import {
  Base64Url, FormatLimits, Hex, IdentifierUtil, StringUtil, TagSyntax
} from '@this/util';

/**
 * @typedef {(tag: string, isHash: boolean) => string} TypeTagText Function
 *   that makes the output text of a tag: an instance type tag, or a hash
 *   algorithm tag when `isHash` is `true`.
 */

/**
 * Writer of a value in FVAL1's layout, compact or simple indented, per the
 * manual's FVAL1 chapter, to an {@link IntfOutputSink}. An instance is the
 * state of one write. `Fval1Stringifier` is the entry point for FVAL1 text and
 * spans; this class is exported so that another form can use the layout and
 * differ only in how it writes a tag and how deep it writes (see the
 * constructor), as the `debug` writer (`@this/debug`'s `DebugStringifier`)
 * does to write every value.
 *
 * A value nested deeper than the writer's limit (counted as FVAL1's reader
 * counts them) is a runtime error: the layout counts the depth
 * down as it descends, and throws at the container that would pass the limit,
 * before writing any of its text. The layout is recursive, so it writes a value
 * within the limit with the engine's call stack, about 200 bytes of it per
 * level.
 */
export class Fval1Writer {
  /** @type {IntfOutputSink} Where to write. */
  #out;

  /** @type {number} The most levels of nesting written. */
  #maxDepth;

  /** @type {TypeTagText} Function that makes a tag's output text. */
  #tagText;

  /**
   * Constructs an instance, the state of one write. By default it writes as
   * FVAL1 does; a form that differs only in how it writes a tag and how deep
   * it writes gives its own.
   *
   * @param {IntfOutputSink} out Where to write.
   * @param {number} [maxDepth] The most levels of nesting to write, counted as
   *   FVAL1's reader counts them: each array, record, and instance is a level,
   *   and a primitive form and the container that is its payload are none. A
   *   value nested deeper is a runtime error. Default `FormatLimits.MAX_DEPTH`,
   *   what FVAL1 reads; `Infinity` for no limit, for a form that is never read
   *   back.
   * @param {TypeTagText} [tagText] Function that makes the output text of
   *   a tag (an instance type tag or a hash algorithm tag), the only
   *   difference in writing that the layout allows. Default FVAL1's, which
   *   writes an instance tag only if it fits the type tag syntax, and a hash
   *   tag only if it fits the tag syntax (both `@this/util`'s `TagSyntax`), as
   *   itself, and throws a runtime error for any other.
   */
  constructor(out, maxDepth = FormatLimits.MAX_DEPTH,
      tagText = Fval1Writer.#fval1TagText) {
    this.#out      = out;
    this.#maxDepth = maxDepth;
    this.#tagText  = tagText;
  }

  //
  // Instance members
  //

  /**
   * Writes a value in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FabrivalRuntimeError} Thrown if the value has a tag that the
   *   writer's tag function throws for, or nests deeper than its limit.
   */
  writeCompact(value) {
    BaseFabricValue.mustBeValue(value);
    this.#compact(value, this.#maxDepth);
  }

  /**
   * Writes a value in simple indented form, its first line placed by the
   * caller.
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FabrivalRuntimeError} Thrown if the value has a tag that the
   *   writer's tag function throws for, or nests deeper than its limit.
   */
  writeIndented(value) {
    BaseFabricValue.mustBeValue(value);
    this.#indented(value, '', this.#maxDepth);
  }

  /**
   * Writes a value in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} levels How many more levels of nesting may open here.
   * @throws {FabrivalRuntimeError} Thrown if the value nests deeper than
   *   that.
   */
  #compact(value, levels) {
    const out = this.#out;

    switch (value.typeName) {
      case 'array': {
        Fval1Writer.#checkLevels(levels);

        const items = value.items();
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          if (items.holeCount === 0) {
            this.#compact(items.element, levels - 1);
          } else {
            this.#holes(items.holeCount, false);
          }
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'bytes': {
        // The encoder only reads the storage, and does not keep it.
        const bytes = value._unsafe_borrowBytes();
        out.emit(SpanKind.KEYWORD, Fval1Writer.#HEX_MARKER);
        out.emit(SpanKind.DELIMITER, '[');
        if (bytes.length !== 0) {
          out.emit(SpanKind.BYTES,
            Fval1Writer.#hexOf(bytes, 0, bytes.length));
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'hash': {
        const tag = this.#tagText(value.tag.string, true);
        // The encoder only reads the storage, and does not keep it.
        const payload = Base64Url.encode(value.bytes._unsafe_borrowBytes());
        out.emit(SpanKind.KEYWORD, Fval1Writer.#BASE64_MARKER);
        out.emit(SpanKind.DELIMITER, '[');
        out.emit(SpanKind.TYPE, tag);
        out.emit(SpanKind.PUNCTUATION, ':');
        if (payload !== '') {
          out.emit(SpanKind.BYTES, payload);
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'instance': {
        Fval1Writer.#checkLevels(levels);
        this.#compactTagged(
          this.#instanceTagText(value), value.payload, levels - 1);
        break;
      }

      case 'record': {
        Fval1Writer.#checkLevels(levels);

        const keys = value.sortedKeys;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.emit(SpanKind.KEY, Fval1Writer.#keyText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          this.#compact(value.getOrNull(keys[i]), levels - 1);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      default: {
        const payload = Fval1Writer.#primitivePayloadOf(value);
        if (payload === null) {
          this.#atom(value);
          break;
        }
        // Neither the form nor the container that is its payload is a
        // level: one more for the payload, which counts itself.
        this.#compactTagged(
          Fval1Writer.#primitiveTypeText(value), payload, levels + 1);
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
   * @param {number} levels How many more levels of nesting may open here.
   * @throws {FabrivalRuntimeError} Thrown if the value nests deeper than
   *   that.
   */
  #indented(value, indent, levels) {
    const out = this.#out;

    switch (value.typeName) {
      case 'array': {
        Fval1Writer.#checkLevels(levels);

        const items = value.items();
        const inner = indent + Fval1Writer.#INDENT;
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          if (items.holeCount === 0) {
            this.#indented(items.element, inner, levels - 1);
          } else {
            this.#holes(items.holeCount, true);
          }
        }
        if (items.index !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'bytes': {
        // The encoder only reads the storage, and does not keep it.
        this.#indentedBytes(
          value._unsafe_borrowBytes(), indent);
        break;
      }

      case 'hash': {
        this.#indentedHash(value, indent);
        break;
      }

      case 'instance': {
        Fval1Writer.#checkLevels(levels);
        this.#indentedTagged(
          this.#instanceTagText(value), value.payload, indent, levels - 1);
        break;
      }

      case 'record': {
        Fval1Writer.#checkLevels(levels);

        const keys  = value.sortedKeys;
        const inner = indent + Fval1Writer.#INDENT;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          out.emit(SpanKind.KEY, Fval1Writer.#keyText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          out.emit(SpanKind.WHITESPACE, ' ');
          this.#indented(value.getOrNull(keys[i]), inner, levels - 1);
        }
        if (keys.length !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      default: {
        this.#indentedPrimitive(value, indent, levels);
        break;
      }
    }
  }

  /**
   * Writes a `hash` value in simple indented form: on one line if its
   * payload is short enough, otherwise with the payload broken into lines,
   * each one level in. A space separates the `:` from a payload on the same
   * line, as it separates a record's key from its value.
   *
   * @param {BaseFabricValue} hash The hash.
   * @param {string} indent The indentation of the value's nesting level.
   */
  #indentedHash(hash, indent) {
    const out = this.#out;

    const tag     = this.#tagText(hash.tag.string, true);
    // The encoder only reads the storage, and does not keep it.
    const payload = Base64Url.encode(hash.bytes._unsafe_borrowBytes());
    const perLine = Fval1Writer.#HASH_CHARS_PER_LINE;
    const inner   = indent + Fval1Writer.#INDENT;

    out.emit(SpanKind.KEYWORD, Fval1Writer.#BASE64_MARKER);
    out.emit(SpanKind.DELIMITER, '[');
    out.emit(SpanKind.TYPE, tag);
    out.emit(SpanKind.PUNCTUATION, ':');

    if (payload.length > perLine) {
      // Lines of one group each.
      out.emitLines(SpanKind.BYTES, payload, perLine, perLine, inner);
      out.newline(indent);
    } else if (payload !== '') {
      out.emit(SpanKind.WHITESPACE, ' ');
      out.emit(SpanKind.BYTES, payload);
    }

    out.emit(SpanKind.DELIMITER, ']');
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
    return `#${this.#tagText(instance.tag.string, false)}`;
  }

  /**
   * Writes a value of a type with no structure of its own in simple indented
   * form: an atom, or the primitive form of a type with no direct syntax.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #indentedPrimitive(value, indent, levels) {
    const payload = Fval1Writer.#primitivePayloadOf(value);

    if (payload === null) {
      this.#atom(value);
    } else {
      // Neither the form nor the container that is its payload is a level:
      // one more for the payload, which counts itself.
      this.#indentedTagged(
        Fval1Writer.#primitiveTypeText(value), payload, indent, levels + 1);
    }
  }

  /**
   * Writes the tagged shape that instances and primitive forms share, in
   * compact form: the tag text (`#<tag>` or `##<name>`), then the payload,
   * directly if it is an array or a record and in parentheses otherwise.
   *
   * @param {string} tagText The tag text, marker included.
   * @param {BaseFabricValue} payload The payload.
   * @param {number} levels How many more levels of nesting may open in the
   *   payload's place.
   */
  #compactTagged(tagText, payload, levels) {
    const out = this.#out;

    out.emit(SpanKind.TYPE, tagText);

    if (Fval1Writer.#isBracketed(payload)) {
      this.#compact(payload, levels);
    } else {
      out.emit(SpanKind.DELIMITER, '(');
      this.#compact(payload, levels);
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
   * @param {number} levels How many more levels of nesting may open in the
   *   payload's place.
   */
  #indentedTagged(tagText, payload, indent, levels) {
    const out = this.#out;

    out.emit(SpanKind.TYPE, tagText);

    if (Fval1Writer.#isBracketed(payload)) {
      out.emit(SpanKind.WHITESPACE, ' ');
      this.#indented(payload, indent, levels);
    } else {
      out.emit(SpanKind.DELIMITER, '(');
      this.#indented(payload, indent, levels);
      out.emit(SpanKind.DELIMITER, ')');
    }
  }

  /**
   * Writes an unstructured (or barely structured) value, which is the same
   * in both formats.
   *
   * @param {BaseFabricValue} value The value.
   */
  #atom(value) {
    const out = this.#out;

    switch (value.typeName) {
      case 'boolean': {
        out.emit(SpanKind.BOOLEAN, value.value ? 'true' : 'false');
        return;
      }

      case 'float': {
        out.emit(SpanKind.FLOAT, Fval1Writer.#floatText(value.value));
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
        out.emit(SpanKind.STRING, Fval1Writer.#stringText(value.value));
        return;
      }

      case 'symbol': {
        out.emit(SpanKind.SYMBOL, Fval1Writer.#symbolText(value.string));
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
   * Writes a run of holes: `void` for one, `void * <N>` (indented) or
   * `void*<N>` (compact) for more.
   *
   * @param {number} holes The count.
   * @param {boolean} spaced Whether to space around the `*`.
   */
  #holes(holes, spaced) {
    const out = this.#out;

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
   * Writes a `bytes` value in simple indented form: on one line if it is
   * short enough, otherwise broken into lines, each one level in. Either way
   * the bytes go in groups of four. We write the lines of a long value a
   * slice of them at a time, making each slice's digits at once and leaving
   * the layout to the sink.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {string} indent The indentation of the value's nesting level.
   */
  #indentedBytes(bytes, indent) {
    const out = this.#out;

    const perLine = Fval1Writer.#BYTES_PER_LINE;

    out.emit(SpanKind.KEYWORD, Fval1Writer.#HEX_MARKER);
    out.emit(SpanKind.DELIMITER, '[');

    if (bytes.length <= perLine) {
      // The digits at once, then each group's from them.
      const hex = Fval1Writer.#hexOf(bytes, 0, bytes.length);

      for (let i = 0; i < hex.length; i += 8) {
        if (i !== 0) {
          out.emit(SpanKind.WHITESPACE, ' ');
        }
        out.emit(SpanKind.BYTES, hex.slice(i, i + 8));
      }
    } else {
      // Whole lines, no more of them than a string can hold the digits of
      // (as it can a line's, unless the limit is lowered below that).
      const inner = indent + Fval1Writer.#INDENT;
      const slice = perLine * Math.max(1, Math.min(
        Fval1Writer.#LINES_PER_SLICE,
        Math.floor(StringUtil.MAX_LENGTH / (perLine * 2))));

      for (let i = 0; i < bytes.length; i += slice) {
        const hex = Fval1Writer.#hexOf(
          bytes, i, Math.min(i + slice, bytes.length));

        out.emitLines(SpanKind.BYTES, hex, perLine * 2, 8, inner);
      }

      out.newline(indent);
    }

    out.emit(SpanKind.DELIMITER, ']');
  }

  //
  // Static members
  //

  /** @type {string} One level of indentation. */
  static #INDENT = '  ';

  /**
   * @type {string} The `#` and base with which a `bytes` value is written,
   * always in hex.
   */
  static #HEX_MARKER = '#0x';

  /**
   * @type {string} The `#` and base with which a `hash` value is written,
   * always in base64.
   */
  static #BASE64_MARKER = '#0b64';

  /**
   * @type {number} How many bytes of a `bytes` value fit on one line in
   * simple indented form: a value of this many or fewer is written on a
   * single line, and a longer one is broken into lines of this many.
   */
  static #BYTES_PER_LINE = 32;

  /**
   * @type {number} How many lines of a `bytes` value broken into lines are
   * converted to digits at a time: enough that each slice's fixed cost is
   * small, few enough that its digits stay small.
   */
  static #LINES_PER_SLICE = 1024;

  /**
   * @type {number} How many base64 characters of a hash payload go on one
   * line in simple indented form, and the most a payload may have while
   * staying on the form's single line.
   */
  static #HASH_CHARS_PER_LINE = 48;

  /**
   * Makes FVAL1's output text of a tag: the tag itself, if it fits the type
   * tag syntax (an instance tag) or the tag syntax (a hash tag).
   *
   * @param {string} tag The tag's text, its symbol's string.
   * @param {boolean} isHash Whether it is a hash algorithm tag (else an
   *   instance type tag).
   * @returns {string} The text.
   * @throws {FabrivalRuntimeError} Thrown if the tag is outside the syntax.
   */
  static #fval1TagText(tag, isHash) {
    if (isHash ? TagSyntax.isTag(tag) : TagSyntax.isTypeTag(tag)) {
      return tag;
    }

    throw isHash
      ? FabrivalRuntimeError.fval1HashTagNotWritable(tag)
      : FabrivalRuntimeError.fval1InstanceTagNotWritable(tag);
  }

  /**
   * Checks that a container may open where the given number of levels may still
   * open, throwing if none may.
   *
   * @param {number} levels How many more levels of nesting may open.
   * @throws {FabrivalRuntimeError} Thrown if none may.
   */
  static #checkLevels(levels) {
    if (levels === 0) {
      throw FabrivalRuntimeError.cannotWriteTooDeep(FormatLimits.MAX_DEPTH);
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
    return Hex.encode(bytes, start, end);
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
      : Fval1Writer.#stringText(key);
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
    return `##${Fval1Writer.#nameText(value.typeName)}`;
  }

  /**
   * Converts a string to its quoted-and-escaped output text.
   *
   * @param {string} string The string.
   * @returns {string} The text.
   */
  static #stringText(string) {
    return StringUtil.quoted(StringUtil.escapeContent(string));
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
      : `@${Fval1Writer.#stringText(string)}`;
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
      : Fval1Writer.#stringText(name);
  }

  static {
    Object.freeze(this);
  }
}
