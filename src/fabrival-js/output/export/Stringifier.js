import { BaseFabricValue, FabricInteger, FabricRecord, FabricString, Hole } from '@this/data-model';
import { FabrivalArgumentError, FabrivalInternalError, FabrivalRuntimeError }
  from '@this/error';
import { Base64Url, IdentifierUtil, StringUtil } from '@this/util';

import { Span } from '#x/Span';
import { SpanKind } from '#x/SpanKind';

/**
 * Converter from `FabricValue`s to their text forms, per the language
 * manual: compact single-line form and simple indented form. The text comes
 * as a sequence of spans ({@link Stringifier.spans}), each a piece of text
 * with its kind, which a renderer may style; {@link Stringifier.stringify} is
 * the spans' text joined.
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

  /** @type {Span} The format prefix, written only when a format asks. */
  static #PREFIX = new Span(SpanKind.PREFIX, 'fval1:');

  /** @type {string} One level of indentation. */
  static #INDENT = '  ';

  /** @type {Span} The span for a comma. */
  static #COMMA = new Span(SpanKind.PUNCTUATION, ',');

  /** @type {Span} The span for a colon. */
  static #COLON = new Span(SpanKind.PUNCTUATION, ':');

  /** @type {Span} The span for one space. */
  static #SPACE = new Span(SpanKind.WHITESPACE, ' ');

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

  /** @type {Span} A newline, which is always a span of its own. */
  static #NEWLINE = new Span(SpanKind.WHITESPACE, '\n');

  /**
   * Converts a value to text in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #SIMPLE_INDENTED}.
   * @returns {string} The text, with no trailing newline.
   */
  static stringify(value, format = Stringifier.SIMPLE_INDENTED) {
    return Span.textOf(Stringifier.spans(value, format));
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
    BaseFabricValue.mustBeValue(value);

    switch (format) {
      case Stringifier.COMPACT: {
        return Object.freeze(Stringifier.#compact(value));
      }

      case Stringifier.SIMPLE_INDENTED: {
        return Object.freeze(Stringifier.#indented(value, 0));
      }

      case Stringifier.COMPACT_PREFIXED: {
        return Object.freeze(
          [Stringifier.#PREFIX, ...Stringifier.#compact(value)]);
      }

      case Stringifier.SIMPLE_INDENTED_PREFIXED: {
        return Object.freeze([
          Stringifier.#PREFIX, Stringifier.#SPACE,
          ...Stringifier.#indented(value, 0)
        ]);
      }
    }

    throw FabrivalArgumentError.unknownFormat(format);
  }

  /**
   * Converts a value to spans in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Array<Span>} The spans.
   */
  static #compact(value) {
    const d  = Stringifier.#delimiter;
    const kw = Stringifier.#keyword;

    Stringifier.#refuseRuntimeValue(value);

    switch (value.typeName) {
      case 'array': {
        const items = Stringifier.#elementsOf(value).map((e) => (
          (e.holes === undefined)
            ? Stringifier.#compact(e.value)
            : Stringifier.#holeSpans(e.holes, false)
        ));
        return [d('['), ...Stringifier.#joined(items, [Stringifier.#COMMA]), d(']')];
      }

      case 'bytes': {
        const bytes = value.value;
        if (bytes.length === 0) {
          return [d('[#'), kw('0x'), d('#]')];
        }
        return [
          d('[#'), kw('0x'), Stringifier.#SPACE,
          new Span(SpanKind.BYTES, Stringifier.#hexOf(bytes)),
          d('#]')
        ];
      }

      case 'hash': {
        return [
          d('[#'), Stringifier.#tagSpan(value.tag, false), Stringifier.#COLON,
          new Span(SpanKind.BYTES, Base64Url.encode(value.bytes.value)),
          d('#]')
        ];
      }

      case 'instance': {
        return [
          d('[:'), Stringifier.#tagSpan(value.tag, true), Stringifier.#COLON,
          ...Stringifier.#compact(value.payload),
          d(':]')
        ];
      }

      case 'record': {
        const props = [...value.entries()].map(([k, v]) => [
          Stringifier.#keySpan(k), Stringifier.#COLON,
          ...Stringifier.#compact(v)
        ]);
        return [d('{'), ...Stringifier.#joined(props, [Stringifier.#COMMA]), d('}')];
      }

      default: {
        const payload = Stringifier.#primitivePayloadOf(value);
        if (payload === null) {
          return [Stringifier.#atom(value)];
        }
        return [
          d('[:'), Stringifier.#primitiveTypeSpan(value),
          Stringifier.#COLON, ...Stringifier.#compact(payload), d(':]')
        ];
      }
    }
  }

  /**
   * Converts a value to spans in simple indented form, at the given nesting
   * level. The first line of the result carries no indentation (the caller
   * places it); subsequent lines are indented relative to `level`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} level The nesting level.
   * @returns {Array<Span>} The spans.
   */
  static #indented(value, level) {
    const d         = Stringifier.#delimiter;
    const kw        = Stringifier.#keyword;
    const nl        = Stringifier.#newline;
    const indent    = Stringifier.#INDENT.repeat(level);
    const indentIn  = Stringifier.#INDENT.repeat(level + 1);
    const multiline = (items, open, close) => {
      if (items.length === 0) {
        return [d(open), d(close)];
      }
      return [
        d(open),
        ...Stringifier.#joined(
          items.map((s) => [...nl(indentIn), ...s]),
          [Stringifier.#COMMA]),
        ...nl(indent), d(close)
      ];
    };

    Stringifier.#refuseRuntimeValue(value);

    switch (value.typeName) {
      case 'array': {
        const items = Stringifier.#elementsOf(value).map((e) => (
          (e.holes === undefined)
            ? Stringifier.#indented(e.value, level + 1)
            : Stringifier.#holeSpans(e.holes, true)
        ));
        return multiline(items, '[', ']');
      }

      case 'bytes': {
        const bytes = value.value;
        if (bytes.length === 0) {
          return [d('[#'), kw('0x'), d('#]')];
        }
        const result  = [d('[#'), Stringifier.#SPACE, kw('0x')];
        const oneLine = (bytes.length <= Stringifier.#BYTES_PER_LINE);
        for (let i = 0; i < bytes.length; i += Stringifier.#BYTES_PER_LINE) {
          result.push(...(oneLine ? [Stringifier.#SPACE] : nl(indentIn)));
          const end = Math.min(i + Stringifier.#BYTES_PER_LINE, bytes.length);
          for (let j = i; j < end; j += 4) {
            const group = bytes.subarray(j, Math.min(j + 4, end));
            if (j !== i) {
              result.push(Stringifier.#SPACE);
            }
            result.push(new Span(SpanKind.BYTES, Stringifier.#hexOf(group)));
          }
        }
        result.push(...(oneLine ? [Stringifier.#SPACE] : nl(indent)), d('#]'));
        return result;
      }

      case 'hash': {
        const payload = Base64Url.encode(value.bytes.value);
        const perLine = Stringifier.#HASH_CHARS_PER_LINE;
        const result  = [
          d('[#'), Stringifier.#SPACE, Stringifier.#tagSpan(value.tag, false),
          Stringifier.#COLON
        ];
        if (payload.length <= perLine) {
          result.push(Stringifier.#SPACE, new Span(SpanKind.BYTES, payload));
          result.push(Stringifier.#SPACE, d('#]'));
          return result;
        }
        for (let i = 0; i < payload.length; i += perLine) {
          result.push(...nl(indentIn));
          result.push(new Span(SpanKind.BYTES, payload.slice(i, i + perLine)));
        }
        result.push(...nl(indent), d('#]'));
        return result;
      }

      case 'instance': {
        return [
          d('[:'), ...nl(indentIn), Stringifier.#tagSpan(value.tag, true),
          Stringifier.#COLON, Stringifier.#SPACE,
          ...Stringifier.#indented(value.payload, level + 1),
          ...nl(indent), d(':]')
        ];
      }

      case 'record': {
        const items = [...value.entries()].map(([k, v]) => [
          Stringifier.#keySpan(k), Stringifier.#COLON, Stringifier.#SPACE,
          ...Stringifier.#indented(v, level + 1)
        ]);
        return multiline(items, '{', '}');
      }

      default: {
        const payload = Stringifier.#primitivePayloadOf(value);
        const name    = () => Stringifier.#primitiveTypeSpan(value);

        if (payload === null) {
          return [Stringifier.#atom(value)];
        } else if (payload.typeName === 'record') {
          // Instance-style: the payload record spreads across lines.
          return [
            d('[:'), ...nl(indentIn), name(), Stringifier.#COLON,
            Stringifier.#SPACE,
            ...Stringifier.#indented(payload, level + 1),
            ...nl(indent), d(':]')
          ];
        } else {
          return [
            d('[:'), Stringifier.#SPACE, name(), Stringifier.#COLON,
            Stringifier.#SPACE, ...Stringifier.#indented(payload, level),
            Stringifier.#SPACE, d(':]')
          ];
        }
      }
    }
  }

  /**
   * Converts an unstructured (or barely structured) value to a span, which
   * is the same in both formats.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Span} The span.
   */
  static #atom(value) {
    switch (value.typeName) {
      case 'boolean': {
        return new Span(SpanKind.BOOLEAN, value.value ? 'true' : 'false');
      }

      case 'float': {
        return new Span(SpanKind.FLOAT, Stringifier.#floatText(value.value));
      }

      case 'integer': {
        return new Span(SpanKind.INTEGER, value.value.toString());
      }

      case 'null': {
        return new Span(SpanKind.NULL, 'null');
      }

      case 'string': {
        return new Span(SpanKind.STRING, Stringifier.#stringText(value.value));
      }

      case 'symbol': {
        return new Span(SpanKind.SYMBOL,
          `@${Stringifier.#tagText(value.string, false)}`);
      }

      case 'undefined': {
        return new Span(SpanKind.NULL, 'undefined');
      }
    }

    throw FabrivalInternalError.unexpectedTypeName(value.typeName);
  }

  /**
   * Refuses a runtime value (the runtime library's `globals`), which the
   * syntax has no form for yet: it is never approximated. Death before
   * confusion!
   *
   * @param {BaseFabricValue} value The value.
   */
  static #refuseRuntimeValue(value) {
    const name = value.runtimeName;

    if (name !== null) {
      throw FabrivalRuntimeError.cannotWriteRuntimeValue(name, 'FVAL');
    }
  }

  /**
   * Gets the elements of an array for output, with each run of adjacent holes
   * collapsed into one item.
   *
   * @param {BaseFabricValue} array The array value.
   * @returns {Array<{ value: BaseFabricValue }|{ holes: number }>} The items,
   *   in order: a value, or a count of adjacent holes.
   */
  static #elementsOf(array) {
    const elements = array.elements;
    const result   = [];

    for (let i = 0; i < elements.length; i++) {
      if (elements[i] === Hole.INSTANCE) {
        let holes = 1;
        while ((i + 1 < elements.length)
            && (elements[i + 1] === Hole.INSTANCE)) {
          holes++;
          i++;
        }
        result.push({ holes });
      } else {
        result.push({ value: elements[i] });
      }
    }

    return result;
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
    if (Number.isNaN(value)) {
      return 'nan';
    } else if (value === Infinity) {
      return 'infinity';
    } else if (value === -Infinity) {
      return '-infinity';
    } else if (Object.is(value, -0)) {
      return '-0.';
    }

    const text = String(value);

    return /[.e]/.test(text) ? text : `${text}.`;
  }

  /**
   * Converts bytes to lower case hex.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The hex.
   */
  static #hexOf(bytes) {
    const parts = [];

    for (const b of bytes) {
      parts.push(b.toString(16).padStart(2, '0'));
    }

    return parts.join('');
  }

  /**
   * Converts a run of holes to spans: `void` for one, `void * <N>` (indented)
   * or `void*<N>` (compact) for more.
   *
   * @param {number} holes The count.
   * @param {boolean} spaced Whether to space around the `*`.
   * @returns {Array<Span>} The spans.
   */
  static #holeSpans(holes, spaced) {
    const result = [new Span(SpanKind.KEYWORD, 'void')];

    if (holes !== 1) {
      const star  = Stringifier.#punctuation('*');
      const count = new Span(SpanKind.INTEGER, String(holes));

      if (spaced) {
        result.push(Stringifier.#SPACE, star, Stringifier.#SPACE, count);
      } else {
        result.push(star, count);
      }
    }

    return result;
  }

  /**
   * Joins span sequences with a separator between each adjacent pair.
   *
   * @param {Array<Array<Span>>} items The sequences.
   * @param {Array<Span>} separator The separator.
   * @returns {Array<Span>} The joined spans.
   */
  static #joined(items, separator) {
    const result = [];

    for (const [i, item] of items.entries()) {
      if (i !== 0) {
        result.push(...separator);
      }
      result.push(...item);
    }

    return result;
  }

  /**
   * Converts a record key to its output span: unquoted if it is an identifier
   * or a minimal whole number, quoted otherwise.
   *
   * @param {string} key The key.
   * @returns {Span} The span.
   */
  static #keySpan(key) {
    const text =
      (IdentifierUtil.isIdentifier(key) || /^(?:0|[1-9][0-9]*)$/.test(key))
        ? key
        : Stringifier.#stringText(key);

    return new Span(SpanKind.KEY, text);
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
   * Makes a punctuation span.
   *
   * @param {string} text The text.
   * @returns {Span} The span.
   */
  static #punctuation(text) {
    return new Span(SpanKind.PUNCTUATION, text);
  }

  /**
   * Makes a delimiter span.
   *
   * @param {string} text The text.
   * @returns {Span} The span.
   */
  static #delimiter(text) {
    return new Span(SpanKind.DELIMITER, text);
  }

  /**
   * Makes a keyword span.
   *
   * @param {string} text The text.
   * @returns {Span} The span.
   */
  static #keyword(text) {
    return new Span(SpanKind.KEYWORD, text);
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
   * Converts a tag (instance type tag or hash algorithm tag) to its output
   * span, of kind {@link SpanKind.TYPE}.
   *
   * @param {string} tag The tag.
   * @param {boolean} allowVersion Whether an `@<version>` suffix is part of
   *   the unquoted syntax.
   * @returns {Span} The span.
   */
  static #tagSpan(tag, allowVersion) {
    return new Span(SpanKind.TYPE, Stringifier.#tagText(tag, allowVersion));
  }

  /**
   * Makes the type span of a primitive form: the `/` marker and the type
   * name, one span (as a symbol's `@` is part of its span). The name is
   * quoted only if it does not fit the unquoted syntax, which no primitive
   * type name fails to; the quoting is for the syntax's regularity.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Span} The span.
   */
  static #primitiveTypeSpan(value) {
    return new Span(SpanKind.TYPE,
      `/${Stringifier.#tagText(value.typeName, false)}`);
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

    if (match && IdentifierUtil.isIdentifier(match[1])) {
      return tag;
    }

    return Stringifier.#stringText(tag);
  }

  /**
   * Makes the spans which end a line and indent the next: a newline span,
   * then an indentation span if the indentation is not empty.
   *
   * @param {string} indentation The next line's indentation.
   * @returns {Array<Span>} The spans.
   */
  static #newline(indentation) {
    return (indentation === '')
      ? [Stringifier.#NEWLINE]
      : [Stringifier.#NEWLINE, new Span(SpanKind.INDENT, indentation)];
  }

  static {
    Object.freeze(this);
  }
}
