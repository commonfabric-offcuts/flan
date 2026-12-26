import {
  BaseFabricValue, FabricArray, FabricBlob, FabricBoolean, FabricChar,
  FabricClass, FabricFloat, FabricFunction, FabricHash, FabricInt,
  FabricMessage, FabricObject, FabricPickle, FabricQuant, FabricRecord,
  FabricString, FabricSymbol, FabricUserClass, FabricUserObject, IotaFactory,
  SystemIotas
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { Coercion } from '#p/Coercion';
import { TemplateRenderer } from '#p/TemplateRenderer';
import { FabricBreaker } from '#x/FabricBreaker';
import { FabricFileSystem } from '#x/FabricFileSystem';
import { FabricForwarder } from '#x/FabricForwarder';
import { FabricInputStream } from '#x/FabricInputStream';
import { FabricOutputStream } from '#x/FabricOutputStream';
import { FabricTerminal } from '#x/FabricTerminal';

/**
 * The intrinsics object, per the manual's runtime chapter: an `object` of class
 * `Intrinsics` whose methods are what the forms of Flan which are not method
 * calls of a value parse to calls of. Those are the comparison, arithmetic, and
 * bitwise operators, each a method named `infix ` followed by the operator, of
 * two arguments, the operands (the names differ from the operators' own so as
 * not to collide with the universal methods `op ==` and `op <=>`, which every
 * value has, this object included; an arithmetic or bitwise one calls the first
 * operand's method `op ` and the operator with the second); `pickleFrom`,
 * `quantFrom`, `hashFrom`, and `charFrom`, which a pickle, a `quant`, a `hash`,
 * and a `char` with an expression in it parse to calls of; `array` and
 * `emptyArray`, which make arrays; and `record`, which makes records. A Flan
 * AST's `Intrinsics` node evaluates to it, and so does the universal prelude's
 * `intrinsics`; the import source `core:intrinsics` holds the standard set, as
 * `intrinsics`.
 *
 * The intrinsics are an option of evaluation, which whatever prepares a
 * program for evaluation gives (a vat, by default the standard set): the
 * standard set is {@link FabricIntrinsics.STANDARD}, and
 * {@link #withOverrides} derives another from it, with some methods
 * replaced.
 *
 * The standard set itself ({@link FabricIntrinsics.INSTANCE}) is of no
 * vat, and has no `iota()` to make (a `core:` module is evaluated with it);
 * its `iota` is a shared one (see `SystemIotas`). Each vat has its own copy
 * of the set it is given ({@link #forVat}), whose `iota` is minted from the
 * vat's own `IotaFactory` and whose `iota()` makes the vat's `iota`s.
 */
export class FabricIntrinsics extends FabricObject {
  // @defaultConstructor

  /**
   * @type {?IotaFactory} The maker of the `iota`s of the vat these are of,
   * which `iota()` makes its `iota`s with (see {@link #forVat}), or `null`
   * for a set of no vat's.
   */
  #vatIotas = null;

  /**
   * @type {?FabricBreaker} The exit breaker of the vat these are of, which
   * `exit` gives (see {@link #forVat}), or `null` for a set of no vat's.
   */
  #vatExit = null;

  /**
   * @type {boolean} Whether this is a vat's own copy of the standard set
   * (see {@link #forVat}), which behaves as the standard set does.
   */
  #standardOfVat = false;

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether this is the standard set of intrinsics,
   * {@link FabricIntrinsics.STANDARD}, or a vat's own copy of it (see
   * {@link #forVat}), which a translation may assume the behavior of
   * (rather than a set derived from it with {@link #withOverrides}).
   */
  get isStandard() {
    return (this === FabricIntrinsics.INSTANCE) || this.#standardOfVat;
  }

  /**
   * @returns {?IotaFactory} The maker of the `iota`s of the vat these are
   * of, or `null` for a set of no vat's.
   */
  get vatIotas() {
    return this.#vatIotas;
  }

  /**
   * @returns {?FabricBreaker} The exit breaker of the vat these are of, or
   * `null` for a set of no vat's.
   */
  get vatExit() {
    return this.#vatExit;
  }

  /**
   * Makes a vat's own copy of this set of intrinsics, which a vat evaluates
   * its programs with: the same methods, with `iota()` making `iota`s with
   * the vat's own maker, and `exit` the vat's own exit breaker, which this
   * makes. Their `iota`s are minted from `iotaFactory`: the set's, named
   * `intrinsics`, and then the breaker's.
   *
   * @param {IotaFactory} iotaFactory The maker of the vat's `iota`s.
   * @returns {FabricIntrinsics} The vat's own set.
   */
  forVat(iotaFactory) {
    if (!(iotaFactory instanceof IotaFactory)) {
      throw FlanArgError.mustBe('iotaFactory', 'IotaFactory');
    }

    const Cls    = /** @type {typeof FabricIntrinsics} */ (this.constructor);
    const result = new Cls(iotaFactory.makeIota(FabricIntrinsics.NAME));

    result.#vatIotas      = iotaFactory;
    result.#vatExit       = FabricBreaker.makeExit(
      iotaFactory.makeIota(FabricBreaker.EXIT_NAME));
    result.#standardOfVat = this.isStandard;

    return result;
  }

  /**
   * Makes a set of intrinsics like this one, with some of its methods
   * replaced: an evaluation prepared with it calls the replacements where the
   * forms parsing generates (operators, literals, spreads, templates) call
   * the methods. Each replacement is a JS function, called as the method it
   * replaces would be: with the same arguments (each a value, and keyword
   * arguments as that method takes them), checked as that method's are, and
   * `this` the new set. It may replace only a method this set has. The new
   * set's `iota` has the standard set's sequence number and name, as it
   * stands in its place.
   *
   * @param {ReadonlyMap<string, Function>|{ [name: string]: Function }}
   *   overrides The replacements, by method name (`infix +`, `array`, and
   *   so on).
   * @returns {FabricIntrinsics} The new set.
   */
  withOverrides(overrides) {
    /** @type {Array<[string, *]>} */
    let entries;

    if (overrides instanceof Map) {
      entries = [...overrides];
    } else if ((overrides !== null) && (typeof overrides === 'object')) {
      entries = Object.entries(overrides);
    } else {
      throw FlanArgError.mustBe('overrides', 'Map|object');
    }

    /**
     * @type {Array<{ name: string, member: string, replacement: Function,
     *   original: Function }>}
     */
    const replaced = [];

    for (const [name, fn] of entries) {
      const member   = `_model_${name}`;
      const original = (/** @type {*} */ (this))[member];

      if (typeof original !== 'function') {
        throw FlanArgError.mustBe('overrides',
          'replacements of methods the intrinsics have');
      } else if (typeof fn !== 'function') {
        throw FlanArgError.mustBe(`overrides[${name}]`, 'function');
      }

      /**
       * Calls the replacement, with the same receiver.
       *
       * @this {*}
       * @param {...*} args The arguments.
       * @returns {*} What the replacement returns.
       */
      const replacement = function (...args) {
        return fn.apply(this, args);
      };

      // Its count of arguments is the replaced method's, as the runtime
      // checks a call's count against it.
      Object.defineProperty(replacement, 'length', { value: original.length });
      replaced.push({ name, member, replacement, original });
    }

    // The replacements are members of a class of the new set's own, below
    // this set's class, since a value takes no members of its own; each is
    // declared as the method it replaces is (taking optional arguments, any
    // number of them, or keyword arguments).
    const Derived = class extends /** @type {typeof FabricIntrinsics} */ (
      this.constructor) {
      static {
        for (const { name, member, replacement, original } of replaced) {
          Object.defineProperty(this.prototype, member, { value: replacement });

          const optCount = BaseFabricValue.optArgsOf(original);
          const keywords = BaseFabricValue.keywordArgsOf(original);

          if (BaseFabricValue.isVariadic(original)) {
            this._prot_variadic(name);
          } else if (optCount !== 0) {
            this._prot_optArgs(name, optCount);
          }

          if (keywords !== undefined) {
            this._prot_keywordArgs(name, keywords);
          }
        }

        Object.freeze(this.prototype);
      }

      static {
        Object.freeze(this);
      }
    };

    return new Derived(FabricIntrinsics.#standardIota());
  }

  /**
   * The getter `exit`: the exit breaker of the vat these intrinsics are of,
   * whose `break` ends the vat's run. A set of no vat's has no exit, as if
   * it had no such getter.
   *
   * @returns {FabricBreaker} The breaker.
   * @throws {FlanRuntimeError} Thrown if this set is of no vat.
   */
  ['_model_get exit']() {
    if (this.#vatExit === null) {
      throw FlanRuntimeError.objectLacksMethod(
        'getter', FabricIntrinsics.NAME, FabricBreaker.EXIT_NAME);
    }

    return this.#vatExit;
  }

  /**
   * The method `iota`: makes a new `iota`, with the next sequence number of
   * the vat these intrinsics are of. A set of no vat's (the standard set
   * itself, which a `core:` module is evaluated with) has no `iota` to
   * make, as if it had no such method.
   *
   * @returns {import('@this/data-model').FabricIota} The new `iota`.
   * @throws {FlanRuntimeError} Thrown if this set is of no vat.
   */
  _model_iota() {
    if (this.#vatIotas === null) {
      throw FlanRuntimeError.objectLacksMethod(
        'method', FabricIntrinsics.NAME, 'iota');
    }

    return this.#vatIotas.makeIota();
  }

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
   * The method `infix ==`: whether two values of one type are equal, by the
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
   * The method `infix !=`: whether two values of one type are not equal, by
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
   * The method `infix <`: whether one value of a type is before another, by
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
   * The method `infix <=`: whether one value of a type is before another or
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
   * The method `infix >`: whether one value of a type is after another, by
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
   * The method `infix >=`: whether one value of a type is after another or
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
   * of one type, by the intra-type rule.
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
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
   * @returns {?BaseFabricValue} The result, or `null` for `void` (which only a
   *   user-defined class's method may produce).
   */
  ['_model_infix |'](a, b) {
    return FabricIntrinsics.#callBinary(a, 'op |', b);
  }

  /**
   * The method `infix as`, which the coercion operator calls (`x as C` is
   * `intrinsics."infix as"(x, C)`), and so do the spreads, to convert their
   * values (`[...x]` converts with
   * `intrinsics."infix as"(x, intrinsics.Array)`): the value converted to a
   * class, by the coercion protocol (see `Coercion.coerce()`).
   *
   * @param {BaseFabricValue} value The value to convert.
   * @param {BaseFabricValue} type What to convert it to: a class.
   * @returns {BaseFabricValue} The converted value.
   * @throws {FlanRuntimeError} Thrown if the value cannot be converted.
   */
  ['_model_infix as'](value, type) {
    return Coercion.coerce(value, type);
  }

  /**
   * The method `infix instanceof`, which the instance-test operator calls
   * (`x instanceof C` is `intrinsics."infix instanceof"(x, C)`): whether the
   * value is an instance of the class, as the right-hand side's method
   * `op instanceof from` says: a class answers by its own model method, and
   * a forwarder by a cross-vat call (see `FabricForwarder`); no object's
   * class may define a method of that name. Any value may be tested; a
   * right-hand side which does not answer is an error, as for a `new` of
   * it.
   *
   * @param {BaseFabricValue} value The value to test.
   * @param {BaseFabricValue} cls The class.
   * @returns {FabricBoolean} The answer.
   * @throws {FlanRuntimeError} Thrown if `cls` has no method
   *   `op instanceof from`.
   */
  ['_model_infix instanceof'](value, cls) {
    const name   = FabricIntrinsics.#INSTANCEOF_FROM;
    const method = /** @type {*} */ (cls)[`_model_${name}`];

    if (typeof method === 'function') {
      return method.call(cls, value);
    }

    throw FlanRuntimeError.notAClass(cls.className, 'instanceof');
  }

  /**
   * The method `interpolate`, which a template calls: the template's text,
   * from its literal pieces and the record of each of its holes (see
   * `TemplateRenderer`). It takes any number of arguments, the pieces first
   * (see `BaseFabricValue._prot_variadic()`), and so at least one.
   *
   * @param {BaseFabricValue|undefined} pieces The literal pieces, an `array`
   *   of `string`s, one more than the holes, or `undefined` for a call with
   *   no arguments.
   * @param {...BaseFabricValue} holes The holes' records.
   * @returns {FabricString} The text.
   * @throws {FlanRuntimeError} Thrown if there are no arguments, or if a hole
   *   cannot be rendered.
   */
  _model_interpolate(pieces, ...holes) {
    if (pieces === undefined) {
      throw FlanRuntimeError.methodArgCountAtLeast('interpolate', 1, 0);
    }

    return TemplateRenderer.interpolate(pieces, holes);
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
   * The method `charFrom`: makes a `char` from an `int`, which must be a code
   * point, or from a `string` of one code point.
   *
   * @param {BaseFabricValue} content The `int` or the `string`.
   * @returns {FabricChar} The `char`.
   * @throws {FlanRuntimeError} Thrown if the content is neither, or is not one
   *   code point.
   */
  _model_charFrom(content) {
    // A program's value, so checked: what it is is not known by construction.
    if (content instanceof FabricInt) {
      const result = FabricChar.fromIntElseNull(content.value);

      if (result === null) {
        throw FlanRuntimeError.codePointOutOfRange(content.value);
      }

      return result;
    } else if (content instanceof FabricString) {
      const result = FabricChar.fromTextElseNull(content.text);

      if (result === null) {
        throw FlanRuntimeError.charWrongLength(content.length);
      }

      return result;
    }

    throw FlanRuntimeError.partWrongClass(
      'char content', ['Int', 'String'], content.className);
  }

  /**
   * The method `emptyArray`: makes an array of the given length, every
   * element of it a hole.
   *
   * @param {BaseFabricValue} length The length, an `int` from `0` through
   *   the longest an array may be.
   * @returns {FabricArray} The array.
   * @throws {FlanRuntimeError} Thrown if the length is not an `int`, is
   *   negative, or is more than the longest an array may be.
   */
  _model_emptyArray(length) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(length instanceof FabricInt)) {
      throw FlanRuntimeError.methodArgClass(
        'emptyArray', 1, 'Int', length.className);
    }

    const count = length.value;

    if (count < 0n) {
      throw FlanRuntimeError.methodArgNegative('emptyArray', 1, count);
    } else if (count > BigInt(FabricArray.MAX_LENGTH)) {
      throw FlanRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    const builder = new FabricArray.Builder();

    builder.addHoles(Number(count));

    return builder.build();
  }

  /**
   * The method `hashFrom`: makes a hash from an algorithm tag, which must be a
   * `symbol`, and a payload, which must be a `blob`. It is not named `hash`,
   * which is a method that every value has, this object included.
   *
   * @param {BaseFabricValue} tag The algorithm tag.
   * @param {BaseFabricValue} blob The payload.
   * @returns {FabricHash} The hash.
   * @throws {FlanRuntimeError} Thrown if one of the parts is not of its type.
   */
  _model_hashFrom(tag, blob) {
    // A program's values, so checked: what they are is not known by
    // construction.
    if (!(tag instanceof FabricSymbol)) {
      throw FlanRuntimeError.partWrongClass(
        'hash tag', 'Symbol', tag.className);
    } else if (!(blob instanceof FabricBlob)) {
      throw FlanRuntimeError.partWrongClass(
        'hash payload', 'Blob', blob.className);
    }

    return new FabricHash(tag, blob);
  }

  /**
   * The method `message`: makes a message from a name, which must be a
   * `symbol`, positional arguments, which must be an `array` with no holes,
   * and keyword arguments, which must be a `record`, the empty record if
   * left out.
   *
   * @param {BaseFabricValue} name The name.
   * @param {BaseFabricValue} args The positional arguments.
   * @param {?BaseFabricValue} [keywords] The keyword arguments, or `null`
   *   if left out.
   * @returns {FabricMessage} The message.
   * @throws {FlanRuntimeError} Thrown if one of the parts is not of its
   *   type, or the positional arguments have a hole.
   */
  _model_message(name, args, keywords = null) {
    // A program's values, so checked: what they are is not known by
    // construction.
    if (!(name instanceof FabricSymbol)) {
      throw FlanRuntimeError.partWrongClass(
        'message name', ['Symbol'], name.className);
    } else if (!(args instanceof FabricArray)) {
      throw FlanRuntimeError.partWrongClass('arguments', 'Array', args.className);
    } else if ((keywords !== null) && !(keywords instanceof FabricRecord)) {
      throw FlanRuntimeError.partWrongClass(
        'keyword arguments', 'Record', keywords.className);
    }

    if (args.size !== args.length) {
      const items = args.items();

      // There is a hole, so this stops at it.
      while (items.next() && (items.holeCount === 0)) {
        // Past an element.
      }

      throw FlanRuntimeError.argsHaveHole(items.index);
    }

    return (keywords === null)
      ? new FabricMessage(name, args)
      : new FabricMessage(name, args, keywords);
  }

  /**
   * The method `pickleFrom`: makes a pickle from a tag, which must be a
   * `symbol`, and a payload of any type.
   *
   * @param {BaseFabricValue} tag The tag.
   * @param {BaseFabricValue} payload The payload.
   * @returns {FabricPickle} The pickle.
   * @throws {FlanRuntimeError} Thrown if the tag is not a `symbol`.
   */
  _model_pickleFrom(tag, payload) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(tag instanceof FabricSymbol)) {
      throw FlanRuntimeError.partWrongClass(
        'pickle tag', ['Symbol'], tag.className);
    }

    return new FabricPickle(tag, payload);
  }

  /**
   * The method `quantFrom`: makes a `quant` from a unit, which must be a
   * `symbol`, and a value, which must be an `int` or a `float`.
   *
   * @param {BaseFabricValue} unit The unit.
   * @param {BaseFabricValue} value The value.
   * @returns {FabricQuant} The `quant`.
   * @throws {FlanRuntimeError} Thrown if one of the parts is not of its type.
   */
  _model_quantFrom(unit, value) {
    // A program's values, so checked: what they are is not known by
    // construction.
    if (!(unit instanceof FabricSymbol)) {
      throw FlanRuntimeError.partWrongClass(
        'quant unit', 'Symbol', unit.className);
    } else if (!((value instanceof FabricInt)
        || (value instanceof FabricFloat))) {
      throw FlanRuntimeError.partWrongClass(
        'quant value', ['Int', 'Float'], value.className);
    }

    return new FabricQuant(unit, value);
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

  /**
   * @returns {FabricClass} The model method `get Array`: the class of
   * arrays, which the spreads convert to (see the parser's spreads).
   */
  ['_model_get Array']() {
    return /** @type {FabricClass} */ (BaseFabricValue.typeClassOf('array'));
  }

  /** @returns {FabricClass} The model method `get Any`: the root class. */
  ['_model_get Any']() {
    return FabricClass.ANY;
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

  /**
   * @returns {FabricClass} The model method `get Record`: the class of
   * records, which the record spread converts to (see the parser's spreads).
   */
  ['_model_get Record']() {
    return /** @type {FabricClass} */ (BaseFabricValue.typeClassOf('record'));
  }

  /**
   * @returns {FabricClass} The model method `get Terminal`: the class of
   * the terminal object.
   */
  ['_model_get Terminal']() {
    return FabricTerminal.CLASS;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Intrinsics';

  /**
   * @type {string} The name of a class's method which `infix instanceof`
   * calls.
   */
  static #INSTANCEOF_FROM = 'op instanceof from';

  /** @type {FabricClass} The class of these objects, `Intrinsics`. */
  static CLASS = FabricClass.define('Intrinsics');

  /** @type {string} The name it is bound under, and its `iota`'s name. */
  static NAME = 'intrinsics';

  /** @type {FabricIntrinsics} The intrinsics object, the standard set. */
  static INSTANCE = new FabricIntrinsics(FabricIntrinsics.#standardIota());

  /**
   * @type {FabricIntrinsics} The standard set of intrinsics: the one
   * intrinsics object, {@link FabricIntrinsics.INSTANCE}, by the name an
   * evaluation's option is given.
   */
  static STANDARD = FabricIntrinsics.INSTANCE;

  /** @type {FabricRecord} An empty record, which `record()` builds on. */
  static #EMPTY_RECORD = new FabricRecord([]);

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * Calls a value's model method with one argument, as a method call of it
   * in Flan would (an object of a user-defined class's method included, and
   * a forwarder's cross-vat call): an error if the value has no such method,
   * or if the method takes no argument (a value whose `op +` is only the
   * prefix operator's, say).
   *
   * @param {BaseFabricValue} target The value.
   * @param {string} name The method's name.
   * @param {BaseFabricValue} arg The argument.
   * @returns {?BaseFabricValue} What the method returns (`null` for `void`,
   *   which only a user-defined class's method may produce).
   */
  static #callBinary(target, name, arg) {
    const method = /** @type {*} */ (target)[`_model_${name}`];

    if (typeof method !== 'function') {
      if ((target instanceof FabricUserObject)
          || (target instanceof FabricUserClass)) {
        // An object of a user-defined class (its class's method), or such a
        // class (its static method), if it has one, which checks its own
        // arguments.
        const user = target.methodElseNull(name);

        if (user !== null) {
          FabricObject.noteCallback();
          return user.call([arg]);
        }
      } else if (target instanceof FabricForwarder) {
        // The method of the object it stands for, in that object's vat,
        // which checks its own arguments.
        return target.forward(name, [arg], FabricIntrinsics.#NO_KEYWORDS);
      }
    }

    // An error names the method by its bare name, which its message writes
    // as a method call in Flan does (as the runtime's own errors for a method
    // call do): as the string literal that denotes it, since no `op ` name is
    // an identifier.
    if (typeof method !== 'function') {
      throw FlanRuntimeError.unsupportedMethod(name, target.className);
    }

    const most = method.length + BaseFabricValue.optArgsOf(method);

    if (most < 1) {
      // It's the operator's call which is wrong, not the one of the operator.
      FabricObject.noteCallback();
      throw FlanRuntimeError.methodArgCount(name, most, 1);
    }

    return method.call(target, arg);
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

  /**
   * Makes the `iota` of the standard set, or of one which stands in its place.
   *
   * @returns {import('@this/data-model').FabricIota} The `iota`.
   */
  static #standardIota() {
    return SystemIotas.sharedExport('core:intrinsics', FabricIntrinsics.NAME);
  }

  static {
    this._prot_variadic('array');
    this._prot_variadic('interpolate');
    this._prot_optArgs('message', 1);
    this._prot_variadic('record');
    Object.freeze(this);
  }
}
