import { FabricNull, FabricRecord, FabricSymbol } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {'eval'|'expression'|'module'|'otherFile'|'session'|'stdin'|
 *   'topLevel'|'vat'} NotInProject
 * A kind of program which cannot declare a project. Of these, only a module can
 * export modules. The kinds are: one given with `flan --eval`; one of the form
 * `@expression`; a module; one in a file other than a project file; an entry of
 * an interactive session; one read from stdin; a top-level program; or one
 * which a vat is made of.
 */
/**
 * @typedef {'flanAst'|'flanCode'} ModuleForm
 * How the file of a module is read: as the module's AST, in FVAL1, or as its
 * text.
 */

/**
 * A program's declaration of its project, per the manual's page on imports,
 * `project { suffixes: <record> }`, before its imports. The `suffixes` are the
 * form of a module's file (see {@link ModuleForm}), as a symbol, by the file's
 * suffix. The record of a declaration is a literal, so that nothing is
 * evaluated to find out what the project is. As a value, in a `Program`'s field
 * `project`, it is that record.
 *
 * What makes a program that of a project is the name of its file (see {@link
 * #FILE_NAMES}), and not the declaration, which most projects do without.
 */
export class Project {
  /**
   * @type {ReadonlyMap<string, ModuleForm>} How a file of each suffix is read.
   */
  #suffixes;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyMap<string, ModuleForm>} suffixes How a file of each suffix
   *   is read, in the order of a record's keys.
   */
  constructor(suffixes) {
    if (!(suffixes instanceof Map)) {
      throw FlanArgError.mustBe('suffixes', 'Map');
    }

    this.#suffixes = suffixes;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyMap<string, ModuleForm>} How a file of each suffix which
   * a module's may have is read, in the order of a record's keys.
   */
  get suffixes() {
    return this.#suffixes;
  }

  /**
   * Gets the declaration's record, as a program's AST has it.
   *
   * @returns {FabricRecord} The record.
   */
  toRecord() {
    return new FabricRecord([[Project.#SUFFIXES_KEY, new FabricRecord(
      [...this.#suffixes].map(([suffix, form]) =>
        [suffix, new FabricSymbol(form)]))]]);
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a declaration. */
  static KEYWORD = 'project';

  /**
   * @type {ReadonlyMap<string, ModuleForm>} The suffixes of a project whose
   * program has no declaration.
   */
  static DEFAULT_SUFFIXES = new Map([['.flan', 'flanCode']]);

  /**
   * @type {ReadonlyArray<string>} The names of a file which make its program
   * that of a project, whose directory is the project's.
   */
  static FILE_NAMES = Object.freeze(['project.flan', 'project.fval1']);

  /**
   * @type {string} The name in a project which its file has, and which no
   * module can have.
   */
  static FILE_MODULE_NAME = 'project';

  /**
   * @type {string} Which programs are those of a project, as a message says it.
   */
  static WHICH_PROGRAMS = 'only the program in a '
    + `\`${Project.FILE_NAMES.join('` or a `')}\``;

  /** @type {string} The key of the record's suffixes. */
  static #SUFFIXES_KEY = 'suffixes';

  /** @type {ReadonlyArray<string>} The forms which a file may be of. */
  static #FORMS = Object.freeze(['flanCode', 'flanAst']);

  /**
   * @type {string} The form which is reserved for a file of an FVAL1 literal.
   */
  static #RESERVED_FORM = 'fval1';

  /**
   * @type {string} What is so of a project with no declaration, for the end of
   * a message.
   */
  static #WITHOUT = 'without the declaration, the one suffix is `.flan`';

  /**
   * @type {ReadonlyMap<NotInProject, string>} Each kind of program which cannot
   * declare a project, as a message has it.
   */
  static #OTHER_PROGRAMS = new Map([
    ['eval',       'a program given with `--eval`'],
    ['expression', 'a program of the form `@expression`'],
    ['module',     'a module'],
    ['otherFile',  'a file with this name'],
    ['session',    'an interactive session'],
    ['stdin',      'a program read from stdin'],
    ['topLevel',   'a top-level program'],
    ['vat',        'a program which a vat is made of']
  ]);

  /**
   * Tells whether a file is that of a project, by its name.
   *
   * @param {string} path The file's path.
   * @returns {boolean} Whether it is.
   */
  static isProjectFile(path) {
    return Project.FILE_NAMES.includes(path.slice(path.lastIndexOf('/') + 1));
  }

  /**
   * Makes an instance from a declaration's record.
   *
   * @param {FabricRecord} record The record, which has no problem (see
   *   {@link #problemOf}).
   * @returns {Project} The instance.
   */
  static fromRecord(record) {
    const suffixes = /** @type {FabricRecord} */ (
      record.getElseNull(Project.#SUFFIXES_KEY));

    return new Project(new Map([...suffixes.entries()].map(([suffix, form]) =>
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
      [...new Set(keys)].filter((key) => key !== Project.#SUFFIXES_KEY)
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
    return `Cannot declare a project in ${
      Project.#OTHER_PROGRAMS.get(where)}: ${
      Project.WHICH_PROGRAMS} can declare one.`;
  }

  /**
   * Gets the message for an export of a module, `export module`, in a program
   * which cannot have one.
   *
   * @param {Exclude<NotInProject, 'module'>} where The kind of program.
   * @returns {string} The message.
   */
  static moduleExportNotAllowedMessageOf(where) {
    return `Cannot export a module in ${
      Project.#OTHER_PROGRAMS.get(where)}: ${
      Project.WHICH_PROGRAMS}, or a module, can export one.`;
  }

  /**
   * Gets what is wrong with a declaration's record, if anything: first the keys
   * which it may not have, then missing `suffixes`, and then what is wrong with
   * those.
   *
   * @param {FabricRecord} record The record.
   * @returns {?string} The message, or `null` if nothing is wrong.
   */
  static problemOf(record) {
    const keyProblem = Project.keyProblemOf([...record.keys()]);

    if (keyProblem !== null) {
      return keyProblem;
    }

    const suffixes = record.getElseNull(Project.#SUFFIXES_KEY);

    return (suffixes === null)
      ? `A project's record must have \`suffixes\`; ${Project.#WITHOUT}.`
      : Project.#suffixesProblemOf(suffixes);
  }

  /**
   * Gets what is wrong with the `suffixes` of a declaration's record, if
   * anything: first a key which is not a suffix, and then a value which is not
   * a form.
   *
   * @param {BaseFabricValue} suffixes The `suffixes`.
   * @returns {?string} The message, or `null` if nothing is wrong.
   */
  static #suffixesProblemOf(suffixes) {
    const what = 'A project\'s `suffixes` must';

    if (!(suffixes instanceof FabricRecord)) {
      return `${what} be a \`Record\`; got a value of class `
        + `\`${IdentifierUtil.loneNameTextOf(suffixes.className)}\`.`;
    } else if (suffixes.size === 0) {
      return `${what} not be empty; ${Project.#WITHOUT}.`;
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
          + `\`${IdentifierUtil.loneNameTextOf(form.className)}\`.`;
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
