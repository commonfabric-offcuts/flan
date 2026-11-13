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
 * counted as the reader counts them: each array, record, and instance a level,
 * and an escape or a standard type's state none) is a runtime error, so that
 * what is written reads back: the encoding counts the depth down as it
 * descends, and throws at the container that would pass the limit, before
 * writing any of its text. The encoding is recursive, so it writes a value
 * within the limit with the engine's call stack.
 */
export class Fvj1Stringifier {
  /** @type {IntfOutputSink} Where to write. */
  #out;

  /**
   * Constructs an instance, the state of one write. Use the static methods,
   * which make one.
   *
   * @param {IntfOutputSink} out Where to write.
   */
  constructor(out) {
    this.#out = out;
  }

  //
  // Instance members
  //

  /**
   * Encodes an array, with runs of holes as `/hole` markers.
   *
   * @param {BaseFabricValue} array The array.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #array(array, levels) {
    const out = this.#out;

    Fvj1Stringifier.#checkLevels(levels);

    const items = array.items();

    out.emit(SpanKind.DELIMITER, '[');

    while (items.next()) {
      if (items.index !== 0) {
        out.emit(SpanKind.PUNCTUATION, ',');
      }

      if (items.holeCount === 0) {
        this.#encode(items.element, levels - 1);
      } else {
        this.#openTagged('/hole');
        out.emit(SpanKind.INTEGER, String(items.holeCount));
        out.emit(SpanKind.DELIMITER, '}');
      }
    }

    out.emit(SpanKind.DELIMITER, ']');
  }

  /**
   * Encodes a value as JSON.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #encode(value, levels) {
    const out = this.#out;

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
        this.#float(value.value);
        return;
      }

      case 'integer': {
        this.#integer('BigInt@1', value.value);
        return;
      }

      case 'undefined': {
        this.#openTagged('Undefined@1');
        out.emit(SpanKind.NULL, 'null');
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'symbol': {
        this.#openTagged('Symbol@1');
        out.emit(SpanKind.SYMBOL, JsonText.stringText(value.string));
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'bytes': {
        this.#openTagged('Bytes@1');
        // The encoder only reads the storage, and does not keep it.
        out.emit(SpanKind.BYTES,
          Fvj1Stringifier.#base64urlText(value._unsafe_borrowBytes()));
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'hash': {
        const tag = value.tag.string;
        if (!TagSyntax.isTag(tag)) {
          throw FabrivalRuntimeError.fvj1HashTagNotEncodable(tag);
        }
        // The encoder only reads the storage, and does not keep it.
        this.#stringsTagged('Hash@1', [
          ['hash', SpanKind.BYTES,
            Base64Url.encode(value.bytes._unsafe_borrowBytes())],
          ['tag', SpanKind.TYPE, tag]
        ]);
        return;
      }

      case 'keyPair': {
        // The encoder only reads the storage, and does not keep it.
        this.#stringsTagged('KeyPair@1', [
          ['algorithm', SpanKind.STRING, value.algorithm],
          ['privateKey', SpanKind.BYTES,
            Base64Url.encode(value.privateKey._unsafe_borrowBytes())],
          ['publicKey', SpanKind.BYTES,
            Base64Url.encode(value.publicKey._unsafe_borrowBytes())]
        ]);
        return;
      }

      case 'regExp': {
        this.#stringsTagged('RegExp@1', [
          ['flags', SpanKind.STRING, value.flags],
          ['flavor', SpanKind.STRING, value.flavor],
          ['source', SpanKind.STRING, value.source]
        ]);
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
        this.#stringsTagged('Unavailable@1', members);
        return;
      }

      case 'array': {
        this.#array(value, levels);
        return;
      }

      case 'record': {
        this.#record(value, levels);
        return;
      }

      case 'instance': {
        this.#instance(value, levels);
        return;
      }
    }

    const temporalTag = Fvj1Stringifier.#TEMPORAL_TAGS.get(type);

    if (temporalTag === undefined) {
      throw FabrivalInternalError.unexpectedTypeName(type);
    }

    this.#integer(temporalTag, value.value);
  }

  /**
   * Encodes a float: a JSON number, or `SpecialNumber@1` for the values JSON
   * cannot write.
   *
   * @param {number} value The float.
   */
  #float(value) {
    const out = this.#out;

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

    this.#openTagged('SpecialNumber@1');
    out.emit(SpanKind.FLOAT, `"${special}"`);
    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Encodes an instance as a tagged object, if its tag can be written.
   *
   * @param {BaseFabricValue} instance The instance.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #instance(instance, levels) {
    const out = this.#out;

