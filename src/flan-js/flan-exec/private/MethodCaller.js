import {
  BaseFabricValue, FabricUserClass, FabricUserObject
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { Call } from '@this/flan-ast';
import { FabricForwarder } from '@this/std-core';

import { Evaluation } from '#p/Evaluation';
import { Frames } from '#p/Frames';
import { SuperConstruction } from '#p/SuperConstruction';
import { SuperReceiver } from '#p/SuperReceiver';

/** @typedef {import('#p/CallSite').CallSite} CallSite */

/**
 * @type {{ top: *, callSite: * }} The state of the chain of activations (see
 * `Frames`), held here for a call site to be recorded without a lookup.
 */
const FRAMES = Frames.state;

/**
 * The calling of one named method, as `CallExec` and `ApplyExec` do it,
 * once they have the receiver and the arguments: the method is looked up on
 * the receiver as its member named `_model_` and then the method's name
 * (this is the one place where a method's name becomes a member's; see
 * `BaseFabricValue`), and its argument count is checked against the member's
 * declared arity. A method whose member the receiver lacks is a runtime
 * error, in the words of the form the method name is the sugar for (a getter
 * call, the bracket form, a slice form, a call, or a method call), as are a
 * wrong count and a receiver which is `void`. Shared by `CallExec` and
 * `ApplyExec`.
 *
 * Which form a method name is the sugar for matters only to the words of an
 * error, so it is worked out from the name only as an error is made (see the
 * static methods `argUseOf()` and friends), never as a call is prepared or
 * made: a call does a lookup, a check of the member, an arity check, and the
 * call itself.
 */
export class MethodCaller {
  /** @type {string} The name of the method. */
  #name;

  /**
   * @type {string} The name of the member which is that method in a value's
   * model protocol.
   */
  #member;

  /**
   * @type {boolean} Whether the method's member may be a default, which a
   * user-defined class's method takes the place of (see
   * `BaseFabricValue.isDefaultMethod()`), as only that of a default's name
   * may be.
   */
  #mayBeDefault;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name of the method.
   */
  constructor(name) {
    this.#name         = name;
    this.#member       = `${MethodCaller.#MEMBER_PREFIX}${name}`;
    this.#mayBeDefault = BaseFabricValue.isDefaultMethodName(name);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The name of the method. */
  get name() {
    return this.#name;
  }

  /**
   * Gets the receiver's member for the method, checking that it exists and
   * that it takes a count of arguments: the member's declared arity (or
   * within it and the optional arguments its class declares for it), except
   * for a method which takes any number of arguments
   * (`BaseFabricValue.isVariadic()`). Where the member is a default
   * (`BaseFabricValue.isDefaultMethod()`), a user-defined class's method of
   * the name takes its place.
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
    if ((typeof method !== 'function')
        || (this.#mayBeDefault && BaseFabricValue.isDefaultMethod(method))) {
      const user = this.#userMethodElseNull(receiver);

      if (user !== null) {
        // A user-defined class's method, which checks its own arguments.
        return (/** @type {Array<*>} */ ...args) => user.call(args);
      } else if (typeof method === 'function') {
        // The default itself.
        this.#checkCount(method, count);
        return method;
      } else if (receiver instanceof SuperReceiver) {
        throw FlanRuntimeError.superLacksMethod(
          receiver.superclass.classNameString, this.#name);
      }

      throw this.#missingMethod(receiver);
    }

    this.#checkCount(method, count);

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
   * @param {?CallSite} [site] The site to record as the call is made, once the
   *   receiver is found to have the method (see `Frames`), or `null` (the
   *   default) for a caller which records its own.
   * @returns {?BaseFabricValue} What the method returns.
   * @throws {FlanRuntimeError} Thrown if the receiver lacks the method,
   *   the count is wrong, the method takes no keyword arguments or not one of
   *   those given, or by the method.
   */
  invoke(receiver, args, keywords, site = null) {
    const member = /** @type {*} */ (receiver)[this.#member];

    if ((typeof member !== 'function')
        || (this.#mayBeDefault && BaseFabricValue.isDefaultMethod(member))) {
      const user = this.#userMethodElseNull(receiver);

      if (user !== null) {
        if (site !== null) {
          FRAMES.callSite = site;
        }

        return user.call(args, keywords);
      }
    }

    const method = this.methodFor(receiver, args.length);

    if (site !== null) {
      FRAMES.callSite = site;
    }

    return this.#apply(receiver, method, args, keywords);
  }

  /**
   * Indicates whether a value has the method, whatever arguments it takes.
   *
   * @param {BaseFabricValue} receiver The value.
   * @returns {boolean} Whether it does.
   */
  isAnsweredBy(receiver) {
    return (typeof (/** @type {*} */ (receiver)[this.#member]) === 'function')
      || (this.#userMethodElseNull(receiver) !== null);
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
        `the receiver of a ${MethodCaller.#formNameOf(this.#name)}`);
    }

    return value;
  }

  /**
   * Calls a member of the model protocol, its positional arguments' count
   * checked, with positional and keyword arguments: checks that the member
   * takes keyword arguments and each keyword given, and calls it.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {Function} method The member.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   * @returns {?BaseFabricValue} What the method returns.
   */
  #apply(receiver, method, args, keywords) {
    if (keywords.size === 0) {
      return method.apply(receiver, args);
    }

    const accepted = BaseFabricValue.keywordArgsOf(method);

    if (accepted === undefined) {
      throw this.#noKeyword(receiver,
        BaseFabricValue.keysNotTaken(keywords.keys()));
    } else if (accepted !== null) {
      for (const key of keywords.keys()) {
        if (!accepted.includes(key)) {
          throw this.#noKeyword(receiver, BaseFabricValue.keysNotTaken(
            keywords.keys(), (k) => accepted.includes(k)));
        }
      }
    }

    /** @type {Array<*>} */
    const full = [...args];

    if (!BaseFabricValue.isVariadic(method)) {
      // The keyword arguments come right after the last positional
      // argument, with `undefined` for each optional one left out.
      const slots = method.length + BaseFabricValue.optArgsOf(method);

      while (full.length < slots) {
        full.push(undefined);
      }
    }

    full.push(keywords);

    return method.apply(receiver, full);
  }

  /**
   * Checks that a member of the model protocol takes a count of arguments.
   *
   * @param {Function} method The member.
   * @param {number} count How many arguments it is to be called with.
   * @throws {FlanRuntimeError} Thrown if the count is wrong.
   */
  #checkCount(method, count) {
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
  }

  /**
   * Gets a method of an object of a user-defined class, by this caller's
   * name, if the receiver is such an object and its class has the method;
   * or a static method of a user-defined class, if the receiver is such a
   * class and has it: whatever the form, as a class may define a getter
   * (`get <name>`) and the methods of the bracket, slice, and call forms
   * (`op []`, `op ()`, and the like) as well as plain methods. Or, for a
   * forwarder (which has every method but those every object has), what
   * makes the cross-vat call.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @returns {?import('@this/data-model').FabricFunction} The method, or
   *   `null`.
   */
  #userMethodElseNull(receiver) {
    if ((receiver instanceof FabricUserObject)
        || (receiver instanceof FabricUserClass)) {
      return receiver.methodElseNull(this.#name);
    } else if (receiver instanceof FabricForwarder) {
      // A forwarder answers every method but those every object has with a
      // cross-vat call, which the method of the object it stands for checks.
      const forwarder = receiver;
      const name      = this.#name;

      return /** @type {*} */ ({
        call: (/** @type {Array<BaseFabricValue>} */ args,
            /** @type {?ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
          forwarder.forward(name, args, keywords ?? MethodCaller.#NO_KEYWORDS)
      });
    } else if (receiver instanceof SuperReceiver) {
      return this.#superMethodElseNull(receiver);
    }

    return null;
  }

  /**
   * Gets the method a call on `super` calls (see `SuperReceiver`), by this
   * caller's name: the superclass's construction, for `super(<args>)` (the
   * method `op new`) in an object's code; the superclass's method for
   * `this`; or one of the methods every value has, called on `this` itself
   * (a default as it is, which `this`'s own class may override).
   *
   * @param {SuperReceiver} receiver The receiver.
   * @returns {?import('@this/data-model').FabricFunction} The method (or
   *   what is called as one), or `null` if there is none.
   */
  #superMethodElseNull(receiver) {
    const self = receiver.self;
    /** @type {ReadonlyMap<string, BaseFabricValue>} */
    const none = MethodCaller.#NO_KEYWORDS;

    if ((this.#name === SuperConstruction.NEW_METHOD)
        && (self instanceof FabricUserObject)) {
      return /** @type {*} */ ({
        call: (/** @type {Array<BaseFabricValue>} */ args,
            /** @type {?ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
          SuperConstruction.superConstruct(self, receiver.superclass, args,
            keywords ?? none)
      });
    }

    const user = receiver.methodElseNull(this.#name);

    if (user !== null) {
      return user;
    }

    const method = /** @type {*} */ (self)[this.#member];

    if (typeof method !== 'function') {
      return null;
    } else if (BaseFabricValue.isDefaultMethod(method)) {
      // A default, which no superclass overrides: itself, not `this`'s own
      // class's override.
      return /** @type {*} */ ({
        call: (/** @type {Array<BaseFabricValue>} */ args,
            /** @type {?ReadonlyMap<string, BaseFabricValue>} */ keywords) => {
          this.#checkCount(method, args.length);
          return this.#apply(self, method, args, keywords ?? none);
        }
      });
    }

    return /** @type {*} */ ({
      call: (/** @type {Array<BaseFabricValue>} */ args,
          /** @type {?ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
        this.invoke(self, args, keywords ?? none)
    });
  }

  /**
   * Makes the error for keyword arguments the method does not take.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {ReadonlyArray<string>} keys The keywords it does not take, in key
   *   order.
   * @returns {FlanRuntimeError} The error.
   */
  #noKeyword(receiver, keys) {
    const form = MethodCaller.#formOf(this.#name);

    if (form === 'call') {
      // Only a function is called with this form; its error names it.
      return FlanRuntimeError.functionNoKeyword(
        /** @type {*} */ (receiver).name ?? null, keys);
    }

    const name = (form === 'getter')
      ? this.#name.slice(Call.GETTER_PREFIX.length)
      : this.#name;

    return FlanRuntimeError.methodNoKeyword(name, keys);
  }

  /**
   * Makes the error for calling the method on a receiver whose class lacks
   * it, in the words of the form the method name is the sugar for.
   *
   * @param {BaseFabricValue} value The receiver.
   * @returns {FlanRuntimeError} The error.
   */
  #missingMethod(value) {
    const typeName = value.typeName;
    const form     = MethodCaller.#formOf(this.#name);

    if ((form === 'new') || (this.#name === MethodCaller.#INSTANCEOF_FROM)) {
      // Only a class has `op new` and `op instanceof from` (see
      // `FabricClass`), so this is a `new` of something which is not a
      // class, or an `instanceof` with it (sent here by a forwarder).
      return FlanRuntimeError.notAClass(value.className,
        (form === 'new') ? 'new' : 'instanceof');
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
        return FlanRuntimeError.unsupportedGetter(name, value.className);
      }

      case 'bracket': {
        return FlanRuntimeError.notIndexable(value.className);
      }

      case 'slice': {
        return FlanRuntimeError.notSliceable(value.className);
      }

      case 'call': {
        return FlanRuntimeError.notCallable(value.className);
      }

      default: {
        return FlanRuntimeError.unsupportedMethod(name, value.className);
      }
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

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
   * @type {string} The name of a class's method which `instanceof` calls
   * (through the intrinsics), which only a class has.
   */
  static #INSTANCEOF_FROM = 'op instanceof from';

  /**
   * @type {string} What the name of a member of a value's model protocol
   * begins with, before the method's name (see `BaseFabricValue`). This is
   * the one place where a method's name becomes a member's.
   */
  static #MEMBER_PREFIX = '_model_';

  /**
   * Gets what an argument of a call of the method of the given name is for,
   * as the error for one which produces `void` says, in the words of the
   * form the name is the sugar for (`a method argument`, `a bracket key`,
   * `a call argument`, `a slice bound`). For an error being made only.
   *
   * @param {string} name The method's name.
   * @returns {string} What the argument is for, with its article.
   */
  static argUseOf(name) {
    return Evaluation.withArticle(
      MethodCaller.#ARG_NAMES[MethodCaller.#formOf(name)]);
  }

  /**
   * Gets what the value of an escape (`break <value>`, `return <value>`, or
   * `break <name> <value>`, each a call of a breaker's `break`) is for,
   * as the error for one which produces `void` says. For an error being made
   * only.
   *
   * @returns {string} What the value is for.
   */
  static escapeValueUse() {
    return 'the value of a `break` or `return`';
  }

  /**
   * Gets what a call's arguments, as one value, are for, as the error for
   * their expression producing `void` says (`the arguments of a method
   * call`, `the keyword arguments of a call`). For an error being made only.
   *
   * @param {string} name The method's name.
   * @param {boolean} keywords Whether it is the keyword arguments.
   * @returns {string} What they are for.
   */
  static argsUseOf(name, keywords) {
    return `the ${keywords ? 'keyword ' : ''}arguments of a `
      + MethodCaller.#formNameOf(name);
  }

  /**
   * Gets the name, in an error message, of the form a method name is the
   * sugar for (`call`, `method call`, and so on).
   *
   * @param {string} name The method's name.
   * @returns {string} The form's name.
   */
  static #formNameOf(name) {
    return MethodCaller.#FORM_NAMES[MethodCaller.#formOf(name)];
  }

  /**
   * Gets the form a method name is the sugar for: `bracket` for `op []`,
   * `slice` for `op [..]` and `op [..!]`, `call` for `op ()`, `new` for
   * `op new`, `getter` for a name beginning `get `, and `method` for any
   * other.
   *
   * @param {string} name The method name.
   * @returns {string} The form.
   */
  static #formOf(name) {
    if (name === Call.BRACKET_METHOD) {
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
