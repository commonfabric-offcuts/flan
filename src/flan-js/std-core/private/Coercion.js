import {
  BaseFabricValue, FabricClass, FabricObject, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

/**
 * The coercion protocol: the meaning of the intrinsics object's `infix as`,
 * which the coercion operator (`x as T`) and the spreads (`[...x]`,
 * `{ ...x }`, `f(...x)`, `f(...: x)`, each converting its value with a call
 * of it) desugar to. Coercion is the syntax's, through the intrinsics, not
 * the methods': the data model's methods convert nothing for themselves.
 */
export class Coercion {
  //
  // Static members
  //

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
   * @throws {FlanRuntimeError} Thrown if `type` is neither a type's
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
      throw FlanRuntimeError.cannotConvert(
        value.typeName, Coercion.#classNameElseNull(value), target.type,
        target.class);
    }

    if (!target.holds(answer.result)) {
      throw FlanRuntimeError.coercionWrongResult(
        answer.method, target.type, target.class, answer.result.typeName,
        Coercion.#classNameElseNull(answer.result));
    }

    return answer.result;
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
   * whether a value is already of it, and, for a message, the type's name
   * or the class's (the other `null`).
   *
   * @param {BaseFabricValue} type The right-hand side.
   * @returns {{ holds: (v: BaseFabricValue) => boolean, type: ?string,
   *   class: ?string }} The target.
   * @throws {FlanRuntimeError} Thrown if `type` is neither a type's
   *   `symbol` nor a class.
   */
  static #targetOf(type) {
    if (type instanceof FabricClass) {
      return {
        holds: (v) => type.isInstance(v),
        type:  null,
        class: type.classNameString
      };
    } else if (type instanceof FabricSymbol) {
      const name = type.string;

      if (!BaseFabricValue.typeNames.includes(name)) {
        throw FlanRuntimeError.coercionUnknownType(name);
      }

      return {
        holds: (v) => v.typeName === name,
        type:  name,
        class: null
      };
    }

    throw FlanRuntimeError.coercionTypeWanted(
      type.typeName, Coercion.#classNameElseNull(type));
  }

  static {
    Object.freeze(this);
  }
}
