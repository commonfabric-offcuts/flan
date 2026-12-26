import { JsonText } from '@this/codec-json';
import { BaseFabricValue } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { IntfOutputSink, SpanKind } from '@this/output';
import {
  StandardPickleTag, StandardQuantUnit
} from '@this/standard-pickles';
import {
  Base64Url, FormatLimits, StringUtil, TagSyntax, TwosComplement
} from '@this/util';

import { Fvj1Util } from '#p/Fvj1Util';

/** @typedef {import('@this/data-model').FabricBlob} FabricBlob */
/** @typedef {import('@this/data-model').FabricInt} FabricInt */
/** @typedef {import('@this/data-model').FabricMessage} FabricMessage */
/** @typedef {import('@this/data-model').FabricQuant} FabricQuant */

/**
 * Writer of a value's FVJ1 encoding to an {@link IntfOutputSink}, for
 * `Fvj1Stringifier`. The encoding counts the depth down as it descends, and
 * throws at the container that would pass `FormatLimits.MAX_DEPTH`, before
 * writing any of its text; it is recursive, so it writes a value within the
 * limit with the engine's call stack. An instance is the state of one write.
 */
export class Fvj1Writer {
  /** @type {IntfOutputSink} Where to write. */
  #out;

  /**
   * Constructs an instance, the state of one write.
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
   * Writes a value's encoding, prefix and all.
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FlanRuntimeError} Thrown if the value cannot be encoded: a
   *   pickle whose tag the format cannot carry, one under a standard
   *   pickle tag whose payload the tag does not take, a `quant` other than
   *   one under a standard quant unit with an `int` value, or a value nested
   *   too deep.
   */
  write(value) {
    const out = this.#out;

    BaseFabricValue.mustBeValue(value);

    out.emit(SpanKind.PREFIX, Fvj1Util.PREFIX);
    this.#encode(value, FormatLimits.MAX_DEPTH);
  }

