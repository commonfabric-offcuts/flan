import { SkeletonUtil } from './SkeletonUtil.js';

/** @typedef {import('./ModuleText.js').ModuleText} ModuleText */

/**
 * The guards which a module's text names, as types in the docs' notation (see
 * "Form" in `docs/development/documentation-guidelines.md`). A class of
 * `core:base` is its name. A `const` of the module means nothing to a reader
 * of the reference by its name, and so is what it accepts, worked out from
 * its expression where that is calls of `core:guards`' `union()`, `oneOf()`,
 * `exact()` (of a literal), and `arrayOf()`: `Int | @none`. A class which the
 * module declares is its name, and so, in a skeleton, is a `const` which stands
 * for a type which is described rather than made of others, such as
 * `Callable`: one made with `from()`, whose predicate has the body of a
 * skeleton's function. Nothing is evaluated. Runtime-neutral.
 */
export class GuardTypes {
  /** @type {ModuleText} The module's text. */
  #text;

  /**
   * @type {Map<string, { source: string, key: string }>} What each name the
   * module imports is, by the name it is bound to.
   */
  #imports = new Map();

  /** @type {Map<string, *>} The module's top-level definitions, by name. */
  #definitions;

  /**
   * Constructs an instance.
   *
   * @param {ModuleText} text The module's text.
   * @param {*} program The module's `Program` node.
   * @param {Array<*>} definitions The nodes of its top-level definitions.
   */
  constructor(text, program, definitions) {
    this.#text        = text;
    this.#definitions = new Map(definitions.map((node) => [node.name, node]));

    for (const { source, bindings } of program.imports) {
      for (const { key, name } of bindings) {
        this.#imports.set(name, { source, key });
      }
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the type a guard is written as.
   *
   * @param {string} name The name of the guard, as the module's text has it.
   * @returns {?string} The type, or `null` if the notation cannot express
   *   the guard, or this class does not know how.
   */
  typeElseNull(name) {
    const members = this.#membersOfName(name);

    return (members === null) ? null : members.join(' | ');
  }

  /**
   * Indicates whether an expression makes the guard of a type which a skeleton
   * describes: `from()` of a function with the body of a skeleton's.
   *
   * @param {*} node The expression's node.
   * @returns {boolean} Whether it does.
   */
  #isDescribed({ target, name, args }) {
    const callee = ((target?.kind === 'varRef') && (name === 'op ()'))
      ? this.#imports.get(target.name)
      : null;

    return (callee?.source === GuardTypes.#GUARDS_SOURCE)
      && (callee.key === 'from')
      && (args?.length === 1)
      && (args[0].kind === 'function')
      && SkeletonUtil.hasBody(this.#text, args[0].expr.span);
  }

  /**
   * Gets the members of the union which a call of a guard constructor makes
   * (one, if it is not a union).
   *
   * @param {*} node The node of the call.
   * @returns {?Array<string>} The members, each as a type; or `null`.
   */
  #membersOfCall({ target, name, args }) {
    const callee = ((target?.kind === 'varRef') && (name === 'op ()'))
      ? this.#imports.get(target.name)
      : null;

    // A call with a spread in its arguments has no `args`.
    if ((callee?.source !== GuardTypes.#GUARDS_SOURCE) || !args) {
      return null;
    }

    switch (callee.key) {
      case 'arrayOf': {
        const members = GuardTypes.#joined(
          args.map((arg) => this.#membersOfExpr(arg)));

        if (members === null) {
          return null;
        }

        const element = members.join(' | ');

        return [(members.length === 1) ? `[...${element}]` : `[...(${element})]`];
      }

      case 'exact':
      case 'oneOf': {
        return GuardTypes.#joined(args.map((arg) => this.#membersOfValue(arg)));
      }

      case 'union': {
        return GuardTypes.#joined(args.map((arg) => this.#membersOfExpr(arg)));
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Gets the members of the union which a guard's expression makes (one, if it
   * is not a union).
   *
   * @param {*} node The expression's node.
   * @returns {?Array<string>} The members, each as a type; or `null`.
   */
  #membersOfExpr(node) {
    switch (node.kind) {
      case 'call':   return this.#membersOfCall(node);
      case 'varRef': return this.#membersOfName(node.name);
      default:       return null;
    }
  }

  /**
   * Gets the members of the union which a name is bound to (one, if it is not a
   * union).
   *
   * @param {string} name The name.
   * @returns {?Array<string>} The members, each as a type; or `null`.
   */
  #membersOfName(name) {
    const definition = this.#definitions.get(name);

    switch (definition?.kind) {
      case undefined: {
        // Not defined here, and so perhaps imported.
        break;
      }

      case 'class': {
        return [name];
      }

      case 'varDef': {
        return this.#isDescribed(definition.expr)
          ? [name]
          : this.#membersOfExpr(definition.expr);
      }

      default: {
        return null;
      }
    }

    const imported = this.#imports.get(name);

    return (imported?.source === GuardTypes.#CLASSES_SOURCE)
      ? [imported.key]
      : null;
  }

  /**
   * Gets the type of exactly one value, which is written as the value is.
   *
   * @param {*} node The node of the value's expression.
   * @returns {?Array<string>} The type alone, or `null` if the expression is
   *   not a literal.
   */
  #membersOfValue({ kind, span }) {
    if ((kind !== 'literal') || (span === null)) {
      return null;
    }

    return [this.#text.textAt(span)];
  }

  //
  // Static members
  //

  /** @type {string} The source of the classes. */
  static #CLASSES_SOURCE = 'core:base';

  /** @type {string} The source of the guard constructors. */
  static #GUARDS_SOURCE = 'core:guards';

  /**
   * Joins lists of members into one, each member once.
   *
   * @param {Array<?Array<string>>} lists The lists.
   * @returns {?Array<string>} The one list, or `null` if any of them is.
   */
  static #joined(lists) {
    return lists.includes(null)
      ? null
      : [...new Set(/** @type {Array<Array<string>>} */ (lists).flat())];
  }

  static {
    Object.freeze(this);
  }
}
