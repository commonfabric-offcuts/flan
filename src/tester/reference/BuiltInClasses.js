import { BuiltInClass } from './BuiltInClass.js';
import { BuiltInValue } from './BuiltInValue.js';

/** @typedef {import('./BuiltInClass.js').TypeInherited} TypeInherited */
/** @typedef {import('./SkeletonUtil.js').TypeArgShape} TypeArgShape */

/**
 * @typedef {{ BaseFabricValue: *, FabricClass: *, FabricObject: *,
 *   UniversalPrelude: * }} ClassLibrary
 * The classes of the `flan` library which this uses: `@this/data-model`'s
 * first three, and `@this/flan-ast`'s `UniversalPrelude`.
 */

/**
 * The reading of the built-in classes' facts (see `BuiltInClass`) from the
 * implementation. A built-in class's methods are the members named `_model_`
 * and then the method's name of the JS class of its instances, and of any JS
 * class between that one and the JS class of another built-in class; the class
 * itself, a `FabricClass`, has no record of them. One which a built-in class
 * over it defines too is inherited, as Flan has it, since it is the same method
 * done another way, but for a default, such as `op as`, which is there to be
 * defined anew.
 *
 * A value may be an instance of a JS class under that of its class's instances,
 * as each data format is, and so have more methods than its class does. This
 * reads those too (see `BuiltInValue`). Runtime-neutral.
 */
export class BuiltInClasses {
  /** @type {ClassLibrary} The library. */
  #library;

  /** @type {ReadonlyArray<*>} The classes, each a `FabricClass`. */
  #classes;

  /** @type {Map<*, Function>} The JS class of each one's instances. */
  #jsClasses = new Map();

