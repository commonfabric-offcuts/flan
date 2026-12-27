import { BuiltInClass } from './BuiltInClass.js';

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
 * itself, a `FabricClass`, has no record of them. If a built-in class over it
 * defines a method too, we take the method as inherited, since it is the same
 * one implemented another way. The exception is a default, such as `op as`,
 * which is there to be overridden. Runtime-neutral.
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
   * Reads the facts of one class.
   *
   * @param {*} cls The class.
   * @returns {BuiltInClass} The facts.
   */
  #factsOf(cls) {
    const { FabricClass, UniversalPrelude } = this.#library;
    const name    = cls.classNameString;
    const methods = this.#methodsOf(cls);
    const seen    = new Set(methods.keys());
    /** @type {Array<TypeInherited>} */
    const inherited = [];

    for (let over = cls.superclass; over !== null; over = over.superclass) {
      const methodNames =
        [...this.#methodsOf(over).keys()].filter((key) => !seen.has(key));

      if (methodNames.length !== 0) {
        inherited.push({ className: over.classNameString, methodNames });
        methodNames.forEach((key) => seen.add(key));
      }
    }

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
      inherited
    });
  }

  /**
   * Finds the methods which a class itself defines.
   *
   * @param {*} cls The class.
   * @returns {Map<string, TypeArgShape>} The arguments of each, by its name.
   */
  #methodsOf(cls) {
    const { BaseFabricValue } = this.#library;
    const jsClass = this.#jsClasses.get(cls);
    const others  = new Set(this.#jsClasses.values());
    const result  = new Map();

    if (jsClass === undefined) {
      // An abstract class which no JS class stands for, `Value`, has none.
      return result;
    }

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
      arity:          BaseFabricValue.arityOf(method),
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
      cls['_model_op new']([]);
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
