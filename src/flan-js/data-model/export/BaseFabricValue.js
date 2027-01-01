import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { FlanText } from '@this/text-syntax';

/**
 * @typedef {new (...args: any[]) => BaseFabricValue} ValueClass A concrete
 * value class: any class whose instances are `FabricValue`s.
 */


/**
 * Abstract base class for all `FabricValue`s. Every one of the types of the
 * manual's data model is a concrete subclass, and so is each type of
 * identity-bearing object (`iota` and `object`; see the manual's
 * `flan/values.md`), which is a value and is not data; nothing else is a
 * `FabricValue`. (A hole in an array is not a value; it is an index with none.)
 *
 * Each value has members in two namespaces:
 *
 * * The **model protocol** is the type's table of Flan's methods, as the
 *   manual defines them: for each method the type has, a member named
 *   `_model_` and then the method's name, which is a JS method. A method's
 *   name is any text, so most of these members have computed names: the
 *   method `get length`, which the getter call `.length` calls, is the member
 *   `['_model_get length']()`; the method `op []`, which the bracket form
 *   calls, is `['_model_op []'](key)`; and the method `hash` is
 *   `_model_hash(algorithm)`. Every one of them takes `FabricValue`s and
 *   yields a `FabricValue`, or `null` when the method produces `void`.
 *   There is deliberately no other list of the names
 *   anywhere: the language runtime finds a method by looking the like-named
 *   member up on the value, so each class's definitions _are_ the table of
 *   the methods its type has, a subclass's with its superclass's, and a
 *   method whose member a value lacks is a runtime error. A member declares
 *   exactly the arguments Flan's method takes (no rest argument), since
 *   the runtime takes the method's arity from the function's own `length`; a
 *   method with optional arguments declares each with a default of `null` and
 *   states how many there are with `_prot_optArgs()`. A method which takes any
 *   number of arguments (a **variadic** method) takes them as one array, checks
 *   their count itself if it needs to, and is declared so with
 *   `_prot_variadic()`: `append` and `concat`, say, and the method `op ()` (the
 *   member `['_model_op ()'](args)`, which a call calls), since how many a call
 *   takes depends on the value called. As a rest argument, they would each go
 *   on the engine's stack, which would bound how many a program can give. This
 *   base class defines only `['_model_get class']()`, `_model_hash()`,
 *   `['_model_op :==:']()`, `['_model_op :<=>:']()`, `['_model_op ==']()`,
 *   `['_model_op <=>']()`, and `['_model_op as']()`, the methods every value
 *   has; the last is a default, which gives no answer, and which a type (or a
 *   class a program defines) may override. The runtime is the one reader of
 *   these members on a value other than `this`, which the linter checks.
 * * The **implementation API** is everything else: `typeName`, `equals()`, and
 *   each class's plain-named getters and methods, which are free to return
 *   host-language values (a JS `number` for an array's `length`, a JS
 *   `string` for a symbol's `string`, and so on).
 *
 * Every instance is frozen, and every subclass has a static `TYPE_NAME` and
 * registers itself with this class (via `_prot_register()`) in its static
 * block, so that this module can make the values its methods yield (a
 * `boolean`, a `symbol`, a `string`) without having to import any subclass.
 */
export class BaseFabricValue {
  /**
   * Constructs an instance. Only subclasses may be instantiated. This
   * constructor freezes the instance, so subclasses need not do it; a
   * subclass still sets its own private fields after `super()`, since
   * freezing does not affect them.
   */
  constructor() {
    if (new.target === BaseFabricValue) {
      throw FlanArgError.abstractClass('BaseFabricValue');
    }

    Object.freeze(this);
  }

  //
  // Subclass contract
  //

  /**
   * Subclass-specific equality check, called only when `other` is already
   * known to be of the same type as this value: what this type's method
   * `op :==:` runs. A type whose equality involves other values (an array's
   * elements, a record's values, a pickle's tag and payload, a `quant`'s
   * number and unit, a `hash`'s tag and payload) compares each pair of them
   * with {@link #equals}, and so by that pair's own method.
   *
   * @abstract
   * @param {BaseFabricValue} other_unused The other value.
   * @returns {boolean} `true` iff the two are equal.
   */
  _impl_equals(other_unused) {
    throw FlanInternalError.abstractMethod('_impl_equals');
  }

  /**
   * Subclass-specific three-way comparison in the total order, called only
   * when `other` is already known to be of the same type as this value and
   * not to be this value: what this type's method `op :<=>:` runs. A type
   * whose order involves other values (an array's elements, a record's
   * values, a pickle's tag and payload, a `quant`'s unit and number, a
   * `hash`'s tag and payload) compares each pair of them with
   * {@link #compare}, and so by that pair's own method. The result is `0`
   * exactly when {@link #_impl_equals} returns `true` for the same two values.
   *
   * @abstract
   * @param {BaseFabricValue} other_unused The other value.
   * @returns {number} Negative if this value is before the other, positive if
   *   it is after, and `0` if the two are equal.
   */
  _impl_compare(other_unused) {
    throw FlanInternalError.abstractMethod('_impl_compare');
  }

  /**
   * Subclass-specific intra-type equality, called only when `other` is
   * already known to be of the same type as this value: what this type's
   * method `op ==` runs. See {@link #equalsIntraType} for the rule. This
   * default is the type's inter-type equality ({@link #_impl_equals}), which
   * is the intra-type rule of every type but two, which override it:
   * `float` (IEEE 754), and `quant` (one unit, and its numbers compared by
   * the intra-type rule).
   *
   * @param {BaseFabricValue} other The value to compare with, of this type.
   * @returns {boolean} `true` iff the two are equal by the intra-type rule.
   * @throws {FlanRuntimeError} Thrown if the two cannot be compared.
   */
  _impl_equalsIntraType(other) {
    return (other === this) || this._impl_equals(other);
  }

