import { ConstChecker } from './ConstChecker.js';
import { GuardValues } from './GuardValues.js';

/** @typedef {import('./GuardTypes.js').GuardTypes} GuardTypes */
/** @typedef {import('./ModuleText.js').ModuleText} ModuleText */
/** @typedef {import('./ModuleReader.js').ReaderLibrary} ReaderLibrary */

/**
 * The checks of a declaration skeleton, a module which declares the built-in
 * members of a `core:` source for the reference alone. Nothing runs one, so
 * these compare it with the members themselves: it exports each of them and
 * nothing else, a function's arguments are as many, and as optional, as the
 * built-in function takes, and a constant is as its value is (see
 * `ConstChecker`). They also check its form: each function's body is just the
 * `throw` of a `core.DocSkeleton@1`, as each constant's value is, and the rest
 * of it is just guards.
 *
 * What the function objects have no record of is not checked: the names of the
 * arguments, their guards, and the result. Runtime-neutral.
 */
export class SkeletonChecker {
  /** @type {ReaderLibrary} The library. */
  #library;

  /** @type {*} The skeleton's `Program` node. */
  #program;

  /** @type {ModuleText} Its text. */
  #text;

  /** @type {GuardTypes} The types of its guards. */
  #guardTypes;

  /** @type {ReadonlyMap<string, *>} The built-in members, by name. */
  #builtIns;

  /** @type {Array<string>} The problems found so far. */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {ReaderLibrary} library The library.
   * @param {{ program: *, text: ModuleText, guardTypes: GuardTypes,
   *   builtIns: ReadonlyMap<string, *> }} fields The skeleton, and what it
   *   declares (see the fields).
   */
  constructor(library, { program, text, guardTypes, builtIns }) {
    this.#library    = library;
    this.#program    = program;
    this.#text       = text;
    this.#guardTypes = guardTypes;
    this.#builtIns   = builtIns;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Finds what is wrong with the skeleton.
   *
   * @returns {Array<string>} The problems, each a clause with its subject.
   */
  problems() {
    const { TopLevelBlocks } = this.#library;
    const { body, exports }  = this.#program;
    const exported           = new Set(exports);
    const blocks             = TopLevelBlocks.chainOf(body);

    for (const node of TopLevelBlocks.definitionsOf(body)) {
      if (exported.has(node.name)) {
        this.#checkExport(node);
      } else if ((node.kind !== 'varDef') || !this.#isGuard(node.name)) {
        this.#problems.push(`Cannot have \`${node.name}\` in a skeleton: what `
          + 'it does not export must be a guard');
      }
    }

    // A block of the chain is a statement of the one around it.
    if (blocks.some(({ statements }) =>
      statements.some((node) => !blocks.includes(node)))) {
      this.#problems.push('Cannot have a statement in a skeleton which is not '
        + 'a declaration');
    }

