import { BaseFabricValue, Hole } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Span, SpanKind } from '@this/output';
import { Base64Url, TwosComplement } from '@this/util';

import { Fvj1Util } from '#p/Fvj1Util';

/**
 * Converter from values to the FVJ1 encoding in its canonical form, per the
 * manual's `fvj1.md`: `fvj1:` followed by compact JSON with keys in code
 * point order. The text comes as a sequence of spans
 * ({@link Fvj1Stringifier.spans}), each a piece of text with its kind, which
 * a renderer may style; {@link Fvj1Stringifier.stringify} is the spans' text
 * joined.
 */
export class Fvj1Stringifier {
  //
  // Static members
  //

  /**
   * @type {Map<string, string>} Temporal type names and their FVJ1 tags.
   */
  static #TEMPORAL_TAGS = new Map([
    ['durationDay', 'DurationDay@1'], ['durationNsec', 'DurationNsec@1'],
    ['epochDay', 'EpochDay@1'], ['epochNsec', 'EpochNsec@1']
  ]);

  /**
   * @type {Map<string, string>} The one-character JSON escapes, by the
   * character they stand for.
   */
  static #SIMPLE_ESCAPES = new Map([
    ['"', '\\"'], ['\\', '\\\\'], ['\b', '\\b'], ['\f', '\\f'],
    ['\n', '\\n'], ['\r', '\\r'], ['\t', '\\t']
  ]);

  /** @type {Span} The span for the `fvj1:` prefix. */
  static #PREFIX = new Span(SpanKind.PREFIX, Fvj1Util.PREFIX);

  /** @type {Span} The span for a comma. */
  static #COMMA = Fvj1Stringifier.#punctuation(',');

  /** @type {Span} The span for a colon. */
  static #COLON = Fvj1Stringifier.#punctuation(':');

  /** @type {Span} The span for an opening brace. */
  static #OPEN_BRACE = Fvj1Stringifier.#delimiter('{');

  /** @type {Span} The span for a closing brace. */
  static #CLOSE_BRACE = Fvj1Stringifier.#delimiter('}');

  /** @type {Span} The span for an opening bracket. */
  static #OPEN_BRACKET = Fvj1Stringifier.#delimiter('[');

  /** @type {Span} The span for a closing bracket. */
  static #CLOSE_BRACKET = Fvj1Stringifier.#delimiter(']');

  /**
   * Converts a value to its FVJ1 encoding.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The encoded text, with no trailing newline.
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be encoded: an
   *   instance whose tag the format cannot carry.
   */
  static stringify(value) {
    return Span.textOf(Fvj1Stringifier.spans(value));
  }

  /**
   * Converts a value to the spans of its FVJ1 encoding. The spans' text,
   * joined, is the text {@link Fvj1Stringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {ReadonlyArray<Span>} The spans.
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be encoded.
   */
  static spans(value) {
    BaseFabricValue.mustBeValue(value);

    return Object.freeze(
      [Fvj1Stringifier.#PREFIX, ...Fvj1Stringifier.#encode(value)]);
  }

  /**
   * Encodes a base64url state.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {Span} The JSON string, as a payload span.
   */
  static #base64urlSpan(bytes) {
    return Fvj1Stringifier.#stringSpan(
      SpanKind.BYTES, Base64Url.encode(bytes));
  }

  /**
   * Encodes a value as JSON.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #encode(value) {
    const type = value.typeName;

    switch (type) {
      case 'null': {
        return [new Span(SpanKind.NULL, 'null')];
      }

      case 'boolean': {
        return [new Span(SpanKind.BOOLEAN, value.value ? 'true' : 'false')];
      }

      case 'string': {
        return [Fvj1Stringifier.#stringSpan(SpanKind.STRING, value.value)];
      }

      case 'float': {
        return Fvj1Stringifier.#floatSpans(value.value);
      }

      case 'integer': {
        return Fvj1Stringifier.#integerSpans('BigInt@1', value.value);
      }

      case 'undefined': {
        return Fvj1Stringifier.#tagged(
          'Undefined@1', [new Span(SpanKind.NULL, 'null')]);
      }

      case 'symbol': {
        return Fvj1Stringifier.#tagged('Symbol@1',
          [Fvj1Stringifier.#stringSpan(SpanKind.SYMBOL, value.string)]);
      }

      case 'bytes': {
        return Fvj1Stringifier.#tagged(
          'Bytes@1', [Fvj1Stringifier.#base64urlSpan(value.value)]);
      }

      case 'hash': {
        return Fvj1Stringifier.#tagged('Hash@1', Fvj1Stringifier.#objectSpans(new Map([
          ['hash', [Fvj1Stringifier.#base64urlSpan(value.bytes.value)]],
          ['tag', [Fvj1Stringifier.#stringSpan(SpanKind.TYPE, value.tag)]]
        ])));
      }

      case 'keyPair': {
        const s = Fvj1Stringifier.#stringSpans;
        const b = Fvj1Stringifier.#base64urlSpan;
        return Fvj1Stringifier.#tagged('KeyPair@1', Fvj1Stringifier.#objectSpans(new Map([
          ['algorithm', s(value.algorithm)],
          ['privateKey', [b(value.privateKey.value)]],
          ['publicKey', [b(value.publicKey.value)]]
        ])));
      }

      case 'regExp': {
        const s = Fvj1Stringifier.#stringSpans;
        return Fvj1Stringifier.#tagged('RegExp@1', Fvj1Stringifier.#objectSpans(new Map([
          ['flags', s(value.flags)],
          ['flavor', s(value.flavor)],
          ['source', s(value.source)]
        ])));
      }

      case 'unavailable': {
        const s = Fvj1Stringifier.#stringSpans;
        const members = new Map();
        if (value.errorKind !== null) {
          members.set('errorKind', s(value.errorKind));
        }
        if (value.errorMessage !== null) {
          members.set('errorMessage', s(value.errorMessage));
        }
        members.set('reason', s(value.reason));
        return Fvj1Stringifier.#tagged(
          'Unavailable@1', Fvj1Stringifier.#objectSpans(members));
      }

      case 'array': {
        return Fvj1Stringifier.#arraySpans(value);
      }

      case 'record': {
        return Fvj1Stringifier.#recordSpans(value);
      }

      case 'instance': {
        return Fvj1Stringifier.#instanceSpans(value);
      }
    }

    const temporalTag = Fvj1Stringifier.#TEMPORAL_TAGS.get(type);

    if (temporalTag === undefined) {
      throw FabrivalArgumentError.unknownTypeName(type);
    }

    return Fvj1Stringifier.#integerSpans(temporalTag, value.value);
  }

  /**
   * Encodes an array, with runs of holes as `/hole` markers.
   *
   * @param {BaseFabricValue} array The array.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #arraySpans(array) {
    const items    = [];
    const elements = array.elements;

    for (let i = 0; i < elements.length; i++) {
      if (elements[i] instanceof Hole) {
        let count = 1;
        while ((i + 1 < elements.length) && (elements[i + 1] instanceof Hole)) {
          count++;
          i++;
        }
        items.push(Fvj1Stringifier.#tagged(
          '/hole', [new Span(SpanKind.INTEGER, String(count))]));
      } else {
        items.push(Fvj1Stringifier.#encode(elements[i]));
      }
    }

    return [
      Fvj1Stringifier.#OPEN_BRACKET,
      ...Fvj1Stringifier.#joined(items),
      Fvj1Stringifier.#CLOSE_BRACKET
    ];
  }

  /**
   * Encodes a float: a JSON number, or `SpecialNumber@1` for the values JSON
   * cannot write.
   *
   * @param {number} value The float.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #floatSpans(value) {
    let special = null;

    if (Number.isNaN(value)) {
      special = 'NaN';
    } else if (value === Infinity) {
      special = '+Infinity';
    } else if (value === -Infinity) {
      special = '-Infinity';
    } else if (Object.is(value, -0)) {
      special = '-0';
    }

    if (special === null) {
      return [new Span(SpanKind.FLOAT, String(value))];
    }

    return Fvj1Stringifier.#tagged(
      'SpecialNumber@1', [new Span(SpanKind.FLOAT, `"${special}"`)]);
  }

  /**
   * Encodes an instance as a tagged object, if its tag can be written.
   *
   * @param {BaseFabricValue} instance The instance.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #instanceSpans(instance) {
    const tag = instance.tag;

    if (!Fvj1Util.isTag(tag)) {
      throw FabrivalRuntimeError.fvj1TagNotEncodable(tag);
    } else if (Fvj1Util.STANDARD_TAGS.includes(tag)) {
      throw FabrivalRuntimeError.fvj1TagIsStandardType(tag);
    }

    return Fvj1Stringifier.#tagged(
      tag, Fvj1Stringifier.#encode(instance.payload));
  }

  /**
   * Encodes an integer under a tag, as minimal two's-complement bytes in
   * base64url.
   *
   * @param {string} tag The tag.
   * @param {bigint} value The integer.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #integerSpans(tag, value) {
    return Fvj1Stringifier.#tagged(tag,
      [Fvj1Stringifier.#base64urlSpan(TwosComplement.fromBigint(value))]);
  }

  /**
   * Indicates whether a value is literal: representable as plain JSON with
   * nothing needing a tagged form, so that a record containing it may be
   * written under `/quote`.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {boolean} `true` iff literal.
   */
  static #isLiteral(value) {
    switch (value.typeName) {
      case 'null':
      case 'boolean':
      case 'string': {
        return true;
      }

      case 'float': {
        return Number.isFinite(value.value) && !Object.is(value.value, -0);
      }

      case 'array': {
        return value.elements.every(
          (e) => !(e instanceof Hole) && Fvj1Stringifier.#isLiteral(e));
      }

      case 'record': {
        for (const [, v] of value.entries()) {
          if (!Fvj1Stringifier.#isLiteral(v)) {
            return false;
          }
        }
        return true;
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Joins span sequences with a comma between each adjacent pair.
   *
   * @param {Array<Array<Span>>} items The sequences.
   * @returns {Array<Span>} The joined spans.
   */
  static #joined(items) {
    const result = [];

    for (const [i, item] of items.entries()) {
      if (i !== 0) {
        result.push(Fvj1Stringifier.#COMMA);
      }
      result.push(...item);
    }

    return result;
  }

  /**
   * Encodes a literal value (see {@link #isLiteral}) as plain JSON, with no
   * key reserved and no tagged forms.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #literalSpans(value) {
    switch (value.typeName) {
      case 'array': {
        return [
          Fvj1Stringifier.#OPEN_BRACKET,
          ...Fvj1Stringifier.#joined(
            value.elements.map(Fvj1Stringifier.#literalSpans)),
          Fvj1Stringifier.#CLOSE_BRACKET
        ];
      }

      case 'record': {
        const members = new Map();
        for (const [key, v] of value.entries()) {
          members.set(key, Fvj1Stringifier.#literalSpans(v));
        }
        return Fvj1Stringifier.#objectSpans(members);
      }

      default: {
        return Fvj1Stringifier.#encode(value);
      }
    }
  }

  /**
   * Encodes an object from already-encoded members, which must be in key
   * order.
   *
   * @param {Map<string, Array<Span>>} members The keys and their encoded
   *   values.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #objectSpans(members) {
    const items = [...members].map(([key, spans]) => [
      Fvj1Stringifier.#stringSpan(SpanKind.KEY, key),
      Fvj1Stringifier.#COLON,
      ...spans
    ]);

    return [
      Fvj1Stringifier.#OPEN_BRACE,
      ...Fvj1Stringifier.#joined(items),
      Fvj1Stringifier.#CLOSE_BRACE
    ];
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
   * Encodes a record: a plain object, or one wrapped in `/quote` or `/object`
   * if any of its keys begins with `/`.
   *
   * @param {BaseFabricValue} record The record.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #recordSpans(record) {
    const reserved = record.sortedKeys.some((k) => k.startsWith('/'));

    if (reserved && Fvj1Stringifier.#isLiteral(record)) {
      return Fvj1Stringifier.#tagged(
        '/quote', Fvj1Stringifier.#literalSpans(record));
    }

    const members = new Map();

    for (const [key, value] of record.entries()) {
      members.set(key, Fvj1Stringifier.#encode(value));
    }

    const plain = Fvj1Stringifier.#objectSpans(members);

    return reserved ? Fvj1Stringifier.#tagged('/object', plain) : plain;
  }

  /**
   * Encodes a JSON string as a span of the given kind: `"` and `\` escaped,
   * control characters as the short escapes where JSON has them and `\u00xx`
   * otherwise, lone surrogates as `\uxxxx`, and everything else literal.
   *
   * @param {SpanKind} kind The kind.
   * @param {string} string The string.
   * @returns {Span} The span.
   */
  static #stringSpan(kind, string) {
    return new Span(kind, Fvj1Stringifier.#stringText(string));
  }

  /**
   * Encodes a JSON string as a one-span sequence of kind
   * {@link SpanKind.STRING}.
   *
   * @param {string} string The string.
   * @returns {Array<Span>} The spans.
   */
  static #stringSpans(string) {
    return [Fvj1Stringifier.#stringSpan(SpanKind.STRING, string)];
  }

  /**
   * Encodes a JSON string, as {@link #stringSpan} describes.
   *
   * @param {string} string The string.
   * @returns {string} The JSON.
   */
  static #stringText(string) {
    const parts = ['"'];

    for (let i = 0; i < string.length; i++) {
      const c    = string[i];
      const unit = string.charCodeAt(i);

      const simple = Fvj1Stringifier.#SIMPLE_ESCAPES.get(c);

      if (simple !== undefined) {
        parts.push(simple);
      } else if (unit < 0x20) {
        parts.push(`\\u${unit.toString(16).padStart(4, '0')}`);
      } else if ((unit >= 0xd800) && (unit <= 0xdbff)
          && (i + 1 < string.length)
          && (string.charCodeAt(i + 1) >= 0xdc00)
          && (string.charCodeAt(i + 1) <= 0xdfff)) {
        parts.push(c, string[i + 1]);
        i++;
      } else if ((unit >= 0xd800) && (unit <= 0xdfff)) {
        parts.push(`\\u${unit.toString(16)}`);
      } else {
        parts.push(c);
      }
    }

    parts.push('"');
    return parts.join('');
  }

  /**
   * Makes a single-key object: the tagged form, or an escape. The key is a
   * span of kind {@link SpanKind.TYPE}.
   *
   * @param {string} key The tag (without its `/`) or an escape key (with).
   * @param {Array<Span>} spans The encoded state.
   * @returns {Array<Span>} The JSON, as spans.
   */
  static #tagged(key, spans) {
    const fullKey = key.startsWith('/') ? key : `/${key}`;

    return [
      Fvj1Stringifier.#OPEN_BRACE,
      Fvj1Stringifier.#stringSpan(SpanKind.TYPE, fullKey),
      Fvj1Stringifier.#COLON,
      ...spans,
      Fvj1Stringifier.#CLOSE_BRACE
    ];
  }

  static {
    Object.freeze(this);
  }
}
