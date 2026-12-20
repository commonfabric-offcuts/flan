import { BuiltInClass } from './BuiltInClass.js';
import { BuiltInValue } from './BuiltInValue.js';
import { ClassSkeletonChecker } from './ClassSkeletonChecker.js';
import { ConstChecker } from './ConstChecker.js';
import { GuardValues } from './GuardValues.js';
import { KindChecker } from './KindChecker.js';
import { SkeletonUtil } from './SkeletonUtil.js';

/** @typedef {import('./GuardTypes.js').GuardTypes} GuardTypes */
/** @typedef {import('./ModuleText.js').ModuleText} ModuleText */
/** @typedef {import('./ModuleReader.js').ReaderLibrary} ReaderLibrary */

/**
 * The checks of a declaration skeleton, a module which declares the built-in
 * members of a `core:` source for the reference alone. Nothing runs one, so
 * these compare it with the members themselves: it exports each of them and
 * nothing else, but for the classes, each of which may have a skeleton of its
 * own; a function's arguments are as many, and as optional, as the built-in
 * function takes; a constant is as its value is (see `ConstChecker`), with the
 * methods which its value has beyond those of its class (see `KindChecker`);
 * and a class, in its own skeleton, is as the built-in one is (see
 * `ClassSkeletonChecker`). They also check its form: each function's body is
 * just the `throw` of a `core.DocSkeleton@1`, as each constant's value is, and
 * the rest of it is just guards, and the classes which declare those methods.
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

  /**
   * @type {ReadonlyMap<string, *>} The built-in members, by name, a class's as
   * its `BuiltInClass`, and a value's with methods of its own as its
   * `BuiltInValue`.
   */
  #builtIns;

  /**
   * @type {ReadonlyMap<string, *>} The `Class` nodes which it does not export,
   * by name.
   */
  #kinds;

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
    this.#kinds      = new Map(
      library.TopLevelBlocks.definitionsOf(program.body)
        .filter(({ kind, name }) =>
          (kind === 'class') && !program.exports.includes(name))
        .map((node) => [node.name, node]));
    Object.freeze(this);
  }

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
    const definitions        = TopLevelBlocks.definitionsOf(body);

    for (const node of definitions) {
      if (exported.has(node.name)) {
        this.#checkExport(node);
      } else if (!(this.#kinds.has(node.name)
          || ((node.kind === 'varDef') && this.#isGuard(node.name)))) {
        this.#problems.push(`Cannot have \`${node.name}\` in a skeleton: what `
          + 'it does not export must be a guard');
      }
    }

    this.#problems.push(...new KindChecker({
      text:       this.#text,
      guardTypes: this.#guardTypes,
      kinds:      [...this.#kinds.values()],
      constants:  definitions
        .filter(({ kind, name }) => (kind === 'varDef') && exported.has(name)
          && this.#builtIns.has(name))
        .map((node) => ({ node, builtIn: this.#builtIns.get(node.name) }))
    }).problems());

    // A block of the chain is a statement of the one around it.
    if (blocks.some(({ statements }) =>
      statements.some((node) => !blocks.includes(node)))) {
      this.#problems.push('Cannot have a statement in a skeleton which is not '
        + 'a declaration');
    }

    for (const [name, builtIn] of this.#builtIns) {
      // A class is declared in a file of its own, and may have none.
      if (!(exported.has(name) || (builtIn instanceof BuiltInClass))) {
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
    const builtIn = this.#builtIns.get(name);
    const guards  = this.#library.TopLevelBlocks.definitionsOf(body).filter(
      (def) => (def.kind === 'varDef') && !exports.includes(def.name)
        && this.#isGuard(def.name));

    this.#problems.push(...new ConstChecker(this.#library, {
      text:        this.#text,
      guardValues: new GuardValues(this.#library, imports, guards),
      node,
      value:       (builtIn instanceof BuiltInValue) ? builtIn.value : builtIn,
      isOfKind:    this.#kinds.has(guard?.name)
    }).problems());
  }

  /**
   * Checks an export.
   *
   * @param {*} node The node of its definition.
   */
  #checkExport(node) {
    const { name, kind } = node;
    const builtIn        = this.#builtIns.get(name);

    if (!this.#builtIns.has(name)) {
      this.#problems.push(
        `Cannot declare \`${name}\` in a skeleton: it is not built in`);
    } else if (builtIn instanceof BuiltInClass) {
      this.#problems.push(...new ClassSkeletonChecker(node, {
        text: this.#text, guardTypes: this.#guardTypes, builtIn
      }).problems());
    } else if (kind === 'varDef') {
      this.#checkConst(node);
    } else if (kind !== 'function') {
      this.#problems.push(`Cannot declare \`${name}\` in a skeleton except as `
        + 'a function or a constant');
    } else if (!(builtIn instanceof this.#library.FabricFunction)) {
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
    const declared = SkeletonUtil.argsDeclared(args);
    const actual   = SkeletonUtil.argsWritten(this.#builtIns.get(name));

    if (declared !== actual) {
      this.#problems.push(`The skeleton declares \`${name}()\` with the `
        + `arguments \`${declared}\`; the built-in function takes \`${actual}\``);
    }

    if (!SkeletonUtil.hasBody(this.#text, expr.span)) {
      this.#problems.push(`The body of \`${name}()\` in a skeleton must be `
        + `\`${SkeletonUtil.BODY}\``);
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

  static {
    Object.freeze(this);
  }
}
