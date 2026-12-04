import { FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricClass } from '#x/FabricClass';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * The coercion protocol, the meaning of the coercion operator (`x as T`,
 * which calls the intrinsics object's `infix as`), and of the conversion of
 * a spread's value to an array or a record. It is here, in the data model,
 * so that the data model's own methods which take a spread (an array's
 * `concat`, a record's `overlay`) convert by the same protocol as the
 * operator.
 */
export class Coercion {
  //
  // Static members
  //

  /**
   * @type {FabricSymbol} The type `symbol` of an array, as a spread's value
   * converts to.
   */
  static #ARRAY = new FabricSymbol('array');

  /**
   * @type {FabricSymbol} The type `symbol` of a record, as a record spread's
   * value converts to.
   */
  static #RECORD = new FabricSymbol('record');

  /**
   * Converts a value to a type or class, as `value as type` does. `type` is
   * a type's `symbol` (`@int`) or a class (a `Class` object). The protocol,
   * in order:
   *
   * 1. A value already of `type` (of that type, or an instance of that
   *    class or a subclass of it) is the result itself.
   * 2. The value's own side: its method `op as`, if its type has one, with
   *    `type`. A result other than `void` is the answer; `void` is no
   *    answer.
   * 3. The target's side, for a class: its method `op as from`, if it has
   *    one, with the value. Again, `void` is no answer.
   * 4. With no answer, an error naming both.
   *
   * An answer which is not of `type` is an error. A conversion which a side
   * has but cannot make (a `float` which is not integral, to `int`) is that
   * side's error.
   *
   * @param {BaseFabricValue} value The value to convert.
   * @param {BaseFabricValue} type What to convert it to.
   * @returns {BaseFabricValue} The converted value.
   * @throws {FabrivalRuntimeError} Thrown if `type` is neither a type's
   *   `symbol` nor a class, if neither side converts the value, or if a side's
   *   answer is not of `type`.
   */
  static coerce(value, type) {
    const target = Coercion.#targetOf(type);

    if (target.holds(value)) {
      return value;
    }

    const answer =
      Coercion.#answerElseNull(value, 'op as', type)
      ?? ((type instanceof FabricClass)
        ? Coercion.#answerElseNull(type, 'op as from', value)
        : null);

    if (answer === null) {
      throw FabrivalRuntimeError.cannotConvert(
        value.typeName, Coercion.#classNameElseNull(value), target.text);
    }

    if (!target.holds(answer.result)) {
      throw FabrivalRuntimeError.coercionWrongResult(
        `\`"${answer.method}"\``, target.text, answer.result.typeName,
        Coercion.#classNameElseNull(answer.result));
    }

    return answer.result;
  }

  /**
   * Gets the value of a spread as an array: an array itself, and anything
   * else converted to `array` by the protocol ({@link #coerce}).
   *
   * @param {BaseFabricValue} value The spread's value.
   * @returns {BaseFabricValue} The array (of type `array`).
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be converted.
   */
  static spreadArrayOf(value) {
    return (value.typeName === 'array')
      ? value
      : Coercion.coerce(value, Coercion.#ARRAY);
  }

  /**
   * Gets the value of a record spread as a record: a record itself, and
   * anything else converted to `record` by the protocol ({@link #coerce}).
   *
   * @param {BaseFabricValue} value The spread's value.
   * @returns {BaseFabricValue} The record (of type `record`).
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be converted.
   */
  static spreadRecordOf(value) {
    return (value.typeName === 'record')
      ? value
      : Coercion.coerce(value, Coercion.#RECORD);
  }

  /**
   * Calls one side's converting method for a coercion (a value's `op as`, a
   * class's `op as from`), if it has one, and gets its answer.
   *
   * @param {BaseFabricValue} target The value whose method it is.
   * @param {string} name The method's name.
   * @param {BaseFabricValue} arg The argument.
   * @returns {?{ method: string, result: BaseFabricValue }} The answer, with
   *   the method's name, or `null` if the side has no such method or it
   *   produced `void` (no answer).
   */
  static #answerElseNull(target, name, arg) {
    const method = /** @type {*} */ (target)[`_model_${name}`];

    if (typeof method !== 'function') {
      return null;
    }

    const result = method.call(target, arg);

    return (result === null) ? null : { method: name, result };
  }

  /**
   * Gets the name of a value's class, if it is an object.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?string} The name, or `null` if the value is not an object.
   */
  static #classNameElseNull(value) {
    return (value instanceof FabricObject) ? value.className : null;
  }

  /**
   * Gets what a coercion converts to, from its right-hand side: a test for
   * whether a value is already of it, and its text for a message.
   *
   * @param {BaseFabricValue} type The right-hand side.
   * @returns {{ holds: (v: BaseFabricValue) => boolean, text: string }} The
   *   target.
   * @throws {FabrivalRuntimeError} Thrown if `type` is neither a type's
   *   `symbol` nor a class.
   */
  static #targetOf(type) {
    if (type instanceof FabricClass) {
      return {
        holds: (v) => type.isInstance(v),
        text:  `class \`${type.classNameString}\``
      };
    } else if (type instanceof FabricSymbol) {
      const name = type.string;

      if (!BaseFabricValue.typeNames.includes(name)) {
        throw FabrivalRuntimeError.coercionUnknownType(name);
      }

      return {
        holds: (v) => v.typeName === name,
        text:  `\`${name}\``
      };
    }

    throw FabrivalRuntimeError.coercionTypeWanted(
      type.typeName, Coercion.#classNameElseNull(type));
  }

  static {
    Object.freeze(this);
  }
}
