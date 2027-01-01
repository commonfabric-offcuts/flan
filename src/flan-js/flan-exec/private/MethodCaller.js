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
 * wrong count and a receiver which is `void`. {@link #invoke} does all of that
 * for every kind of method.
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
   * Checks that an object has the method.
   *
   * @param {BaseFabricValue} receiver The object, as {@link #isMethodOf} takes
   *   it.
   * @throws {FlanRuntimeError} Thrown if it does not, as {@link #invoke} throws
   *   it.
   */
  checkHasMethod(receiver) {
    if (!this.isMethodOf(receiver)) {
      throw this.#missingMethod(receiver);
    }
  }

  /**
   * Indicates whether an object has the method, so that {@link #invoke} finds
   * it.
   *
   * @param {BaseFabricValue} receiver The object, which is not a forwarder: one
   *   has every method, as far as can be told without a call.
   * @returns {boolean} Whether it does.
   */
  isMethodOf(receiver) {
    return (typeof (/** @type {*} */ (receiver)[this.#member]) === 'function')
      || (this.#userMethodElseNull(receiver) !== null);
  }

  /**
   * Calls the method on the receiver. Only this finds the method for a call,
   * and passes the arguments as the method's kind takes them:
   *
   * * A user-defined class's method takes them as `FabricFunction.call()` does,
   *   and checks them itself. Where the receiver's member is a default (see
   *   `BaseFabricValue.isDefaultMethod()`), such a method takes its place.
   * * Any other method is a member of the receiver. One which takes any number
   *   of arguments (see `BaseFabricValue._prot_variadic()`) takes them as one
   *   array, and checks their count itself. The rest take each as a JS
   *   argument, once their count is found to be one that they take. The keyword
   *   arguments, if any, are checked against those which the member takes (see
   *   `BaseFabricValue.keywordArgsOf()`), and come last.
   *
   * It's all one method, and not one which calls others for its parts, since
   * every level of a recursion holds it on the engine's stack: see the manual's
   * limit on recursion depth.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, from each keyword's name to its value; or `null` (the
   *   default) for none, as an empty map is.
   * @param {?CallSite} [site] The site to record as the call is made, once the
   *   receiver is found to have the method (see `Frames`), or `null` (the
   *   default) for a caller which records its own.
   * @returns {?BaseFabricValue} What the method returns.
   * @throws {FlanRuntimeError} Thrown if the receiver lacks the method, if the
   *   method doesn't take as many arguments or one of the keywords, or by the
   *   method.
   */
  invoke(receiver, args, keywords = null, site = null) {
    let self   = receiver;
    let member = /** @type {*} */ (receiver)[this.#member];

    // Every member of the model protocol is a method.
    if ((typeof member !== 'function')
        || (this.#mayBeDefault && BaseFabricValue.isDefaultMethod(member))) {
      const user = this.#userMethodElseNull(receiver);

      if (user !== null) {
        if (site !== null) {
          FRAMES.callSite = site;
        }

        return user.call(args, keywords);
      }

      if (receiver instanceof SuperReceiver) {
        // One of the methods every value has: `this`'s own. If it's a default,
        // it's that itself, and not what `this`'s class overrides it with.
        self   = receiver.self;
        member = /** @type {*} */ (self)[this.#member];
      }

      if (typeof member !== 'function') {
        throw this.#missingMethod(receiver);
      }
    }

    const isVariadic = BaseFabricValue.isVariadic(member);

    if (!isVariadic) {
      this.#checkCount(member, args.length);
    }

    if (site !== null) {
      FRAMES.callSite = site;
    }

    if ((keywords !== null) && (keywords.size !== 0)) {
      return this.#callWithKeywords(self, member, args, keywords);
    }

    return isVariadic ? member.call(self, args) : member.apply(self, args);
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
   * checked, with keyword arguments, checking that it takes each.
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {Function} member The member.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, at least one.
   * @returns {?BaseFabricValue} What the method returns.
   */
  #callWithKeywords(receiver, member, args, keywords) {
    this.#checkKeywords(receiver, member, keywords);

    if (BaseFabricValue.isVariadic(member)) {
      return member.call(receiver, args, keywords);
    }

    // The keyword arguments come right after the last positional argument, with
    // `undefined` for each optional one left out.
    /** @type {Array<*>} */
    const full  = [...args];
    const slots = member.length + BaseFabricValue.optArgsOf(member);

    while (full.length < slots) {
      full.push(undefined);
    }

    full.push(keywords);

    return member.apply(receiver, full);
  }

  /**
   * Checks that a member of the model protocol takes a count of arguments: its
   * declared arity, or up to as many more as its class declares optional.
   *
   * @param {Function} member The member, which doesn't take any number of them.
   * @param {number} count How many arguments it is to be called with.
   * @throws {FlanRuntimeError} Thrown if the count is wrong.
   */
  #checkCount(member, count) {
    const arity = member.length;

    if (count === arity) {
      return;
    }

    const opt = BaseFabricValue.optArgsOf(member);

    if ((count < arity) || (count > (arity + opt))) {
      const name = this.#name;

      throw (opt === 0)
        ? FlanRuntimeError.methodArgCount(name, arity, count)
        : FlanRuntimeError.methodArgCountRange(name, arity, arity + opt, count);
    }
  }

  /**
   * Checks that a member of the model protocol takes the keyword arguments
   * given (see `BaseFabricValue.keywordArgsOf()`).
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {Function} member The member.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, at least one.
   * @throws {FlanRuntimeError} Thrown if it takes none, or not one of those.
   */
  #checkKeywords(receiver, member, keywords) {
    const accepted = BaseFabricValue.keywordArgsOf(member);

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
      // A forwarder makes a cross-vat call for every method but those every
      // object has, and the method of the object it stands for checks the
      // arguments.
      const forwarder = receiver;
      const name      = this.#name;

      return /** @type {*} */ ({
        call: (/** @type {ReadonlyArray<BaseFabricValue>} */ args,
            /** @type {?ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
          forwarder.forward(name, args, keywords ?? MethodCaller.#NO_KEYWORDS)
      });
    } else if (receiver instanceof SuperReceiver) {
      return this.#superMethodElseNull(receiver);
    }

    return null;
  }

  /**
   * Gets the method of the superclass which a call on `super` calls (see
   * `SuperReceiver`), by this caller's name: the superclass's construction, for
   * `super(<args>)` (the method `op new`) in an object's code; or the
   * superclass's method for `this`. A method which every value has is not one
   * of these (see {@link #invoke}).
   *
   * @param {SuperReceiver} receiver The receiver.
   * @returns {?import('@this/data-model').FabricFunction} The method (or
   *   what is called as one), or `null` if the superclass has none.
   */
  #superMethodElseNull(receiver) {
    const self = receiver.self;

    if ((this.#name === SuperConstruction.NEW_METHOD)
        && (self instanceof FabricUserObject)) {
      return /** @type {*} */ ({
        call: (/** @type {ReadonlyArray<BaseFabricValue>} */ args,
            /** @type {?ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
          SuperConstruction.superConstruct(self, receiver.superclass, args,
            keywords ?? MethodCaller.#NO_KEYWORDS)
      });
    }

    return receiver.methodElseNull(this.#name);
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
    if (MethodCaller.#formOf(this.#name) === 'call') {
      // Only a function is called with this form; its error names it.
      return FlanRuntimeError.functionNoKeyword(
        /** @type {*} */ (receiver).name ?? null, keys);
    }

    return FlanRuntimeError.methodNoKeyword(this.#name, keys);
  }

  /**
   * Makes the error for calling the method on a receiver whose class lacks
   * it, in the words of the form the method name is the sugar for.
   *
   * @param {BaseFabricValue} value The receiver.
   * @returns {FlanRuntimeError} The error.
   */
  #missingMethod(value) {
    if (value instanceof SuperReceiver) {
      return FlanRuntimeError.superLacksMethod(
        value.superclass.classNameString, this.#name);
    }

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
      // Which methods an object has depends on the object, not on its type, so
      // we name the object and the method it lacks (the catalog writes the
      // name: as a getter call or a method call writes it, and as the method's
      // own name for a slice form, `op [..]` or `op [..!]`). The bracket and
      // call forms name no method.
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
   * Gets what an argument of a call of the method of the given name is for, as
   * the error for one which produces `void` has it, by the form the name is the
   * sugar for (`a method argument`, `a bracket key`, `a call argument`,
   * `a slice bound`). For an error being made only.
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
   * `break <name> <value>`, each a call of a breaker's `break`) is for, in the
   * words of the error for one which produces `void`. For an error being made
   * only.
   *
   * @returns {string} What the value is for.
   */
  static escapeValueUse() {
    return 'the value of a `break` or `return`';
  }

  /**
   * Gets what a call's arguments, as one value, are for, in the words of the
   * error for their expression producing `void`
   * (`the arguments of a method call`, `the keyword arguments of a call`). For
   * an error being made only.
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
