import { FabricNull, FabricRecord, FabricString } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { MessageText } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {'eval'|'expression'|'module'|'session'|'stdin'|'topLevel'|'vat'}
 *   NotInProject
 * A kind of program which cannot declare a project: one given with `flan
 * --eval`; one of the form `@expression`; a module; an entry of an interactive
 * session; one read from stdin; a top-level program; or one which a vat is made
 * of.
 */

/**
 * A program's declaration of its project, per the manual's page on imports:
 * `project { root: "<directory>" }`, before its imports. Its record is a
 * literal, so that nothing is evaluated to find out what the project is. As a
 * value, in a `Program`'s field `project`, it is that record.
 */
export class Project {
  /** @type {string} The root. */
  #root;

  /**
   * Constructs an instance.
   *
   * @param {string} root The directory of the project's modules, as written.
   */
  constructor(root) {
    if (typeof root !== 'string') {
      throw FlanArgError.mustBe('root', 'string');
    }

    this.#root = root;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The directory of the project's modules, as written. */
  get root() {
    return this.#root;
  }

  /**
   * Gets the declaration's record, as a program's AST has it.
   *
   * @returns {FabricRecord} The record.
   */
  toRecord() {
    return new FabricRecord([
      [Project.#ROOT_KEY, AstPayload.string(this.#root)]
    ]);
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a declaration. */
  static KEYWORD = 'project';

  /** @type {string} The record's one key. */
  static #ROOT_KEY = 'root';

  /**
   * @type {string} Why a program with no file cannot declare a project, for the
   * end of a message.
   */
  static #NO_FILE = 'a project\'s `root` is relative to the program\'s file, '
    + 'and there is none';

  /**
   * @type {string} Which programs can declare a project, for the end of a
   * message.
   */
  static #ONLY_FILES =
    'only a program which `flan` runs from a file can declare one';

  /**
   * @type {ReadonlyMap<NotInProject, string>} For each kind of program which
   * cannot declare a project, the message's text after `Cannot declare a
   * project in`.
   */
  static #NOT_ALLOWED = new Map([
    ['eval',
      `a program given with \`--eval\`: ${Project.#NO_FILE}`],
    ['expression',
      `a program of the form \`@expression\`: ${Project.#ONLY_FILES}`],
    ['module',
      'a module: a module is part of the project which it is loaded in'],
    ['session',
      `an interactive session: ${Project.#NO_FILE}`],
    ['stdin',
      `a program read from stdin: ${Project.#NO_FILE}`],
    ['topLevel',
      `a top-level program: ${Project.#ONLY_FILES}`],
    ['vat',
      `a program which a vat is made of: ${Project.#ONLY_FILES}`]
  ]);

  /**
   * Makes an instance from a declaration's record.
   *
   * @param {FabricRecord} record The record, which has no problem (see
   *   {@link #problemOf}).
   * @returns {Project} The instance.
   */
  static fromRecord(record) {
    const root = /** @type {FabricString} */ (
      record.getElseNull(Project.#ROOT_KEY));

    return new Project(root.text);
  }

  /**
   * Gets what is wrong with the keys of a declaration's record, if anything:
   * every one which it may not have, whatever its value is.
   *
   * @param {ReadonlyArray<string>} keys The keys, in any order, any of which
   *   may be there more than once.
   * @returns {?string} The message, or `null` if nothing is wrong.
   */
  static keyProblemOf(keys) {
    // A record gives its keys in order.
    const unknown = [...new FabricRecord(
      [...new Set(keys)].filter((key) => key !== Project.#ROOT_KEY)
        .map((key) => [key, FabricNull.INSTANCE])).keys()];

    if (unknown.length === 0) {
      return null;
    }

    const noun = (unknown.length === 1) ? 'key' : 'keys';

    return `Unknown ${noun} in a project's record: `
      + `${MessageText.listOf(unknown, 'and')}.`;
  }

  /**
   * Gets the message for a declaration in a program which cannot have one.
   *
   * @param {NotInProject} where The kind of program.
   * @returns {string} The message.
   */
  static notAllowedMessageOf(where) {
    return `Cannot declare a project in ${Project.#NOT_ALLOWED.get(where)}.`;
  }

  /**
   * Gets what is wrong with a declaration's record, if anything: first the keys
   * which it may not have, then a missing `root`, and then a `root` of the
   * wrong class.
   *
   * @param {FabricRecord} record The record.
   * @returns {?string} The message, or `null` if nothing is wrong.
   */
  static problemOf(record) {
    const keyProblem = Project.keyProblemOf([...record.keys()]);

    if (keyProblem !== null) {
      return keyProblem;
    }

    const root = record.getElseNull(Project.#ROOT_KEY);

    if (root === null) {
      return 'A project\'s record must have a `root`.';
    } else if (!(root instanceof FabricString)) {
      return 'A project\'s `root` must be a `String`; got a value of class '
        + `\`${MessageText.contentOf(root.className)}\`.`;
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