  /**
   * Subclass-specific intra-type comparison for order, called only when
   * `other` is already known to be of the same type as this value: what this
   * type's method `op <=>` runs. See {@link #compareIntraType} for the rule and
   * for what the result means. This default is the type's inter-type order
   * ({@link #_impl_compare}), which is the intra-type order of every type but
   * `float` and `quant`, which override it as they do
   * {@link #_impl_equalsIntraType}. The result is `0` exactly when
   * {@link #_impl_equalsIntraType} returns `true` for the same two values.
   *
   * @param {BaseFabricValue} other The value to compare with, of this type.
   * @returns {number} Negative, `0`, or positive if this value is before
   *   the other, equal to it, or after it, and `NaN` if the two are
   *   unordered.
   * @throws {FlanRuntimeError} Thrown if the two cannot be compared.
   */
  _impl_compareIntraType(other) {
    return (other === this) ? 0 : this._impl_compare(other);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The name of this value's class, as a plain JS string
   * (`Int`, `OutputStream`): what a message names a value by. For a value
   * which is not an object, its type's class's (see
   * `_prot_registerTypeClass()`); `FabricObject` overrides this.
   */
  get className() {
    return BaseFabricValue.classNameForType(this.typeName);
  }

  /**
   * @returns {boolean} Whether this value is what a value can be asked to
   * convert to: a class, or a forwarder, which may stand for a class of another
   * vat.
   */
  get isClassOrForwarder() {
    return false;
  }

  /**
   * @returns {boolean} Whether this value is ready for use: `true`, but for
   * an object of a user-defined class whose construction is not complete
   * (see `FabricUserObject`).
   */
  get objectReady() {
    return true;
  }

  /**
   * @returns {string} The name of this value's type, as a plain JS string, one
   * of {@link BaseFabricValue.typeNames}.
   */
  get typeName() {
    const cls = /** @type {typeof BaseFabricValue} */ (this.constructor);

    // Every instance is of a concrete subclass, whose `TYPE_NAME` is set.
    return /** @type {string} */ (cls.TYPE_NAME);
  }

  /**
   * Checks that this value, which is not an object, converts to a type which
   * has no conversions of its own to make, such as `array` or `record`, as the
   * coercion operator does it (`x as Array`).
   *
   * @param {string} typeName The type's name.
   * @throws {FlanRuntimeError} Thrown if it does not: the error which the
   *   conversion would be.
   */
  checkConvertsTo(typeName) {
    if ((this.typeName !== typeName)
        && (this['_model_op as'](BaseFabricValue.typeClassOf(typeName)) === null)) {
      throw FlanRuntimeError.cannotConvert(
        this.className, BaseFabricValue.classNameForType(typeName));
    }
  }

  /**
   * Indicates whether this value is equal to another. This is the one
   * implementation of "are these two values equal," which the intrinsics
   * object's methods `infix :==:` and `infix :!=:` call, and which every type
   * whose equality involves other values calls for each pair of them: values
   * of different types are not equal, and for two of one type, the result is
   * that of this value's method `op :==:`, given the other.
   *
   * So the method of a value with parts determines its equality, by the methods
   * of its parts in turn: a recursion, with one set of calls per level of
   * nesting. That is sound because a value cannot hold itself, at any depth, so
   * the recursion ends. The method counts the levels it is within and throws
   * past {@link BaseFabricValue.MAX_EQUALS_DEPTH}, so the depth is bounded by
   * that count and not by the engine's call stack. Were circular references to
   * become possible, this arrangement would no longer do: a method would have
   * to be told which pairs of values are already being compared (so as to take
   * such a pair as equal, instead of comparing it again), which means either
   * another argument to the method `op :==:` or state kept for the whole of one
   * comparison, and the count of levels would no longer be what ends a
   * comparison.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {boolean} `true` iff the two are equal.
   * @throws {FlanRuntimeError} Thrown if the comparison goes more than
   *   {@link BaseFabricValue.MAX_EQUALS_DEPTH} levels deep.
   */
  equals(other) {
    BaseFabricValue.mustBeValue(other);

    if (other.typeName !== this.typeName) {
      return false;
    }

    // Every type's method yields a `boolean` value.
    const result = /** @type {*} */ (this['_model_op :==:'](other));

    return result.value;
  }

  /**
   * Compares this value with another in the total order over all values, the
   * one whose equality is {@link #equals}. This is the one implementation of
   * "how are these two values ordered," which the intrinsics object's methods
   * `infix :<=>:`, `infix :<:`, `infix :<=:`, `infix :>:`, and `infix :>=:`
   * call, and which every type whose order involves other values calls for
   * each pair of them. Of two values of different types, an object is after
   * the other, and two values neither of which is an object are in the order
   * of their classes' names. For two of one type, the result is that of this
   * value's method `op :<=>:`, given the other (which, for two objects, is by
   * class first: see `FabricObject`).
   *
   * So, as with equality, the method of a value with parts determines its
   * order, by the methods of its parts in turn: a recursion, with one call of a
   * method per part and one set of calls per level of nesting, which ends
   * because a value cannot hold itself. The method counts the levels it is
   * within, in the one count equality keeps, and throws past
   * {@link BaseFabricValue.MAX_EQUALS_DEPTH}. What the comment on
   * {@link #equals} states about circular references is true here too.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {number} `-1` if this value is before the other, `1` if it is
   *   after, and `0` if the two are equal.
   * @throws {FlanRuntimeError} Thrown if the comparison goes more than
   *   {@link BaseFabricValue.MAX_EQUALS_DEPTH} levels deep.
   */
  compare(other) {
    BaseFabricValue.mustBeValue(other);

    const typeName  = this.typeName;
    const otherName = other.typeName;

    if (otherName !== typeName) {
      if (typeName === 'object') {
        return 1;
      } else if (otherName === 'object') {
        return -1;
      }

      // The names of the classes of values which are not objects are ASCII,
      // so this is their order by code point.
      return (this.className < other.className) ? -1 : 1;
    }

    // Every type's method yields one of the three symbols.
    const result = /** @type {*} */ (this['_model_op :<=>:'](other));

    return BaseFabricValue.ORDER_NAMES.indexOf(result.string) - 1;
  }

  /**
   * Indicates whether this value is equal to another by the intra-type rule:
   * the result of this value's method `op ==`, given the other. The intrinsics
   * object's methods `infix ==` and `infix !=` call this, the second for the
   * opposite of its result, and every type whose equality by the rule involves
   * other values calls it for each pair of them.
   *
   * The rule: two values of different types are an error. Two values of one
   * type are equal as the inter-type rule ({@link #equals}) has it, parts
   * and all, but for two types: two `float`s are equal as IEEE 754 has it,
   * so that `nan` is equal to nothing and `-0.0` is equal to `0.0`; and two
   * `quant`s must be of one unit (else an error), and are equal as their
   * numbers are by this rule. So the rule differs from the inter-type rule
   * only at the top: a `float` inside an array, a record, or a pickle is
   * compared as the inter-type rule compares it. (Objects of different
   * classes are of one type, and compare as the inter-type rule has it.)
   *
   * The method counts containers and is limited as {@link #equals} is, in
   * the same count.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {boolean} `true` iff the two are equal by the intra-type rule.
   * @throws {FlanRuntimeError} Thrown if the two are of different types,
   *   or are `quant`s of different units, or if the comparison goes more than
   *   {@link BaseFabricValue.MAX_EQUALS_DEPTH} levels deep.
   */
  equalsIntraType(other) {
    // The method yields a `boolean` value.
    const result = /** @type {*} */ (this['_model_op =='](other));

    return result.value;
  }

  /**
   * Compares this value with another for order by the intra-type rule: the
   * result of this value's method `op <=>`, the quaternary compare, given the
   * other. The intrinsics object's methods `infix <`, `infix <=`, `infix >`,
   * and `infix >=` call this, and every type whose order by the rule involves
   * other values calls it for each pair of them.
   *
   * Which values can be compared is as {@link #equalsIntraType} has it. Two
   * values of one type are equal, or one is before the other, as the
   * inter-type order has it, but for `float`s and `quant`s: a `nan` is
   * unordered with every `float`, itself included, and so is a `quant` whose
   * number is `nan` with every `quant` of its unit. Those are the only
   * unordered pairs. The method `op <=>` produces `void` for an unordered
   * pair, which this method gives as `NaN`: each of the tests a caller makes of
   * the result (`=== 0`, `< 0`, `<= 0`, `> 0`, `>= 0`) is `false` for it.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {number} `-1`, `0`, or `1` if this value is before the other,
   *   equal to it, or after it, and `NaN` if the two are unordered.
   * @throws {FlanRuntimeError} Thrown as {@link #equalsIntraType} is.
   */
  compareIntraType(other) {
    // The method yields one of the three symbols, or `void`.
    const result = /** @type {*} */ (this['_model_op <=>'](other));

    return (result === null)
      ? NaN
      : BaseFabricValue.ORDER_NAMES.indexOf(result.string) - 1;
  }

  /**
   * Hashes this value with the named algorithm. This is the implementation
   * API behind `.hash()`, which takes the name as a plain JS string, the key
   * the algorithms are registered under.
   *
   * @param {string} name The algorithm name, one of the registered ones,
   *   {@link BaseFabricValue.HASH_ALGORITHMS}.
   * @returns {BaseFabricValue} The hash, a `hash` value whose tag is the
   *   symbol of `name`.
   * @throws {FlanRuntimeError} Thrown if `name` names no registered
   *   algorithm.
   */
  hash(name) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    const hasher = BaseFabricValue.#hashers.get(name);

    if (hasher === undefined) {
      throw FlanRuntimeError.unknownHashAlgorithm(name);
    }

    return hasher.hash(this);
  }

