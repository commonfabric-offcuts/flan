import { JsonText } from '@this/codec-json';
import { BaseFabricValue } from '@this/data-model';
import { FabrivalInternalError, FabrivalRuntimeError } from '@this/error';
import { IntfOutputSink, Span, SpanKind, SpanSink, TextSink } from '@this/output';
import {
  Base64Url, FormatLimits, StringUtil, TagSyntax, TwosComplement
} from '@this/util';

import { Fvj1Util } from '#p/Fvj1Util';

/**
 * Converter from values to the FVJ1 encoding in its canonical form, per the
 * manual's `fvj1.md`: `fvj1:` followed by compact JSON with keys in code
 * point order. The text comes either plain
 * ({@link Fvj1Stringifier.stringify}) or as a sequence of spans
 * ({@link Fvj1Stringifier.spans}), each a piece of text with its kind, which
 * a renderer may style. Both encode with the same code, which writes to an
 * {@link IntfOutputSink}; the two differ only in the sink they pass it, so
 * the plain path builds no spans at all.
 *
 * A value nested deeper than FVJ1 is read (`FormatLimits.MAX_DEPTH` levels,
 * counted as the reader counts them: each array, record, and instance a
 * level, and an escape or a standard type's state none) is refused, so that
 * what is written reads back: the depth is counted down as the encoding
 * descends, and the container that would pass the limit is refused before
 * any of its text is written. The encoding is recursive, so a value within
 * the limit is written with the engine's call stack.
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
   * Converts a value to its FVJ1 encoding.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The encoded text, with no trailing newline.
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be encoded: an
   *   instance whose tag the format cannot carry.
   */
  static stringify(value) {
    const out = new TextSink();

    Fvj1Stringifier.#write(value, out);
    return out.text;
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
    const out = new SpanSink();

    Fvj1Stringifier.#write(value, out);
    return out.spans;
  }

  /**
   * Encodes an array, with runs of holes as `/hole` markers.
   *
   * @param {BaseFabricValue} array The array.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open here.
   */
  static #array(array, out, levels) {
    Fvj1Stringifier.#checkLevels(levels);

    const items = array.items();

    out.emit(SpanKind.DELIMITER, '[');

    while (items.next()) {
      if (items.index !== 0) {
        out.emit(SpanKind.PUNCTUATION, ',');
      }

      if (items.holeCount === 0) {
        Fvj1Stringifier.#encode(items.element, out, levels - 1);
      } else {
        Fvj1Stringifier.#openTagged('/hole', out);
        out.emit(SpanKind.INTEGER, String(items.holeCount));
        out.emit(SpanKind.DELIMITER, '}');
      }
    }

    out.emit(SpanKind.DELIMITER, ']');
  }

  /**
   * Checks that a container may open where the given number of levels may
   * still open, refusing it if none may.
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
   * Encodes a base64url state as a JSON string.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The JSON string.
   */
  static #base64urlText(bytes) {
    // No base64url digit needs escaping in JSON.
    return StringUtil.quoted(Base64Url.encode(bytes));
  }

  /**
   * Encodes a value as JSON.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open here.
   */
  static #encode(value, out, levels) {
    const type = value.typeName;

    switch (type) {
      case 'null': {
        out.emit(SpanKind.NULL, 'null');
        return;
      }

      case 'boolean': {
        out.emit(SpanKind.BOOLEAN, value.value ? 'true' : 'false');
        return;
      }

      case 'string': {
        out.emit(SpanKind.STRING, JsonText.stringText(value.value));
        return;
      }

      case 'float': {
        Fvj1Stringifier.#float(value.value, out);
        return;
      }

      case 'integer': {
        Fvj1Stringifier.#integer('BigInt@1', value.value, out);
        return;
      }

      case 'undefined': {
        Fvj1Stringifier.#openTagged('Undefined@1', out);
        out.emit(SpanKind.NULL, 'null');
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'symbol': {
        Fvj1Stringifier.#openTagged('Symbol@1', out);
        out.emit(SpanKind.SYMBOL, JsonText.stringText(value.string));
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'bytes': {
        Fvj1Stringifier.#openTagged('Bytes@1', out);
        // The storage is only read, by the encoder, and not kept.
        out.emit(SpanKind.BYTES,
          Fvj1Stringifier.#base64urlText(value.dangerouslyBorrowBytes()));
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'hash': {
        const tag = value.tag.string;
        if (!TagSyntax.isTag(tag)) {
          throw FabrivalRuntimeError.fvj1HashTagNotEncodable(tag);
        }
        // The storage is only read, by the encoder, and not kept.
        Fvj1Stringifier.#stringsTagged('Hash@1', [
          ['hash', SpanKind.BYTES,
            Base64Url.encode(value.bytes.dangerouslyBorrowBytes())],
          ['tag', SpanKind.TYPE, tag]
        ], out);
        return;
      }

      case 'keyPair': {
        // The storage is only read, by the encoder, and not kept.
        Fvj1Stringifier.#stringsTagged('KeyPair@1', [
          ['algorithm', SpanKind.STRING, value.algorithm],
          ['privateKey', SpanKind.BYTES,
            Base64Url.encode(value.privateKey.dangerouslyBorrowBytes())],
          ['publicKey', SpanKind.BYTES,
            Base64Url.encode(value.publicKey.dangerouslyBorrowBytes())]
        ], out);
        return;
      }

      case 'regExp': {
        Fvj1Stringifier.#stringsTagged('RegExp@1', [
          ['flags', SpanKind.STRING, value.flags],
          ['flavor', SpanKind.STRING, value.flavor],
          ['source', SpanKind.STRING, value.source]
        ], out);
        return;
      }

      case 'unavailable': {
        /** @type {Array<[string, SpanKind, string]>} */
        const members = [];
        if (value.errorKind !== null) {
          members.push(['errorKind', SpanKind.STRING, value.errorKind]);
        }
        if (value.errorMessage !== null) {
          members.push(['errorMessage', SpanKind.STRING, value.errorMessage]);
        }
        members.push(['reason', SpanKind.STRING, value.reason]);
        Fvj1Stringifier.#stringsTagged('Unavailable@1', members, out);
        return;
      }

      case 'array': {
        Fvj1Stringifier.#array(value, out, levels);
        return;
      }

      case 'record': {
        Fvj1Stringifier.#record(value, out, levels);
        return;
      }

      case 'instance': {
        Fvj1Stringifier.#instance(value, out, levels);
        return;
      }
    }

    const temporalTag = Fvj1Stringifier.#TEMPORAL_TAGS.get(type);

    if (temporalTag === undefined) {
      throw FabrivalInternalError.unexpectedTypeName(type);
    }

    Fvj1Stringifier.#integer(temporalTag, value.value, out);
  }

  /**
   * Encodes a float: a JSON number, or `SpecialNumber@1` for the values JSON
   * cannot write.
   *
   * @param {number} value The float.
   * @param {IntfOutputSink} out Where to write.
   */
  static #float(value, out) {
    if (Number.isFinite(value) && !Object.is(value, -0)) {
      out.emit(SpanKind.FLOAT, JsonText.floatText(value));
      return;
    }

    // Off the hot path: which special value it is.
    let special = '-0';

    if (Number.isNaN(value)) {
      special = 'NaN';
    } else if (value === Infinity) {
      special = '+Infinity';
    } else if (value === -Infinity) {
      special = '-Infinity';
    }

    Fvj1Stringifier.#openTagged('SpecialNumber@1', out);
    out.emit(SpanKind.FLOAT, `"${special}"`);
    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Encodes an instance as a tagged object, if its tag can be written.
   *
   * @param {BaseFabricValue} instance The instance.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open here.
   */
  static #instance(instance, out, levels) {
    const tag = instance.tag.string;

    if (!TagSyntax.isTypeTag(tag)) {
      throw FabrivalRuntimeError.fvj1TagNotEncodable(tag);
    } else if (Fvj1Util.STANDARD_TAGS.includes(tag)) {
      throw FabrivalRuntimeError.fvj1TagIsStandardType(tag);
    }

    Fvj1Stringifier.#checkLevels(levels);
    Fvj1Stringifier.#openTagged(tag, out);
    Fvj1Stringifier.#encode(instance.payload, out, levels - 1);
    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Encodes an integer under a tag, as minimal two's-complement bytes in
   * base64url.
   *
   * @param {string} tag The tag.
   * @param {bigint} value The integer.
   * @param {IntfOutputSink} out Where to write.
   */
  static #integer(tag, value, out) {
    Fvj1Stringifier.#openTagged(tag, out);
    out.emit(SpanKind.BYTES,
      Fvj1Stringifier.#base64urlText(TwosComplement.fromBigint(value)));
    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Indicates whether a value is literal: representable as plain JSON with
   * nothing needing a tagged form, so that a record containing it may be
   * written under `/quote`. A literal array or record nested past the given
   * number of levels is refused here, as writing it would be.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} levels How many more levels of nesting may open here.
   * @returns {boolean} `true` iff literal.
   * @throws {FabrivalRuntimeError} Thrown if a literal container is nested
   *   too deep.
   */
  static #isLiteral(value, levels) {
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
        if (value.size !== value.length) {
          return false;
        }

        Fvj1Stringifier.#checkLevels(levels);
        const items = value.items();
        while (items.next()) {
          if (!Fvj1Stringifier.#isLiteral(items.element, levels - 1)) {
            return false;
          }
        }
        return true;
      }

      case 'record': {
        Fvj1Stringifier.#checkLevels(levels);

        for (const key of value.sortedKeys) {
          if (!Fvj1Stringifier.#isLiteral(value.getOrNull(key), levels - 1)) {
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
   * Encodes a literal value (see {@link #isLiteral}) as plain JSON, with no
   * key reserved and no tagged forms. Its depth is what {@link #isLiteral}
   * checked in finding it literal, so it is not checked again here.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open here.
   */
  static #literal(value, out, levels) {
    switch (value.typeName) {
      case 'array': {
        // A literal array has no holes (see `#isLiteral()`).
        const items = value.items();
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          Fvj1Stringifier.#literal(items.element, out, levels - 1);
        }
        out.emit(SpanKind.DELIMITER, ']');
        return;
      }

      case 'record': {
        Fvj1Stringifier.#object(value, Fvj1Stringifier.#literal, out, levels);
        return;
      }

      default: {
        Fvj1Stringifier.#encode(value, out, levels);
        return;
      }
    }
  }

  /**
   * Writes a record's properties as a JSON object, in key order, each value
   * written by the given function.
   *
   * @param {BaseFabricValue} record The record.
   * @param {(value: BaseFabricValue, out: IntfOutputSink, levels: number) =>
   *   void} writeValue Writes one value.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open in the
   *   record's place (which the caller has checked).
   */
  static #object(record, writeValue, out, levels) {
    const keys = record.sortedKeys;

    out.emit(SpanKind.DELIMITER, '{');

    for (let i = 0; i < keys.length; i++) {
      if (i !== 0) {
        out.emit(SpanKind.PUNCTUATION, ',');
      }
      out.emit(SpanKind.KEY, JsonText.stringText(keys[i]));
      out.emit(SpanKind.PUNCTUATION, ':');
      writeValue(record.getOrNull(keys[i]), out, levels - 1);
    }

    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Writes the start of a single-key object, the tagged form or an escape:
   * the opening brace, the key (a piece of kind {@link SpanKind.TYPE}), and
   * the colon. The caller writes the state and the closing brace.
   *
   * @param {string} key The tag (without its `/`) or an escape key (with).
   * @param {IntfOutputSink} out Where to write.
   */
  static #openTagged(key, out) {
    const fullKey = key.startsWith('/') ? key : `/${key}`;

    out.emit(SpanKind.DELIMITER, '{');
    out.emit(SpanKind.TYPE, JsonText.stringText(fullKey));
    out.emit(SpanKind.PUNCTUATION, ':');
  }

  /**
   * Encodes a record: a plain object, or one wrapped in `/quote` or `/object`
   * if any of its keys begins with `/`.
   *
   * @param {BaseFabricValue} record The record.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open here.
   */
  static #record(record, out, levels) {
    Fvj1Stringifier.#checkLevels(levels);

    let reserved = false;

    for (const key of record.sortedKeys) {
      if (key.startsWith('/')) {
        reserved = true;
        break;
      }
    }

    if (!reserved) {
      Fvj1Stringifier.#object(record, Fvj1Stringifier.#encode, out, levels);
    } else if (Fvj1Stringifier.#isLiteral(record, levels)) {
      Fvj1Stringifier.#openTagged('/quote', out);
      Fvj1Stringifier.#literal(record, out, levels);
      out.emit(SpanKind.DELIMITER, '}');
    } else {
      Fvj1Stringifier.#openTagged('/object', out);
      Fvj1Stringifier.#object(record, Fvj1Stringifier.#encode, out, levels);
      out.emit(SpanKind.DELIMITER, '}');
    }
  }

  /**
   * Encodes a tagged object whose state is an object of string-valued
   * members, as the standard types with a fixed set of properties have.
   *
   * @param {string} tag The tag.
   * @param {Array<[string, SpanKind, string]>} members Each member's key, the
   *   kind of its value, and its value, in key order.
   * @param {IntfOutputSink} out Where to write.
   */
  static #stringsTagged(tag, members, out) {
    Fvj1Stringifier.#openTagged(tag, out);
    out.emit(SpanKind.DELIMITER, '{');

    for (let i = 0; i < members.length; i++) {
      const [key, kind, string] = members[i];
      if (i !== 0) {
        out.emit(SpanKind.PUNCTUATION, ',');
      }
      out.emit(SpanKind.KEY, JsonText.stringText(key));
      out.emit(SpanKind.PUNCTUATION, ':');
      out.emit(kind, JsonText.stringText(string));
    }

    out.emit(SpanKind.DELIMITER, '}');
    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Writes a value's encoding, prefix and all.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   */
  static #write(value, out) {
    BaseFabricValue.mustBeValue(value);

    out.emit(SpanKind.PREFIX, Fvj1Util.PREFIX);
    Fvj1Stringifier.#encode(value, out, FormatLimits.MAX_DEPTH);
  }

  static {
    Object.freeze(this);
  }
}