    const tag = instance.tag.string;

    if (!TagSyntax.isTypeTag(tag)) {
      throw FabrivalRuntimeError.fvj1TagNotEncodable(tag);
    } else if (Fvj1Util.STANDARD_TAGS.includes(tag)) {
      throw FabrivalRuntimeError.fvj1TagIsStandardType(tag);
    }

    Fvj1Stringifier.#checkLevels(levels);
    this.#openTagged(tag);
    this.#encode(instance.payload, levels - 1);
    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Encodes an integer under a tag, as minimal two's-complement bytes in
   * base64url.
   *
   * @param {string} tag The tag.
   * @param {bigint} value The integer.
   */
  #integer(tag, value) {
    const out = this.#out;

    this.#openTagged(tag);
    out.emit(SpanKind.BYTES,
      Fvj1Stringifier.#base64urlText(TwosComplement.fromBigint(value)));
    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Encodes a literal value (see {@link #isLiteral}) as plain JSON, with no
   * key reserved and no tagged forms. Its depth is what {@link #isLiteral}
   * checked in finding it literal, so it is not checked again here.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #literal(value, levels) {
    const out = this.#out;

    switch (value.typeName) {
      case 'array': {
        // A literal array has no holes (see `#isLiteral()`).
        const items = value.items();
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          this.#literal(items.element, levels - 1);
        }
        out.emit(SpanKind.DELIMITER, ']');
        return;
      }

      case 'record': {
        this.#object(value, true, levels);
        return;
      }

      default: {
        this.#encode(value, levels);
        return;
      }
    }
  }

  /**
   * Writes a record's properties as a JSON object, in key order, each value
   * written literally (see {@link #literal}) or encoded (see {@link #encode}).
   *
   * @param {BaseFabricValue} record The record.
   * @param {boolean} literal Whether to write the values literally.
   * @param {number} levels How many more levels of nesting may open in the
   *   record's place (which the caller has checked).
   */
  #object(record, literal, levels) {
    const out = this.#out;

    const keys = record.sortedKeys;

    out.emit(SpanKind.DELIMITER, '{');

    for (let i = 0; i < keys.length; i++) {
      if (i !== 0) {
        out.emit(SpanKind.PUNCTUATION, ',');
      }
      out.emit(SpanKind.KEY, JsonText.stringText(keys[i]));
      out.emit(SpanKind.PUNCTUATION, ':');
      const value = record.getOrNull(keys[i]);

      if (literal) {
        this.#literal(value, levels - 1);
      } else {
        this.#encode(value, levels - 1);
      }
    }

    out.emit(SpanKind.DELIMITER, '}');
  }

  /**
   * Writes the start of a single-key object, the tagged form or an escape:
   * the opening brace, the key (a piece of kind {@link SpanKind.TYPE}), and
   * the colon. The caller writes the state and the closing brace.
   *
   * @param {string} key The tag (without its `/`) or an escape key (with).
   */
  #openTagged(key) {
    const out = this.#out;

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
   * @param {number} levels How many more levels of nesting may open here.
   */
  #record(record, levels) {
    const out = this.#out;

    Fvj1Stringifier.#checkLevels(levels);

    let reserved = false;

    for (const key of record.sortedKeys) {
      if (key.startsWith('/')) {
        reserved = true;
        break;
      }
    }

    if (!reserved) {
      this.#object(record, false, levels);
    } else if (Fvj1Stringifier.#isLiteral(record, levels)) {
      this.#openTagged('/quote');
      this.#literal(record, levels);
      out.emit(SpanKind.DELIMITER, '}');
    } else {
      this.#openTagged('/object');
      this.#object(record, false, levels);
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
   */
  #stringsTagged(tag, members) {
    const out = this.#out;

    this.#openTagged(tag);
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
   */
  #write(value) {
    const out = this.#out;

    BaseFabricValue.mustBeValue(value);

    out.emit(SpanKind.PREFIX, Fvj1Util.PREFIX);
    this.#encode(value, FormatLimits.MAX_DEPTH);
  }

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

    new Fvj1Stringifier(out).#write(value);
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

    new Fvj1Stringifier(out).#write(value);
    return out.spans;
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
   * Indicates whether a value is literal: representable as plain JSON with
   * nothing needing a tagged form, so that a record containing it may be
   * written under `/quote`. A literal array or record nested past the given
   * number of levels makes this throw, as writing it would.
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

  static {
    Object.freeze(this);
  }
}