  /**
   * @returns {BaseFabricValue} The model method `get class`: this value's
   * class, a `FabricClass`, the one registered for its type (see
   * `_prot_registerTypeClass()`). `FabricObject` overrides this, an object's
   * class being its own JS class's `CLASS`.
   */
  ['_model_get class']() {
    return BaseFabricValue.typeClassOf(this.typeName);
  }

  /**
   * Applies the model method `hash`: the argument must be a symbol whose
   * string names one of the hash algorithms Flan defines, and the
   * result is this value's hash under that algorithm, a `hash` value tagged
   * with that symbol. The algorithms are the classes registered through
   * `registerHashAlgorithm()`, which `Flan.init()` calls for Flan's
   * `fid1` (`Fid1`), so that this class need not import them.
   *
   * @param {BaseFabricValue} algorithm The algorithm, a symbol value.
   * @returns {BaseFabricValue} The hash.
   * @throws {FlanRuntimeError} Thrown if the argument is not a symbol, or
   *   names no algorithm.
   */
  _model_hash(algorithm) {
    BaseFabricValue.mustBeValue(algorithm);

    if (algorithm.typeName !== 'symbol') {
      throw FlanRuntimeError.methodArgClass(
        'hash', 1, 'Symbol', algorithm.className);
    }

    return this.hash(algorithm.string);
  }

  /**
   * Applies the model method `op :==:`: whether this value and the argument
   * are equal. A value of another type is not equal to this one, a value is
   * equal to itself, and otherwise the result is that of the type's own
   * {@link #_impl_equals}. {@link #equals} calls this once it has found the two
   * to be of one type.
   *
   * For a container (see {@link BaseFabricValue.IS_CONTAINER}), this is a
   * level of nesting: the method counts the containers whose comparisons are
   * under way, each of them a part of the one before, and throws at one past
   * {@link BaseFabricValue.MAX_EQUALS_DEPTH}, before comparing anything of
   * it. (The count is one for the whole process, which has one thread of
   * control; an error from inside a comparison leaves it as it was.)
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {BaseFabricValue} A `boolean` value: `true` iff the two are
   *   equal.
   * @throws {FlanRuntimeError} Thrown if the comparison goes more than
   *   {@link BaseFabricValue.MAX_EQUALS_DEPTH} levels deep.
   */
  ['_model_op :==:'](other) {
    BaseFabricValue.mustBeValue(other);

    if (other === this) {
      return BaseFabricValue.#booleanValueFor(true);
    } else if (other.typeName !== this.typeName) {
      return BaseFabricValue.#booleanValueFor(false);
    }

    const cls = /** @type {typeof BaseFabricValue} */ (this.constructor);

    if (!cls.IS_CONTAINER) {
      return BaseFabricValue.#booleanValueFor(this._impl_equals(other));
    }

    if (BaseFabricValue.#equalsDepth === BaseFabricValue.MAX_EQUALS_DEPTH) {
      throw FlanRuntimeError.cannotCompareTooDeep(
        BaseFabricValue.MAX_EQUALS_DEPTH);
    }

    BaseFabricValue.#equalsDepth++;

    try {
      return BaseFabricValue.#booleanValueFor(this._impl_equals(other));
    } finally {
      BaseFabricValue.#equalsDepth--;
    }
  }

