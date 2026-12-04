import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricClass, FabricFunction,
  FabricInstance, FabricInt, FabricIota, FabricObject, FabricRecord,
  FabricSymbol
} from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { IdentifierUtil, StringUtil } from '@this/util';

import { FabricBreaker } from '#x/FabricBreaker';
import { FabricFileSystem } from '#x/FabricFileSystem';
import { FabricInputStream } from '#x/FabricInputStream';
import { FabricOutputStream } from '#x/FabricOutputStream';

/**
 * The intrinsics object, per the manual's runtime chapter: an `object` of
 * class `Intrinsics` whose methods are what the forms of Flan which are not
 * method calls of a value parse to calls of. Those are the comparison,
 * arithmetic, and bitwise operators, each a method named `infix ` followed by
 * the operator, of two arguments, the operands (the names differ from the
 * operators' own so as not to collide with the universal methods `op ==` and
 * `op <=>`, which every value has, this object included; an arithmetic or
 * bitwise one calls the first operand's method `op ` and the operator with
 * the second);
 * `instance`, which an instance with an expression in it parses to a call
 * of; `array` and `emptyArray`, which make arrays; and `record`, which makes
 * records. A Flan AST's `Intrinsics` node evaluates to it, and the standard
 * global environment binds it as `intrinsics`.
 *
 * Its methods use no state of a vat, so there is one instance, shared by
 * every vat ({@link FabricIntrinsics.INSTANCE}). Its `iota` has the sequence
 * number of its place among the built-in objects (see `BuiltIns`), the same
 * in every vat, as every built-in object's is; and since nothing tells the
 * objects of two vats apart, sharing the one instance is indistinguishable
 * from each vat having its own.
 */