  /**
   * Encodes an array, with runs of holes as `/hole` markers.
   *
   * @param {BaseFabricValue} array The array.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #array(array, levels) {
    const out = this.#out;

    Fvj1Writer.#checkLevels(levels);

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
        out.emit(SpanKind.INT, String(items.holeCount));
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
        out.emit(SpanKind.STRING, JsonText.stringText(value.text, 'fvj1'));
        return;
      }

      case 'float': {
        this.#float(value.value);
        return;
      }

      case 'int': {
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
        out.emit(SpanKind.SYMBOL, JsonText.stringText(value.string, 'fvj1'));
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'blob': {
        this.#openTagged('Bytes@1');
        // No base64url digit needs escaping in JSON.
        out.emit(SpanKind.BLOB,
          StringUtil.quoted(Fvj1Writer.#base64urlOf(value)));
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      case 'hash': {
        const tag = value.tag.string;
        if (!TagSyntax.isTag(tag)) {
          throw FlanRuntimeError.fvj1HashTagNotEncodable(tag);
        }
        this.#stringsTagged('Hash@1', [
          ['hash', SpanKind.BLOB, Fvj1Writer.#base64urlOf(value.blob)],
          ['tag', SpanKind.TYPE, tag]
        ]);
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

      case 'message': {
        this.#message(/** @type {FabricMessage} */ (value), levels);
        return;
      }

      case 'pickle': {
        this.#pickle(value, levels);
        return;
      }

      case 'quant': {
        this.#quant(/** @type {FabricQuant} */ (value));
        return;
      }

      // The format has no form for a `char`, though it is data.
      case 'char':
      case 'iota':
      case 'object': {
        throw FlanRuntimeError.fvj1CannotWriteClass(value.className);
      }
    }

    throw FlanInternalError.unexpectedTypeName(type);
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
   * Encodes a pickle as a tagged object, if its tag can be written: under
   * a standard pickle tag, only if the tag takes its payload; never under
   * the tag of a standard quant unit or of another of the standard types; and
   * under any other type tag, with the payload encoded.
   *
   * @param {BaseFabricValue} pickle The pickle.
   * @param {number} levels How many more levels of nesting may open here.
   * @throws {FlanRuntimeError} Thrown if the tag cannot be written, or is
   *   a standard pickle tag which does not take the payload.
   */
  #pickle(pickle, levels) {
    const out = this.#out;

    const tag     = pickle.tag.string;
    const payload = pickle.payload;

    if (!TagSyntax.isTypeTag(tag)) {
      throw FlanRuntimeError.fvj1TagNotEncodable(tag);
    }

    const standard = Fvj1Util.STANDARD_TAGS.get(tag);

    if (standard === null) {
      throw FlanRuntimeError.fvj1TagIsStandardType(tag);
    } else if (standard instanceof StandardQuantUnit) {
      throw FlanRuntimeError.fvj1TagIsQuantForm(tag, standard.unit);
    } else if (standard instanceof StandardPickleTag) {
      const problem = standard.payloadProblemOf(payload);

      if (problem !== null) {
        throw FlanRuntimeError.fvj1BadPayload(problem);
      }
    }

    Fvj1Writer.#checkLevels(levels);
    this.#openTagged(tag);
    this.#encode(payload, levels - 1);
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
    out.emit(SpanKind.BLOB,
      StringUtil.quoted(Base64Url.encode(TwosComplement.fromBigint(value))));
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
   * Encodes a message as the standard type `Message@1`, whose state is an
   * object of its positional arguments (`args`, an array), its keyword
   * arguments (`keywords`, a record), and its name (`name`, a string), in
   * that order, the order of their keys. The message is a level of nesting,
   * and its arguments are each a level within it.
   *
   * @param {FabricMessage} message The message.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #message(message, levels) {
    const out = this.#out;

    Fvj1Writer.#checkLevels(levels);
    this.#openTagged(Fvj1Util.MESSAGE_TAG);
    out.emit(SpanKind.DELIMITER, '{');
    out.emit(SpanKind.KEY, JsonText.stringText('args', 'fvj1'));
    out.emit(SpanKind.PUNCTUATION, ':');
    this.#array(message.args, levels - 1);
    out.emit(SpanKind.PUNCTUATION, ',');
    out.emit(SpanKind.KEY, JsonText.stringText('keywords', 'fvj1'));
    out.emit(SpanKind.PUNCTUATION, ':');
    this.#record(message.keywords, levels - 1);
    out.emit(SpanKind.PUNCTUATION, ',');
    out.emit(SpanKind.KEY, JsonText.stringText('name', 'fvj1'));
    out.emit(SpanKind.PUNCTUATION, ':');
    out.emit(SpanKind.SYMBOL, JsonText.stringText(message.name.string, 'fvj1'));
    out.emit(SpanKind.DELIMITER, '}');
    out.emit(SpanKind.DELIMITER, '}');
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

    let first = true;

    out.emit(SpanKind.DELIMITER, '{');

    for (const key of record.keys()) {
      if (!first) {
        out.emit(SpanKind.PUNCTUATION, ',');
      }
      first = false;
      out.emit(SpanKind.KEY, JsonText.stringText(key, 'fvj1'));
      out.emit(SpanKind.PUNCTUATION, ':');
      const value = record.getElseNull(key);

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
    out.emit(SpanKind.TYPE, JsonText.stringText(fullKey, 'fvj1'));
    out.emit(SpanKind.PUNCTUATION, ':');
  }

  /**
   * Encodes a `quant`, if it is one the format has a form for: under a
   * standard quant unit, with an `int` value, its unit's tagged form, whose
   * state is the `int`'s.
   *
   * @param {FabricQuant} quant The quant.
   * @throws {FlanRuntimeError} Thrown if the format has no form for it.
   */
  #quant(quant) {
    const unit     = quant.unit.string;
    const value    = quant.value;
    const standard = StandardQuantUnit.forUnit(unit);

    if (standard === null) {
      throw FlanRuntimeError.fvj1QuantUnitNotEncodable(
        unit, StandardQuantUnit.ALL.map((d) => d.unit));
    } else if (value.typeName !== 'int') {
      throw FlanRuntimeError.fvj1QuantValueNotInt(unit, value.className);
    }

    this.#integer(standard.fvj1Tag, /** @type {FabricInt} */ (value).value);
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

    Fvj1Writer.#checkLevels(levels);

    let reserved = false;

    for (const key of record.keys()) {
      if (key.startsWith('/')) {
        reserved = true;
        break;
      }
    }

    if (!reserved) {
      this.#object(record, false, levels);
    } else if (Fvj1Writer.#isLiteral(record, levels)) {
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
   * members, as `Hash@1` has.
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
      out.emit(SpanKind.KEY, JsonText.stringText(key, 'fvj1'));
      out.emit(SpanKind.PUNCTUATION, ':');
      out.emit(kind, JsonText.stringText(string, 'fvj1'));
    }

    out.emit(SpanKind.DELIMITER, '}');
    out.emit(SpanKind.DELIMITER, '}');
  }

  //
  // Static members
  //

  /**
   * Encodes a blob's bytes as base64url.
   *
   * @param {FabricBlob} blob The blob.
   * @returns {string} The digits.
   */
  static #base64urlOf(blob) {
    Base64Url.checkEncodable(blob.length);

    // The encoder only reads the buffer, and does not keep it.
    return Base64Url.encode(blob._unsafe_borrowBuffer());
  }

  /**
   * Checks that a container may open where the given number of levels may still
   * open, throwing if none may.
   *
   * @param {number} levels How many more levels of nesting may open.
   * @throws {FlanRuntimeError} Thrown if none may.
   */
  static #checkLevels(levels) {
    if (levels === 0) {
      throw FlanRuntimeError.cannotWriteTooDeep(FormatLimits.MAX_DEPTH);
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
   * @throws {FlanRuntimeError} Thrown if a literal container is nested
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

        Fvj1Writer.#checkLevels(levels);
        const items = value.items();
        while (items.next()) {
          if (!Fvj1Writer.#isLiteral(items.element, levels - 1)) {
            return false;
          }
        }
        return true;
      }

      case 'record': {
        Fvj1Writer.#checkLevels(levels);

        for (const member of value.values()) {
          if (!Fvj1Writer.#isLiteral(member, levels - 1)) {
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