  /**
   * Applies the model method `op :<=>:`, the trinary compare: how this value
   * and the argument, which must be of this value's type, stand in the total
   * order, as the symbol `@"<"` (this value is before the argument), `@"=="`
   * (the two are equal), or `@">"` (this value is after it). A value is
   * equal to itself, and otherwise the result is that of the type's own
   * {@link #_impl_compare}. {@link #compare} calls this once it has found the
   * two to be of one type; that method, and the intrinsics object's methods,
   * order values of two types, and this one does not.
   *
   * For a container (see {@link BaseFabricValue.IS_CONTAINER}), this is a
   * level of nesting, counted and limited as the method `op :==:` does, in
   * the same count.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {BaseFabricValue} A `symbol` value: `@"<"`, `@"=="`, or `@">"`.
   * @throws {FlanRuntimeError} Thrown if `other` is of another type, or
   *   if the comparison goes more than
   *   {@link BaseFabricValue.MAX_EQUALS_DEPTH} levels deep.
   */
  ['_model_op :<=>:'](other) {
    BaseFabricValue.mustBeValue(other);

    const symbols = BaseFabricValue.#orderSymbols();

    if (other === this) {
      return symbols[1];
    } else if (other.typeName !== this.typeName) {
      throw FlanRuntimeError.cannotCompareClasses(
        this.className, other.className);
    }

    const cls = /** @type {typeof BaseFabricValue} */ (this.constructor);

    if (!cls.IS_CONTAINER) {
      return symbols[Math.sign(this._impl_compare(other)) + 1];
    }

    if (BaseFabricValue.#equalsDepth === BaseFabricValue.MAX_EQUALS_DEPTH) {
      throw FlanRuntimeError.cannotCompareTooDeep(
        BaseFabricValue.MAX_EQUALS_DEPTH);
    }

    BaseFabricValue.#equalsDepth++;

    try {
      return symbols[Math.sign(this._impl_compare(other)) + 1];
    } finally {
      BaseFabricValue.#equalsDepth--;
    }
  }

  /**
   * Applies the model method `op ==`: whether this value and the argument,
   * which must be of this value's type, are equal by the intra-type rule,
   * which for two of one type is the type's own
   * ({@link #_impl_equalsIntraType}). {@link #equalsIntraType} calls this.
   *
   * For a container (see {@link BaseFabricValue.IS_CONTAINER}), this is a
   * level of nesting, counted and limited as the method `op :==:` does, in
   * the same count.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {BaseFabricValue} A `boolean` value: `true` iff the two are
   *   equal by the intra-type rule.
   * @throws {FlanRuntimeError} Thrown as {@link #equalsIntraType} is.
   */
  ['_model_op =='](other) {
    BaseFabricValue.mustBeValue(other);

    // This check is written out here and in `op <=>`, and not as a private
    // instance method: a class with one of those marks every instance as it
    // is constructed, which on this class slowed the reading of numbers by 5
    // to 15 percent (measured on Node 26.12).
    if (other.typeName !== this.typeName) {
      throw FlanRuntimeError.cannotCompareClasses(
        this.className, other.className);
    }

    const cls = /** @type {typeof BaseFabricValue} */ (this.constructor);

    if (!cls.IS_CONTAINER) {
      return BaseFabricValue.#booleanValueFor(
        this._impl_equalsIntraType(other));
    }

    if (BaseFabricValue.#equalsDepth === BaseFabricValue.MAX_EQUALS_DEPTH) {
      throw FlanRuntimeError.cannotCompareTooDeep(
        BaseFabricValue.MAX_EQUALS_DEPTH);
    }

    BaseFabricValue.#equalsDepth++;

