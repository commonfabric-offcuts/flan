import {
  BaseFabricValue, FabricClass, FabricObject, FabricSymbol, FabricUserClass,
  FabricUserObject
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
   * Converts a value to a class, as `value as cls` does. The target is a
   * class (a `Class` object): a data type's class (`Float`, `Array`) means
   * that type, and any other class its instances. The protocol, in order:
   *
   * 1. A value which is already an instance of the class (of it or a class
   *    under it) is the result itself.
   * 2. The value's own side: its method `op as`, if its type has one, with
   *    the class. A result other than `void` is the answer; `void` is no
   *    answer.
   * 3. The target's side: the class's method `op as from`, if it has one,
   *    with the value. Again, `void` is no answer.
   * 4. With no answer, an error naming both.
   *
   * An answer which is not an instance of the class is an error. A
   * conversion which a side has but cannot make (a `float` which is not
   * integral, to `Int`) is that side's error. A `symbol` as the target
   * (`as @float`, the form before classes) is an error, which names the
   * class to write instead.
   *
   * @param {BaseFabricValue} value The value to convert.
   * @param {BaseFabricValue} cls What to convert it to.
   * @returns {BaseFabricValue} The converted value.
   * @throws {FlanRuntimeError} Thrown if `cls` is not a class, if neither
   *   side converts the value, or if a side's answer is not an instance of
   *   the class.
   */
  static coerce(value, cls) {
    const target = Coercion.#targetOf(cls);

    if (target.isInstance(value)) {
      return value;
    }

    const answer =
      Coercion.#answerElseNull(value, 'op as', target)
      ?? Coercion.#answerElseNull(target, 'op as from', value);

    if (answer === null) {
      throw FlanRuntimeError.cannotConvert(
        value.typeName, Coercion.#classNameElseNull(value),
        target.classNameString);
    }

    if (!target.isInstance(answer.result)) {
      throw FlanRuntimeError.coercionWrongResult(
        answer.method, target.classNameString, answer.result.typeName,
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
    let   result;

    if (typeof method === 'function') {
      result = method.call(target, arg);
    } else if ((target instanceof FabricUserObject)
        || (target instanceof FabricUserClass)) {
      // An object of a user-defined class (its class's method), or such a
      // class (its static method), if it has one, which checks its own
      // arguments.
      const user = target.methodElseNull(name);

      if (user === null) {
        return null;
      }

      result = user.call([arg]);
    } else {
      return null;
    }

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
   * Gets what a coercion converts to, from its right-hand side, which must
   * be a class.
   *
   * @param {BaseFabricValue} cls The right-hand side.
   * @returns {FabricClass} The class.
   * @throws {FlanRuntimeError} Thrown if `cls` is not a class: a `symbol`,
   *   with the hint of the class of the type it names, if any, or anything
   *   else.
   */
  static #targetOf(cls) {
    if (cls instanceof FabricClass) {
      return cls;
    } else if (cls instanceof FabricSymbol) {
      const name = cls.string;
      const className = BaseFabricValue.typeNames.includes(name)
        ? Coercion.#classNameOfType(name)
        : null;

      throw FlanRuntimeError.coercionSymbolTarget(name, className);
    }

    throw FlanRuntimeError.coercionTargetNotClass(
      cls.typeName, Coercion.#classNameElseNull(cls));
  }

  /**
   * Gets the name of the class a type's values are instances of: `Object`
   * for the type `object`, and for any other type, its own class.
   *
   * @param {string} typeName The type name.
   * @returns {string} The class's name.
   */
  static #classNameOfType(typeName) {
    return (typeName === 'object')
      ? FabricClass.OBJECT.classNameString
      : /** @type {FabricClass} */ (BaseFabricValue.typeClassOf(typeName))
        .classNameString;
  }

  static {
    Object.freeze(this);
  }
}
