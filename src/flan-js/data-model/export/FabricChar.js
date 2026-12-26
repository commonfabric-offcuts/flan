import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FlanText } from '@this/text-syntax';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * A `FabricValue` of type `char`: one Unicode code point, any surrogate among
 * them, held as its number.
 *
 * The classes of the types which it converts to convert back to it, and so
 * import this class. It makes its results of those types by the type-name
 * registry, as the base class makes strings.
 */
export class FabricChar extends BaseFabricValue {
  /** @type {number} The code point. */
  #value;

  /**
   * Constructs an instance.
   *
   * @param {number} value The code point, from `0` through
   *   {@link #MAX_VALUE}.
   */
  constructor(value) {
    super();

    if (!(Number.isInteger(value)
        && (value >= 0) && (value <= FabricChar.MAX_VALUE))) {
      throw FlanArgError.mustBe('value', 'code point');
    }

    this.#value = value;
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The code point as the text of a string of just that one,
   * in the form `FlanText` defines.
   */
  get text() {
    return String.fromCodePoint(this.#value);
  }

  /** @returns {number} The code point. */
  get value() {
    return this.#value;
  }

  /** @override */
  _impl_equals(other) {
    return this.#value === other.value;
  }

  /**
   * Order by code point.
   *
   * @override
   */
  _impl_compare(other) {
    const { value } = /** @type {FabricChar} */ (other);

    return this.#value - value;
  }

  /**
   * The model method `op +`, which the binary operator `+` calls (through the
   * intrinsics object): the `char` whose code point is the given `int` past
   * this one's.
   *
   * @param {BaseFabricValue} other The other value, an `int`.
   * @returns {FabricChar} The result.
   * @throws {FlanRuntimeError} Thrown if `other` is not an `int`, or the result
   *   is not a code point.
   */
  ['_model_op +'](other) {
    if (other.typeName !== 'int') {
      throw FlanRuntimeError.cannotCombineClasses(
        'add', this.className, other.className);
    }

    return FabricChar.#at(
      BigInt(this.#value) + /** @type {*} */ (other).value);
  }

  /**
   * The model method `op -`, which the binary operator `-` calls (through the
   * intrinsics object): given an `int`, the `char` whose code point is that far
   * before this one's; and given a `char`, how far this one's code point is
   * past that one's, an `int`.
   *
   * @param {BaseFabricValue} other The other value, an `int` or a `char`.
   * @returns {BaseFabricValue} The result, a `char` or an `int`.
   * @throws {FlanRuntimeError} Thrown if `other` is neither, or the result is a
   *   `char` and is not a code point.
   */
  ['_model_op -'](other) {
    if (other instanceof FabricChar) {
      return FabricChar.#intOf(this.#value - other.#value);
    } else if (other.typeName !== 'int') {
      throw FlanRuntimeError.cannotCombineClasses(
        'subtract', this.className, other.className);
    }

    return FabricChar.#at(
      BigInt(this.#value) - /** @type {*} */ (other).value);
  }

  /**
   * The method `op as`, a `char`'s side of the coercion protocol (see the
   * intrinsics object's `infix as`): its code point as an `int`, or the
   * `string` or the `symbol` of just that code point. Any other target is no
   * answer.
   *
   * @param {BaseFabricValue} cls The target.
   * @returns {?BaseFabricValue} The converted value, or `null` (`void`) for no
   *   answer.
   */
  ['_model_op as'](cls) {
    switch (BaseFabricValue.typeNameOfClassElseNull(cls)) {
      case 'int': {
        return FabricChar.#intOf(this.#value);
      }

      case 'string': {
        return this._prot_newString(this.text);
      }

      case 'symbol': {
        const FabricSymbol = /** @type {*} */ (
          BaseFabricValue.classForTypeName('symbol'));

        return new FabricSymbol(this.text);
      }

      default: {
        return null;
      }
    }
  }

  //
  // Static members
  //

  /** @type {number} The greatest code point. */
  static MAX_VALUE = 0x10ffff;

  /** @override */
  static TYPE_NAME = 'char';

  /**
   * Makes the `char` of what the form `#char(...)` has in its parentheses: an
   * `int` which is a code point, or a `string` or a `symbol` of just one.
   *
   * @param {BaseFabricValue} content The value of what is in them.
   * @returns {FabricChar} The `char`.
   * @throws {FlanRuntimeError} Thrown if the content is none of those.
   */
  static fromContent(content) {
    const { typeName } = content;

    switch (typeName) {
      case 'int': {
        const { value } = /** @type {*} */ (content);
        const result    = FabricChar.fromIntElseNull(value);

        if (result === null) {
          throw FlanRuntimeError.codePointOutOfRange(value);
        }

        return result;
      }

      case 'string':
      case 'symbol': {
        const text   = (typeName === 'string')
          ? /** @type {*} */ (content).text
          : /** @type {*} */ (content).string;
        const result = FabricChar.fromTextElseNull(text);

        if (result === null) {
          throw FlanRuntimeError.charWrongLength(
            typeName, FlanText.lengthOf(text));
        }

        return result;
      }

      default: {
        throw FlanRuntimeError.partWrongClass(
          'char content', ['Int', 'String', 'Symbol'], content.className);
      }
    }
  }

  /**
   * Gets the `char` of a number, if it is a code point.
   *
   * @param {bigint} value The number.
   * @returns {?FabricChar} The `char`, or `null` if it is not one.
   */
  static fromIntElseNull(value) {
    return ((value >= 0n) && (value <= BigInt(FabricChar.MAX_VALUE)))
      ? new FabricChar(Number(value))
      : null;
  }

  /**
   * Gets the `char` which is the whole of a text, if it is one code point.
   *
   * @param {string} text The text, in the form `FlanText` defines.
   * @returns {?FabricChar} The `char`, or `null` if it is not one.
   */
  static fromTextElseNull(text) {
    // The form of a text of one code point has no mark in it, so it is one code
    // unit, or the two of a surrogate pair.
    if ((text.length === 0) || (text.length > 2)) {
      return null;
    }

    const value = /** @type {number} */ (text.codePointAt(0));

    return (text.length === ((value > 0xffff) ? 2 : 1))
      ? new FabricChar(value)
      : null;
  }

  /**
   * Does `as Char` for a value of a type which converts to one: an `int` which
   * is a code point, or a `string` or `symbol` of one code point. Internal: for
   * those types' classes only.
   *
   * @param {BaseFabricValue} value The value.
   * @param {bigint|string} content The number, or the text.
   * @returns {FabricChar} The `char`.
   * @throws {FlanRuntimeError} Thrown if the value is no code point.
   */
  static forAs(value, content) {
    const [result, why] = (typeof content === 'bigint')
      ? [FabricChar.fromIntElseNull(content), 'it is not a code point']
      : [FabricChar.fromTextElseNull(content), 'it is not one code point'];

    if (result === null) {
      throw FlanRuntimeError.cannotConvertExactly(value.className, 'Char', why);
    }

    return result;
  }

  /**
   * Makes a `char` of the result of an operator, which must be a code point.
   *
   * @param {bigint} value The result.
   * @returns {FabricChar} The `char`.
   * @throws {FlanRuntimeError} Thrown if it is not a code point; or, as for the
   *   operators of `int`, if it is too large for an `int`, which the error
   *   would hold.
   */
  static #at(value) {
    const result = FabricChar.fromIntElseNull(value);

    if (result === null) {
      const FabricInt = /** @type {*} */ (
        BaseFabricValue.classForTypeName('int'));
      const maxBits   = FabricInt.MAX_BITS;

      // It has at most one bit more than an `int` may.
      throw FlanRuntimeError.codePointOutOfRange(
        FabricInt.convertWithin(() => value, 0, maxBits + 1,
          () => FlanRuntimeError.intTooLarge(maxBits)));
    }

    return result;
  }

  /**
   * Makes an `int`.
   *
   * @param {number} value The number.
   * @returns {BaseFabricValue} The `int`.
   */
  static #intOf(value) {
    const FabricInt = /** @type {*} */ (
      BaseFabricValue.classForTypeName('int'));

    return FabricInt.from(value);
  }

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
