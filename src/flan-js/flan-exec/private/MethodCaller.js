import {
  BaseFabricValue, FabricObject, FabricUserObject
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { Call } from '@this/flan-ast';

/**
 * The calling of one named method, as both a `Call` and an `Apply` do it,
 * once they have the receiver and the arguments: the method is looked up on
 * the receiver as its member named `_model_` and then the method's name
 * (this is the one place where a method's name becomes a member's; see
 * `BaseFabricValue`), and its argument count is checked against the member's
 * declared arity. A method whose member the receiver lacks is a runtime
 * error, in the words of the form the method name is the sugar for (a getter
 * call, the bracket form, a slice form, a call, or a method call), as are a
 * wrong count and a receiver which is `void`. Shared by `CallExec` and
 * `ApplyExec`.
 */
export class MethodCaller {
  /** @type {string} The name of the method. */
  #name;

  /**
   * @type {string} The form the method name is the sugar for: `getter`,
   * `bracket`, `slice`, `call`, `new`, or `method`.
   */
  #form;

  /**
   * @type {string} The name of the member which is that method in a value's
   * model protocol.
   */
  #member;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name of the method.
   */
  constructor(name) {
    this.#name   = name;
    this.#form   = MethodCaller.#formOf(name);
    this.#member = `${MethodCaller.#MEMBER_PREFIX}${name}`;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} What one of the method's arguments is called in an
   * error message (`call argument`, `bracket key`, `method argument`).
   */
  get argName() {
    return MethodCaller.#ARG_NAMES[this.#form];
  }

  /**
   * @returns {string} The form's name in an error message (`call`, `method
   * call`, and so on).
   */
  get formName() {
    return MethodCaller.#FORM_NAMES[this.#form];
  }

  /** @returns {string} The name of the method. */
  get name() {
    return this.#name;
  }

  /**
   * Gets the receiver's member for the method, checking that it exists and
   * that it takes a count of arguments: the member's declared arity (or
   * within it and the optional arguments its class declares for it), except
   * for a method which takes any number of arguments
   * (`BaseFabricValue.isVariadic()`).
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {number} count How many arguments it is to be called with.
   * @returns {Function} The member, to call with the receiver as `this`.
   * @throws {FlanRuntimeError} Thrown if the receiver lacks the method or
   *   the count is wrong.
   */
  methodFor(receiver, count) {
    const method = /** @type {*} */ (receiver)[this.#member];

    // Every member of the model protocol is a method.
    if (typeof method !== 'function') {
      const user = this.#userMethodElseNull(receiver);

      if (user !== null) {
        // A user-defined class's method, which checks its own arguments.
        return (/** @type {Array<*>} */ ...args) => user.call(args);
      }

      throw this.#missingMethod(receiver);
    }

    if (!BaseFabricValue.isVariadic(method)) {
      const arity = method.length;
      const opt   = BaseFabricValue.optArgsOf(method);

      if ((count < arity) || (count > (arity + opt))) {
        const name = this.#name;

        throw (opt === 0)
          ? FlanRuntimeError.methodArgCount(name, arity, count)
          : FlanRuntimeError.methodArgCountRange(
            name, arity, arity + opt, count);
      }
    }

    return method;
  }

  /**
   * Calls the method on the receiver with positional and keyword arguments:
   * gets the member and checks the positional arguments' count (see
   * {@link #methodFor}), checks that the member takes keyword arguments and
   * each keyword given (see `BaseFabricValue.keywordArgsOf()`, which
   * also describes how they are passed), and calls it. A call with no
   * keyword arguments (an empty map counting as none) is a plain call.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, from each keyword's name to its value.
   * @returns {?BaseFabricValue} What the method returns.
   * @throws {FlanRuntimeError} Thrown if the receiver lacks the method,
   *   the count is wrong, the method takes no keyword arguments or not one of
   *   those given, or by the method.
   */
  invoke(receiver, args, keywords) {
    if (typeof (/** @type {*} */ (receiver)[this.#member]) !== 'function') {
      const user = this.#userMethodElseNull(receiver);

      if (user !== null) {
        return user.call(args, keywords);
      }
    }

    const method = this.methodFor(receiver, args.length);

    if (keywords.size === 0) {
      return method.apply(receiver, args);
    }

    const accepted = BaseFabricValue.keywordArgsOf(method);

    if (accepted === undefined) {
      throw this.#noKeyword(receiver,
        /** @type {string} */ (keywords.keys().next().value));
    } else if (accepted !== null) {
      for (const key of keywords.keys()) {
        if (!accepted.includes(key)) {
          throw this.#noKeyword(receiver, key);
        }
      }
    }

    /** @type {Array<*>} */
    const full = [...args];

    if (!BaseFabricValue.isVariadic(method)) {
      // The keyword arguments come right after the last positional
      // parameter, with `undefined` for each optional one left out.
      const slots = method.length + BaseFabricValue.optArgsOf(method);

      while (full.length < slots) {
        full.push(undefined);
      }
    }

    full.push(keywords);

    return method.apply(receiver, full);
  }

  /**
   * Checks that the target produced a value, which is then the receiver.
   *
   * @param {?BaseFabricValue} value The target's value, or `null` if it
   *   produced none.
   * @returns {BaseFabricValue} The receiver.
   * @throws {FlanRuntimeError} Thrown if the target produced `void`.
   */
  receiverOf(value) {
    if (value === null) {
      // The target produced `void`, so there is no receiver.
      throw FlanRuntimeError.voidFor(
        `the receiver of a ${this.formName}`);
    }

    return value;
  }

  /**
   * Gets a method of an object of a user-defined class, by this caller's
   * name, if the receiver is such an object and its class has the method:
   * whatever the form, as a class may define a getter (`get <name>`) and
   * the methods of the bracket, slice, and call forms (`op []`, `op ()`,
   * and the like) as well as plain methods.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @returns {?import('@this/data-model').FabricFunction} The method, or
   *   `null`.
   */
  #userMethodElseNull(receiver) {
    return (receiver instanceof FabricUserObject)
      ? receiver.methodElseNull(this.#name)
      : null;
  }

  /**
   * Makes the error for a keyword argument the method does not take.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {string} key The keyword.
   * @returns {FlanRuntimeError} The error.
   */
  #noKeyword(receiver, key) {
    if (this.#form === 'call') {
      // Only a function is called with this form; its error names it.
      return FlanRuntimeError.functionNoKeyword(
        /** @type {*} */ (receiver).name ?? null, key);
    }

    const name = (this.#form === 'getter')
      ? this.#name.slice(Call.GETTER_PREFIX.length)
      : this.#name;

    return FlanRuntimeError.methodNoKeyword(
      name, key);
  }

  /**
   * Makes the error for calling the method on a receiver whose type lacks
   * it, in the words of the form the method name is the sugar for.
   *
   * @param {BaseFabricValue} value The receiver.
   * @returns {FlanRuntimeError} The error.
   */
  #missingMethod(value) {
    const typeName = value.typeName;
    const form     = this.#form;

    if (form === 'new') {
      // Only a class has `op new` (see `FabricClass`), so this is a `new`
      // of something which is not a class.
      return FlanRuntimeError.notAClass(typeName,
        (value instanceof FabricObject) ? value.className : null, 'new');
    }
    const name     = (form === 'getter')
      ? this.#name.slice(Call.GETTER_PREFIX.length)
      : this.#name;

    if (typeName === 'object') {
      // Which methods an object has is a matter of the object, not of its
      // type, so we name the object and the method it lacks (the catalog
      // writes the name: as a getter call or a method call writes it, and as
      // the method's own name for a slice form, `op [..]` or `op [..!]`).
      // The bracket and call forms name no method.
      const lacked = ((form === 'bracket') || (form === 'call')) ? null : name;

      return FlanRuntimeError.objectLacksMethod(
        form, /** @type {*} */ (value).name, lacked);
    }

    switch (form) {
      case 'getter': {
        return FlanRuntimeError.unsupportedGetter(
          name, typeName);
      }

      case 'bracket': {
        return FlanRuntimeError.notIndexable(typeName);
      }

      case 'slice': {
        return FlanRuntimeError.notSliceable(typeName);
      }

      case 'call': {
        return FlanRuntimeError.notCallable(typeName);
      }

      default: {
        return FlanRuntimeError.unsupportedMethod(
          name, typeName);
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {Readonly<Record<string, string>>} For each form, what one of its
   * arguments is called in an error message.
   */
  static #ARG_NAMES = Object.freeze({
    new:     'method argument',
    getter:  'method argument',
    bracket: 'bracket key',
    slice:   'slice bound',
    call:    'call argument',
    method:  'method argument'
  });

  /**
   * @type {Readonly<Record<string, string>>} For each form, its name in an
   * error message.
   */
  static #FORM_NAMES = Object.freeze({
    new:     'method call',
    getter:  'getter call',
    bracket: 'bracket form',
    slice:   'slice form',
    call:    'call',
    method:  'method call'
  });

  /**
   * @type {string} What the name of a member of a value's model protocol
   * begins with, before the method's name (see `BaseFabricValue`). This is
   * the one place where a method's name becomes a member's.
   */
  static #MEMBER_PREFIX = '_model_';

  /**
   * Gets the form a method name is the sugar for: `bracket` for `op []` and
   * `op ?[]`, `slice` for `op [..]` and `op [..!]`, `call` for `op ()`,
   * `new` for `op new`, `getter` for a name beginning `get `, and `method`
   * for any other.
   *
   * @param {string} name The method name.
   * @returns {string} The form.
   */
  static #formOf(name) {
    if ((name === Call.BRACKET_METHOD) || (name === Call.VOID_BRACKET_METHOD)) {
      return 'bracket';
    } else if ((name === Call.SLICE_METHOD)
        || (name === Call.EXCLUSIVE_SLICE_METHOD)) {
      return 'slice';
    } else if (name === Call.CALL_METHOD) {
      return 'call';
    } else if (name === Call.NEW_METHOD) {
      return 'new';
    } else if (name.startsWith(Call.GETTER_PREFIX)) {
      return 'getter';
    }

    return 'method';
  }

  static {
    Object.freeze(this);
  }
}
