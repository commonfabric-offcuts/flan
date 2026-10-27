import { BaseFabricValue, Hole } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Base64Url, TwosComplement } from '@this/util';

import { Fvj1Util } from '#p/Fvj1Util';


/**
 * Converter from values to the FVJ1 encoding in its canonical form, per the
 * manual's `fvj1.md`: `fvj1:` followed by compact JSON with keys in code
 * point order.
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

  /**
   * Converts a value to its FVJ1 encoding.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The encoded text, with no trailing newline.
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be encoded: an
   *   instance whose tag the format cannot carry.
   */
  static stringify(value) {
    BaseFabricValue.mustBeValue(value);

    return `${Fvj1Util.PREFIX}${Fvj1Stringifier.#encode(value)}`;
  }

  /**
   * Encodes a base64url state.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The JSON string.
   */
  static #base64urlText(bytes) {
    return Fvj1Stringifier.#stringText(Base64Url.encode(bytes));
  }

  /**
   * Encodes a value as JSON text.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The JSON.
   */
  static #encode(value) {
    const type = value.typeName;

    switch (type) {
      case 'null': {
        return 'null';
      }

      case 'boolean': {
        return value.value ? 'true' : 'false';
      }

      case 'string': {
        return Fvj1Stringifier.#stringText(value.value);
      }

      case 'float': {
        return Fvj1Stringifier.#floatText(value.value);
      }

      case 'integer': {
        return Fvj1Stringifier.#integerText('BigInt@1', value.value);
      }

      case 'undefined': {
        return Fvj1Stringifier.#tagged('Undefined@1', 'null');
      }

      case 'symbol': {
        return Fvj1Stringifier.#tagged(
          'Symbol@1', Fvj1Stringifier.#stringText(value.string));
      }

      case 'bytes': {
        return Fvj1Stringifier.#tagged(
          'Bytes@1', Fvj1Stringifier.#base64urlText(value.value));
      }

      case 'hash': {
        return Fvj1Stringifier.#tagged('Hash@1', Fvj1Stringifier.#objectText([
          ['hash', Fvj1Stringifier.#base64urlText(value.bytes.value)],
          ['tag', Fvj1Stringifier.#stringText(value.tag)]
        ]));
      }

      case 'keyPair': {
        return Fvj1Stringifier.#tagged('KeyPair@1', Fvj1Stringifier.#objectText([
          ['algorithm', Fvj1Stringifier.#stringText(value.algorithm)],
          ['privateKey', Fvj1Stringifier.#base64urlText(value.privateKey.value)],
          ['publicKey', Fvj1Stringifier.#base64urlText(value.publicKey.value)]
        ]));
      }

      case 'regExp': {
        return Fvj1Stringifier.#tagged('RegExp@1', Fvj1Stringifier.#objectText([
          ['flags', Fvj1Stringifier.#stringText(value.flags)],
          ['flavor', Fvj1Stringifier.#stringText(value.flavor)],
          ['source', Fvj1Stringifier.#stringText(value.source)]
        ]));
      }

      case 'unavailable': {
        const members = [];
        if (value.errorKind !== null) {
          members.push(['errorKind', Fvj1Stringifier.#stringText(value.errorKind)]);
        }
        if (value.errorMessage !== null) {
          members.push(['errorMessage', Fvj1Stringifier.#stringText(value.errorMessage)]);
        }
        members.push(['reason', Fvj1Stringifier.#stringText(value.reason)]);
        return Fvj1Stringifier.#tagged(
          'Unavailable@1', Fvj1Stringifier.#objectText(members));
      }

      case 'array': {
        return Fvj1Stringifier.#arrayText(value);
      }

      case 'record': {
        return Fvj1Stringifier.#recordText(value);
      }

      case 'instance': {
        return Fvj1Stringifier.#instanceText(value);
      }
    }

    const temporalTag = Fvj1Stringifier.#TEMPORAL_TAGS.get(type);

    if (temporalTag === undefined) {
      throw FabrivalArgumentError.unknownTypeName(type);
    }

    return Fvj1Stringifier.#integerText(temporalTag, value.value);
  }

  /**
   * Encodes an array, with runs of holes as `/hole` markers.
   *
   * @param {BaseFabricValue} array The array.
   * @returns {string} The JSON.
   */
  static #arrayText(array) {
    const parts    = [];
    const elements = array.elements;

    for (let i = 0; i < elements.length; i++) {
      if (elements[i] instanceof Hole) {
        let count = 1;
        while ((i + 1 < elements.length) && (elements[i + 1] instanceof Hole)) {
          count++;
          i++;
        }
        parts.push(`{"/hole":${count}}`);
      } else {
        parts.push(Fvj1Stringifier.#encode(elements[i]));
      }
    }

    return `[${parts.join(',')}]`;
  }

  /**
   * Encodes a float: a JSON number, or `SpecialNumber@1` for the values JSON
   * cannot write.
   *
   * @param {number} value The float.
   * @returns {string} The JSON.
   */
  static #floatText(value) {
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

    return (special === null)
      ? String(value)
      : Fvj1Stringifier.#tagged('SpecialNumber@1', `"${special}"`);
  }

  /**
   * Encodes an instance as a tagged object, if its tag can be written.
   *
   * @param {BaseFabricValue} instance The instance.
   * @returns {string} The JSON.
   */
  static #instanceText(instance) {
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
   * @returns {string} The JSON.
   */
  static #integerText(tag, value) {
    return Fvj1Stringifier.#tagged(
      tag, Fvj1Stringifier.#base64urlText(TwosComplement.fromBigint(value)));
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
      case 'null': case 'boolean': case 'string': {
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
   * Encodes an object from already-encoded members, which must be in key
   * order.
   *
   * @param {Array<Array<string>>} members The `[key, json]` pairs.
   * @returns {string} The JSON.
   */
  static #objectText(members) {
    const parts = members.map(
      ([key, json]) => `${Fvj1Stringifier.#stringText(key)}:${json}`);

    return `{${parts.join(',')}}`;
  }

  /**
   * Encodes a record: a plain object, or one wrapped in `/quote` or `/object`
   * if any of its keys begins with `/`.
   *
   * @param {BaseFabricValue} record The record.
   * @returns {string} The JSON.
   */
  static #recordText(record) {
    const reserved = record.sortedKeys.some((k) => k.startsWith('/'));

    if (reserved && Fvj1Stringifier.#isLiteral(record)) {
      return Fvj1Stringifier.#tagged('/quote', Fvj1Stringifier.#literalText(record));
    }

    const members = [];

    for (const [key, value] of record.entries()) {
      members.push([key, Fvj1Stringifier.#encode(value)]);
    }

    const plain = Fvj1Stringifier.#objectText(members);

    return reserved ? Fvj1Stringifier.#tagged('/object', plain) : plain;
  }

  /**
   * Encodes a literal value (see {@link #isLiteral}) as plain JSON, with no
   * key reserved and no tagged forms.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The JSON.
   */
  static #literalText(value) {
    switch (value.typeName) {
      case 'array': {
        return `[${value.elements.map(Fvj1Stringifier.#literalText).join(',')}]`;
      }

      case 'record': {
        const members = [];
        for (const [key, v] of value.entries()) {
          members.push([key, Fvj1Stringifier.#literalText(v)]);
        }
        return Fvj1Stringifier.#objectText(members);
      }

      default: {
        return Fvj1Stringifier.#encode(value);
      }
    }
  }

  /**
   * Encodes a JSON string: `"` and `\` escaped, control characters as the
   * short escapes where JSON has them and `\u00xx` otherwise, lone surrogates
   * as `\uxxxx`, and everything else literal.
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
   * Makes a single-key object: the tagged form, or an escape.
   *
   * @param {string} key The tag (without its `/`) or an escape key (with).
   * @param {string} json The encoded state.
   * @returns {string} The JSON.
   */
  static #tagged(key, json) {
    const fullKey = key.startsWith('/') ? key : `/${key}`;

    return `{${Fvj1Stringifier.#stringText(fullKey)}:${json}}`;
  }

  static {
    Object.freeze(this);
  }
}