    try {
      return BaseFabricValue.#booleanValueFor(
        this._impl_equalsIntraType(other));
    } finally {
      BaseFabricValue.#equalsDepth--;
    }
  }

  /**
   * Applies the model method `op <=>`, the quaternary compare: how this value
   * and the argument, which must be of this value's type, stand by the
   * intra-type rule, as the symbol `@"<"` (this value is before the
   * argument), `@"=="` (the two are equal), or `@">"` (this value is after
   * it), or as `void` if the two are unordered. For two of one type the result
   * is that of the type's own {@link #_impl_compareIntraType}.
   * {@link #compareIntraType} calls this.
   *
   * For a container (see {@link BaseFabricValue.IS_CONTAINER}), this is a
   * level of nesting, counted and limited as the method `op :==:` does, in
   * the same count.
   *
   * @param {BaseFabricValue} other The value to compare with.
   * @returns {?BaseFabricValue} A `symbol` value, `@"<"`, `@"=="`, or `@">"`;
   *   or `null`, which is to say `void`, if the two are unordered.
   * @throws {FlanRuntimeError} Thrown as {@link #equalsIntraType} is.
   */
  ['_model_op <=>'](other) {
    BaseFabricValue.mustBeValue(other);

    if (other.typeName !== this.typeName) {
      throw FlanRuntimeError.cannotCompareClasses(
        this.className, other.className);
    }

    const cls = /** @type {typeof BaseFabricValue} */ (this.constructor);
    let   way;

    if (!cls.IS_CONTAINER) {
      way = this._impl_compareIntraType(other);
    } else {
      if (BaseFabricValue.#equalsDepth === BaseFabricValue.MAX_EQUALS_DEPTH) {
        throw FlanRuntimeError.cannotCompareTooDeep(
          BaseFabricValue.MAX_EQUALS_DEPTH);
      }

      BaseFabricValue.#equalsDepth++;

      try {
        way = this._impl_compareIntraType(other);
      } finally {
        BaseFabricValue.#equalsDepth--;
      }
    }

    return Number.isNaN(way)
      ? null
      : BaseFabricValue.#orderSymbols()[Math.sign(way) + 1];
  }

  /**
   * The model method `op as`, this value's side of the coercion operator
   * (`x as C`, by the coercion protocol, calls this on `x` with `C`): the
   * value converted to the class, or `void` for no answer. Every value has
   * the method, and this default gives no answer; a type with conversions
   * overrides it, and so may a class a program defines for its objects
   * (see {@link BaseFabricValue.isDefaultMethod}).
   *
   * @param {BaseFabricValue} cls The class to convert to, or a forwarder.
   * @returns {?BaseFabricValue} `null`, which is to say `void`.
   * @throws {FlanRuntimeError} Thrown if `cls` is neither.
   */
  ['_model_op as'](cls) {
    BaseFabricValue.typeNameOfTargetElseNull(cls);

    return null;
  }

  /**
   * Converts a bracket-form key to a JS array index, for the indexable types
   * (array, bytes, string), or `null` if there is no such index (the key is
   * negative or not less than the length), for which the bracket form
   * (`op []`) produces `void`.
   *
   * @param {BaseFabricValue} key The key.
   * @param {number} length The length of the thing being indexed.
   * @returns {?number} The index, in `0 <= index < length`, or `null` if
   *   there is none.
   * @throws {FlanRuntimeError} Thrown if `key` is not an `int`.
   */
  _prot_getIndexElseNull(key, length) {
    const index = BaseFabricValue.#intKeyValueOf(key,
      () => FlanRuntimeError.indexNotInt(key.className));

    return ((index < 0n) || (index >= BigInt(length))) ? null : Number(index);
  }

  /**
   * Gets the range of indexes a slice form of an array-like type (the methods
   * `op [..]` and `op [..!]`) takes, given its arguments: the start, a
   * non-negative `int`, and the end, an `int` not less than the start, which
   * is the last index taken (inclusive) or the first index not taken
   * (exclusive); with no end, the range runs to the end of the value. Both
   * ends are clamped to the length, so that an end past the last index takes
   * the rest of the value, and a start at or past the length takes nothing.
   *
   * @param {string} name The method's name (`op [..]` or `op [..!]`).
   * @param {BaseFabricValue} start The start.
   * @param {?BaseFabricValue|undefined} end The end, or `null` or
   *   `undefined` for none.
   * @param {number} length The length of the value sliced.
   * @returns {{ from: number, to: number }} The range, `from` inclusive and
   *   `to` exclusive, with `0 <= from <= to <= length`.
   * @throws {FlanRuntimeError} Thrown if a bound is not an `int`, the
   *   start is negative, or the end is less than the start.
   */
  _prot_sliceRange(name, start, end, length) {
    const startValue = BaseFabricValue.#intKeyValueOf(start,
      () => FlanRuntimeError.sliceNotInt(1, start.className));

    if (startValue < 0n) {
      throw FlanRuntimeError.sliceStartNegative(startValue);
    }

    const bigLength = BigInt(length);
    const from      = Number((startValue < bigLength) ? startValue : bigLength);

    if ((end === null) || (end === undefined)) {
      return { from, to: length };
    }

    const endValue = BaseFabricValue.#intKeyValueOf(end,
      () => FlanRuntimeError.sliceNotInt(2, end.className));

    if (endValue < startValue) {
      throw FlanRuntimeError.sliceEndBeforeStart(startValue, endValue);
    }

    // The exclusive end, then clamped to the length.
    const stop = (name === BaseFabricValue.#INCLUSIVE_SLICE)
      ? (endValue + 1n)
      : endValue;
    const to   = Number((stop < bigLength) ? stop : bigLength);

    return { from, to };
  }

  /**
   * Makes a `string` value of the given text, from the class registered for
   * the type. This is for the classes which `FabricString` itself depends on
   * (through `FabricFunction` and `FabricClass`), namely `FabricSymbol` and
   * `FabricIota`, whose model methods produce strings: they make them here
   * rather than importing `FabricString`, which would make a file-level
   * import cycle (which the dependency check forbids).
   *
   * @param {string} text The text.
   * @returns {BaseFabricValue} The corresponding `string` value.
   */
  _prot_newString(text) {
    const FabricString = BaseFabricValue.classForTypeName('string');

    return new FabricString(text);
  }

  /**
   * Gets the position a search method of an array-like type (`locate` and the
   * others) starts from, given its keyword arguments: the keyword argument
   * `from`, an `int` which may not be negative, and is taken as `length` if it
   * is greater than that; or the given default if there is none.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>|undefined} keywords The
   *   keyword arguments, or `null` or `undefined` for none.
   * @param {number} length The length of the value searched.
   * @param {number} absent The position if `from` is not given.
   * @returns {number} The position.
   * @throws {FlanRuntimeError} Thrown if `from` is not an `int`, or is
   *   negative.
   */
  _prot_searchFrom(keywords, length, absent) {
    const from = keywords?.get('from');

    if (from === undefined) {
      return absent;
    } else if (from.typeName !== 'int') {
      throw FlanRuntimeError.optionClass(
        'from', ['Int'], from.className, 'keyword');
    }

    const value = /** @type {bigint} */ (/** @type {*} */ (from).value);

    if (value < 0n) {
      throw FlanRuntimeError.optionNegative('from', value, 'keyword');
    } else if (value > BigInt(length)) {
      return length;
    }

    return Number(value);
  }

  //
  // Static members
  //

  /**
   * @type {string} The name of the slice method whose end is inclusive (the
   * one with an exclusive end being `op [..!]`).
   */
  static #INCLUSIVE_SLICE = 'op [..]';

  /**
   * @type {boolean} Whether this class's values are containers, each of which
   * is a level of nesting, as text is read: arrays, records, pickles, and
   * messages, each of which overrides this.
   */
  static IS_CONTAINER = false;

  /**
   * @type {number} The most levels of nesting a comparison for equality or
   * for order goes through, each array, record, pickle, and message a level
   * (a message's arguments being an array and a record within it), as text
   * is read (the same count as `FormatLimits.MAX_DEPTH`, so that values
   * which can be read and written can be compared). An implementation
   * limit, not a rule of the data model; the manual's `limits.md` states it,
   * with how much of the engine's call stack a comparison that deep takes.
   */
  static MAX_EQUALS_DEPTH = 512;

  /**
   * @type {ReadonlyArray<string>} The strings of the three symbols the method
   * `op :<=>:` returns, for a value which is before the other, equal to it, and
   * after it, in that order.
   */
  static ORDER_NAMES = Object.freeze(['<', '==', '>']);

  /**
   * @type {?string} The type name of this class's instances. `null` here;
   * each concrete subclass defines it.
   */
  static TYPE_NAME = null;

  /**
   * @type {Map<string, ValueClass>} The registered classes, by type
   * name.
   */
  static #classes = new Map();

  /**
   * @type {Map<string, BaseFabricValue>} The class of each type's values
   * (a `FabricClass`), by type name, for the types whose values are not
   * objects: registered by `FabricClass`, which this module does not import.
   */
  static #typeClasses = new Map();

  /**
   * @type {Map<BaseFabricValue, string>} The type name of each type's class
   * (the reverse of {@link #typeClasses}), for the classes of the types
   * whose values are not objects.
   */
  static #typeNamesByClass = new Map();

  /**
   * @type {number} How many containers' comparisons for equality or for
   * order are under way, each a part of the one before.
   */
  static #equalsDepth = 0;

  /**
   * @type {Map<string, { hash: (value: BaseFabricValue) => BaseFabricValue }>}
   * The registered hash algorithm implementations, by name.
   */
  static #hashers = new Map();

  /**
   * @type {string} What the name of a member of the model protocol begins
   * with, before the method's name.
   */
  static #MEMBER_PREFIX = '_model_';

  /**
   * @type {WeakMap<Function, number>} How many optional arguments each
   * member of the model protocol that has any takes.
   */
  static #optCounts = new WeakMap();

  /**
   * @type {WeakMap<Function, number>} The members of the model protocol which
   * take any number of arguments, and how many each requires.
   */
  static #variadicMethods = new WeakMap();

  /**
   * @type {WeakSet<Function>} The members of the model protocol which are a
   * default (see {@link BaseFabricValue.isDefaultMethod}).
   */
  static #defaultMethods = new WeakSet();

  /**
   * @type {Set<string>} The names of the members of the model protocol
   * which are a default, on some class.
   */
  static #defaultMethodNames = new Set();

  /**
   * @type {WeakMap<Function, ?ReadonlyArray<string>>} The members of the
   * model protocol which take keyword arguments: for each, the names of the
   * keywords it takes, or `null` for a member which checks them itself.
   */
  static #keywordMethods = new WeakMap();

  /**
   * @type {?ReadonlyArray<BaseFabricValue>} The three results of the method
   * `op :<=>:`, in order: the symbols `@"<"`, `@"=="`, and `@">"`. Made on
   * first use.
   */
  static #orderValues = null;

  /**
   * @returns {Array<string>} The names of the registered hash algorithms, in
   *   registration order. Empty until `registerHashAlgorithm()` is called,
   *   which `Flan.init()` does for Flan's `fid1`.
   */
  static get HASH_ALGORITHMS() {
    return [...BaseFabricValue.#hashers.keys()];
  }

  /** @returns {Array<string>} The names of all the types, alphabetically. */
  static get typeNames() {
    return [...BaseFabricValue.#classes.keys()].sort();
  }

  /**
   * Gets the class for the given type name.
   *
   * @param {string} typeName The type name.
   * @returns {ValueClass} The class.
   * @throws {FlanArgError} Thrown if there is no such type.
   */
  static classForTypeName(typeName) {
    const result = BaseFabricValue.#classes.get(typeName);

    if (result === undefined) {
      throw FlanArgError.unknownTypeName(typeName);
    }

    return result;
  }

  /**
   * Checks that the given thing is a `FabricValue`, returning it if so.
   *
   * @param {*} value The thing in question.
   * @returns {BaseFabricValue} `value`.
   * @throws {FlanArgError} Thrown if `value` is not a `FabricValue`.
   */
  static mustBeValue(value) {
    if (!(value instanceof BaseFabricValue)) {
      throw FlanArgError.notFabricValue(value);
    }

    return value;
  }

  /**
   * Registers a class as the implementation of a hash algorithm. The class's
   * static `NAME` is the algorithm's name, whose symbol is the tag of the
   * hashes it makes, and its static `hash(value)` returns the `hash` value.
   * Registering a class again under its own name is a no-op; registering a
   * different class under a taken name is an error. `Flan.init()` calls
   * this for Flan's algorithms and for any a program adds.
   *
   * @param {{ NAME: string, hash: (value: BaseFabricValue) => BaseFabricValue
   *   }} hasher The implementation class.
   * @throws {FlanArgError} Thrown if `hasher` lacks a non-empty
   *   string `NAME` or a `hash` function, or if its name is already
   *   registered to a different class.
   */
  static registerHashAlgorithm(hasher) {
    const name = hasher?.NAME;

    if ((typeof name !== 'string') || (name === '')) {
      throw FlanArgError.mustHaveProperty('hasher', 'NAME', 'string');
    } else if (typeof hasher.hash !== 'function') {
      throw FlanArgError.mustHaveProperty('hasher', 'hash', 'function');
    }

    const registered = BaseFabricValue.#hashers.get(name);

    if (registered === undefined) {
      BaseFabricValue.#hashers.set(name, hasher);
    } else if (registered !== hasher) {
      throw FlanArgError.hashAlgorithmTaken(name);
    }
  }

  /**
   * Gets how many arguments a member of the model protocol requires: as many as
   * its function declares, or for a variadic one, what its class declared with
   * {@link BaseFabricValue._prot_variadic}.
   *
   * @param {Function} method The member, a function.
   * @returns {number} The count.
   */
  static arityOf(method) {
    return BaseFabricValue.#variadicMethods.get(method) ?? method.length;
  }

  /**
   * Gets how many optional arguments a member of the model protocol takes,
   * after the ones its function declares: `0` unless its class declared some
   * with {@link BaseFabricValue._prot_optArgs}. The language runtime calls
   * this, to check a method call's argument count.
   *
   * @param {Function} method The member, a function.
   * @returns {number} The count.
   */
  static optArgsOf(method) {
    return BaseFabricValue.#optCounts.get(method) ?? 0;
  }

  /**
   * Gets the keyword arguments a member of the model protocol takes, as its
   * class declared with {@link BaseFabricValue._prot_keywordArgs}: the names of
   * the keywords, or `null` for a member which takes any and checks them
   * itself; or `undefined` for a member which takes none. The language runtime
   * calls this, to check a call's keywords and to know whether to pass them. A
   * call which gives keywords passes them to the member as one more argument
   * after the positional ones, a `Map` from each keyword's name to its value
   * (after `undefined` for each optional positional argument the call leaves
   * out, so that the map always comes right after the last positional argument,
   * or after the array of them for a member taking any number of arguments); a
   * call which gives none passes no such argument.
   *
   * @param {Function} method The member, a function.
   * @returns {?ReadonlyArray<string>|undefined} The keywords' names, `null`,
   *   or `undefined`.
   */
  static keywordArgsOf(method) {
    return BaseFabricValue.#keywordMethods.get(method);
  }

  /**
   * Gets the keys of a set which are not allowed there (the keywords of a call
   * which its callee does not take, or the keys of a record which it may not
   * have), for the error which reports them: every one of them, not only the
   * first which a check finds, in key order (that of a record's keys), so that
   * the error is the same whatever the order of the keys given, and however a
   * call gives them. Only the code which makes that error calls this, once a
   * check has found a key which is not taken.
   *
   * @param {Iterable<string>} keys The keys given, each once.
   * @param {?(key: string) => boolean} [takes] Whether a key is taken, or
   *   `null` (the default) for a set of which none is.
   * @returns {ReadonlyArray<string>} The keys not taken, in key order.
   */
  static keysNotTaken(keys, takes = null) {
    const notTaken = (takes === null)
      ? [...keys]
      : [...keys].filter((key) => !takes(key));

    return Object.freeze(
      notTaken.sort((a, b) => FlanText.compare(a, b)));
  }

  /**
   * Gets the keys of a record which it may not have, as
   * {@link BaseFabricValue.keysNotTaken} does, or `null` if there are none. A
   * reader of a record of options calls this before it checks any of the
   * values, so that the keys are what is reported whatever is wrong with a
   * value.
   *
   * @param {Iterable<string>} keys The keys given, each once.
   * @param {(key: string) => boolean} takes Whether a key is taken.
   * @returns {?ReadonlyArray<string>} The keys not taken, in key order, or
   *   `null` for none.
   */
  static keysNotTakenElseNull(keys, takes) {
    /** @type {?Array<string>} */
    let notTaken = null;

    for (const key of keys) {
      if (!takes(key)) {
        notTaken ??= [];
        notTaken.push(key);
      }
    }

    return (notTaken === null) ? null : BaseFabricValue.keysNotTaken(notTaken);
  }

  /**
   * Indicates whether a member of the model protocol takes any number of
   * arguments, as its class declared with
   * {@link BaseFabricValue._prot_variadic}. The language runtime calls this,
   * and checks no argument count for such a method.
   *
   * @param {Function} method The member, a function.
   * @returns {boolean} `true` iff it takes any number of arguments.
   */
  static isVariadic(method) {
    return BaseFabricValue.#variadicMethods.has(method);
  }

  /**
   * Indicates whether a member of the model protocol is a default, as its class
   * declared with {@link BaseFabricValue._prot_defaultMethod}: one which every
   * value (or every class) has, and which a class a program defines may
   * override, for its objects (`op as`) or for itself (`op as from`); or one of
   * a forwarder's, which the method of the object it stands for overrides. The
   * language runtime calls this, and calls the overriding method in its place.
   *
   * @param {Function} method The member, a function.
   * @returns {boolean} `true` iff it is a default.
   */
  static isDefaultMethod(method) {
    return BaseFabricValue.#defaultMethods.has(method);
  }

  /**
   * Indicates whether a method's name is that of a default on some class
   * (see {@link BaseFabricValue.isDefaultMethod}). If it is not, a caller of a
   * method by that name need not check whether the member it finds is a
   * default.
   *
   * @param {string} name The method's name.
   * @returns {boolean} `true` iff some class has a default of the name.
   */
  static isDefaultMethodName(name) {
    return BaseFabricValue.#defaultMethodNames.has(name);
  }

  /**
   * Gets the type a class stands for, if it is the class of a type whose
   * values are not objects (as registered with `_prot_registerTypeClass()`):
   * so a data type's class (`Int`) gives its type's name (`int`).
   *
   * @param {*} cls The class, or any value.
   * @returns {?string} The type name, or `null` if `cls` is not such a class.
   */
  static typeNameOfClassElseNull(cls) {
    return BaseFabricValue.#typeNamesByClass.get(cls) ?? null;
  }

  /**
   * Gets the type which a conversion is to, if it is to one whose values are
   * not objects (see {@link BaseFabricValue.typeNameOfClassElseNull}). This is
   * how the `op as` methods read and check their argument, the target.
   *
   * @param {BaseFabricValue} target The target.
   * @returns {?string} The type name, or `null` if `target` is another class,
   *   or a forwarder.
   * @throws {FlanRuntimeError} Thrown if `target` is neither a class nor a
   *   forwarder: the error of a call of the method `op as`.
   */
  static typeNameOfTargetElseNull(target) {
    const result = BaseFabricValue.typeNameOfClassElseNull(target);

    if ((result === null) && !target.isClassOrForwarder) {
      throw FlanRuntimeError.methodArgClass(
        'op as', 1, 'Class', target.className);
    }

    return result;
  }

  /**
   * Gets the name of the class of the values of a type which are not
   * objects, as registered with `_prot_registerTypeClass()`: `Int` for
   * `int`, and so on.
   *
   * @param {string} typeName The type name.
   * @returns {string} The class's name.
   * @throws {FlanInternalError} Thrown if no class is registered for the
   *   type.
   */
  static classNameForType(typeName) {
    const cls = /** @type {*} */ (BaseFabricValue.typeClassOf(typeName));

    return /** @type {string} */ (cls.classNameString);
  }

  /**
   * Gets the class (a `FabricClass`) of the values of a type which are not
   * objects, as registered with `_prot_registerTypeClass()`.
   *
   * @param {string} typeName The type name.
   * @returns {BaseFabricValue} The class.
   * @throws {FlanInternalError} Thrown if no class is registered for the
   *   type.
   */
  static typeClassOf(typeName) {
    const result = BaseFabricValue.#typeClasses.get(typeName);

    if (result === undefined) {
      throw FlanInternalError.missingTypeClass(typeName);
    }

    return result;
  }

  /**
   * Declares that a method of the calling class (`this`) takes keyword
   * arguments (see {@link BaseFabricValue.keywordArgsOf} for how they
   * are passed), all of them optional: the ones named, of which the runtime
   * rejects any other; or, with `null`, any, which the member then checks
   * itself. The member declares the argument which receives them with a
   * default of `null`. Each class with such a method calls this from its
   * static block.
   *
   * @param {string} name The method's name.
   * @param {?ReadonlyArray<string>} keywords The keywords' names, or `null`
   *   for any.
   */
  static _prot_keywordArgs(name, keywords) {
    const member = `${BaseFabricValue.#MEMBER_PREFIX}${name}`;
    const method = /** @type {*} */ (this.prototype)[member];

    if (typeof method !== 'function') {
      throw FlanArgError.mustBe('name', 'name of a model method');
    } else if ((keywords !== null)
        && !(Array.isArray(keywords)
          && keywords.every((k) => (typeof k === 'string')))) {
      throw FlanArgError.mustBe('keywords',
        'array of strings, or null');
    }

    BaseFabricValue.#keywordMethods.set(method,
      (keywords === null) ? null : Object.freeze([...keywords]));
  }

  /**
   * Declares that a method of the calling class (`this`) takes optional
   * arguments after its required ones. The member declares the required
   * ones as plain arguments and each optional one with a default of `null`,
   * so that the function's `length` is the count of the required ones; the
   * runtime passes only the arguments given. Each class with such a method
   * calls this from its static block.
   *
   * @param {string} name The method's name.
   * @param {number} count How many optional arguments it takes, a positive
   *   integer.
   */
  static _prot_optArgs(name, count) {
    const member = `${BaseFabricValue.#MEMBER_PREFIX}${name}`;
    const method = /** @type {*} */ (this.prototype)[member];

    if (typeof method !== 'function') {
      throw FlanArgError.mustBe('name', 'name of a model method');
    } else if (!Number.isInteger(count) || (count < 1)) {
      throw FlanArgError.mustBe('count', 'positive integer');
    }

    BaseFabricValue.#optCounts.set(method, count);
  }

  /**
   * Declares that a method of the calling class (`this`) is a default (see
   * {@link BaseFabricValue.isDefaultMethod}). Each class with such a method
   * calls this from its static block.
   *
   * @param {string} name The method's name.
   */
  static _prot_defaultMethod(name) {
    const member = `${BaseFabricValue.#MEMBER_PREFIX}${name}`;
    const method = /** @type {*} */ (this.prototype)[member];

    if (typeof method !== 'function') {
      throw FlanArgError.mustBe('name', 'name of a model method');
    }

    BaseFabricValue.#defaultMethods.add(method);
    BaseFabricValue.#defaultMethodNames.add(name);
  }

  /**
   * Declares that a method of the calling class (`this`) takes any number of
   * arguments. The member takes them as one array, which it doesn't change, and
   * checks their count itself if it needs to, since the runtime does not. Each
   * class with such a method calls this from its static block.
   *
   * @param {string} name The method's name.
   * @param {number} [arity] How many arguments it requires, which is only for
   *   what describes the method (see {@link BaseFabricValue.arityOf}); default
   *   `0`.
   */
  static _prot_variadic(name, arity = 0) {
    const member = `${BaseFabricValue.#MEMBER_PREFIX}${name}`;
    const method = /** @type {*} */ (this.prototype)[member];

    if (typeof method !== 'function') {
      throw FlanArgError.mustBe('name', 'name of a model method');
    }

    BaseFabricValue.#variadicMethods.set(method, arity);
  }

  /**
   * Registers the class (a `FabricClass`) of the values of a type which are
   * not objects. `FabricClass` calls this from its static block, once per
   * such type.
   *
   * @param {string} typeName The type name.
   * @param {BaseFabricValue} cls The class.
   */
  static _prot_registerTypeClass(typeName, cls) {
    if (BaseFabricValue.#typeClasses.has(typeName)) {
      throw FlanInternalError.duplicateTypeClass(typeName);
    }

    BaseFabricValue.#typeClasses.set(typeName, cls);
    BaseFabricValue.#typeNamesByClass.set(cls, typeName);
  }

  /**
   * Registers the calling class (`this`) as the class for its `TYPE_NAME`.
   * Each concrete subclass calls this from its static block.
   */
  static _prot_register() {
    const typeName = this.TYPE_NAME;

    if (typeof typeName !== 'string') {
      throw FlanInternalError.missingTypeName(this.name);
    } else if (BaseFabricValue.#classes.has(typeName)) {
      throw FlanInternalError.duplicateTypeName(typeName);
    }

    BaseFabricValue.#classes.set(typeName, this);
  }

  /**
   * Gets the `boolean` value for a JS boolean, from the class registered for
   * the type, so that this module need not import it.
   *
   * @param {boolean} flag The JS boolean.
   * @returns {BaseFabricValue} The corresponding value.
   */
  static #booleanValueFor(flag) {
    const FabricBoolean =
      /** @type {*} */ (BaseFabricValue.classForTypeName('boolean'));

    return flag ? FabricBoolean.TRUE : FabricBoolean.FALSE;
  }

  /**
   * Gets the value of an index key, for the method `op []` and the slice
   * forms, or throws the error the caller gives if the key is not an `int`.
   *
   * @param {BaseFabricValue} key The key.
   * @param {() => FlanRuntimeError} wrongType Makes the error for a key
   *   that is not an `int`.
   * @returns {bigint} The key's value.
   * @throws {FlanRuntimeError} Thrown if `key` is not an `int`.
   */
  static #intKeyValueOf(key, wrongType) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'int') {
      throw wrongType();
    }

    return key.value;
  }

  /**
   * Gets the three results of the method `op :<=>:`, constructing them on first
   * use (from the class registered for `symbol`, so that this module need not
   * import it), so that each is one value, told from the others by identity.
   *
   * @returns {ReadonlyArray<BaseFabricValue>} The symbols `@"<"`, `@"=="`,
   *   and `@">"`, in that order: the one for a comparison whose sign is `s`
   *   is at index `s + 1`.
   */
  static #orderSymbols() {
    if (BaseFabricValue.#orderValues === null) {
      const FabricSymbol = BaseFabricValue.classForTypeName('symbol');

      BaseFabricValue.#orderValues = Object.freeze(
        BaseFabricValue.ORDER_NAMES.map((name) => new FabricSymbol(name)));
    }

    return BaseFabricValue.#orderValues;
  }

  static {
    this._prot_defaultMethod('op as');
    Object.freeze(this);
  }
}
