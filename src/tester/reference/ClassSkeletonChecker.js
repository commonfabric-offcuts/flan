import { SkeletonUtil } from './SkeletonUtil.js';

/** @typedef {import('./BuiltInClass.js').BuiltInClass} BuiltInClass */
/** @typedef {import('./GuardTypes.js').GuardTypes} GuardTypes */
/** @typedef {import('./ModuleText.js').ModuleText} ModuleText */

/**
 * The checks of a class in a declaration skeleton, against the built-in class
 * it declares: its superclass, whether it is `final`, whether it has a
 * constructor, and its methods, which are just the ones the class itself
 * defines, each with the arguments it takes. It has nothing else.
 *
 * The implementation has no record of a constructor's arguments, so those are
 * not checked, nor is what `SkeletonChecker` does not check of a function.
 * Runtime-neutral.
 */
export class ClassSkeletonChecker {
  /** @type {*} The `Class` node. */
  #node;

  /** @type {ModuleText} The skeleton's text. */
  #text;

  /** @type {GuardTypes} The types of its guards. */
  #guardTypes;

  /** @type {BuiltInClass} The built-in class. */
  #builtIn;

  /** @type {Array<string>} The problems found so far. */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {*} node The `Class` node.
   * @param {{ text: ModuleText, guardTypes: GuardTypes,
   *   builtIn: BuiltInClass }} fields The skeleton, and what the class is (see
   *   the fields).
   */
  constructor(node, { text, guardTypes, builtIn }) {
    this.#node       = node;
    this.#text       = text;
    this.#guardTypes = guardTypes;
    this.#builtIn    = builtIn;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Finds what is wrong with the class.
   *
   * @returns {Array<string>} The problems, each a clause with its subject.
   */
  problems() {
    const { name, methods } = this.#builtIn;
    const node              = this.#node;

    if (node.kind !== 'class') {
      return [`Cannot declare \`${name}\` in a skeleton except as a class`];
    }

    this.#checkHeader();
    this.#checkConstructor();

    if (ClassSkeletonChecker.#hasOtherMembers(node)) {
      this.#problems.push(`Cannot have anything in \`${name}\` in a skeleton `
        + 'but its constructor and its methods, none of them `static` or '
        + '`final`, as no built-in class has any other');
    }

    for (const method of node.instanceMethods) {
      this.#checkMethod(method);
    }

    const declared = new Set(node.instanceMethods.map((m) => m.name));

    for (const key of methods.keys()) {
      if (!declared.has(key)) {
        this.#problems.push(`The skeleton must declare the method \`${key}\` `
          + `of \`${name}\`, which is built in`);
      }
    }

    return this.#problems;
  }

  /** Checks whether there is a constructor, and its body. */
  #checkConstructor() {
    const { name, isConstructable } = this.#builtIn;
    const construct                 =
      ClassSkeletonChecker.constructorElseNull(this.#node);

    if ((construct === null) && isConstructable) {
      this.#problems.push(`The skeleton must declare the constructor of \`${
        name}\`, which \`new\` makes instances of`);
    } else if ((construct !== null) && !isConstructable) {
      this.#problems.push(`Cannot declare a constructor of \`${name}\` in a `
        + 'skeleton: `new` makes no instance of it');
    } else if ((construct !== null)
        && !SkeletonUtil.hasBody(this.#text, construct.span, false)) {
      this.#problems.push(`The body of the constructor of \`${name}\` in a `
        + `skeleton must be \`${SkeletonUtil.BODY}\``);
    }
  }

  /** Checks the superclass, and whether the class is `final`. */
  #checkHeader() {
    const { name, superclassName, isFinal } = this.#builtIn;
    const { superclass }                    = this.#node;
    // The parser gives a class with no `extends` a superclass with no span.
    const declared = ((superclass.kind === 'varRef')
        && (superclass.span !== null))
      ? this.#guardTypes.typeElseNull(superclass.name)
      : null;

    if (declared !== superclassName) {
      this.#problems.push((superclassName === null)
        ? `Cannot use \`extends\` for \`${name}\` in a skeleton: it has no `
          + 'superclass'
        : `The skeleton must declare \`${name}\` with \`extends ${
          superclassName}\``);
    }

    if (this.#node.isFinal !== isFinal) {
      this.#problems.push(isFinal
        ? `The skeleton must declare \`${name}\` as \`final\``
        : `Cannot declare \`${name}\` as \`final\` in a skeleton: it is not`);
    }
  }

  /**
   * Checks a method.
   *
   * @param {*} method Its `Function` node.
   */
  #checkMethod({ name: key, args, expr }) {
    const { name, methods, inherited } = this.#builtIn;
    const shape                        = methods.get(key);

    if (shape === undefined) {
      const from = inherited.find((i) => i.methodNames.includes(key));

      this.#problems.push(`Cannot declare the method \`${key}\` of \`${name}\` `
        + `in a skeleton: ${from
          ? `it is inherited from \`${from.className}\``
          : 'it is not built in'}`);
      return;
    }

    const declared = SkeletonUtil.argsDeclared(args);
    const actual   = SkeletonUtil.argsWritten(shape);

    if (declared !== actual) {
      this.#problems.push(`The skeleton declares the method \`${key}\` of \`${
        name}\` with the arguments \`${declared}\`; the built-in method takes \`${
        actual}\``);
    }

    if (!SkeletonUtil.hasBody(this.#text, expr.span)) {
      this.#problems.push(`The body of the method \`${key}\` of \`${name}\` in `
        + `a skeleton must be \`${SkeletonUtil.BODY}\``);
    }
  }

  //
  // Static members
  //

  /**
   * Gets the constructor which a class's text has. The parser makes one for a
   * class whose text has none, with the span of the whole class.
   *
   * @param {*} node The `Class` node.
   * @returns {*} The constructor's `Function` node, or `null` if there is none.
   */
  static constructorElseNull({ span, instanceConstructor }) {
    return (instanceConstructor.span.start === span.start)
      ? null
      : instanceConstructor;
  }

  /**
   * Indicates whether a class has a member which no built-in class has.
   *
   * @param {*} node The `Class` node.
   * @returns {boolean} Whether it has.
   */
  static #hasOtherMembers(node) {
    return node.hasStatics
      || [node.instanceVars, node.instanceFuncs, node.finalMethodNames]
        .some((members) => members.length !== 0);
  }

  static {
    Object.freeze(this);
  }
}
