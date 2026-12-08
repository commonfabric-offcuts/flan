import { FabricUserClass, FabricUserObject } from '@this/data-model';

import { AstWalk } from '#p/AstWalk';
import { Call } from '#x/Call';
import { Class } from '#x/Class';

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * @typedef {{ viaKeyword: boolean, kind: ClassRefKind, member: string }}
 *   ClassRef
 * A reference to a class in its own code (see {@link ClassRefs}): whether
 * it is written with `class` (rather than the class's name); what it
 * reaches; and the member's name (for a `method`, the method's whole name,
 * as the call names it; for the rest, the static variable's or static helper
 * function's name, or the name no member has).
 */

/**
 * @typedef {'method'|'variable'|'helper'|'helperCall'|'unknown'}
 *   ClassRefKind
 * What a reference to a class in its own code reaches: a method of the
 * class object (`method`), which the call is, as written; a static
 * variable's value (`variable`) or a static helper function (`helper`), in
 * place of a getter call the class object has no method for; a call of a
 * static helper function with the call's arguments (`helperCall`), in place
 * of a method call likewise; or nothing (`unknown`), which is an error.
 */

/**
 * @typedef {{ part: *, at: ?Array<string|number>, isStatic: boolean }}
 *   ClassPart
 * One part of a class's code: the node, its path (or `null` while keeping
 * none), and whether it is the class's static code (its static
 * constructor, a static method, a static helper function) rather than an
 * object's.
 */

/**
 * The references a class's code makes to the class itself, which reach its
 * private state as well as its methods: a getter call or a method call
 * whose target is `class` (in an object's code: the class whose body it is
 * in, the nearest), or the class's own name, where that name refers to the
 * class statement (it is not declared anew between the class and the
 * reference). Each is resolved from the class's body alone:
 *
 * * A call of a method the class object has (one of its static methods, or
 *   one every class has) is that call.
 * * A getter call, `<C>.x` (the method `get x`, with no arguments), for
 *   which the class object has no method, reaches the static variable or
 *   static helper function `x`.
 * * A method call, `<C>.m(...)`, for which the class object has no method,
 *   calls the static helper function `m`.
 * * A call of an operator's method (`op ...`) is that call, as written.
 * * Anything else reaches nothing, which is an error (`ClassChecks`'s);
 *   but in a class with a superclass, whose static methods it may inherit
 *   (which its body does not show), it is the call as written, of a method
 *   the class object may have.
 *
 * So a getter the class defines wins over its state of the same name. Both
 * `ClassChecks` (which reports what reaches nothing, and the rules of where
 * `class` may be written) and the translation to executable form (which
 * makes what reaches the state) resolve references here, so that they
 * agree.
 */
export class ClassRefs {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {?Readonly<Set<string>>} The names of the methods every class
   * has. Made on first use.
   */
  static #forClasses = null;

  /**
   * @type {?Readonly<Set<string>>} The names of the methods every object
   * has. Made on first use.
   */
  static #forObjects = null;

  /** @type {string} The prefix of the members of the model protocol. */
  static #MEMBER_PREFIX = '_model_';

  /** @type {string} The prefix of an operator's method's name. */
  static #OPERATOR_PREFIX = 'op ';

  /**
   * Gets the names of the methods every class has (each getter's both as
   * `get x` and as `x`): those of a user-defined class as such, which no
   * class's static methods may take.
   *
   * @returns {Readonly<Set<string>>} The names.
   */
  static classMethodNames() {
    if (ClassRefs.#forClasses === null) {
      ClassRefs.#forClasses =
        ClassRefs.#memberNamesOf(FabricUserClass.prototype);
    }

    return ClassRefs.#forClasses;
  }

  /**
   * Gets the names of the methods every object has (each getter's both as
   * `get x` and as `x`): those of a user-defined class's objects as such,
   * which no class's methods may take.
   *
   * @returns {Readonly<Set<string>>} The names.
   */
  static objectMethodNames() {
    if (ClassRefs.#forObjects === null) {
      ClassRefs.#forObjects =
        ClassRefs.#memberNamesOf(FabricUserObject.prototype);
    }

    return ClassRefs.#forObjects;
  }

  /**
   * Gets the parts of a class's code, in order: an object's (its
   * constructor, which holds its instance variables' initializers, its
   * methods, its helper functions), then the class's static code (its
   * static constructor, its static methods, its static helper functions).
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` to keep
   *   none.
   * @returns {Array<ClassPart>} The parts.
   */
  static partsOf(node, path) {
    /** @type {Array<ClassPart>} */
    const parts = [];
    const add   = (/** @type {*} */ part, /** @type {boolean} */ isStatic,
        /** @type {string} */ a, /** @type {number|undefined} */ b = undefined,
        /** @type {string|undefined} */ c = undefined) => {
      parts.push({ part, at: AstWalk.step(path, a, b, c), isStatic });
    };

    if (node.instanceConstructor !== null) {
      add(node.instanceConstructor, false, 'instanceConstructor');
    }

    for (const [i, f] of node.instanceMethods.entries()) {
      add(f, false, 'instanceMethods', i);
    }

    for (const [i, f] of node.instanceFuncs.entries()) {
      add(f, false, 'instanceFuncs', i);
    }

    if (node.staticConstructor !== null) {
      add(node.staticConstructor, true, 'staticConstructor');
    }

    for (const [i, f] of node.staticMethods.entries()) {
      add(f, true, 'staticMethods', i);
    }

    for (const [i, f] of node.staticFuncs.entries()) {
      add(f, true, 'staticFuncs', i);
    }

    return parts;
  }

  /**
   * Makes the resolver of a class's references to itself: given a node of
   * the class's code, and the names declared around it within the part of
   * the class's code it is in (as a walk of the part from an empty set
   * finds them; see {@link #partsOf}), it gives the reference the node is,
   * or `null` if the node is none (see the class's doc). Within a class
   * inside this one, around whose code `this` is declared, `class` is that
   * class's, so no reference to this one.
   *
   * @param {Class} node The class statement.
   * @returns {(n: *, shadow: Readonly<Set<string>>) => ?ClassRef} The
   *   resolver.
   */
  static resolverOf(node) {
    const name        = node.name;
    const cvars       = new Set(node.staticVars.map((v) => v.name));
    const staticFuncs = new Set(node.staticFuncs.map((f) =>
      /** @type {string} */ (f.name)));
    const staticMeths = new Set(node.staticMethods.map((m) =>
      /** @type {string} */ (m.name)));
    const classMeths  = ClassRefs.classMethodNames();
    // In a class with a superclass, a call of a method its body does not
    // show is of one it may inherit: the call as written.
    const unknown     = (node.superclass === null) ? 'unknown' : 'method';
    // A member named like the class hides the class's name in its code.
    const nameHidden  = node.instanceVars.some((v) => v.name === name)
      || node.instanceFuncs.some((f) => f.name === name)
      || cvars.has(name) || staticFuncs.has(name);

    return (n, shadow) => {
      if (((n.kind !== 'call') && (n.kind !== 'apply'))
          || (n.target.kind !== 'varRef')) {
        return null;
      }

      const targetName = n.target.name;
      let   viaKeyword;

      if (targetName === Class.KEYWORD) {
        if (shadow.has(Class.THIS_NAME) || shadow.has(targetName)) {
          return null;
        }

        viaKeyword = true;
      } else if ((targetName === name) && !nameHidden
          && !shadow.has(targetName)) {
        viaKeyword = false;
      } else {
        return null;
      }

      const method = /** @type {string} */ (n.name);

      if (staticMeths.has(method) || classMeths.has(method)
          || method.startsWith(ClassRefs.#OPERATOR_PREFIX)) {
        return { viaKeyword, kind: 'method', member: method };
      }

      const isGetter = (n.kind === 'call')
        && method.startsWith(Call.GETTER_PREFIX)
        && (n.args.length === 0) && (n.keywords === null);

      if (isGetter) {
        const member = method.slice(Call.GETTER_PREFIX.length);

        if (cvars.has(member)) {
          return { viaKeyword, kind: 'variable', member };
        } else if (staticFuncs.has(member)) {
          return { viaKeyword, kind: 'helper', member };
        }

        return (unknown === 'method')
          ? { viaKeyword, kind: 'method', member: method }
          : { viaKeyword, kind: 'unknown', member };
      } else if (staticFuncs.has(method)) {
        return { viaKeyword, kind: 'helperCall', member: method };
      }

      return { viaKeyword, kind: unknown, member: method };
    };
  }

  /**
   * Gets the references a class's code makes to the class which reach its
   * private state (see the class's doc): those which reach a static
   * variable, a static helper function, or a call of one, in place of a
   * call of the class object's. This includes those made in the code of a
   * class inside it, by the class's name.
   *
   * @param {Class} node The class statement.
   * @returns {Map<FlanNode, ClassRef>} The references, by node (each a
   *   `Call` or an `Apply`).
   */
  static stateRefsOf(node) {
    /** @type {Map<FlanNode, ClassRef>} */
    const result  = new Map();

    if (!node.hasStatics) {
      return result;
    }

    const resolve = ClassRefs.resolverOf(node);

    for (const { part } of ClassRefs.partsOf(node, null)) {
      AstWalk.firstOf(part, null, new Set(), null, (n, at_unused, shadow) => {
        const ref = resolve(n, /** @type {Set<string>} */ (shadow));

        if ((ref !== null) && (ref.kind !== 'method')
            && (ref.kind !== 'unknown')) {
          result.set(n, ref);
        }

        return null;
      });
    }

    return result;
  }

  /**
   * Gets the names of the model protocol's methods of the values with a
   * given JS prototype.
   *
   * @param {object} prototype The prototype.
   * @returns {Readonly<Set<string>>} The names.
   */
  static #memberNamesOf(prototype) {
    const names = new Set();
    /** @type {?object} */
    let   proto = prototype;

    while (proto !== null) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (key.startsWith(ClassRefs.#MEMBER_PREFIX)) {
          // Both the member's own name (`get class`, which a method named by
          // the string `"get class"` would be) and, for a getter, its name
          // without `get ` (`class`, which `p.class` reads).
          const name = key.slice(ClassRefs.#MEMBER_PREFIX.length);

          names.add(name);

          if (name.startsWith(Call.GETTER_PREFIX)) {
            names.add(name.slice(Call.GETTER_PREFIX.length));
          }
        }
      }

      proto = Object.getPrototypeOf(proto);
    }

    return names;
  }

  static {
    Object.freeze(this);
  }
}