    for (const name of this.#builtIns.keys()) {
      if (!exported.has(name)) {
        this.#problems.push(
          `The skeleton must declare \`${name}\`, which is built in`);
      }
    }

    return this.#problems;
  }

  /**
   * Checks a constant which is built in.
   *
   * @param {*} node Its `VarDef` node.
   */
  #checkConst(node) {
    const { name, guard } = node;

    // What reads the guard reports one which has no type.
    if ((guard !== null) && !this.#isGuard(guard.name)) {
      return;
    }

    const { body, exports, imports } = this.#program;
    const guards = this.#library.TopLevelBlocks.definitionsOf(body).filter(
      (def) => !exports.includes(def.name) && this.#isGuard(def.name));

    this.#problems.push(...new ConstChecker(this.#library, {
      text:        this.#text,
      guardValues: new GuardValues(this.#library, imports, guards),
      node,
      value:       this.#builtIns.get(name)
    }).problems());
  }

  /**
   * Checks an export.
   *
   * @param {*} node The node of its definition.
   */
  #checkExport(node) {
    const { name, kind } = node;

    if (!this.#builtIns.has(name)) {
      this.#problems.push(
        `Cannot declare \`${name}\` in a skeleton: it is not built in`);
    } else if (kind === 'varDef') {
      this.#checkConst(node);
    } else if (kind !== 'function') {
      this.#problems.push(`Cannot declare \`${name}\` in a skeleton except as `
        + 'a function or a constant');
    } else if (!(this.#builtIns.get(name)
        instanceof this.#library.FabricFunction)) {
      this.#problems.push(`Cannot declare \`${name}\` as a function in a `
        + 'skeleton: the built-in member is not one');
    } else {
      this.#checkFunction(node);
    }
  }

  /**
   * Checks a function which is built in.
   *
   * @param {*} node Its `Function` node.
   */
  #checkFunction({ name, args, expr }) {
    const declared = SkeletonChecker.#argsDeclared(args);
    const actual   = SkeletonChecker.#argsTaken(this.#builtIns.get(name));
    const body     = this.#text.textAt(expr.span).replace(/\s+/g, ' ');

    if (declared !== actual) {
      this.#problems.push(`The skeleton declares \`${name}()\` with the `
        + `arguments \`${declared}\`; the built-in function takes \`${actual}\``);
    }

    if (body !== SkeletonChecker.#BODY) {
      this.#problems.push(`The body of \`${name}()\` in a skeleton must be `
        + `\`${SkeletonChecker.#BODY}\``);
    }
  }

  /**
   * Finds whether a name is a guard's which can be written as a type.
   *
   * @param {string} name The name.
   * @returns {boolean} Whether it is.
   */
  #isGuard(name) {
    return this.#guardTypes.typeElseNull(name) !== null;
  }

  //
  // Static members
  //

  /** @type {string} The body of a skeleton's function, on one line. */
  static #BODY = '{ throw #core.DocSkeleton@1 {} }';

  /**
   * Writes the arguments a declaration has as a list, as
   * {@link SkeletonChecker.#argsWritten} does.
   *
   * @param {ReadonlyArray<*>} args The `Arg` nodes.
   * @returns {string} The list.
   */
  static #argsDeclared(args) {
    const countOf = (kind) =>
      args.filter((arg) => arg.argKind === kind).length;

    return SkeletonChecker.#argsWritten({
      arity:          countOf('required'),
      optCount:       countOf('opt'),
      hasRest:        countOf('rest') !== 0,
      keywords:       args
        .filter(({ argKind }) =>
          (argKind === 'keyword') || (argKind === 'optKeyword'))
        .map(({ key, argKind }) => ({ key, opt: argKind === 'optKeyword' })),
      hasKeywordRest: countOf('keywordRest') !== 0
    });
  }

  /**
   * Writes the arguments a function object takes as a list, as
   * {@link SkeletonChecker.#argsWritten} does.
   *
   * @param {*} func The `FabricFunction`.
   * @returns {string} The list.
   */
  static #argsTaken({ arity, optCount, hasRest, keywords, hasKeywordRest }) {
    return SkeletonChecker.#argsWritten(
      { arity, optCount, hasRest, keywords, hasKeywordRest });
  }

  /**
   * Writes arguments as a list of placeholders, in the form of a declaration's,
   * with the keyword arguments in the order of their keywords. With a rest
   * argument, the optional ones are left out, since a function object has no
   * dependable count of them then.
   *
   * @param {{ arity: number, optCount: number, hasRest: boolean,
   *   keywords: ReadonlyArray<{ key: string, opt: boolean }>,
   *   hasKeywordRest: boolean }} args The arguments, as a `FabricFunction` has
   *   them.
   * @returns {string} The list, in its parentheses.
   */
  static #argsWritten({ arity, optCount, hasRest, keywords, hasKeywordRest }) {
    const written = [
      ...Array(arity).fill('-'),
      ...(hasRest ? ['...-'] : Array(optCount).fill('?-')),
      ...keywords.map(({ key, opt }) => `${key}: ${opt ? '?' : ''}-`).sort(),
      ...(hasKeywordRest ? ['...: -'] : [])
    ];

    return `(${written.join(', ')})`;
  }

  static {
    Object.freeze(this);
  }
}
