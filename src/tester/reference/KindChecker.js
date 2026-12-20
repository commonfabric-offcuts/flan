import { BuiltInValue } from './BuiltInValue.js';
import { ClassSkeletonChecker } from './ClassSkeletonChecker.js';
import { LayoutUtil } from './LayoutUtil.js';

/** @typedef {import('./GuardTypes.js').GuardTypes} GuardTypes */
/** @typedef {import('./ModuleText.js').ModuleText} ModuleText */

/**
 * The checks of the kinds of value in a declaration skeleton: the classes which
 * it does not export, each of which declares the methods that some constants
 * have beyond those of their class (see `BuiltInValue`), and is their guard.
 * Such a constant must have one, and the class must be as each of its constants
 * is, in the way that the skeleton of a built-in class is as that class (see
 * `ClassSkeletonChecker`): it extends the constants' own class, and has just
 * the methods which that does not, each with the arguments it takes.
 * Runtime-neutral.
 */
export class KindChecker {
  /** @type {ModuleText} The skeleton's text. */
  #text;

  /** @type {GuardTypes} The types of its guards. */
  #guardTypes;

  /** @type {ReadonlyArray<*>} The `Class` nodes of the kinds. */
  #kinds;

  /**
   * @type {ReadonlyArray<{ node: *, builtIn: * }>} The constants which are
   * built in, each its `VarDef` node and its built-in member.
   */
  #constants;

  /**
   * Constructs an instance.
   *
   * @param {{ text: ModuleText, guardTypes: GuardTypes,
   *   kinds: ReadonlyArray<*>,
   *   constants: ReadonlyArray<{ node: *, builtIn: * }> }} fields The skeleton,
   *   and what it declares (see the fields).
   */
  constructor({ text, guardTypes, kinds, constants }) {
    this.#text       = text;
    this.#guardTypes = guardTypes;
    this.#kinds      = Object.freeze([...kinds]);
    this.#constants  = Object.freeze([...constants]);
    Object.freeze(this);
  }

  /**
   * Finds what is wrong with the kinds, and with which constants have them.
   *
   * @returns {Array<string>} The problems, each a clause with its subject.
   */
  problems() {
    const kindNames = new Set(this.#kinds.map(({ name }) => name));
    const result    = [];

    for (const { node: { name, guard }, builtIn } of this.#constants) {
      const isOfKind = kindNames.has(guard?.name);

      if ((builtIn instanceof BuiltInValue) && !isOfKind) {
        result.push(`The guard of \`${name}\` in a skeleton must be a class `
          + `which the skeleton declares, under \`${builtIn.className}\`, with `
          + 'the methods it has beyond that one\'s: '
          + `${LayoutUtil.listOf([...builtIn.methods.keys()])}`);
      } else if (isOfKind && !(builtIn instanceof BuiltInValue)) {
        result.push(`Cannot have the class \`${guard.name}\` as the guard of `
          + `\`${name}\` in a skeleton: the built-in member has no methods `
          + `beyond those of its class, \`${builtIn.className}\``);
      }
    }

    return [...result, ...this.#kinds.flatMap((kind) => this.#checkKind(kind))];
  }

  /**
   * Checks one kind against each of its constants.
   *
   * @param {*} kind Its `Class` node.
   * @returns {Array<string>} The problems, each once, with the names of the
   *   constants it is about.
   */
  #checkKind(kind) {
    const { name } = kind;
    const members  = this.#constants.filter(({ node }) =>
      node.guard?.name === name);
    /** @type {Map<string, Array<string>>} */
    const found    = new Map();

    if (members.length === 0) {
      return [`Cannot have the class \`${name}\` in a skeleton: it is the guard `
        + 'of no constant'];
    }

    for (const { node, builtIn } of members) {
      if (!(builtIn instanceof BuiltInValue)) {
        continue;
      }

      const problems = new ClassSkeletonChecker(kind, {
        text:       this.#text,
        guardTypes: this.#guardTypes,
        builtIn:    builtIn.asClass(name)
      }).problems();

      for (const problem of problems) {
        found.set(problem, [...(found.get(problem) ?? []), node.name]);
      }
    }

    return [...found].map(([problem, names]) =>
      `${problem} (for ${LayoutUtil.listOf(names)})`);
  }

  static {
    Object.freeze(this);
  }
}