export class FabricIntrinsics extends FabricObject {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * The method `infix :==:`: whether two values are equal, by the inter-type
   * rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix :==:'](a, b) {
    return FabricBoolean.from(a.equals(b));
  }

  /**
   * The method `infix :!=:`: whether two values are not equal, by the
   * inter-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix :!=:'](a, b) {
    return FabricBoolean.from(!a.equals(b));
  }

  /**
   * The method `infix ==`: whether two values of one shape are equal, by the
   * intra-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix =='](a, b) {
    return FabricBoolean.from(a.equalsIntraType(b));
  }

  /**
   * The method `infix !=`: whether two values of one shape are not equal, by
   * the intra-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix !='](a, b) {
    return FabricBoolean.from(!a.equalsIntraType(b));
  }

  /**
   * The method `infix :<:`: whether one value is before another, by the
   * total order.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix :<:'](a, b) {
    return FabricBoolean.from(a.compare(b) < 0);
  }

  /**
   * The method `infix :<=:`: whether one value is before another or equal to
   * it, by the total order.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix :<=:'](a, b) {
    return FabricBoolean.from(a.compare(b) <= 0);
  }

  /**
   * The method `infix :>:`: whether one value is after another, by the total
   * order.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix :>:'](a, b) {
    return FabricBoolean.from(a.compare(b) > 0);
  }

  /**
   * The method `infix :>=:`: whether one value is after another or equal to
   * it, by the total order.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix :>=:'](a, b) {
    return FabricBoolean.from(a.compare(b) >= 0);
  }

  /**
   * The method `infix :<=>:`, the trinary compare: the order of two values,
   * by the total order.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {?FabricSymbol} The answer: `@less`, `@equal`, or `@more`.
   */
  ['_model_infix :<=>:'](a, b) {
    return FabricIntrinsics.#orderSymbolElseNull(a.compare(b));
  }

  /**
   * The method `infix <`: whether one value of a shape is before another, by
   * the intra-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix <'](a, b) {
    return FabricBoolean.from(a.compareIntraType(b) < 0);
  }

  /**
   * The method `infix <=`: whether one value of a shape is before another or
   * equal to it, by the intra-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix <='](a, b) {
    return FabricBoolean.from(a.compareIntraType(b) <= 0);
  }

  /**
   * The method `infix >`: whether one value of a shape is after another, by
   * the intra-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix >'](a, b) {
    return FabricBoolean.from(a.compareIntraType(b) > 0);
  }

  /**
   * The method `infix >=`: whether one value of a shape is after another or
   * equal to it, by the intra-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {FabricBoolean} The answer.
   */
  ['_model_infix >='](a, b) {
    return FabricBoolean.from(a.compareIntraType(b) >= 0);
  }

  /**
   * The method `infix <=>`, the quaternary compare: the order of two values
   * of one shape, by the intra-type rule.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {?FabricSymbol} The answer: `@less`, `@equal`, or `@more`, or
   *   `void` (`null`) if the two are unordered.
   */
  ['_model_infix <=>'](a, b) {
    return FabricIntrinsics.#orderSymbolElseNull(a.compareIntraType(b));
  }

  /**
   * The method `infix +`: the first value's method `op +` called with the
   * second, which is what the binary operator `+` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix +'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op +', b);
  }

  /**
   * The method `infix -`: the first value's method `op -` called with the
   * second, which is what the binary operator `-` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix -'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op -', b);
  }

  /**
   * The method `infix *`: the first value's method `op *` called with the
   * second, which is what the binary operator `*` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix *'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op *', b);
  }

  /**
   * The method `infix /`: the first value's method `op /` called with the
   * second, which is what the binary operator `/` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix /'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op /', b);
  }

  /**
   * The method `infix %`: the first value's method `op %` called with the
   * second, which is what the binary operator `%` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix %'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op %', b);
  }

  /**
   * The method `infix **`: the first value's method `op **` called with the
   * second, which is what the binary operator `**` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix **'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op **', b);
  }

  /**
   * The method `infix <<`: the first value's method `op <<` called with the
   * second, which is what the binary operator `<<` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix <<'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op <<', b);
  }

  /**
   * The method `infix >>`: the first value's method `op >>` called with the
   * second, which is what the binary operator `>>` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix >>'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op >>', b);
  }

  /**
   * The method `infix &`: the first value's method `op &` called with the
   * second, which is what the binary operator `&` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix &'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op &', b);
  }

  /**
   * The method `infix ^`: the first value's method `op ^` called with the
   * second, which is what the binary operator `^` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix ^'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op ^', b);
  }

  /**
   * The method `infix |`: the first value's method `op |` called with the
   * second, which is what the binary operator `|` is.
   *
   * @param {BaseFabricValue} a The first value.
   * @param {BaseFabricValue} b The second value.
   * @returns {BaseFabricValue} The result.
   */
  ['_model_infix |'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op |', b);
  }

  /**
   * The method `infix as`, which the coercion operator calls (`x as T` is
   * `intrinsics."infix as"(x, T)`): the value converted to a type or class.
   * `T` is a type's `symbol` (`@int`) or a class (a `Class` object). The
   * protocol, in order:
   *
   * 1. A value already of `T` (of that type, or an instance of that class
   *    or a subclass of it) is the result itself.
   * 2. The value's own side: its method `op as`, if its type has one, with
   *    `T`. A result other than `void` is the answer; `void` is no answer.
   * 3. The target's side, for a class: its method `op as from`, if it has
   *    one, with the value. Again, `void` is no answer.
   * 4. With no answer, an error naming both.
   *
   * An answer which is not of `T` is an error. A conversion which a side has
   * but cannot make (a `float` which is not integral, to `int`) is that
   * side's error.
   *
   * @param {BaseFabricValue} value The value to convert.
   * @param {BaseFabricValue} type What to convert it to.
   * @returns {BaseFabricValue} The converted value.
   * @throws {FabrivalRuntimeError} Thrown if `type` is neither a type's
   *   `symbol` nor a class, if neither side converts the value, or if a side's
   *   answer is not of `type`.
   */
  ['_model_infix as'](value, type) {
    const target = FabricIntrinsics.#coercionTargetOf(type);

    if (target.holds(value)) {
      return value;
    }

    const answer =
      FabricIntrinsics.#coercionAnswerElseNull(value, 'op as', type)
      ?? ((type instanceof FabricClass)
        ? FabricIntrinsics.#coercionAnswerElseNull(type, 'op as from', value)
        : null);

    if (answer === null) {
      throw FabrivalRuntimeError.cannotConvert(
        value.typeName, FabricIntrinsics.#classNameElseNull(value),
        target.text);
    }

    if (!target.holds(answer.result)) {
      throw FabrivalRuntimeError.coercionWrongResult(
        `\`"${answer.method}"\``, target.text, answer.result.typeName,
        FabricIntrinsics.#classNameElseNull(answer.result));
    }

    return answer.result;
  }

  /**
   * The method `array`: makes a dense array of the arguments, in order. It
   * takes any number of arguments, none included (see
   * `BaseFabricValue._prot_variadic()`).
   *
   * @param {...BaseFabricValue} elements The elements.
   * @returns {FabricArray} The array.
   */
  _model_array(...elements) {
    return new FabricArray(elements);
  }

  /**
   * The method `emptyArray`: makes an array of the given length, every
   * element of it a hole.
   *
   * @param {BaseFabricValue} length The length, an `int` from `0` through
   *   the longest an array may be.
   * @returns {FabricArray} The array.
   * @throws {FabrivalRuntimeError} Thrown if the length is not an `int`, is
   *   negative, or is more than the longest an array may be.
   */
  _model_emptyArray(length) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(length instanceof FabricInt)) {
      throw FabrivalRuntimeError.methodArgType(
        'emptyArray', 1, 'int', length.typeName);
    }

    const count = length.value;

    if (count < 0n) {
      throw FabrivalRuntimeError.methodArgNegative('emptyArray', 1, count);
    } else if (count > BigInt(FabricArray.MAX_LENGTH)) {
      throw FabrivalRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    const builder = new FabricArray.Builder();

    builder.addHoles(Number(count));

    return builder.build();
  }

  /**
   * The method `instance`: makes an instance from a tag, which must be a
   * `symbol`, and a payload of any type.
   *
   * @param {BaseFabricValue} tag The tag.
   * @param {BaseFabricValue} payload The payload.
   * @returns {FabricInstance} The instance.
   * @throws {FabrivalRuntimeError} Thrown if the tag is not a `symbol`.
   */
  _model_instance(tag, payload) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(tag instanceof FabricSymbol)) {
      throw FabrivalRuntimeError.partWrongType(
        'instance tag', ['symbol'], tag.typeName);
    }

    return new FabricInstance(tag, payload);
  }

  /**
   * The method `record`: makes a record of the arguments, which are pairs of
   * a key (a `symbol`, or a `string` naming the same key) and its value, a
   * later pair of a key winning over an earlier one. It is the method `with`
   * of an empty record, and takes any number of arguments, an even number
   * (see `BaseFabricValue._prot_variadic()`).
   *
   * @param {...BaseFabricValue} args The arguments, key and value
   *   alternating.
   * @returns {FabricRecord} The record.
   */
  _model_record(...args) {
    return FabricIntrinsics.#EMPTY_RECORD.withPairs(args, 'record');
  }

  /** @returns {FabricClass} The model method `get Base`: the root class. */
  ['_model_get Base']() {
    return FabricClass.BASE;
  }

  /**
   * @returns {FabricClass} The model method `get Breaker`: the class of
   * breakers.
   */
  ['_model_get Breaker']() {
    return FabricBreaker.CLASS;
  }

  /**
   * @returns {FabricClass} The model method `get Class`: the class of
   * classes.
   */
  ['_model_get Class']() {
    return FabricClass.CLASS;
  }

  /**
   * @returns {FabricClass} The model method `get FileSystem`: the class of
   * file systems.
   */
  ['_model_get FileSystem']() {
    return FabricFileSystem.CLASS;
  }

  /**
   * @returns {FabricClass} The model method `get Function`: the class of
   * functions.
   */
  ['_model_get Function']() {
    return FabricFunction.CLASS;
  }

  /**
   * @returns {FabricClass} The model method `get InputStream`: the class of
   * input streams.
   */
  ['_model_get InputStream']() {
    return FabricInputStream.CLASS;
  }

  /**
   * @returns {FabricClass} The model method `get Intrinsics`: the class of
   * the intrinsics object.
   */
  ['_model_get Intrinsics']() {
    return FabricIntrinsics.CLASS;
  }

  /**
   * @returns {FabricClass} The model method `get OutputStream`: the class of
   * output streams.
   */
  ['_model_get OutputStream']() {
    return FabricOutputStream.CLASS;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Intrinsics';

  /** @type {FabricClass} The class of these objects, `Intrinsics`. */
  static CLASS = FabricClass.define('Intrinsics', -11n);

  /** @type {string} The name it is bound under, and its `iota`'s name. */
  static NAME = 'intrinsics';

  /**
   * @type {bigint} The sequence number of its `iota`: its place among the
   * built-in objects (see `BuiltIns`).
   */
  static SEQUENCE = -4n;

  /** @type {FabricIntrinsics} The intrinsics object. */
  static INSTANCE = new FabricIntrinsics(
    new FabricIota(FabricIntrinsics.SEQUENCE, FabricIntrinsics.NAME));

  /** @type {FabricRecord} An empty record, which `record()` builds on. */
  static #EMPTY_RECORD = new FabricRecord([]);

  /**
   * Calls a value's model method with one argument, as a method call of it
   * in Flan would: an error if the value has no such method, or if the
   * method takes no argument (a value whose `op +` is only the prefix
   * operator's, say).
   *
   * @param {BaseFabricValue} target The value.
   * @param {string} name The method's name.
   * @param {BaseFabricValue} arg The argument.
   * @returns {BaseFabricValue} What the method returns.
   */
  static #callBinary(target, name, arg) {
    const method = /** @type {*} */ (target)[`_model_${name}`];

    // An error names the method as a method call in Flan writes it (as the
    // runtime's own errors for a method call do): as the string literal
    // that denotes it, since no `op ` name is an identifier.
    const nameText = IdentifierUtil.isIdentifier(name)
      ? name
      : `"${StringUtil.escapeContent(name)}"`;

    if (typeof method !== 'function') {
      throw FabrivalRuntimeError.unsupportedMethod(nameText, target.typeName);
    }

    const most = method.length + BaseFabricValue.optArgsOf(method);

    if (most < 1) {
      throw FabrivalRuntimeError.methodArgCount(nameText, most, 1);
    }

    return method.call(target, arg);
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
  static #coercionAnswerElseNull(target, name, arg) {
    const method = /** @type {*} */ (target)[`_model_${name}`];

    if (typeof method !== 'function') {
      return null;
    }

    const result = method.call(target, arg);

    return (result === null) ? null : { method: name, result };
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
  static #coercionTargetOf(type) {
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
      type.typeName, FabricIntrinsics.#classNameElseNull(type));
  }

  /**
   * Gets the symbol for a comparison's answer, as the trinary and quaternary
   * compares produce it.
   *
   * @param {number} order `-1`, `0`, or `1` if the first value is before the
   *   second, equal to it, or after it, or `NaN` if the two are unordered.
   * @returns {?FabricSymbol} The answer's symbol, or `null` (`void`) for
   *   an unordered pair.
   */
  static #orderSymbolElseNull(order) {
    return Number.isNaN(order)
      ? null
      : new FabricSymbol(BaseFabricValue.ORDER_NAMES[order + 1]);
  }

  static {
    this._prot_variadic('array');
    this._prot_variadic('record');
    Object.freeze(this);
  }
}
