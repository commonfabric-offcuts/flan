import {
  BaseFabricValue, FabricClass, FabricObject, FabricSymbol, FabricUserClass,
  FabricUserObject
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

import { FabricForwarder } from '#x/FabricForwarder';

/** @typedef {import('@this/data-model').FabricBoolean} FabricBoolean */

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

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * Converts a value to a class, as `value as cls` does. The target is a
   * class (a `Class` object): a data type's class (`Float`, `Array`) means
   * that type, and any other class its instances. It may also be a
   * forwarder, which answers for the class it stands for by cross-vat
   * calls: of its `op instanceof from` for whether a value is an instance,
   * and of its `op as from`. The protocol, in order:
   *
   * 1. A value which is already an instance of the class (of it or a class
   *    under it) is the result itself.
   * 2. The value's own side: its method `op as`, if its type has one, with
   *    the class. A result other than `void` is the answer; `void` is no
   *    answer. A forwarder has every method, so a forwarded value's side is
   *    the cross-vat call of its object's `op as`.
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
   * @throws {FlanRuntimeError} Thrown if `cls` is neither a class nor a
   *   forwarder, if neither side converts the value, or if a side's answer
   *   is not an instance of the class.
   */
  static coerce(value, cls) {
    const target = Coercion.#targetOf(cls);

    if (Coercion.#isInstance(value, target)) {
      return value;
    }

    const answer =
      Coercion.#answerElseNull(value, 'op as', target)
      ?? Coercion.#answerElseNull(target, 'op as from', value);

    if (answer === null) {
      throw FlanRuntimeError.cannotConvert(
        value.typeName, Coercion.#classNameElseNull(value),
        Coercion.#targetNameOf(target));
    }

    if (!Coercion.#isInstance(answer.result, target)) {
      throw FlanRuntimeError.coercionWrongResult(
        answer.method, Coercion.#targetNameOf(target),
        answer.result.typeName, Coercion.#classNameElseNull(answer.result));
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
    } else if (target instanceof FabricForwarder) {
      // The method of the object it stands for, in that object's vat.
      result = target.forward(name, [arg], Coercion.#NO_KEYWORDS);
    } else {
      return null;
    }

    return (result === null) ? null : { method: name, result };
  }

  /**
   * Tells whether a value is an instance of a coercion's target: by the
   * class itself, or, for a forwarder, by the cross-vat call of its
   * `op instanceof from`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {FabricClass|FabricForwarder} target The target.
   * @returns {boolean} Whether it is.
   */
  static #isInstance(value, target) {
    if (target instanceof FabricClass) {
      return target.isInstance(value);
    }

    const answer = /** @type {FabricBoolean} */ (target.forward(
      'op instanceof from', [value], Coercion.#NO_KEYWORDS));

    return answer.value;
  }

  /**
   * Gets the name of a coercion's target, for an error: a class's name, or
   * a forwarder's (that of the object it stands for).
   *
   * @param {FabricClass|FabricForwarder} target The target.
   * @returns {string} The name.
   */
  static #targetNameOf(target) {
    return (target instanceof FabricClass)
      ? target.classNameString
      : (target.iota.name ?? target.className);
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
   * be a class, or a forwarder (for a class of another vat).
   *
   * @param {BaseFabricValue} cls The right-hand side.
   * @returns {FabricClass|FabricForwarder} The class or forwarder.
   * @throws {FlanRuntimeError} Thrown if `cls` is neither: a `symbol`, with
   *   the hint of the class of the type it names, if any, or anything else.
   */
  static #targetOf(cls) {
    if ((cls instanceof FabricClass) || (cls instanceof FabricForwarder)) {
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
