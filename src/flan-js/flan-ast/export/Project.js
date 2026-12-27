import {
  FabricNull, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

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
 * @typedef {'flanAst'|'flanCode'} ModuleForm
 * How the file of a module is read: as the module's AST, in FVAL1, or as its
 * text.
 */

/**
 * A program's declaration of its project, per the manual's page on imports:
 * `project { root: "<directory>", suffixes: { "<suffix>": @<form> } }`, before
 * its imports, the `suffixes` optional. Its record is a
 * literal, so that nothing is evaluated to find out what the project is. As a
 * value, in a `Program`'s field `project`, it is that record.
 */
export class Project {
  /** @type {string} The root. */
  #root;

  /**
   * @type {?ReadonlyMap<string, ModuleForm>} How a file of each suffix is read,
   * as written, or `null` if the declaration doesn't say.
   */
  #suffixes;

  /**
   * Constructs an instance.
   *
   * @param {string} root The directory of the project's modules, as written.
   * @param {?ReadonlyMap<string, ModuleForm>} [suffixes] How a file of each
   *   suffix is read, in the order of a record's keys, or `null` (the default)
   *   if the declaration doesn't say.
   */
  constructor(root, suffixes = null) {
    if (typeof root !== 'string') {
      throw FlanArgError.mustBe('root', 'string');
    } else if ((suffixes !== null) && !(suffixes instanceof Map)) {
      throw FlanArgError.mustBe('suffixes', 'Map|null');
    }

    this.#root     = root;
    this.#suffixes = suffixes;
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
   * @returns {ReadonlyMap<string, ModuleForm>} How a file of each suffix which a
   * module's may have is read, in the order of a record's keys.
   */
  get suffixes() {
    return this.#suffixes ?? Project.#DEFAULT_SUFFIXES;
  }

  /**
   * Gets the declaration's record, as a program's AST has it: as it is written,
   * with nothing filled in.
   *
   * @returns {FabricRecord} The record.
   */
  toRecord() {
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [[Project.#ROOT_KEY, AstPayload.string(this.#root)]];

    if (this.#suffixes !== null) {
      entries.push([Project.#SUFFIXES_KEY, new FabricRecord(
        [...this.#suffixes].map(([suffix, form]) =>
          [suffix, new FabricSymbol(form)]))]);
    }

    return new FabricRecord(entries);
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a declaration. */
  static KEYWORD = 'project';

  /** @type {string} The key of the record's root. */
  static #ROOT_KEY = 'root';

  /** @type {string} The key of the record's suffixes. */
  static #SUFFIXES_KEY = 'suffixes';

  /** @type {ReadonlySet<string>} The record's keys. */
  static #KEYS = new Set([Project.#ROOT_KEY, Project.#SUFFIXES_KEY]);

  /** @type {ReadonlyArray<string>} The forms which a file may be of. */
  static #FORMS = Object.freeze(['flanCode', 'flanAst']);

  /**
   * @type {string} The form which is reserved for a file of an FVAL1 literal.
   */
  static #RESERVED_FORM = 'fval1';

  /**
   * @type {ReadonlyMap<string, ModuleForm>} The suffixes for a declaration
   * which doesn't say.
   */
  static #DEFAULT_SUFFIXES = new Map([['.flan', 'flanCode']]);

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
    const root     = /** @type {FabricString} */ (
      record.getElseNull(Project.#ROOT_KEY));
    const suffixes = /** @type {?FabricRecord} */ (
      record.getElseNull(Project.#SUFFIXES_KEY));

    return new Project(root.text, (suffixes === null)
      ? null
      : new Map([...suffixes.entries()].map(([suffix, form]) =>
        [suffix, /** @type {*} */ (form).string])));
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
      [...new Set(keys)].filter((key) => !Project.#KEYS.has(key))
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
   * which it may not have, then a missing `root`, then a `root` of the wrong
   * class, and then what is wrong with the `suffixes`.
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

    const suffixes = record.getElseNull(Project.#SUFFIXES_KEY);

    return (suffixes === null) ? null : Project.#suffixesProblemOf(suffixes);
  }

  /**
   * Gets what is wrong with the `suffixes` of a declaration's record, if
   * anything: first a key which is no suffix, and then a value which is no
   * form.
   *
   * @param {BaseFabricValue} suffixes The `suffixes`.
   * @returns {?string} The message, or `null` if nothing is wrong.
   */
  static #suffixesProblemOf(suffixes) {
    const what = 'A project\'s `suffixes` must';

    if (!(suffixes instanceof FabricRecord)) {
      return `${what} be a \`Record\`; got a value of class `
        + `\`${MessageText.contentOf(suffixes.className)}\`.`;
    } else if (suffixes.size === 0) {
      return `${what} not be empty; without it, the one suffix is \`.flan\`.`;
    }

    for (const suffix of suffixes.keys()) {
      if (!/^[.][^/]+$/su.test(suffix)) {
        return 'Each suffix of a project must be a `.` with something after it, '
          + `and no \`/\`; got \`"${MessageText.contentOf(suffix)}"\`.`;
      }
    }

    for (const [suffix, form] of suffixes.entries()) {
      const name = (form instanceof FabricSymbol) ? form.string : null;

      if ((name !== null) && Project.#FORMS.includes(name)) {
        continue;
      }

      const must = `The suffix \`"${MessageText.contentOf(suffix)}"\` of a `
        + `project must be \`@${Project.#FORMS.join('` or `@')}\``;

      if (name === null) {
        return `${must}; got a value of class `
          + `\`${MessageText.contentOf(form.className)}\`.`;
      }

      const shown = `\`@${IdentifierUtil.nameTextOf(name)}\``;

      return (name === Project.#RESERVED_FORM)
        ? `${must}; ${shown} is not supported yet.`
        : `${must}; got ${shown}.`;
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
