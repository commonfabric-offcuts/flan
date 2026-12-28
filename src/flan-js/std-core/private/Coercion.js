import {
  BaseFabricValue, FabricClass, FabricObject, FabricUserClass, FabricUserObject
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

  /**
   * @type {string} The name of a class's method which determines whether a
   * value is an instance of it.
   */
  static #INSTANCEOF_FROM = 'op instanceof from';

  /**
   * Converts a value to a class, as `value as cls` does. The target is a
   * class (a `Class` object): a data type's class (`Float`, `Array`) means
   * that type, and any other class its instances. It may also be a forwarder,
   * which calls the methods of the class it stands for by cross-vat calls (see
   * `FabricForwarder`). The protocol, in order:
   *
   * 1. A value which is already an instance of the class (of it or a class
   *    under it), as the class's method `op instanceof from` determines, is the
   *    result itself.
   * 2. The value's own side: its method `op as`, which every value has,
   *    with the class. A result other than `void` is the answer; `void` is not
   *    an answer, which is what the default method gives.
   * 3. The target's side: the class's method `op as from`, which every
   *    class has, with the value. Again, `void` is not an answer.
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
        value.className, Coercion.#targetNameOf(target));
    }

    if (!Coercion.#isInstance(answer.result, target)) {
      throw FlanRuntimeError.coercionWrongResult(
        answer.method, Coercion.#targetNameOf(target),
        answer.result.className);
    }

    return answer.result;
  }

  /**
   * Calls one side's converting method for a coercion (a value's `op as`, a
   * class's `op as from`, which every value or class has), and gets its
   * answer. Where the method is the default, a user-defined class's own
   * method of the name takes its place: an object's class's method, or such
   * a class's static method.
   *
   * @param {BaseFabricValue} target The value whose method it is.
   * @param {string} name The method's name.
   * @param {BaseFabricValue} arg The argument.
   * @returns {?{ method: string, result: BaseFabricValue }} The answer, with
   *   the method's name, or `null` if it produced `void` (no answer).
   */
  static #answerElseNull(target, name, arg) {
    const method = /** @type {*} */ (target)[`_model_${name}`];
    let   result;

    if (!BaseFabricValue.isDefaultMethod(method)) {
      result = method.call(target, arg);
    } else if ((target instanceof FabricUserObject)
        || (target instanceof FabricUserClass)) {
      // A user-defined class's method, if it has one, which checks its own
      // arguments.
      const user = target.methodElseNull(name);

      if (user === null) {
        return null;
      }

      FabricObject.noteCallback();
      result = user.call([arg]);
    } else if (target instanceof FabricForwarder) {
      // The object's own method, by a cross-vat call.
      result = method.call(target, arg);
    } else {
      // The default, which gives no answer: we need not call it.
      return null;
    }

    return (result === null) ? null : { method: name, result };
  }

  /**
   * Tells whether a value is an instance of a coercion's target, by the
   * target's method `op instanceof from`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {FabricClass|FabricForwarder} target The target.
   * @returns {boolean} Whether it is.
   */
  static #isInstance(value, target) {
    if (target instanceof FabricClass) {
      // A class's own method, which no class overrides, called directly.
      return target.isInstance(value);
    }

    const method = /** @type {*} */ (target)[
      `_model_${Coercion.#INSTANCEOF_FROM}`];
    const answer = /** @type {FabricBoolean} */ (method.call(target, value));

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
   * Gets what a coercion converts to, from its right-hand side, which must
   * be a class, or a forwarder (for a class of another vat).
   *
   * @param {BaseFabricValue} cls The right-hand side.
   * @returns {FabricClass|FabricForwarder} The class or forwarder.
   * @throws {FlanRuntimeError} Thrown if `cls` is neither.
   */
  static #targetOf(cls) {
    if ((cls instanceof FabricClass) || (cls instanceof FabricForwarder)) {
      return cls;
    }

    throw FlanRuntimeError.coercionTargetNotClass(cls.className);
  }

  static {
    Object.freeze(this);
  }
}
