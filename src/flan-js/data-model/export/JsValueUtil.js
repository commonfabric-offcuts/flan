import { FlanArgError } from '@this/error';
import { FlanText } from '@this/text-syntax';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricInt } from '#x/FabricInt';
import { FabricRecord } from '#x/FabricRecord';
import { FabricString } from '#x/FabricString';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * Conversions between plain JS values and Fabric values, for the
 * implementation's JS code which hands data to Flan code and takes data back
 * (a system Flan module's functions, a system program's grant and result,
 * and `core:options`' `parse()`): a boolean, an integer, a string, a
 * registered symbol, an array, and a record each have a plain JS form.
 * Converting a value there and back gives the value converted, except that a
 * `bigint` which is a safe integer comes back as a JS number.
 */
export class JsValueUtil {
  //
  // Static members
  //

  /**
   * Converts a Fabric value to a plain JS value where there is one: a
   * `boolean` to a JS boolean, an `int` to a JS number if it is a safe
   * integer and a `bigint` otherwise, a `string` to a JS string, a `symbol`
   * to the registered JS symbol of its name (`Symbol.for(...)`), an `array`
   * to a frozen JS array of its elements, with a hole where it has one, and a
   * `record` to a frozen JS object of its keys, each element and value
   * converted likewise. Anything else is returned as it is. `null` (`void`)
   * is `undefined`.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @returns {*} The JS value.
   */
  static fromFabric(value) {
    if (value === null) {
      return undefined;
    } else if (value instanceof FabricBoolean) {
      return value.value;
    } else if (value instanceof FabricInt) {
      const n = value.value;

      return ((n >= BigInt(Number.MIN_SAFE_INTEGER))
          && (n <= BigInt(Number.MAX_SAFE_INTEGER)))
        ? Number(n)
        : n;
    } else if (value instanceof FabricString) {
      return value.value;
    } else if (value instanceof FabricSymbol) {
      return Symbol.for(value.string);
    } else if (value instanceof FabricArray) {
      const result = [];
      const items  = value.items();

      result.length = value.length;

      while (items.next()) {
        const element = items.element;

        if (element !== null) {
          result[items.index] = JsValueUtil.fromFabric(element);
        }
      }

      return Object.freeze(result);
    } else if (value instanceof FabricRecord) {
      const result = {};

      for (const [k, v] of value.entries()) {
        result[k] = JsValueUtil.fromFabric(v);
      }

      return Object.freeze(result);
    }

    return value;
  }

  /**
   * Converts a plain JS value to a Fabric value: a Fabric value is itself; a
   * JS boolean is a `boolean`; an integer JS number or a `bigint` is an
   * `int`; a JS string is a `string`; a registered JS symbol
   * (`Symbol.for(...)`) is the `symbol` of its name; a JS array is an
   * `array` of its elements, with a hole where it has one; and a plain JS
   * object is a `record` of its properties, a property whose value is
   * `undefined` left out. Each element and property value is converted
   * likewise.
   *
   * @param {*} value The JS value.
   * @returns {BaseFabricValue} The Fabric value.
   * @throws {FlanArgError} Thrown if the value, or a value within it, is not
   *   any of those.
   */
  static toFabric(value) {
    switch (typeof value) {
      case 'boolean': {
        return FabricBoolean.from(value);
      }

      case 'bigint': {
        return FabricInt.from(value);
      }

      case 'number': {
        if (Number.isInteger(value)) {
          return FabricInt.from(value);
        }
        break;
      }

      case 'string': {
        return new FabricString(FlanText.fromUtf16(value));
      }

      case 'symbol': {
        const name = Symbol.keyFor(value);

        if (name !== undefined) {
          return new FabricSymbol(FlanText.fromUtf16(name));
        }
        break;
      }

      case 'object': {
        if (value instanceof BaseFabricValue) {
          return value;
        } else if (Array.isArray(value)) {
          return new FabricArray(value.map((v) => JsValueUtil.toFabric(v)));
        } else if ((value !== null)
            && (Object.getPrototypeOf(value) === Object.prototype)) {
          return new FabricRecord(Object.entries(value)
            .filter(([, v]) => (v !== undefined))
            .map(([k, v]) => [k, JsValueUtil.toFabric(v)]));
        }
        break;
      }
    }

    throw FlanArgError.mustBeOneOf('value', [
      'Fabric value', 'boolean', 'integer', 'bigint', 'string',
      'registered symbol', 'array', 'plain object'
    ]);
  }

  static {
    Object.freeze(this);
  }
}