  /**
   * Constructs an instance.
   *
   * @param {ClassLibrary} library The library.
   * @param {Array<*>} classes All the built-in classes.
   * @param {Array<*>} exported What the library's packages export, among which
   *   are the JS classes of the objects, each of which holds its class as its
   *   static `CLASS`.
   */
  constructor(library, classes, exported) {
    const { BaseFabricValue, FabricClass, FabricObject } = library;

    this.#library = library;
    this.#classes = Object.freeze([...classes]);

    this.#jsClasses.set(FabricClass.ANY, BaseFabricValue);
    this.#jsClasses.set(FabricClass.OBJECT, FabricObject);

    for (const item of exported) {
      if ((typeof item === 'function') && Object.hasOwn(item, 'CLASS')) {
        this.#jsClasses.set(item.CLASS, item);
      }
    }

    for (const cls of classes) {
      const typeName = BaseFabricValue.typeNameOfClassElseNull(cls);

      if (typeName !== null) {
        this.#jsClasses.set(cls, BaseFabricValue.classForTypeName(typeName));
      }
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Reads the facts of every class.
   *
   * @returns {Map<string, BuiltInClass>} The facts, by the classes' names.
   */
  facts() {
    return new Map(this.#classes.map((cls) =>
      [cls.classNameString, this.#factsOf(cls)]));
  }

  /**
   * Reads the facts of a value which has methods beyond those of its class.
   *
   * @param {*} value The value, of a built-in class.
   * @returns {?BuiltInValue} The facts, or `null` if it has no such methods.
   */
  valueElseNull(value) {
    const cls = value['_model_get class']();

    if (this.#jsClasses.get(cls) === value.constructor) {
      return null;
    }

    const methods = this.#methodsFrom(value.constructor);

    return (methods.size === 0)
      ? null
      : new BuiltInValue({
        value,
        className: cls.classNameString,
        methods,
        inherited: this.#inheritedFrom(cls, methods)
      });
  }

  /**
   * Reads the facts of one class.
   *
   * @param {*} cls The class.
   * @returns {BuiltInClass} The facts.
   */
  #factsOf(cls) {
    const { FabricClass, UniversalPrelude } = this.#library;
    const name    = cls.classNameString;
    const methods = this.#methodsOf(cls);

    return new BuiltInClass({
      name,
      superclassName:  cls.superclass?.classNameString ?? null,
      subclassNames:   this.#classes.filter((c) => c.superclass === cls)
        .map((c) => c.classNameString),
      isSealed:        cls.isSealed,
      isExtendable:    cls === FabricClass.OBJECT,
      isConstructable: BuiltInClasses.#isConstructable(cls),
      isInPrelude:     UniversalPrelude.has(name),
      methods,
      inherited:       this.#inheritedFrom(cls.superclass, methods)
    });
  }

  /**
   * Finds the methods which something has from a class and those over it.
   *
   * @param {?*} cls The class, or `null` for none.
   * @param {ReadonlyMap<string, TypeArgShape>} methods The methods which it has
   *   itself, by their names.
   * @returns {Array<TypeInherited>} The others, the nearest class's first.
   */
  #inheritedFrom(cls, methods) {
    const seen   = new Set(methods.keys());
    /** @type {Array<TypeInherited>} */
    const result = [];

    for (let over = cls; over !== null; over = over.superclass) {
      const methodNames =
        [...this.#methodsOf(over).keys()].filter((key) => !seen.has(key));

      if (methodNames.length !== 0) {
        result.push({ className: over.classNameString, methodNames });
        methodNames.forEach((key) => seen.add(key));
      }
    }

    return result;
  }

  /**
   * Finds the methods which a class itself defines.
   *
   * @param {*} cls The class.
   * @returns {Map<string, TypeArgShape>} The arguments of each, by its name.
   */
  #methodsOf(cls) {
    const jsClass = this.#jsClasses.get(cls);

    // An abstract class which no JS class stands for, `Value`, has none.
    return (jsClass === undefined) ? new Map() : this.#methodsFrom(jsClass);
  }

  /**
   * Finds the methods which a JS class defines, and those which the JS classes
   * over it do, up to that of a built-in class.
   *
   * @param {Function} jsClass The JS class.
   * @returns {Map<string, TypeArgShape>} The arguments of each, by its name.
   */
  #methodsFrom(jsClass) {
    const { BaseFabricValue } = this.#library;
    const others = new Set(this.#jsClasses.values());
    const result = new Map();

    others.delete(jsClass);

    // We stop at the next built-in class's JS class, or, for `Any`'s, which has
    // none over it, at the end.
    for (let at = jsClass.prototype;
      (at !== Object.prototype) && !others.has(at.constructor);
      at = Object.getPrototypeOf(at)) {
      const over = Object.getPrototypeOf(at);

      for (const member of Object.getOwnPropertyNames(at)) {
        const name = BuiltInClasses.#MEMBER_REGEX.exec(member)?.[1];

        // Any other member may be a getter, which is not to be called here.
        if ((name === undefined) || result.has(name)) {
          continue;
        }

        const inherited = over[member];

        if (!inherited || BaseFabricValue.isDefaultMethod(inherited)) {
          result.set(name, this.#shapeOf(at[member]));
        }
      }
    }

    return result;
  }

  /**
   * Gets the arguments of a method, as the runtime knows them.
   *
   * @param {Function} method The JS member.
   * @returns {TypeArgShape} The arguments.
   */
  #shapeOf(method) {
    const { BaseFabricValue } = this.#library;
    const keywords = BaseFabricValue.keywordArgsOf(method);

    return {
      arity:          method.length,
      optCount:       BaseFabricValue.optArgsOf(method),
      hasRest:        BaseFabricValue.isVariadic(method),
      keywords:       (keywords ?? []).map((key) => ({ key, opt: true })),
      hasKeywordRest: keywords === null
    };
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a member which is a method of Flan's. */
  static #MEMBER_REGEX = /^_model_(.*)$/s;

  /**
   * Indicates whether `new` makes instances of a class. The library has no
   * public record of it, so this calls the class's `op new` with no arguments,
   * which is the error `NotConstructable` for just the classes which it does
   * not.
   *
   * @param {*} cls The class.
   * @returns {boolean} Whether it does.
   */
  static #isConstructable(cls) {
    try {
      cls['_model_op new']();
    } catch (e) {
      return /** @type {*} */ (e).problem?.name
        !== 'NotConstructable';
    }

    return true;
  }

  static {
    Object.freeze(this);
  }
}
