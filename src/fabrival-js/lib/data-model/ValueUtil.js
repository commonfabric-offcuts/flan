import { FabricHash } from '#x/data-model/FabricHash';
import { FabricInstance } from '#x/data-model/FabricInstance';
import { FabricSymbol } from '#x/data-model/FabricSymbol';
import { Hole } from '#x/data-model/Hole';


/**
 * Utilities for working with `FabricValue`s in their in-memory representation,
 * which is:
 *
 * * `integer`: `bigint`.
 * * `float`: `number`.
 * * `string`, `boolean`, `null`, `undefined`: the JS primitives.
 * * `array`: a frozen JS `Array`, in which a hole is {@link Hole.INSTANCE}.
 * * `bytes`: a `Uint8Array`. (Not frozen: JS does not allow freezing a
 *   non-empty typed array. Treat it as read-only.)
 * * `record`: a frozen object with a `null` prototype.
 * * `symbol`, `instance`, `hash`: {@link FabricSymbol}, {@link FabricInstance},
 *   {@link FabricHash}.
 */
export class ValueUtil {
  //
  // Static members
  //

  /** @type {Array<string>} The type names, in alphabetical order. */
  static TYPE_NAMES = Object.freeze([
    'array', 'boolean', 'bytes', 'float', 'hash', 'instance', 'integer',
    'null', 'record', 'string', 'symbol', 'undefined'
  ]);

  /**
   * Makes an array value from the given elements, which may include
   * {@link Hole.INSTANCE}. The result is a frozen copy.
   *
   * @param {Array<*>} elements The elements.
   * @returns {Array<*>} The array value.
   */
  static arrayFrom(elements) {
    return Object.freeze([...elements]);
  }

  /**
   * Compares two strings by Unicode code point, which is the order record keys
   * are written in. (JS's default comparison is by UTF-16 code unit, which
   * differs for astral characters.)
   *
   * @param {string} a The first string.
   * @param {string} b The second string.
   * @returns {number} Negative, zero, or positive, in the usual way.
   */
  static compareStrings(a, b) {
    let i = 0;
    let j = 0;

    while ((i < a.length) && (j < b.length)) {
      const ca = a.codePointAt(i);
      const cb = b.codePointAt(j);

      if (ca !== cb) {
        return ca - cb;
      }

      i += (ca > 0xffff) ? 2 : 1;
      j += (cb > 0xffff) ? 2 : 1;
    }

    return (a.length - i) - (b.length - j);
  }

  /**
   * Indicates whether two values are structurally equal. Floats compare with
   * `Object.is()` semantics (`nan` equals `nan`, and `-0.` does not equal
   * `0.`), matching their written forms.
   *
   * @param {*} a The first value.
   * @param {*} b The second value.
   * @returns {boolean} `true` iff the two are equal.
   */
  static equals(a, b) {
    const type = ValueUtil.typeOf(a);

    if (type !== ValueUtil.typeOf(b)) {
      return false;
    }

    switch (type) {
      case 'float': {
        return Object.is(a, b);
      }
      case 'array': {
        if (a.length !== b.length) {
          return false;
        }
        for (let i = 0; i < a.length; i++) {
          const ea = a[i];
          const eb = b[i];
          if (ea instanceof Hole) {
            if (!(eb instanceof Hole)) {
              return false;
            }
          } else if ((eb instanceof Hole) || !ValueUtil.equals(ea, eb)) {
            return false;
          }
        }
        return true;
      }
      case 'bytes': {
        return ValueUtil.#bytesEqual(a, b);
      }
      case 'record': {
        const keysA = Object.keys(a);
        const keysB = Object.keys(b);
        if (keysA.length !== keysB.length) {
          return false;
        }
        for (const k of keysA) {
          if (!Object.hasOwn(b, k) || !ValueUtil.equals(a[k], b[k])) {
            return false;
          }
        }
        return true;
      }
      case 'symbol': {
        return a.string === b.string;
      }
      case 'instance': {
        return (a.tag === b.tag) && ValueUtil.equals(a.payload, b.payload);
      }
      case 'hash': {
        return (a.tag === b.tag) && ValueUtil.#bytesEqual(a.bytes, b.bytes);
      }
      default: {
        // Primitives: `integer`, `string`, `boolean`, `null`, `undefined`.
        return a === b;
      }
    }
  }

  /**
   * Indicates whether the given thing is a `FabricValue`. Notably, a
   * {@link Hole} is not.
   *
   * @param {*} value The thing in question.
   * @returns {boolean} `true` iff `value` is a `FabricValue`.
   */
  static isValue(value) {
    return ValueUtil.#typeOfElseNull(value) !== null;
  }

  /**
   * Makes a record value from the given entries. Later entries win over
   * earlier ones with the same key. The result is frozen.
   *
   * @param {Array<Array<*>>} entries The `[key, value]` entries, with each
   *   key a string. (Any iterable works.)
   * @returns {object} The record value.
   */
  static recordFrom(entries) {
    const result = Object.create(null);

    for (const [key, value] of entries) {
      if (typeof key !== 'string') {
        throw new TypeError('Record key must be a string.');
      }
      result[key] = value;
    }

    return Object.freeze(result);
  }

  /**
   * Gets the sorted keys of a record, in code point order.
   *
   * @param {object} record The record.
   * @returns {Array<string>} Its keys, sorted.
   */
  static sortedKeys(record) {
    return Object.keys(record).sort(ValueUtil.compareStrings);
  }

  /**
   * Gets the type name of a value.
   *
   * @param {*} value The value.
   * @returns {string} Its type name, one of {@link ValueUtil.TYPE_NAMES}.
   * @throws {TypeError} Thrown if `value` is not a `FabricValue`.
   */
  static typeOf(value) {
    const result = ValueUtil.#typeOfElseNull(value);

    if (result === null) {
      throw new TypeError(`Not a FabricValue: ${String(value)}`);
    }

    return result;
  }

  /**
   * Compares two byte arrays for equality.
   *
   * @param {Uint8Array} a The first.
   * @param {Uint8Array} b The second.
   * @returns {boolean} `true` iff they are the same length with the same
   *   contents.
   */
  static #bytesEqual(a, b) {
    if (a.length !== b.length) {
      return false;
    }

    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }

    return true;
  }

  /**
   * Gets the type name of a value, or `null` if it is not a `FabricValue`.
   *
   * @param {*} value The value.
   * @returns {?string} Its type name, or `null`.
   */
  static #typeOfElseNull(value) {
    switch (typeof value) {
      case 'bigint':    return 'integer';
      case 'number':    return 'float';
      case 'string':    return 'string';
      case 'boolean':   return 'boolean';
      case 'undefined': return 'undefined';
      case 'object': {
        if (value === null) {
          return 'null';
        } else if (Array.isArray(value)) {
          return 'array';
        } else if (value instanceof Uint8Array) {
          return 'bytes';
        } else if (value instanceof FabricSymbol) {
          return 'symbol';
        } else if (value instanceof FabricInstance) {
          return 'instance';
        } else if (value instanceof FabricHash) {
          return 'hash';
        } else if (Object.getPrototypeOf(value) === null) {
          return 'record';
        }
        return null;
      }
      default: {
        return null;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
